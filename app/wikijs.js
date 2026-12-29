'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteFileSync, writeJsonSync, readJsonIfExists, slugify } = require('../core/util');
const { normalizeServer } = require('./webdav');
const { check: c, isPlainArgs } = require('./security');
const { publishedImageName } = require('../exporters/common');
const { t } = require('../core/ui-text');
const { weeklyCheck } = require('./credential-vault');
const { normalizeWikiJsDefaults, normalizeWikiJsTags } = require('../core/settings');
const { renderWikiJs3Page } = require('../core/wikijs-html');

/*
 * Publishing guides as Wiki.js pages. Connecting finds the wiki's version.
 *
 * Wiki.js 3: the REST API under /_api, signed in with a personal access
 * token (Profile → Access Tokens). Pages and uploads need an author, so its
 * administrator-made API keys can't publish. Pages are sent as Markdown and
 * as HTML (core/wikijs-html.js), since the wiki doesn't render them itself.
 *
 * Wiki.js 2: the GraphQL API. Sign-in, either:
 *   API key            made under Administration → API Access, sent as a
 *                      Bearer token.
 *   username/password  for the wiki's form sign-ins (local accounts, LDAP).
 *                      authentication.login returns a short-lived token
 *                      (30 minutes by default), kept in memory only; the
 *                      password is kept so StepForge can sign in again
 *                      before each publish and when the token runs out.
 *
 * Two-step verification: login answers mustProvideTFA with a continuation
 * token, and authentication.loginTFA trades it and the code from the user's
 * authenticator app for the sign-in token. Signing in again would need a new
 * code, so for these accounts (`twoStep`) the token is stored encrypted with
 * the password and used for as long as Wiki.js renews it: a token that ran
 * out within the wiki's renewal period (14 days by default) is accepted and
 * a new one sent back in the new-jwt header. Only when that stops working is
 * the user asked for a code again.
 *
 * Secrets are stored encrypted with the operating system's credential store
 * (Electron safeStorage), with a copy in the OS user's keyring (app/
 * credential-vault.js) so an update or reinstall doesn't lose them.
 *
 * Screenshots go to an asset folder matching the page path, uploaded through
 * the wiki's /u endpoint, so their addresses sit beside the page's.
 *
 * All requests go to the site's own address and never follow redirects, so
 * a key or password can't be sent anywhere else.
 */

const MAX_ASSET_BYTES = 100 * 1024 * 1024;
// Sign in again this long before the token expires, so a publish doesn't
// start with a token that runs out halfway.
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const VAULT_KEY = 'wikijs';

// First path segments Wiki.js keeps for itself (server/app/data.yml
// reservedPaths, plus its own routes), and language codes, which it reads
// as the page's locale.
const RESERVED_SEGMENTS = ['login', 'logout', 'register', 'verify', 'favicons', 'fonts', 'img', 'js', 'svg', 'graphql', 'healthz'];
const LOCALE_SEGMENT = /^[a-z]{2}(-[a-z]{2})?$/i;

// Wiki.js wants a code from the user's authenticator app. publish() and
// connect() answer { needsCode } instead, so the user can be asked for one.
const needsCode = () => Object.assign(new Error(t('Enter the 6-digit code from your authenticator app.')), { needsCode: true });

// Wiki.js error codes (server/helpers/error.js).
const CODES = { authFailed: 1002, authRequired: 1019, folderExists: 2002, duplicate: 6002, notFound: 6003, illegalPath: 6005,
  createForbidden: 6008, updateForbidden: 6009, deleteForbidden: 6010, viewForbidden: 6013 };

function friendlyNetworkError(err, host) {
  const message = `${err?.message || err} ${err?.cause?.code || ''} ${err?.cause?.message || ''}`;
  if (/CERT_|_CERT\b|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ALTNAME|SSL_PROTOCOL/i.test(message)) {
    return t('StepForge doesn’t trust {host}’s security certificate. If your organization uses its own certificates, they need to be installed on this computer, as they are for your browser.', { host });
  }
  return t('Couldn’t reach {host}. Check the address and your network connection.', { host });
}

/** The wiki's address. Wiki.js 2 runs at the root of its site, so any page's address will do. */
function normalizeSite(input) {
  return normalizeServer(input).origin;
}

/** Which Wiki.js a sign-in is for. Sign-ins saved before Wiki.js 3 was supported have no version. */
const versionOf = (login) => (login?.version === 3 ? 3 : 2);

/** The id Wiki.js 3 looks a page up by: generatePathHash in its backend/helpers/common.ts. */
function pathHash(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** A guide title as a page name: lowercase words joined by dashes. */
function pageSlug(title) {
  return slugify(title, 'guide').replace(/[._]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '') || 'guide';
}

/**
 * The page path as typed, the way Wiki.js stores it: no leading or trailing
 * slash, lowercase so it matches the asset folder (Wiki.js lowercases folder
 * names), spaces as dashes. Throws a readable error for paths Wiki.js
 * refuses or can't show. Wiki.js 3 also turns underscores into dashes and
 * drops dashes around a name.
 */
function normalizePagePath(input, version = 2) {
  let text = String(input || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/')
    .toLowerCase().replace(/\s+/g, '-');
  if (version === 3) {
    text = text.normalize('NFC').split('/').map((segment, i) => (i === 0 && segment.startsWith('_') ? segment : segment.replace(/[_-]+/g, '-').replace(/^-|-$/g, '')))
      .filter(Boolean).join('/');
  }
  if (!text) throw new Error(t('Enter where the page goes, such as guides/reset-a-password.'));
  const segments = text.split('/');
  if (segments.some((segment) => !/^[\p{L}\p{N}_-]+$/u.test(segment))) {
    throw new Error(t('Use only letters, numbers, dashes and underscores in the page path, with / between folders.'));
  }
  const [first] = segments;
  if (first.length <= 1 || LOCALE_SEGMENT.test(first) || RESERVED_SEGMENTS.includes(first) || first.startsWith('_')) {
    throw new Error(t('Wiki.js keeps “{first}” for itself, so a page path can’t start with it. Try guides/{path}.', { first, path: segments.slice(1).join('/') || 'my-guide' }));
  }
  if (text.length > 255) throw new Error(t('That page path is too long.'));
  return text;
}

function normalizeLocale(input) {
  const locale = String(input || '').trim().toLowerCase() || 'en';
  if (!LOCALE_SEGMENT.test(locale)) throw new Error(t('Enter a language code such as en, de or pt-br.'));
  return locale;
}

/** A date for the page's publishing period as Wiki.js's own editor sends it: YYYY-MM-DD, or '' for none. */
function normalizePublishDate(input) {
  const text = String(input ?? '').trim();
  if (!text) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (!date || date.toISOString().slice(0, 10) !== text) throw new Error(t('Enter dates as YYYY-MM-DD.'));
  return text;
}

/**
 * How the page is published. An unpublished page opens only for people who
 * can edit it on the wiki; a published one opens for every reader, within
 * startDate and endDate when they're set (Wiki.js checks them on each visit).
 * The dates only apply to a published page. `tags` are added to the page.
 */
function normalizePublishOptions({ published = true, startDate = '', endDate = '', tags = [] } = {}) {
  const isPublished = published !== false;
  const start = isPublished ? normalizePublishDate(startDate) : '';
  const end = isPublished ? normalizePublishDate(endDate) : '';
  // Wiki.js hides the page from the start of endDate, so the same day would never show it.
  if (start && end && end <= start) throw new Error(t('Choose a “Visible until” date after the “Visible from” date.'));
  return { published: isPublished, startDate: start, endDate: end, tags: normalizeWikiJsTags(tags) };
}

/** The folder part of a page path ("" for a page at the top). */
function folderOf(pagePath) {
  return pagePath.includes('/') ? pagePath.slice(0, pagePath.lastIndexOf('/')) : '';
}

function decodeToken(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
}

/**
 * The page to publish, from a Wiki.js export (exporters/wikijs.js with
 * assetFolder set). Exported screenshots are named after step titles, which
 * can hold private details; on the wiki they're just step-001.png and so on.
 * A brand profile's logo and banner keep their names (brand-logo.png).
 */
function pageFromExport(file, assetFolder) {
  let content = fs.readFileSync(file, 'utf8');
  const outDir = path.dirname(file);
  const folder = `/${String(assetFolder).replace(/^\/+|\/+$/g, '')}`;
  const assets = [];
  const used = new Set();
  for (const dir of fs.readdirSync(outDir).filter((name) => name.startsWith('steps-')).sort()) {
    const full = path.join(outDir, dir);
    if (!fs.statSync(full).isDirectory()) continue;
    for (const image of fs.readdirSync(full).filter((name) => /^\d{3}-.*\.png$/.test(name)).sort()) {
      const name = publishedImageName(image, used);
      // No closing bracket: a sized image goes on with " =800x)".
      content = content.split(`(${folder}/${image}`).join(`(${folder}/${name}`);
      assets.push({ name, data: fs.readFileSync(path.join(full, image)) });
    }
    for (const image of fs.readdirSync(full).filter((name) => /^brand-(logo|banner)\.png$/.test(name)).sort()) {
      if (content.includes(`(${folder}/${image})`)) assets.push({ name: image, data: fs.readFileSync(path.join(full, image)) });
    }
  }
  return { content, assets };
}

/** The /u upload: the folder first, then the file, both in "mediaUpload" fields. */
function uploadBody(folderId, fileName, data, contentType = 'image/png') {
  const boundary = `stepforge${crypto.randomBytes(12).toString('hex')}`;
  const safeName = fileName.replace(/["\r\n\\]/g, '_');
  const folder = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="mediaUpload"\r\n\r\n${JSON.stringify({ folderId })}\r\n`);
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="mediaUpload"; filename="${safeName}"\r\nContent-Type: ${contentType}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([folder, head, data, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

const sameTime = (a, b) => Boolean(a && b) && (a === b || Date.parse(a) === Date.parse(b));

const PAGE_FIELDS = 'id path locale title editor updatedAt authorName scriptCss scriptJs tags { tag }';

/** Wiki.js 3's publishing state for the options; its dates only count on a scheduled page. */
function publishState({ published, startDate, endDate }) {
  // The start of the day where the user is.
  const time = (date) => (date ? new Date(`${date}T00:00:00`).toISOString() : null);
  return { publishState: !published ? 'draft' : startDate || endDate ? 'scheduled' : 'published',
    publishStartDate: time(startDate), publishEndDate: time(endDate) };
}

/** A page or file path as Wiki.js 3 addresses it: the language comes first, except the wiki's main one. */
const localPath = (site, locale, pagePath) => (locale === site.locales.primary ? pagePath : `${locale}/${pagePath}`);

class WikiJs {
  /** `fetchImpl` is the network (Electron's, in a session of its own); `vault` keeps a backup of the sign-in. */
  constructor({ directory, safeStorage, fetchImpl = globalThis.fetch, vault = null, onStatus = () => {} }) {
    Object.assign(this, { safeStorage, vault, onStatus });
    this.fetch = fetchImpl;
    this.file = path.join(directory, 'wikijs.credentials');
    this.pagesFile = path.join(directory, 'wikijs-pages.json');
    this.credentials = null;
    this.loadError = null;
    this.session = null; // { token, expires } for password sign-in
    this.controllers = new Set();
    this.load();
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return;
      this.requireEncryption();
      this.restore(JSON.parse(this.safeStorage.decryptString(fs.readFileSync(this.file))));
    } catch {
      this.loadError = t('Your saved Wiki.js sign-in couldn’t be unlocked. Sign in again.');
    }
  }

  requireEncryption() {
    if (!this.safeStorage.isEncryptionAvailable() || this.safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error(t('Wiki.js sign-in requires an operating-system credential store. Unlock your keyring and restart StepForge.'));
    }
  }

  /** What's stored: the sign-in, plus the session for two-step accounts (see the top of this file). */
  stored() {
    if (!this.credentials) return null;
    return this.credentials.twoStep && this.session ? { ...this.credentials, session: this.session } : this.credentials;
  }

  restore(stored) {
    const { session = null, ...credentials } = stored;
    this.credentials = credentials;
    this.session = credentials.twoStep && session?.token ? session : null;
  }

  save() {
    this.requireEncryption();
    atomicWriteFileSync(this.file, this.safeStorage.encryptString(JSON.stringify(this.stored())));
    this.loadError = null;
    void this.backup();
    this.onStatus(this.status());
  }

  // The OS-user copy keeps the sign-in through an update or reinstall. Each
  // write is a DPAPI call on Windows, which security software watches (see
  // credential-vault.js). A two-step session is renewed about every half
  // hour, so it's backed up at most once a week: Wiki.js still renews a token
  // that old (its renewal period is 14 days by default), and otherwise asks
  // for a code once.
  backupOf(stored) {
    const { session, ...credentials } = stored;
    return { secret: JSON.stringify(stored), check: session ? weeklyCheck({ ...credentials, session: true }) : JSON.stringify(credentials) };
  }

  async backup() {
    const stored = this.stored();
    if (!this.vault || !stored) return;
    const { secret, check } = this.backupOf(stored);
    // A recovered sign-in is already the backup, as old as it is: once it
    // changes, the vault compares the check it saved with it.
    if (this.vaulted === check || this.recovered === secret) return;
    try {
      await this.vault.write(VAULT_KEY, secret, check);
      this.vaulted = check;
      this.recovered = null;
    } catch { /* the encrypted file remains the source of the sign-in */ }
  }

  /** Bring back a sign-in the encrypted file lost. Resolves true when it did. */
  async recover() {
    if (!this.vault) return false;
    if (this.credentials) { await this.backup(); return false; }
    let stored;
    try { stored = JSON.parse(await this.vault.read(VAULT_KEY) || 'null'); } catch { return false; }
    if (this.credentials || !stored?.baseUrl || !stored.method) return false;
    this.restore(stored);
    this.recovered = this.backupOf(this.stored()).secret;
    try { this.save(); } catch { this.loadError = null; this.onStatus(this.status()); }
    return true;
  }

  get host() {
    try { return new URL(this.credentials?.baseUrl).host; } catch { return 'Wiki.js'; }
  }

  get version() { return versionOf(this.credentials); }

  status() {
    const c = this.credentials;
    return {
      version: c ? this.version : null,
      primaryLocale: c?.primaryLocale || '',
      connected: Boolean(c),
      error: this.loadError,
      site: c?.baseUrl || '',
      host: c ? this.host : '',
      method: c?.method || '',
      user: c?.user?.name || c?.username || '',
      strategy: c?.method === 'password' ? c.strategyName || '' : '',
      twoStep: Boolean(c?.twoStep),
      // Signed out on the wiki: a code is needed before the next publish.
      needsCode: Boolean(c?.twoStep && !this.session),
    };
  }

  cancel() {
    for (const controller of this.controllers) controller.abort();
  }

  disconnect() {
    this.cancel();
    this.credentials = null;
    this.session = null;
    this.loadError = null;
    this.vaulted = null;
    this.recovered = null;
    fs.rmSync(this.file, { force: true });
    void this.vault?.clear(VAULT_KEY).catch(() => {});
    this.onStatus(this.status());
    return this.status();
  }

  requireSite() {
    if (!this.credentials) throw new Error(this.loadError || t('Connect Wiki.js in Settings → Accounts → Wiki.js first.'));
    return this.credentials;
  }

  // ---- requests ---------------------------------------------------------------

  /**
   * A request to the site. `target` is a path on it. Options: json, body
   * (Buffer), contentType, token (Bearer), timeout. Resolves with
   * { status, ok, text, data (parsed JSON or null), headers }.
   */
  async request(baseUrl, target, { method = 'GET', json, body, contentType, token = '', timeout = 60000 } = {}) {
    const url = new URL(target, `${baseUrl}/`);
    if (url.origin !== new URL(baseUrl).origin) throw new Error(t('StepForge only talks to your Wiki.js site.'));
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = body;
    if (json !== undefined) { payload = JSON.stringify(json); headers['Content-Type'] = 'application/json'; }
    else if (contentType) headers['Content-Type'] = contentType;
    let response;
    let text;
    try {
      response = await this.fetch(url.href, { method, headers, body: payload, redirect: 'manual', credentials: 'omit', signal: controller.signal });
      text = await response.text();
    } catch (err) {
      if (controller.signal.aborted) throw new Error(t('The Wiki.js request was cancelled or took too long.'));
      throw new Error(friendlyNetworkError(err, url.host));
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
    if ((response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect') {
      throw new Error(t('{host} sent StepForge to another address. Check the site address; StepForge doesn’t follow redirects, so your sign-in stays on your wiki.', { host: url.host }));
    }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { status: response.status, ok: response.ok, text, data, headers: response.headers };
  }

  /** A GraphQL request. Throws on errors, with Wiki.js's error code as `code`. */
  async graphql(baseUrl, query, variables = {}, { token = '', timeout } = {}) {
    const response = await this.request(baseUrl, '/graphql', { method: 'POST', json: { query, variables }, token, timeout });
    const errors = response.data?.errors;
    if (!response.data || (!response.ok && !errors?.length)) {
      // A page that isn't JSON: another kind of site, or a proxy in front of the wiki having trouble.
      throw Object.assign(new Error(response.ok || response.status === 404
        ? this.credentials?.baseUrl === baseUrl
          ? t('{host} no longer answers as a Wiki.js 2 site. If it was upgraded to Wiki.js 3, sign out in Settings → Accounts → Wiki.js and connect again.', { host: new URL(baseUrl).host })
          : t('{host} doesn’t look like a Wiki.js site. Check the address.', { host: new URL(baseUrl).host })
        : t('Wiki.js request failed ({status}).', { status: response.status })), { status: response.status });
    }
    if (errors?.length) {
      const first = errors[0];
      const message = String(first.message || '');
      const code = first.extensions?.exception?.code || null;
      // Sent by Wiki.js before it runs the query, for API keys.
      if (/API is disabled/i.test(message)) throw Object.assign(new Error(t('API access is turned off on this wiki. An administrator can turn it on under Administration → API Access.')), { auth: true });
      if (/API Key is invalid|revoked/i.test(message)) throw Object.assign(new Error(t('Wiki.js didn’t accept the API key. It may have expired or been revoked; create a new one under Administration → API Access.')), { auth: true });
      if (/Too many requests/i.test(message)) throw new Error(t('Wiki.js has had too many sign-in attempts from this computer. Wait a minute and try again.'));
      const auth = code === CODES.authRequired || message === 'Forbidden';
      throw Object.assign(new Error(message === 'Forbidden' ? t('You don’t have permission to do that on this wiki.')
        : code === CODES.authRequired ? t('Wiki.js didn’t accept the sign-in. Sign in again.')
          : `Wiki.js: ${message.slice(0, 300)}`), { code, auth, detail: message });
    }
    return { data: response.data.data, renewed: response.headers?.get?.('new-jwt') || '' };
  }

  /** A mutation's responseResult, as an error when it didn't succeed. */
  static check(result, describe = (r) => `Wiki.js: ${r.message}`) {
    const r = result?.responseResult;
    if (!r) throw new Error(t('Wiki.js sent an unexpected answer.'));
    if (!r.succeeded) throw Object.assign(new Error(describe(r)), { code: r.errorCode, slug: r.slug, detail: r.message });
    return result;
  }

  /** A Wiki.js 3 REST request. Throws on errors, with the HTTP status and Wiki.js's error name as `code`. */
  async rest(target, { login = this.requireSite(), ...options } = {}) {
    const response = await this.request(login.baseUrl, `/_api${target}`, { ...options, token: login.apiKey });
    if (response.ok && response.data) return response.data;
    const message = String(response.data?.message || '').slice(0, 300);
    throw Object.assign(new Error(/API is disabled/i.test(message)
      ? t('API access is turned off on this wiki. An administrator can turn it on under Administration → API Access.')
      : response.status === 401 ? t('Wiki.js didn’t accept the access token. It may have expired or been deleted; create a new one in your Wiki.js profile, under Access Tokens.')
        : message ? `Wiki.js: ${message}` : t('Wiki.js request failed ({status}).', { status: response.status })),
    { status: response.status, code: response.data?.error });
  }

  /** The Wiki.js 3 site at an address ({ id, locales }), or null when it isn't one. */
  async site3(baseUrl) {
    const { ok, data } = await this.request(baseUrl, '/_api/sites/current');
    return ok && typeof data?.id === 'string' && data.locales ? data : null;
  }

  // ---- signing in -------------------------------------------------------------

  /** The wiki's username/password sign-ins (local accounts, LDAP…), without signing in. */
  async strategies(baseUrl) {
    const { data } = await this.graphql(baseUrl, `{ authentication { activeStrategies(enabledOnly: true) {
      key displayName order isEnabled strategy { key useForm usernameType } } } }`);
    const list = data?.authentication?.activeStrategies;
    if (!Array.isArray(list)) throw new Error(t('{host} doesn’t look like a Wiki.js site. Check the address.', { host: new URL(baseUrl).host }));
    return list.filter((s) => s.isEnabled !== false && s.strategy?.useForm)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((s) => ({ key: String(s.key), name: String(s.displayName || s.strategy.key), usernameType: s.strategy.usernameType === 'email' ? 'email' : 'username' }));
  }

  /** Check an address is a Wiki.js site, which version, and how one signs in to it. */
  async probe(address) {
    const baseUrl = normalizeSite(address);
    // Wiki.js 2, or a proxy before it, can redirect or drop an address it doesn't know; a site that's down fails below too.
    if (await this.site3(baseUrl).catch(() => null)) {
      return { version: 3, baseUrl, host: new URL(baseUrl).host, strategies: [], apiKeyUrl: `${baseUrl}/_profile/tokens` };
    }
    const strategies = await this.strategies(baseUrl);
    return { version: 2, baseUrl, host: new URL(baseUrl).host, strategies, apiKeyUrl: `${baseUrl}/a/api` };
  }

  /**
   * Sign in with a username and password, and for two-step accounts `code`
   * from the authenticator app: a fresh token ({ token, expires, twoStep }),
   * or a readable reason there isn't one. Without a code, a two-step account
   * throws a `needsCode` error.
   */
  async login({ baseUrl, username, password, strategy }, { code = '' } = {}) {
    const { data } = await this.graphql(baseUrl, `mutation ($username: String!, $password: String!, $strategy: String!) {
      authentication { login(username: $username, password: $password, strategy: $strategy) {
        responseResult { succeeded errorCode slug message } jwt mustChangePwd mustProvideTFA mustSetupTFA continuationToken } } }`,
    { username, password, strategy });
    let result = WikiJs.check(data?.authentication?.login, (r) => (r.errorCode === CODES.authFailed
      ? t('Wiki.js didn’t accept that username and password.')
      : t('Wiki.js couldn’t sign you in ({message}).', { message: r.message })));
    if (result.mustSetupTFA) {
      throw new Error(t('This wiki wants you to set up two-step verification first. Sign in to the wiki in your browser to set it up, then sign in here again.'));
    }
    const twoStep = Boolean(result.mustProvideTFA);
    if (twoStep) {
      const securityCode = String(code).replace(/\s+/g, '');
      if (!securityCode) throw needsCode();
      if (!/^\d{6}$/.test(securityCode)) throw new Error(t('Enter the 6-digit code from your authenticator app.'));
      // The continuation token works once, right or wrong, so each code needs a fresh login.
      const answer = await this.graphql(baseUrl, `mutation ($continuationToken: String!, $securityCode: String!) {
        authentication { loginTFA(continuationToken: $continuationToken, securityCode: $securityCode) {
          responseResult { succeeded errorCode slug message } jwt mustChangePwd } } }`,
      { continuationToken: String(result.continuationToken || ''), securityCode });
      result = WikiJs.check(answer.data?.authentication?.loginTFA, (r) => (/TFAFailed/i.test(r.slug)
        ? t('Wiki.js didn’t accept that code. Codes change every 30 seconds; enter the one your app shows now.')
        : /TFAInvalid/i.test(r.slug) ? t('The sign-in took too long. Enter a new code.')
          : t('Wiki.js couldn’t sign you in ({message}).', { message: r.message })));
    }
    if (result.mustChangePwd) {
      throw new Error(t('Wiki.js wants a new password for this account. Sign in to the wiki in your browser to change it, then try again, or use an API key.'));
    }
    if (!result.jwt) throw new Error(t('Wiki.js didn’t send a sign-in token. Try an API key instead.'));
    const expires = (decodeToken(result.jwt)?.exp || 0) * 1000 || Date.now() + 30 * 60 * 1000;
    return { token: result.jwt, expires, twoStep };
  }

  /** A token for `login`: the API key, or a password sign-in's token (signing in again when needed). */
  async token(login = this.requireSite(), { fresh = false } = {}) {
    if (login.method !== 'password') return login.apiKey;
    const session = login === this.credentials ? this.session : null;
    // Even once it has run out: Wiki.js renews it (see the top of this file).
    if (login.twoStep && !fresh && session?.token) return session.token;
    if (!login.twoStep && !fresh && session && session.expires - Date.now() > TOKEN_MARGIN_MS) return session.token;
    // A two-step account whose session ended: this asks for a code, unless
    // two-step verification was turned off on the wiki meanwhile.
    let next;
    try {
      next = await this.login(login);
    } catch (err) {
      if (err.needsCode && login === this.credentials && this.session) {
        this.session = null;
        this.save();
      }
      throw err;
    }
    if (login === this.credentials) this.useSession(next);
    return next.token;
  }

  /** Keep a new sign-in; whether it took a code says whether the account uses two-step verification now. */
  useSession(next) {
    const wasTwoStep = Boolean(this.credentials.twoStep);
    if (next.twoStep) this.credentials.twoStep = true;
    else delete this.credentials.twoStep;
    this.session = { token: next.token, expires: next.expires };
    if (wasTwoStep || next.twoStep) this.save();
  }

  /**
   * Whether a two-step account's session still works: if so and a request
   * was turned away, the user just isn't allowed to do that, and shouldn't
   * be asked for a code.
   */
  async sessionWorks(login) {
    const token = login.twoStep && login === this.credentials ? this.session?.token : '';
    return Boolean(token) && this.profile(login.baseUrl, token).then(() => true, () => false);
  }

  /**
   * Whether publishing has to ask for a code first. When Wiki.js ended a
   * two-step session, this signs in to find out: no code is needed if two-step
   * verification was turned off on the wiki.
   */
  async needsCodeNow() {
    if (!this.status().needsCode) return false;
    try {
      await this.token();
      return false;
    } catch (err) {
      if (err.needsCode) return true;
      throw err;
    }
  }

  /** Sign in again with a code from the authenticator app, after Wiki.js ended the session. */
  async signInAgain({ code }) {
    const login = this.requireSite();
    if (login.method !== 'password') throw new Error(t('Only a password sign-in uses codes.'));
    // A code isn't needed if two-step verification was turned off on the wiki; the sign-in is kept either way.
    this.useSession(await this.login(login, { code }));
    this.save();
    return this.status();
  }

  /** A GraphQL request as the signed-in user. A password sign-in is renewed once if Wiki.js turns it down. */
  async call(query, variables = {}, options = {}) {
    const login = this.requireSite();
    const run = async (fresh) => {
      const { data, renewed } = await this.graphql(login.baseUrl, query, variables, { ...options, token: await this.token(login, { fresh }) });
      // Wiki.js renews an expired token by itself and sends the new one back.
      if (renewed && login.method === 'password' && login === this.credentials) {
        this.session = { token: renewed, expires: (decodeToken(renewed)?.exp || 0) * 1000 };
        if (login.twoStep) this.save();
      }
      return data;
    };
    try {
      return await run(false);
    } catch (err) {
      if (!err.auth || login.method !== 'password') throw err;
      if (await this.sessionWorks(login)) throw err;
      return run(true);
    }
  }

  /** Who a token signs in as. Wiki.js treats a token it can't read as a visitor, who has no profile. */
  async profile(baseUrl, token) {
    const { data } = await this.graphql(baseUrl, '{ users { profile { id name email } } }', {}, { token });
    const profile = data?.users?.profile;
    if (!profile) throw new Error(t('Wiki.js didn’t accept the sign-in.'));
    return profile;
  }

  /**
   * Sign in: { address, method: 'token', apiKey } for Wiki.js 3; for Wiki.js
   * 2, { address, method: 'apikey', apiKey } or { address, method:
   * 'password', username, password, strategy, code } (strategy may be left
   * out when the wiki has only one; code is for two-step accounts). Resolves
   * with the status, or { needsCode } when Wiki.js wants a code: send the
   * same again with it.
   */
  async connect({ address, method, apiKey = '', username = '', password = '', strategy = '', code = '' }) {
    this.requireEncryption();
    const baseUrl = normalizeSite(address);
    let login;
    if (method === 'token') {
      const key = apiKey.trim();
      if (!key) throw new Error(t('Paste your Wiki.js access token.'));
      if (decodeToken(key)?.aud !== 'urn:wiki.js:pat') {
        throw new Error(t('That isn’t a personal access token. Create one in your Wiki.js profile, under Access Tokens, and paste all of it. API keys from Administration can’t publish pages.'));
      }
      login = { version: 3, baseUrl, method, apiKey: key };
      // Naming the user needs the token's profile scope, which publishing doesn't: a token refused only for that works.
      const user = await this.rest('/users/whoami', { login })
        .catch((err) => { if (err.status === 403 && /profile:read scope/.test(err.message)) return { authenticated: true }; throw err; });
      if (!user.authenticated) throw new Error(t('Wiki.js didn’t accept the sign-in.'));
      const site = await this.site3(baseUrl);
      if (!site) throw new Error(t('{host} doesn’t look like a Wiki.js site. Check the address.', { host: new URL(baseUrl).host }));
      login.primaryLocale = site.locales.primary; // for the publish dialog's address
      if (user.name) login.user = { name: String(user.name), email: String(user.email || '') };
    } else if (method === 'apikey') {
      const key = apiKey.trim();
      if (!key) throw new Error(t('Paste your Wiki.js API key.'));
      if (!decodeToken(key)?.api) throw new Error(t('That isn’t a Wiki.js API key. Create one under Administration → API Access and paste all of it.'));
      login = { baseUrl, method, apiKey: key };
      // The answer is the first administrator's profile, whoever made the key, so only its existence counts.
      await this.profile(baseUrl, key).catch((err) => { throw err.code === CODES.authRequired ? new Error(t('Wiki.js didn’t accept the API key.')) : err; });
    } else if (method === 'password') {
      if (!username.trim() || !password) throw new Error(t('Enter your username and password.'));
      const strategies = await this.strategies(baseUrl);
      if (!strategies.length) throw new Error(t('This wiki only offers single sign-on, so StepForge can’t sign in with a username and password. Use an API key instead.'));
      const chosen = strategies.find((s) => s.key === strategy) || (strategies.length === 1 || !strategy ? strategies[0] : null);
      if (!chosen) throw new Error(t('Choose how to sign in.'));
      login = { baseUrl, method, username: username.trim(), password, strategy: chosen.key, strategyName: chosen.name };
      let session;
      try {
        session = await this.login(login, { code });
      } catch (err) {
        if (err.needsCode) return { needsCode: true };
        throw err;
      }
      const profile = await this.profile(baseUrl, session.token);
      login.user = { name: String(profile.name || profile.email || login.username), email: String(profile.email || '') };
      if (session.twoStep) login.twoStep = true;
      this.session = { token: session.token, expires: session.expires };
    } else {
      throw new Error(t('Choose how to sign in.'));
    }
    this.credentials = login;
    this.save();
    return this.status();
  }

  // ---- pages --------------------------------------------------------------------

  // Pages published for each guide, by site:
  // { [baseUrl]: { lastFolder, pages: { [guideId]: { id, path, locale, title, url, updatedAt, publishedAt,
  //   isPublished, startDate, endDate, tags } } } }
  // Pages published before StepForge had publishing options have no
  // isPublished: they were always published.
  publishedSites() { return readJsonIfExists(this.pagesFile, {}); }

  publishedFor(guideId) {
    return this.credentials ? this.publishedSites()[this.credentials.baseUrl]?.pages?.[guideId] || null : null;
  }

  rememberPage(guideId, page) {
    const all = this.publishedSites();
    const site = all[this.credentials.baseUrl] || {};
    all[this.credentials.baseUrl] = { ...site, lastFolder: folderOf(page.path), pages: { ...(site.pages || {}), [guideId]: page } };
    writeJsonSync(this.pagesFile, all);
  }

  /**
   * What the publish dialog starts with: the guide's page if it has one, else
   * <last folder>/<guide slug>. A page published before keeps how it was
   * published; a new one starts from `prefs`, the Wiki.js settings
   * (DEFAULT_SETTINGS.wikijs).
   */
  defaultsFor(guideId, title, prefs = {}) {
    this.requireSite();
    const known = this.publishedFor(guideId);
    const site = this.publishedSites()[this.credentials.baseUrl] || {};
    const folder = typeof site.lastFolder === 'string' ? site.lastFolder : 'guides';
    const settings = normalizeWikiJsDefaults(prefs);
    const options = known
      ? { published: known.isPublished !== false, startDate: known.startDate || '', endDate: known.endDate || '', tags: normalizeWikiJsTags(known.tags || []) }
      : { published: settings.published, startDate: '', endDate: '', tags: settings.tags };
    return {
      path: known?.path || [folder, pageSlug(title)].filter(Boolean).join('/'),
      title: String(title || t('Untitled guide')),
      locale: known?.locale || settings.locale,
      published: known,
      options,
      site: this.credentials.baseUrl,
    };
  }

  pageUrl(pagePath, locale, site = null) {
    if (site) return `${this.credentials.baseUrl}/${localPath(site, locale, pagePath).split('/').map(encodeURIComponent).join('/')}`;
    return `${this.credentials.baseUrl}/${locale}/${pagePath.split('/').map(encodeURIComponent).join('/')}`;
  }

  /**
   * The page at a path, or null. singleByPath needs the "manage pages"
   * permission; people who can only write pages get it from the page list.
   */
  async findPage(pagePath, locale, site = null) {
    if (site) {
      try {
        return await this.rest(`/sites/${site.id}/pages/${pathHash(pagePath)}?${new URLSearchParams({ locale, path: pagePath })}`);
      } catch (err) {
        // With the path, a page the user can't read is a 403, not a 404 as if it weren't there.
        if (err.status === 404) return null;
        throw err;
      }
    }
    try {
      const data = await this.call(`query ($path: String!, $locale: String!) { pages { singleByPath(path: $path, locale: $locale) { ${PAGE_FIELDS} } } }`,
        { path: pagePath, locale });
      const page = data?.pages?.singleByPath;
      return page && { id: page.id, path: page.path, locale: page.locale, title: page.title, editor: page.editor, updatedAt: page.updatedAt,
        authorName: page.authorName || '', tags: (page.tags || []).map((t) => t?.tag).filter(Boolean), scriptCss: page.scriptCss, scriptJs: page.scriptJs };
    } catch (err) {
      if (err.code === CODES.notFound) return null;
      if (err.code !== CODES.viewForbidden) throw err;
    }
    const data = await this.call('query ($locale: String) { pages { list(locale: $locale) { id path locale title updatedAt tags } } }', { locale });
    const page = (data?.pages?.list || []).find((p) => p.path === pagePath && p.locale === locale);
    return page ? { id: page.id, path: page.path, locale: page.locale, title: page.title, updatedAt: page.updatedAt, tags: (page.tags || []).filter(Boolean) } : null;
  }

  /** The asset folder for a page path, made if it's missing. Resolves with its id. */
  async assetFolder(pagePath) {
    let parentId = 0;
    for (const slug of pagePath.split('/')) {
      const list = async () => (await this.call('query ($id: Int!) { assets { folders(parentFolderId: $id) { id slug } } }', { id: parentId }))?.assets?.folders || [];
      let folder = (await list()).find((f) => f.slug === slug);
      if (!folder) {
        const data = await this.call('mutation ($id: Int!, $slug: String!) { assets { createFolder(parentFolderId: $id, slug: $slug, name: $slug) { responseResult { succeeded errorCode slug message } } } }',
          { id: parentId, slug });
        const result = data?.assets?.createFolder;
        if (result?.responseResult?.errorCode !== CODES.folderExists) WikiJs.check(result, (r) => t('Wiki.js couldn’t make the screenshot folder {slug} ({message}).', { slug, message: r.message }));
        folder = (await list()).find((f) => f.slug === slug);
        if (!folder) throw new Error(t('Wiki.js couldn’t make the screenshot folder {slug}. Check that you can upload files to this wiki.', { slug }));
      }
      parentId = folder.id;
    }
    return parentId;
  }

  async uploadAsset(folderId, fileName, data) {
    if (data.length > MAX_ASSET_BYTES) throw new Error(t('The screenshot {fileName} is too large to upload.', { fileName }));
    const send = async (fresh) => {
      const login = this.requireSite();
      const { body, contentType } = uploadBody(folderId, fileName, data);
      return this.request(login.baseUrl, '/u', { method: 'POST', body, contentType, token: await this.token(login, { fresh }), timeout: 300000 });
    };
    let response = await send(false);
    // A visitor can't upload: a password sign-in that ran out is renewed once
    // (a two-step one whose session ended asks for a code).
    if (response.status === 403 && this.credentials.method === 'password' && !(await this.sessionWorks(this.credentials))) {
      response = await send(true);
    }
    if (response.ok) return;
    const message = response.data?.message || '';
    if (response.status === 413 || /too large/i.test(message || response.text)) {
      throw new Error(t('The screenshot {fileName} is larger than this wiki accepts. An administrator can raise the upload size limit in Wiki.js.', { fileName }));
    }
    if (response.status === 403) throw new Error(t('You don’t have permission to upload files to this wiki, so the screenshots can’t be added.'));
    throw new Error(t('Wiki.js couldn’t upload {fileName} ({status}).', { fileName, status: `${response.status}${message ? `: ${String(message).slice(0, 200)}` : ''}` }));
  }

  /**
   * Upload to Wiki.js 3, which makes the folders. Resolves with the name the
   * file got: the wiki can be set to keep both files instead of replacing one.
   */
  async uploadAsset3(site, locale, folderPath, fileName, data) {
    try {
      const { asset } = await this.rest(`/sites/${site.id}/assets?${new URLSearchParams({ fileName, folderPath, locale })}`,
        { method: 'POST', body: data, contentType: 'image/png', timeout: 300000 });
      return asset?.fileName || fileName;
    } catch (err) {
      if (err.status === 413) throw new Error(t('The screenshot {fileName} is larger than this wiki accepts. An administrator can raise the upload size limit in Wiki.js.', { fileName }));
      throw err;
    }
  }

  async savePage3({ site, existing, path: pagePath, locale, title, description, content, options }) {
    const fields = { title, description, content, render: renderWikiJs3Page(content), ...publishState(options) };
    // StepForge's tags are added to the page's. Sending tags needs a permission of its own, so only when there are new ones.
    const tags = [...new Set([...(existing?.tags || []), ...options.tags])];
    if (tags.length > (existing?.tags || []).length) fields.tags = tags;
    const { page } = existing
      ? await this.rest(`/sites/${site.id}/pages/${existing.id}`, { method: 'PATCH', json: fields })
      : await this.rest(`/sites/${site.id}/pages`, { method: 'POST', json: { ...fields, path: pagePath, locale, editor: 'markdown' } });
    return page;
  }

  async savePage({ existing, path: pagePath, locale, title, description, content, options = normalizePublishOptions() }) {
    // The page Wiki.js sends back has no locale (and fails if asked for one).
    const fields = 'responseResult { succeeded errorCode slug message } page { id updatedAt }';
    // isPrivate is unused in Wiki.js 2. Updating without the dates would clear
    // them, so they're always sent ('' for none, as Wiki.js's editor does).
    const common = { content, description, editor: 'markdown', isPublished: options.published, isPrivate: false, locale, path: pagePath, title,
      publishStartDate: options.startDate, publishEndDate: options.endDate };
    if (existing) {
      // Updating keeps a page's editor, so one switched to another editor on the wiki is switched back first.
      if (existing.editor && existing.editor !== 'markdown') {
        const converted = await this.call('mutation ($id: Int!) { pages { convert(id: $id, editor: "markdown") { responseResult { succeeded errorCode slug message } } } }', { id: existing.id });
        WikiJs.check(converted?.pages?.convert, (r) => t('Wiki.js couldn’t switch the page back to Markdown ({message}).', { message: r.message }));
      }
      const data = await this.call(`mutation ($id: Int!, $content: String!, $description: String!, $editor: String!, $isPublished: Boolean!, $isPrivate: Boolean!,
        $locale: String!, $path: String!, $publishStartDate: Date, $publishEndDate: Date, $tags: [String]!, $title: String!, $scriptCss: String, $scriptJs: String) {
        pages { update(id: $id, content: $content, description: $description, editor: $editor, isPublished: $isPublished, isPrivate: $isPrivate,
          locale: $locale, path: $path, publishStartDate: $publishStartDate, publishEndDate: $publishEndDate, tags: $tags, title: $title,
          scriptCss: $scriptCss, scriptJs: $scriptJs) { ${fields} } } }`,
      // Tags and page scripts are kept: updating without them would clear them.
      // StepForge's tags are added to the page's; tags added on the wiki stay.
      { ...common, id: existing.id, tags: [...new Set([...(existing.tags || []), ...options.tags])],
        scriptCss: existing.scriptCss ?? null, scriptJs: existing.scriptJs ?? null });
      return WikiJs.check(data?.pages?.update, (r) => ([CODES.updateForbidden, CODES.deleteForbidden].includes(r.errorCode)
        ? t('You don’t have permission to change the page at {pagePath}.', { pagePath }) : t('Wiki.js couldn’t update the page ({message}).', { message: r.message }))).page;
    }
    const data = await this.call(`mutation ($content: String!, $description: String!, $editor: String!, $isPublished: Boolean!, $isPrivate: Boolean!,
      $locale: String!, $path: String!, $publishStartDate: Date, $publishEndDate: Date, $tags: [String]!, $title: String!) {
      pages { create(content: $content, description: $description, editor: $editor, isPublished: $isPublished, isPrivate: $isPrivate,
        locale: $locale, path: $path, publishStartDate: $publishStartDate, publishEndDate: $publishEndDate, tags: $tags, title: $title) { ${fields} } } }`,
    { ...common, tags: options.tags });
    // Wiki.js reports a missing write permission on create as "not authorized to delete".
    return WikiJs.check(data?.pages?.create, (r) => ([CODES.createForbidden, CODES.deleteForbidden].includes(r.errorCode)
      ? t('You don’t have permission to create pages at {pagePath}.', { pagePath })
      : r.errorCode === CODES.illegalPath ? t('Wiki.js doesn’t accept that page path.')
        : t('Wiki.js couldn’t create the page ({message}).', { message: r.message }))).page;
  }

  /**
   * Create or update the guide's page. `page` is { content (markdown),
   * assets: [{ name, data }] }, with image links already pointing at the
   * asset folder for `path`. Before anything changes on the wiki:
   *   { edited }    the guide's page was edited on the wiki since it was
   *                 last published from here: its url, and who (by) and
   *                 when it was last edited;
   *   { conflict }  another page already has this path.
   * Both are only replaced with `replace`. { needsCode } means a two-step
   * account was signed out on the wiki: signInAgain(), then publish again.
   */
  async publish(args) {
    try {
      return await this.publishPage(args);
    } catch (err) {
      // Nothing is lost: publishing again after the code picks up where this stopped.
      if (err.needsCode) return { needsCode: true };
      throw err;
    }
  }

  async publishPage({ guideId, path: rawPath, locale: rawLocale = 'en', title, description = '', page, replace = false, onProgress = () => {},
    published = true, startDate = '', endDate = '', tags = [] }) {
    this.requireSite();
    const pagePath = normalizePagePath(rawPath, this.version);
    let locale = normalizeLocale(rawLocale);
    const options = normalizePublishOptions({ published, startDate, endDate, tags });
    const pageTitle = String(title || '').trim();
    if (!pageTitle) throw new Error(t('Enter a title for the page.'));
    // A password sign-in whose token is missing or about to run out signs
    // in again now. Not on every publish: Wiki.js allows five sign-ins a minute.
    await this.token(this.credentials);
    // A two-step session Wiki.js ended works like a visitor's, who can often
    // still read pages: find that out (or renew it) before anything changes.
    if (this.credentials.twoStep) await this.call('{ users { profile { id } } }');
    const site = this.version === 3 ? await this.site3(this.credentials.baseUrl) : null;
    if (this.version === 3 && !site) throw new Error(t('{host} doesn’t look like a Wiki.js site. Check the address.', { host: this.host }));
    // Wiki.js 3 spells languages like pt-BR and wants them exactly so.
    if (site) locale = (site.locales.active || []).find((code) => String(code).toLowerCase() === locale) || locale;
    const existing = await this.findPage(pagePath, locale, site);
    const known = this.publishedFor(guideId);
    if (site && existing && existing.contentType !== 'markdown') {
      throw new Error(t('The page at {pagePath} isn’t a Markdown page, so StepForge can’t replace it. Choose another path, or delete the page on the wiki.', { pagePath }));
    }
    const ours = Boolean(existing && known && known.id === existing.id);
    if (existing && !replace) {
      if (!ours) return { conflict: { path: pagePath, title: existing.title || pagePath } };
      // The page list has no author, so `by` is empty for writers without "manage pages".
      if (!sameTime(existing.updatedAt, known.updatedAt)) {
        return { edited: { path: pagePath, title: existing.title || pagePath, url: this.pageUrl(pagePath, locale, site), by: existing.authorName || '', when: existing.updatedAt } };
      }
    }
    let { content } = page;
    const total = page.assets.reduce((n, a) => n + a.data.length, 0);
    if (page.assets.length) {
      onProgress({ stage: 'upload', index: 0, count: page.assets.length, loaded: 0, total });
      const folderId = site ? null : await this.assetFolder(pagePath);
      let loaded = 0;
      for (const [index, asset] of page.assets.entries()) {
        onProgress({ stage: 'upload', index: index + 1, count: page.assets.length, loaded, total });
        if (site) {
          const stored = await this.uploadAsset3(site, locale, pagePath, asset.name, asset.data);
          // No closing bracket: a sized image goes on with " =800x)".
          content = content.split(`(/${pagePath}/${asset.name}`).join(`(/${localPath(site, locale, pagePath)}/${stored}`);
        } else await this.uploadAsset(folderId, asset.name, asset.data);
        loaded += asset.data.length;
      }
      onProgress({ stage: 'upload', index: page.assets.length, count: page.assets.length, loaded: total, total });
    }
    onProgress({ stage: 'page' });
    let saved;
    try {
      const fields = { existing, path: pagePath, locale, title: pageTitle, description: String(description).slice(0, 255), content, options };
      saved = site ? await this.savePage3({ ...fields, site }) : await this.savePage(fields);
    } catch (err) {
      // Made by someone else while this guide was being published.
      if (err.code === CODES.duplicate || err.code === 'pageDuplicatePath') return { conflict: { path: pagePath, title: pagePath } };
      throw err;
    }
    const updatedAt = saved?.updatedAt || (await this.findPage(pagePath, locale, site))?.updatedAt || '';
    const result = { id: saved?.id ?? existing?.id, path: pagePath, locale, title: pageTitle, url: this.pageUrl(pagePath, locale, site),
      updatedAt, publishedAt: new Date().toISOString(), isPublished: options.published, startDate: options.startDate, endDate: options.endDate,
      tags: options.tags, updated: Boolean(existing) };
    const { updated, ...remembered } = result;
    this.rememberPage(guideId, remembered);
    return result;
  }
}

// ---- IPC arguments (main.js) ---------------------------------------------------

const onlyKeys = (a, keys) => isPlainArgs(a) && Object.keys(a || {}).every((key) => keys.includes(key));

/** wikijs:connect: a site and one way of signing in. */
function validConnectArgs(a) {
  return onlyKeys(a, ['address', 'method', 'apiKey', 'username', 'password', 'strategy', 'code']) && c.string(a.address, 2000)
    && c.oneOf(a.method, ['token', 'apikey', 'password']) && c.optionalString(a.apiKey, 4000) && c.optionalString(a.username, 320)
    && c.optionalString(a.password, 1000) && c.optionalString(a.strategy, 100) && c.optionalString(a.code, 20);
}

/** wikijs:signInAgain: a code from the authenticator app. */
function validCodeArgs(a) {
  return onlyKeys(a, ['code']) && c.string(a.code, 20);
}

/** wikijs:publish: the guide, where its page goes, how it's published, and whether to replace what's there. */
function validPublishArgs(a) {
  return onlyKeys(a, ['guideId', 'path', 'title', 'locale', 'replace', 'published', 'startDate', 'endDate', 'tags']) && c.id(a.guideId) && c.string(a.path, 500)
    && c.string(a.title, 500) && a.title.trim().length > 0 && c.optionalString(a.locale, 10)
    && (a.replace === undefined || c.bool(a.replace)) && (a.published === undefined || c.bool(a.published))
    && c.optionalString(a.startDate, 10) && c.optionalString(a.endDate, 10)
    && (a.tags === undefined || (Array.isArray(a.tags) && a.tags.length <= 100 && a.tags.every((tag) => c.string(tag, 200))));
}

module.exports = {
  WikiJs, normalizeSite, normalizePagePath, normalizeLocale, normalizePublishOptions, pageSlug, folderOf, pageFromExport, uploadBody, friendlyNetworkError,
  validConnectArgs, validCodeArgs, validPublishArgs,
};
