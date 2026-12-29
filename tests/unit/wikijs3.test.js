'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { WikiJs, normalizePagePath, pageFromExport, validConnectArgs } = require('../../app/wikijs');
const { renderWikiJs3Page } = require('../../core/wikijs-html');
const { previewView } = require('../../core/export-preview');
const { buildRenderAst } = require('../../core/renderast');
const { runExport } = require('../../exporters');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

const SITE = '7d1f0c1e-0000-4000-8000-000000000001';
const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'test-keyring',
  encryptString: (text) => Buffer.from(text).reverse(),
  decryptString: (bytes) => Buffer.from(bytes).reverse().toString(),
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const jwt = (payload) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
// Errors as Wiki.js 3's error handler sends them.
const fail = (statusCode, message, error = 'Error') => json({ ok: false, error, statusCode, message }, statusCode);

/** A small Wiki.js 3.14: the REST routes publishing uses, checking what the real ones require. */
function wiki3({ scopes = ['pages:write', 'assets:write', 'profile:read'], conflict = 'overwrite', apiEnabled = true } = {}) {
  const server = { token: jwt({ aud: 'urn:wiki.js:pat', id: 'token-1' }), pages: new Map(), assets: new Map(), requests: [], clock: Date.parse('2026-12-01T10:00:00Z'), next: 1 };
  const now = () => new Date(server.clock += 1000).toISOString();
  server.edit = (id, patch) => Object.assign(server.pages.get(id), patch, { updatedAt: now() });
  server.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    server.requests.push(`${method} ${u.pathname}`);
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    if (u.pathname === '/_api/sites/current') return json({ id: SITE, hostname: '*', locales: { primary: 'en', active: ['en', 'pt-BR'] } });
    if (!u.pathname.startsWith('/_api/')) return new Response('<html></html>', { status: 404 });
    if (!apiEnabled) return fail(401, 'The API is disabled.', 'UnauthorizedError');
    if (init.headers.Authorization !== `Bearer ${server.token}`) return fail(401, 'Invalid signature', 'UnauthorizedError');
    const needs = (scope) => (scopes.includes(scope) || scopes.includes(scope.replace(':read', ':write')) ? null
      : fail(403, `This personal access token does not have the ${scope} scope.`, 'ForbiddenError'));
    if (u.pathname === '/_api/users/whoami') return needs('profile:read') || json({ authenticated: true, id: 'u1', name: 'Casey Jones', email: 'casey@example.com' });
    const rest = u.pathname.replace(`/_api/sites/${SITE}/`, '');
    if (rest === 'assets' && method === 'POST') {
      const refused = needs('assets:write');
      if (refused) return refused;
      assert.ok(Buffer.isBuffer(init.body), 'the file itself, not a form');
      const folder = [u.searchParams.get('locale'), u.searchParams.get('folderPath')].join(':');
      let fileName = u.searchParams.get('fileName');
      if (conflict === 'new' && server.assets.has(`${folder}/${fileName}`)) fileName = fileName.replace('.png', '-1.png');
      server.assets.set(`${folder}/${fileName}`, init.body);
      return json({ ok: true, asset: { id: 'a', fileName } });
    }
    const refused = needs(method === 'GET' ? 'pages:read' : 'pages:write');
    if (refused) return refused;
    const body = init.body ? JSON.parse(init.body) : null;
    for (const key of ['publishStartDate', 'publishEndDate']) if (body?.[key]) assert.equal(new Date(body[key]).toISOString(), body[key]);
    if (body?.publishState === 'scheduled') assert.ok(body.publishStartDate || body.publishEndDate);
    if (rest === 'pages' && method === 'POST') {
      for (const key of ['path', 'title', 'editor', 'content']) assert.ok(body[key], key);
      if (!['en', 'pt-BR'].includes(body.locale)) return fail(400, 'This locale is not offered by this site.', 'localeNotActive');
      if ([...server.pages.values()].some((p) => p.path === body.path && p.locale === body.locale)) return fail(409, 'A page already exists at this path.', 'pageDuplicatePath');
      const page = { tags: [], ...body, id: `page-${server.next++}`, contentType: 'markdown', authorName: 'Casey Jones', updatedAt: now() };
      server.pages.set(page.id, page);
      return json({ ok: true, page });
    }
    const key = rest.replace('pages/', '');
    if (method === 'PATCH') {
      server.edit(key, body);
      return json({ ok: true, page: server.pages.get(key) });
    }
    const page = [...server.pages.values()].find((p) => server.hashes[p.path] === key && p.locale === u.searchParams.get('locale'));
    if (page?.hidden) return u.searchParams.has('path') ? fail(403, 'You are not allowed to read this page.', 'ForbiddenError') : fail(404, 'This page does not exist.', 'NotFoundError');
    return page ? json(page) : fail(404, 'This page does not exist.', 'NotFoundError');
  };
  // What Wiki.js 3.14's generatePathHash gives for these paths.
  server.hashes = HASHES;
  return server;
}
const HASHES = { 'guides/vpn': '11cab45834c8fd', 'guides/équipe': '17cda887514ccc', top: '5fd64f3d9b9c2' };

async function connected(t, options) {
  const server = wiki3(options);
  const directory = makeTmpDir('wikijs3');
  t.after(() => rmrf(directory));
  const wikijs = new WikiJs({ directory, safeStorage, fetchImpl: server.fetch });
  await wikijs.connect({ address: 'wiki.example.com', method: 'token', apiKey: ` ${server.token} ` });
  return { server, wikijs, directory };
}
// The alt text has a colon and spaces, as exported screenshots do.
const page = (folder = 'guides/vpn') => ({ content: `## 1. Open {#step-1}\n\n![Screenshot for step 1: Open](/${folder}/step-001.png =800x)\n`,
  assets: [{ name: 'step-001.png', data: Buffer.alloc(2000, 1) }] });

test('connecting finds Wiki.js 3 first and signs in with a personal access token', async (t) => {
  const { server, wikijs, directory } = await connected(t);
  assert.deepEqual(await wikijs.probe('wiki.example.com/guides/vpn'), { version: 3, baseUrl: 'https://wiki.example.com', host: 'wiki.example.com',
    strategies: [], apiKeyUrl: 'https://wiki.example.com/_profile/tokens' });
  assert.ok(!server.requests.some((r) => r.includes('graphql')));
  const { version, connected: on, method, user } = wikijs.status();
  assert.deepEqual([version, on, method, user], [3, true, 'token', 'Casey Jones']);
  assert.equal(new WikiJs({ directory, safeStorage, fetchImpl: server.fetch }).status().version, 3, 'survives a restart');
  assert.equal(wikijs.status().primaryLocale, 'en');

  const connect = (apiKey) => wikijs.connect({ address: 'wiki.example.com', method: 'token', apiKey });
  await assert.rejects(connect(''), /Paste your Wiki\.js access token/);
  await assert.rejects(connect(jwt({ aud: 'urn:wiki.js', id: 'k', grp: [] })), /isn’t a personal access token.*API keys from Administration can’t publish/);
  await assert.rejects(connect(jwt({ aud: 'urn:wiki.js:pat', id: 'other' })), /didn’t accept the access token/);
  assert.equal(validConnectArgs({ address: 'w', method: 'token', apiKey: 'k' }), true);
});

test('a token without the profile scope still connects; the API being off is explained', async (t) => {
  const { wikijs } = await connected(t, { scopes: ['pages:write', 'assets:write'] });
  assert.deepEqual([wikijs.status().connected, wikijs.status().user], [true, '']);
  await assert.rejects(connected(t, { apiEnabled: false }), /API access is turned off on this wiki/);
});

test('publishing sends screenshots, Markdown and HTML; publishing again updates the page and keeps its tags', async (t) => {
  const { server, wikijs } = await connected(t);
  const publish = (extra) => wikijs.publish({ guideId: 'g', path: 'guides/vpn', title: 'VPN', description: 'How to', page: page(), ...extra });
  const first = await publish({ tags: ['how-to'] });
  assert.deepEqual([first.url, first.updated], ['https://wiki.example.com/guides/vpn', false]);
  assert.deepEqual([...server.assets.keys()], ['en:guides/vpn/step-001.png']);
  const saved = server.pages.get(first.id);
  assert.deepEqual([saved.content, saved.publishState, saved.locale, saved.tags], [page().content, 'published', 'en', ['how-to']]);
  assert.match(saved.render, /<h2 id="step-1">1\. Open<\/h2>/);
  assert.match(saved.render, /<img src="\/_files\/guides\/vpn\/step-001\.png" alt="Screenshot for step 1: Open" width="800">/);

  const again = await publish({ title: 'VPN 2', tags: ['how-to'] });
  assert.deepEqual([again.id, again.updated, server.pages.size, saved.title], [first.id, true, 1, 'VPN 2']);

  server.edit(first.id, { tags: ['how-to', 'network'], authorName: 'Jane Doe' });
  const { edited } = await publish();
  assert.deepEqual([edited.by, edited.url], ['Jane Doe', 'https://wiki.example.com/guides/vpn']);
  await publish({ replace: true, tags: ['it'] });
  assert.deepEqual(saved.tags, ['how-to', 'network', 'it']);
  assert.deepEqual(await wikijs.publish({ guideId: 'other', path: 'guides/vpn', title: 'X', page: page() }), { conflict: { path: 'guides/vpn', title: 'VPN' } });
});

test('visibility and dates become a draft, published or scheduled page', async (t) => {
  const { server, wikijs } = await connected(t);
  const publish = async (options) => server.pages.get((await wikijs.publish({ guideId: 'g', path: 'guides/vpn', title: 'VPN', page: page(), ...options })).id);
  assert.equal((await publish({ published: false })).publishState, 'draft');
  const scheduled = await publish({ startDate: '2027-01-10' });
  assert.deepEqual([scheduled.publishState, scheduled.publishStartDate, scheduled.publishEndDate], ['scheduled', new Date(2027, 0, 10).toISOString(), null]);
  const open = await publish({});
  assert.deepEqual([open.publishState, open.publishStartDate], ['published', null], 'clearing the dates clears them on the wiki');
});

test('a page in another language has its own screenshots, and the wiki’s own spelling of the language', async (t) => {
  const { server, wikijs } = await connected(t);
  await wikijs.publish({ guideId: 'en', path: 'guides/vpn', title: 'VPN', page: page() });
  const other = await wikijs.publish({ guideId: 'pt', path: 'guides/vpn', locale: 'pt-br', title: 'VPN', page: page() });
  assert.deepEqual([...server.assets.keys()], ['en:guides/vpn/step-001.png', 'pt-BR:guides/vpn/step-001.png']);
  assert.equal(server.pages.get(other.id).locale, 'pt-BR');
  assert.match(server.pages.get(other.id).content, /\(\/pt-BR\/guides\/vpn\/step-001\.png =800x\)/);
  assert.equal(other.url, 'https://wiki.example.com/pt-BR/guides/vpn');
  await assert.rejects(wikijs.publish({ guideId: 'de', path: 'guides/vpn', locale: 'de', title: 'VPN', page: { content: 'Hi', assets: [] } }), /locale is not offered/);
});

test('a wiki that keeps both files on a repeat upload: the page shows the new one', async (t) => {
  const { server, wikijs } = await connected(t, { conflict: 'new' });
  await wikijs.publish({ guideId: 'g', path: 'guides/vpn', title: 'VPN', page: page() });
  const { id } = await wikijs.publish({ guideId: 'g', path: 'guides/vpn', title: 'VPN', page: page() });
  assert.match(server.pages.get(id).content, /step-001-1\.png =800x/);
  assert.match(server.pages.get(id).render, /step-001-1\.png"/);
});

test('missing scopes and pages that aren’t Markdown are explained', async (t) => {
  const { wikijs } = await connected(t, { scopes: ['pages:write'] });
  await assert.rejects(wikijs.publish({ guideId: 'g', path: 'guides/vpn', title: 'VPN', page: page() }), /does not have the assets:write scope/);
  const { server, wikijs: other } = await connected(t);
  const { id } = await other.publish({ guideId: 'g', path: 'top', title: 'Top', page: { content: 'Hi', assets: [] } });
  server.edit(id, { contentType: 'asciidoc' });
  await assert.rejects(other.publish({ guideId: 'g', path: 'top', title: 'Top', page: { content: 'Hi', assets: [] }, replace: true }), /isn’t a Markdown page/);
  // Nothing is uploaded over the screenshots of a page that can't be replaced.
  server.edit(id, { hidden: true });
  const before = server.assets.size;
  await assert.rejects(other.publish({ guideId: 'h', path: 'top', title: 'Top', page: page('top') }), /not allowed to read this page/);
  assert.equal(server.assets.size, before);
});

test('a wiki upgraded from version 2 says to connect again', async (t) => {
  const server = wiki3();
  const directory = makeTmpDir('wikijs3');
  t.after(() => rmrf(directory));
  const wikijs = new WikiJs({ directory, safeStorage, fetchImpl: server.fetch });
  wikijs.credentials = { baseUrl: 'https://wiki.example.com', method: 'apikey', apiKey: jwt({ api: 1 }) }; // saved before versions
  await assert.rejects(wikijs.publish({ guideId: 'g', path: 'guides/vpn', title: 'VPN', page: page() }), /upgraded to Wiki\.js 3, sign out.*connect again/);
});

test('Wiki.js 2 behind a proxy that drops unknown addresses still connects; a lost sign-in header is noticed', async (t) => {
  const directory = makeTmpDir('wikijs3');
  t.after(() => rmrf(directory));
  const strategies = [{ key: 'local', displayName: 'Local', isEnabled: true, strategy: { key: 'local', useForm: true, usernameType: 'email' } }];
  const old = new WikiJs({ directory, safeStorage, fetchImpl: async (url) => {
    if (!url.endsWith('/graphql')) throw new TypeError('fetch failed');
    return json({ data: { authentication: { activeStrategies: strategies } } });
  } });
  assert.equal((await old.probe('wiki.example.com')).version, 2);
  const stripped = new WikiJs({ directory, safeStorage, fetchImpl: async () => json({ authenticated: false }) });
  await assert.rejects(stripped.connect({ address: 'wiki.example.com', method: 'token', apiKey: wiki3().token }), /didn’t accept the sign-in/);
  assert.equal(stripped.status().connected, false);
});

test('page paths follow each version’s rules', () => {
  assert.equal(normalizePagePath('Guides/My_Page -x-/'), 'guides/my_page--x-');
  assert.equal(normalizePagePath('Guides/My_Page -x-/', 3), 'guides/my-page-x');
  assert.equal(normalizePagePath('guides/e\u0301quipe', 3), 'guides/équipe');
  assert.equal(normalizePagePath('guides/_draft', 3), 'guides/draft');
  assert.throws(() => normalizePagePath('_assets/x', 3), /keeps “_assets” for itself/);
});

test('an exported guide as Wiki.js 3 HTML: every step link and image resolves, callouts are styled, code stays as written', (t) => {
  const root = makeTmpDir('wikijs3-html');
  t.after(() => rmrf(root));
  const { store, guide, s1, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const step = store.getStep(guide.guideId, s2.stepId);
  step.descriptionHtml = `<p><a href="step:${s1.stepId}">Start over</a></p>`;
  store.saveStep(guide.guideId, step);
  const ast = buildRenderAst(store, guide.guideId);
  const result = runExport('wikijs', ast, path.join(root, 'out'), { toc: true, assetFolder: '/guides/x' });
  const { content, assets } = pageFromExport(result.file, '/guides/x');
  const html = renderWikiJs3Page(content);
  // A callout before the title comes after the step's anchor, so its link doesn't skip it.
  assert.ok(ast.steps.length > 1);
  const early = JSON.parse(JSON.stringify(ast));
  early.steps[0].blocks = [{ kind: 'text', id: 'b', position: 'before-title', level: 'warn', title: 'First', descriptionHtml: '<p>Read this.</p>' }];
  const text = fs.readFileSync(runExport('wikijs', early, path.join(root, 'early'), { toc: true, includeImages: false }).file, 'utf8');
  assert.match(text, /<a id="step-1"><\/a>\n\n> \*\*First\*\*[\s\S]*\n## 1\. [^{\n]*\n/);

  const links = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.length > 3);
  for (const id of links) assert.ok(html.includes(` id="${id}"`), id);
  const images = [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(images, assets.map((a) => `/_files/guides/x/${a.name}`));
  assert.match(html, /<blockquote class="is-warning">/);
  assert.doesNotMatch(html, /\{[.#]/);

  const markup = renderWikiJs3Page('> **Note**\n> - one\n> - two\n{.is-info}\n\n> ```\n> code\n> ```\n{.is-danger}\n\n```\n## x {#step-9}\n![a](b =1x)\n{.is-info}\n```\n');
  assert.match(markup, /<blockquote class="is-info">[\s\S]*<li>two<\/li>/);
  assert.match(markup, /<blockquote class="is-danger">/);
  assert.ok(markup.includes('## x {#step-9}\n![a](b =1x)\n{.is-info}'));

  previewView(result.file, { site: 'wikijs' });
  const preview = fs.readFileSync(path.join(root, 'out', 'preview.html'), 'utf8');
  assert.match(preview, /<h2 id="step-1">/);
  assert.doesNotMatch(preview, /\{#step-/);
});
