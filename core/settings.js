'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const { writeJsonSync, readJsonIfExists, deepClone } = require('./util');
const { colors } = require('./annotation-properties');
const { normalizeWidths } = require('./editor-layout');
const { API_KEY, PLACEHOLDERS, writeField, pathsOf, normalizeLocks, newLockId } = require('./settings-file');
const { t } = require('./ui-text');

const DEFAULT_AI_TEMPERATURE = 0.2;

/**
 * The AI temperature as stored: null for the model's own default, otherwise
 * a number from 0 to 2, rounded to two decimals. Anything else (missing, not
 * a number) is the default.
 */
function normalizeAiTemperature(value) {
  if (value === null) return null;
  const number = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(number)) return DEFAULT_AI_TEMPERATURE;
  return Math.round(Math.min(2, Math.max(0, number)) * 100) / 100;
}

const DEFAULT_SETTINGS = {
  schemaVersion: 1,
  appearance: 'system', // system | light | dark
  // Interface language: 'system' follows the OS, or a code from LANGUAGES in
  // core/i18n.js. It also sets the text added to exports and what AI writes.
  language: 'system',
  // Explicit opt-in; credentials live in OS-encrypted storage. `provider` is the
  // service that syncs: google | onedrive | dropbox | webdav.
  cloud: { enabled: false, provider: 'google' },
  spellcheck: true,
  // Private details in screenshots (app/redaction.js). Guides are always
  // checked before publishing; `onCapture` also checks each new capture.
  // `terms` are extra words to always hide, such as names.
  redaction: { onCapture: false, terms: [] },
  capture: {
    recordingControls: 'floating', // floating | tray (Windows only)
    recordingBarPosition: null, // DIP coordinates; local to this device.
    delayMs: 0,
    mode: 'fullscreen', // fullscreen | window | region (asks for an area when recording starts)
    clickMarker: true,
    focusAmount: 1.25, // Zoom for new automatically focused captures: 1–2 in 0.05 increments.
    smartCropping: true, // Automatically focus recorded clicks; keep original pixels.
    clickMarkerColor: '#E5484D',
    hotkeyCapture: 'CommandOrControl+Shift+1',
    hotkeyPauseResume: 'CommandOrControl+Shift+2',
    captureOutsideClicks: true,
    hideCursor: false, // Leave the mouse pointer out of screenshots.
    confirmSimpleCapture: false,
    recordingReminder: true, // "Before recording starts" tip; its "Don’t show this again" turns it off.
    // Fallback trigger when click capture is unavailable: keep the old timer
    // fallback by default, but let users switch to hotkey-only recordings.
    fallbackTrigger: 'hotkey', // hotkey | interval
    // Leading-edge click debounce (ms): clicks of the same button closer
    // together than this collapse into one step, so accidental fast/double
    // clicks don't each become a step. Clicks spaced further apart always
    // register. Set to 0 to capture every click.
    clickDebounceMs: 200,
    autoIntervalSec: 5, // session fallback when click capture is unavailable
    // Strict click timing: a step never uses a frame whose grab started
    // after the click. Turn off only if captures are too slow to keep a
    // pre-click frame buffered (re-enables the legacy slack heuristics).
    strictClickFrames: true,
    // Off-main-process frame recorder (hidden worker window sampling a
    // desktop media stream). Falls back to the in-process loop when false
    // or when streams cannot start on this desktop.
    streamCapture: true,
    frameSampleMs: 50, // stream backend sampling cadence (finer = fresher frames)
    // Target the screen this many ms *before* each click. The hook fires on
    // button-down but the UI/cursor often start reacting within a frame, and
    // stream pixels lag slightly; a small lead keeps the saved screenshot
    // clear of the click's onset. Raise it if screenshots still feel late.
    clickLeadMs: 120,
    // After the window hides at recording start, wait this long before the
    // user is likely to click so the buffer holds frames of the now-visible
    // screen rather than the just-dismissed app window.
    postHideSettleMs: 150,
  },
  editor: {
    recentColors: [],
    paneWidths: { steps: 320, properties: 330 },
    // Flowchart → Mermaid panel width, dragged by its divider.
    mermaidWidth: 340,
    focusedViewDefaultForNewSteps: true,
    // After drawing one annotation (or cropping), switch back to the Select
    // tool. Off keeps the drawing tool picked until another is chosen.
    returnToSelect: true,
    autoTitleTemplate: '[[Mode]] capture [[Time]]',
  },
  ai: {
    provider: 'ollama',
    openai: { baseUrl: 'http://127.0.0.1:8000/v1', model: '', vision: false },
    enabled: false,
    // How much the model's wording varies, 0 to 2, sent with every request.
    // null sends none, so the model uses its own default: some models (such
    // as OpenAI's reasoning models) refuse any other value.
    temperature: 0.2,
    // Auto-document captured steps in the background when a session capture
    // lands. Requires enabled + a reachable model.
    autoDoc: false,
    // Attach the step screenshot to AI requests (only for vision-capable
    // models). Turning this off keeps requests text-only.
    attachScreenshots: true,
    // Per-request network deadline (ms). A dead endpoint fails fast instead
    // of leaving UI actions pending forever.
    timeoutMs: 60000,
    // Skip attaching a screenshot larger than this many bytes (pre-base64)
    // to avoid multi-hundred-MB request bodies.
    maxImageBytes: 12 * 1024 * 1024,
    ollama: {
      host: 'http://127.0.0.1:11434',
      model: 'llama3.2:1b',
    },
    // AI agents (Claude, Codex, any MCP app) reach guides through
    // `StepForge --mcp`. Off by default: an agent sends what it reads to its
    // own AI provider.
    agents: {
      enabled: false,
      // Agents get each step's screenshot, rendered with blurs filled.
      screenshots: true,
      // Agents may also create and change brand profiles (never delete
      // them). Off by default, separately from guide access.
      branding: false,
    },
  },
  // New screenshots: 'webp' uses lossless WebP when smaller; 'png'
  // keeps PNG. Guides made before this are never changed by themselves.
  images: { format: 'webp', lossless: true, webpQuality: 0.95 },
  // Settings → Branding: the brand profile (core/branding.js) every export
  // uses unless the Export dialog picks another; '' for no branding.
  branding: { activeProfileId: '' },
  // The ask for a review or GitHub star (core/support-prompt.js).
  support: { shares: 0, done: false },
  exports: {
    openFolderAfterExport: true,
    // Code block colors: a theme id from core/code-themes.js, or 'plain'.
    codeTheme: 'atom-one-dark',
    lastOutputDirs: {}, // format -> dir
    // The Export dialog's last choices: its format, and per format the
    // template and the options that differ from the defaults.
    dialog: { format: '', templates: {}, options: {} },
  },
  library: {
    sortBy: 'updatedAt',
    // Trashed guides are deleted for good after this many days; 0 keeps them.
    trashDays: 30,
    // Guides not saved or verified for this many days show "May need
    // review" in the library; 0 turns it off (see core/review.js).
    reviewAfterDays: 180,
  },
  backups: {
    automatic: true,
    keepLast: 10,
    everyNSaves: 25,
  },
  // Settings → About: ask GitHub for a newer release each time StepForge starts.
  updates: { checkOnStart: true },
  // Settings → Accounts → Wiki.js: what the Publish dialog starts with for a
  // page StepForge hasn't published before. `published` false saves the page
  // unpublished, so only people who can edit it on the wiki can open it.
  // `tags` are added to the page; `locale` is the page's language.
  wikijs: { published: false, tags: [], locale: 'en' },
  // Only an imported settings file turns these on, as locks (core/settings-file.js).
  accounts: { blockSync: false, blockPublishing: false },
};

/** Wiki.js tags as Wiki.js keeps them: trimmed, lowercase, no repeats, at most 30. */
function normalizeWikiJsTags(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const tags = list.filter((tag) => typeof tag === 'string').map((tag) => tag.trim().toLowerCase().slice(0, 100)).filter(Boolean);
  return [...new Set(tags)].slice(0, 30);
}

/** The Wiki.js publishing defaults with anything missing or malformed set back to the default. */
function normalizeWikiJsDefaults(value) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const locale = typeof v.locale === 'string' ? v.locale.trim().toLowerCase() : '';
  return {
    published: v.published === true,
    tags: normalizeWikiJsTags(v.tags || []),
    // Wiki.js 2's own rule for languages in page addresses (app/wikijs.js).
    locale: /^[a-z]{2}(-[a-z]{2})?$/.test(locale) ? locale : DEFAULT_SETTINGS.wikijs.locale,
  };
}

// Values that sync independently; changing a whole capture/branding object
// still records clocks only for the shared fields that actually changed.
const SHARED_SETTING_PATHS = Object.freeze({
  language: 'language', activeProfileId: 'branding.activeProfileId',
  hotkeyCapture: 'capture.hotkeyCapture', hotkeyPauseResume: 'capture.hotkeyPauseResume',
});
const valueAt = (data, keyPath) => keyPath.split('.').reduce((value, key) => value?.[key], data);
const setAt = (data, keyPath, value) => {
  const keys = keyPath.split('.');
  const parent = keys.slice(0, -1).reduce((obj, key) => obj[key], data);
  parent[keys[keys.length - 1]] = value;
};
const sharedValues = (data) => Object.fromEntries(Object.entries(SHARED_SETTING_PATHS)
  .map(([key, keyPath]) => [key, valueAt(data, keyPath)]));

class Settings {
  constructor(settingsDir, { defaultOverrides = {} } = {}) {
    this.defaults = mergeDeep(deepClone(DEFAULT_SETTINGS), defaultOverrides);
    this.file = path.join(settingsDir, 'app-settings.json');
    this.globalPlaceholdersFile = path.join(settingsDir, 'placeholders.json');
    this.sharedTimesFile = path.join(settingsDir, 'shared-settings-times.json');
    this.locksFile = path.join(settingsDir, 'settings-locks.json');
    this.exportFile = path.join(settingsDir, 'settings-export.json');
    // `own` is what the user chose and what's saved. `data` is what StepForge
    // uses: the same, with an imported file's locked settings on top.
    this.own = this.load();
    this.locks = normalizeLocks(readJsonIfExists(this.locksFile, null));
    this.applyLocks();
    // Seed legacy values (including newly shared keys) before an unrelated
    // save changes the file's time. Existing per-value clocks stay intact.
    {
      const time = (file) => { try { return fs.statSync(file).mtime.toISOString(); } catch { return ''; } };
      const times = this.getSharedChangeTimes();
      for (const [key, keyPath] of Object.entries(SHARED_SETTING_PATHS)) {
        if (!Object.hasOwn(times, `setting:${key}`) && !isDeepStrictEqual(this.getOwn(keyPath), valueAt(this.defaults, keyPath)) && time(this.file)) times[`setting:${key}`] = time(this.file);
      }
      for (const name of Object.keys(this.getOwnPlaceholders() || {})) {
        if (!Object.hasOwn(times, `placeholder:${name}`) && time(this.globalPlaceholdersFile)) times[`placeholder:${name}`] = time(this.globalPlaceholdersFile);
      }
      if (Object.keys(times).length) this.setSharedChangeTimes(times);
    }
  }

  load() {
    const stored = readJsonIfExists(this.file, {});
    const data = mergeDeep(deepClone(this.defaults), stored);
    // Where this computer has its own default for a shared setting (KDE
    // Plasma's recording shortcuts), the general default saved before means
    // "default" too: every save writes all values, and Ctrl+Shift+1/2 do not
    // work through Plasma's shortcut portal.
    for (const keyPath of Object.values(SHARED_SETTING_PATHS)) {
      const general = valueAt(DEFAULT_SETTINGS, keyPath);
      const local = valueAt(this.defaults, keyPath);
      if (!isDeepStrictEqual(general, local) && isDeepStrictEqual(valueAt(data, keyPath), general)) setAt(data, keyPath, deepClone(local));
    }
    if (!data.editor || typeof data.editor !== 'object' || Array.isArray(data.editor)) data.editor = deepClone(DEFAULT_SETTINGS.editor);
    // AI may use a server on any computer now; the old on/off switch for that is gone.
    if (data.ai && typeof data.ai === 'object') {
      delete data.ai.allowRemoteHost;
      data.ai.temperature = normalizeAiTemperature(data.ai.temperature);
    }
    data.editor.recentColors = colors(data.editor.recentColors);
    data.editor.paneWidths = normalizeWidths(data.editor.paneWidths);
    const mermaidWidth = Number(data.editor.mermaidWidth);
    data.editor.mermaidWidth = Number.isFinite(mermaidWidth) ? Math.round(Math.min(1600, Math.max(200, mermaidWidth))) : 340;
    if (!data.capture || typeof data.capture !== 'object' || Array.isArray(data.capture)) data.capture = deepClone(DEFAULT_SETTINGS.capture);
    if (data.capture && !['fullscreen', 'window', 'region'].includes(data.capture.mode)) data.capture.mode = 'fullscreen';
    if (!['floating', 'tray'].includes(data.capture.recordingControls)) data.capture.recordingControls = 'floating';
    if (!data.images || typeof data.images !== 'object') data.images = deepClone(DEFAULT_SETTINGS.images);
    if (!['webp', 'png'].includes(data.images.format)) data.images.format = DEFAULT_SETTINGS.images.format;
    const quality = Number(data.images.webpQuality);
    data.images.webpQuality = Number.isFinite(quality) ? Math.min(1, Math.max(0.95, quality)) : DEFAULT_SETTINGS.images.webpQuality;
    data.images.lossless = data.images.lossless !== false;
    data.wikijs = normalizeWikiJsDefaults(data.wikijs);
    const position = data.capture.recordingBarPosition;
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) data.capture.recordingBarPosition = null;
    return data;
  }

  save() {
    writeJsonSync(this.file, this.own);
    this.applyLocks();
    return this.data;
  }

  applyLocks() {
    this.data = this.own;
    if (!this.locks) return;
    this.data = deepClone(this.own);
    for (const [key, value] of Object.entries(this.locks.values)) {
      if (key !== API_KEY && key !== PLACEHOLDERS) writeField(this.data, key, value);
    }
  }

  /** Whether a lock covers this setting, part of it, or the group it's in. */
  isLocked(keyPath) {
    const covers = (a, b) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
    return Object.keys(this.locks?.values || {}).some((key) => covers(key, keyPath) || pathsOf(key).some((p) => covers(p, keyPath)));
  }

  /** Replaces every lock; null removes them. */
  setLocks(locks) {
    if (locks) writeJsonSync(this.locksFile, locks);
    else fs.rmSync(this.locksFile, { force: true });
    this.locks = locks;
    this.applyLocks();
  }

  /** What this StepForge puts in the files it exports: its lock id, and the last choice for each setting. */
  exportState() {
    const saved = readJsonIfExists(this.exportFile, {}) || {};
    return { lockId: String(saved.lockId || ''), choices: saved.choices || {} };
  }

  saveExportChoices(choices) {
    const state = { lockId: this.exportState().lockId || newLockId(), choices };
    writeJsonSync(this.exportFile, state);
    return state;
  }

  /** Whether the locks came from a file made on this computer, which may also remove them. */
  madeLocks() {
    return Boolean(this.locks?.lockId) && this.locks.lockId === this.exportState().lockId;
  }

  /** Applies planImport's result, except the API key (app/openai-compatible.js keeps that). */
  importPlan({ apply, locks }) {
    this.setLocks(locks);
    this.change((own) => {
      for (const [key, value] of apply) if (key !== API_KEY && key !== PLACEHOLDERS) writeField(own, key, value);
    });
    const placeholders = apply.find(([key]) => key === PLACEHOLDERS)?.[1];
    // The user's other placeholders stay.
    if (placeholders) this.setOwnPlaceholders({ ...this.getOwnPlaceholders(), ...placeholders });
  }

  /** This computer's default for a setting (DEFAULT_SETTINGS plus its overrides). */
  defaultValue(keyPath) {
    return valueAt(this.defaults, keyPath);
  }

  get(keyPath) {
    return keyPath.split('.').reduce((o, k) => (o == null ? undefined : o[k]), this.data);
  }

  /** The user's own value, even while a lock overrides it. Sync shares this one. */
  getOwn(keyPath) {
    return valueAt(this.own, keyPath);
  }

  getSharedChangeTimes() { return readJsonIfExists(this.sharedTimesFile, {}); }

  setSharedChangeTimes(times) {
    if (!isDeepStrictEqual(this.getSharedChangeTimes(), times)) writeJsonSync(this.sharedTimesFile, times);
  }

  set(keyPath, value) {
    return this.change((own) => {
      const keys = keyPath.split('.');
      let obj = own;
      for (const k of keys.slice(0, -1)) {
        if (typeof obj[k] !== 'object' || obj[k] === null) obj[k] = {};
        obj = obj[k];
      }
      obj[keys[keys.length - 1]] = value;
    });
  }

  /** Changes the user's own settings, saves them and records when shared ones changed. */
  change(edit) {
    const before = sharedValues(this.own);
    edit(this.own);
    const saved = this.save();
    const after = sharedValues(this.own);
    const times = this.getSharedChangeTimes();
    for (const key of Object.keys(before)) {
      if (!isDeepStrictEqual(before[key], after[key])) times[`setting:${key}`] = new Date().toISOString();
    }
    this.setSharedChangeTimes(times);
    return saved;
  }

  getGlobalPlaceholders() {
    return deepClone(this.locks?.values[PLACEHOLDERS] || null) || this.getOwnPlaceholders();
  }

  setGlobalPlaceholders(values) {
    if (this.isLocked(PLACEHOLDERS)) throw new Error(t('Your organization manages this setting.'));
    return this.setOwnPlaceholders(values);
  }

  getOwnPlaceholders() {
    return readJsonIfExists(this.globalPlaceholdersFile, {});
  }

  setOwnPlaceholders(values) {
    const before = this.getOwnPlaceholders() || {};
    const times = this.getSharedChangeTimes();
    for (const name of new Set([...Object.keys(before), ...Object.keys(values)])) {
      if (!isDeepStrictEqual(before[name], values[name])) times[`placeholder:${name}`] = new Date().toISOString();
    }
    writeJsonSync(this.globalPlaceholdersFile, values);
    this.setSharedChangeTimes(times);
    return values;
  }
}

function mergeDeep(base, extra) {
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      mergeDeep(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}

module.exports = { Settings, DEFAULT_SETTINGS, SHARED_SETTING_PATHS, normalizeAiTemperature, normalizeWikiJsDefaults, normalizeWikiJsTags };
