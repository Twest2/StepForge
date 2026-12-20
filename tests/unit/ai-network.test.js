'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeTmpDir, rmrf } = require('./helpers');
const { validateOllamaHost } = require('../../core/text-intel');
const { Settings } = require('../../core/settings');
const { TextIntelService } = require('../../app/text-intel');
const CaptureService = require('../../app/capture');

function makeSettings(ai = {}) {
  const data = {
    ai: {
      enabled: true,
      attachScreenshots: true,
      timeoutMs: 60000,
      maxImageBytes: 12 * 1024 * 1024,
      ollama: { host: 'http://127.0.0.1:11434', model: 'llama3.2:1b' },
      ...ai,
      ollama: { host: 'http://127.0.0.1:11434', model: 'llama3.2:1b', ...(ai.ollama || {}) },
    },
  };
  return {
    get(key) {
      return key.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), data);
    },
  };
}

// ---- loopback policy (pure core) -------------------------------------------

test('validateOllamaHost accepts Ollama on this computer or another, and rejects what isn’t a URL', () => {
  assert.equal(validateOllamaHost('http://127.0.0.1:11434').ok, true);
  assert.equal(validateOllamaHost('http://10.0.0.5:11434').ok, true);
  assert.equal(validateOllamaHost('https://ollama.internal.example.com').ok, true);
  assert.equal(validateOllamaHost('').ok, false);
  assert.equal(validateOllamaHost('ftp://127.0.0.1').ok, false);
});

test('an old settings file loses its allowRemoteHost switch, keeping the other AI settings', (t) => {
  const dir = makeTmpDir('ai-settings');
  t.after(() => rmrf(dir));
  require('node:fs').writeFileSync(require('node:path').join(dir, 'app-settings.json'),
    JSON.stringify({ schemaVersion: 1, ai: { enabled: true, allowRemoteHost: false, ollama: { host: 'http://10.0.0.5:11434' } } }));
  const ai = new Settings(dir).get('ai');
  assert.equal('allowRemoteHost' in ai, false);
  assert.equal(ai.enabled, true);
  assert.equal(ai.ollama.host, 'http://10.0.0.5:11434');
});

// ---- host policy enforced by the service -----------------------------------

test('the AI temperature is 0 to 2, null for the model default, and the default when unreadable', (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { normalizeAiTemperature } = require('../../core/settings');
  assert.equal(normalizeAiTemperature(undefined), 0.2);
  assert.equal(normalizeAiTemperature(null), null);
  assert.equal(normalizeAiTemperature(0), 0);
  assert.equal(normalizeAiTemperature(1.234), 1.23);
  assert.equal(normalizeAiTemperature(5), 2);
  assert.equal(normalizeAiTemperature(-1), 0);
  for (const bad of ['0.5', NaN, Infinity, {}, true]) assert.equal(normalizeAiTemperature(bad), 0.2, String(bad));

  const read = (temperature) => {
    const dir = makeTmpDir('ai-temperature');
    t.after(() => rmrf(dir));
    const ai = temperature === undefined ? { enabled: true } : { enabled: true, temperature };
    fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ schemaVersion: 1, ai }));
    return new Settings(dir).get('ai.temperature');
  };
  assert.equal(read(undefined), 0.2, 'settings saved before temperature existed keep 0.2');
  assert.equal(read(null), null, 'Model default is kept');
  assert.equal(read(0.9), 0.9);
  assert.equal(read(7), 2);
  assert.equal(read('hot'), 0.2);
});

test('AI connection test talks to Ollama on another computer', async (t) => {
  const root = makeTmpDir('ai-remote-allow');
  t.after(() => rmrf(root));
  const service = new TextIntelService({
    store: { settingsDir: root },
    settings: makeSettings({
      ollama: { host: 'http://10.0.0.5:11434', model: 'llama3.2:1b' },
    }),
    dataDir: root,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/tags') return { ok: true, json: async () => ({ models: [{ name: 'llama3.2:1b' }] }) };
      if (pathname === '/api/show') return { ok: true, json: async () => ({ capabilities: ['vision'] }) };
      throw new Error(`unexpected ${pathname}`);
    },
  });
  const result = await service.testAiConnection();
  assert.equal(result.ok, true);
  assert.equal(result.host, 'http://10.0.0.5:11434');
});

// ---- request timeout / cancellation ----------------------------------------

test('a hung endpoint times out instead of hanging forever', async (t) => {
  const root = makeTmpDir('ai-timeout');
  t.after(() => rmrf(root));
  const service = new TextIntelService({
    store: { settingsDir: root },
    settings: makeSettings({ timeoutMs: 40 }),
    dataDir: root,
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      // Never resolves on its own; only the abort signal ends it.
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }),
  });
  const result = await service.testAiConnection();
  assert.equal(result.ok, false);
  assert.match(result.reason, /timed out|timeout/i);
});

test('cancelInflight aborts an outstanding request', async (t) => {
  const root = makeTmpDir('ai-cancel');
  t.after(() => rmrf(root));
  const service = new TextIntelService({
    store: { settingsDir: root },
    settings: makeSettings({ timeoutMs: 60000 }),
    dataDir: root,
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }),
  });
  const pending = service.testAiConnection();
  // Give the request a tick to register in the inflight set.
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(service.inflight.size, 1);
  service.cancelInflight();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.reason, /cancel/i);
});

// ---- typed-text capture is off by default ----------------------------------

function makeCaptureService(settingsOverrides = {}) {
  const settingsData = { 'capture.mode': 'fullscreen', ...settingsOverrides };
  return new CaptureService({
    store: {},
    settings: { get: (k) => (k in settingsData ? settingsData[k] : null) },
    getWindow: () => null,
    notify: () => {},
    screenApi: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getAllDisplays: () => [] },
  });
}

test('raw typed text is ignored unless explicitly enabled', () => {
  const off = makeCaptureService();
  off.onKeyboardEvent('CHAR', 'h'.charCodeAt(0), Date.now());
  off.onKeyboardEvent('CHAR', 'i'.charCodeAt(0), Date.now());
  assert.equal(off.snapshotKeyContext().recentTyped, '', 'typed text must not be buffered by default');

  const on = makeCaptureService({ 'capture.captureTypedText': true });
  on.onKeyboardEvent('CHAR', 'h'.charCodeAt(0), Date.now());
  on.onKeyboardEvent('CHAR', 'i'.charCodeAt(0), Date.now());
  assert.equal(on.snapshotKeyContext().recentTyped, 'hi');
});

test('shortcut detection still works with typed text disabled', () => {
  const off = makeCaptureService();
  off.onKeyboardEvent('KEY', 'Ctrl+T', Date.now());
  assert.equal(off.snapshotKeyContext().recentShortcut, 'Ctrl+T');
});

// ---- stale AI responses cannot overwrite user edits --------------------------

test('an AI patch built from stale data does not clobber a mid-generation user edit', async (t) => {
  const { GuideStore } = require('../../core/store');
  const root = makeTmpDir('ai-stale-write');
  t.after(() => rmrf(root));
  const store = new GuideStore(root);
  const guide = store.createGuide({ title: 'G' });
  const step = store.addStep(guide.guideId, { title: 'original title' });

  const service = new TextIntelService({
    store,
    settings: makeSettings(),
    dataDir: root,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/show') {
        return { ok: true, json: async () => ({ capabilities: ['completion'] }) };
      }
      if (pathname === '/api/chat') {
        // While the model "thinks", the user edits and saves the step.
        const current = store.getStep(guide.guideId, step.stepId);
        store.saveStep(guide.guideId, { ...current, title: 'user edit during generation' });
        return {
          ok: true,
          json: async () => ({ message: { content: JSON.stringify({ title: 'AI title from stale context' }) } }),
        };
      }
      throw new Error(`unexpected fetch: ${pathname}`);
    },
  });

  const result = await service.generateStepPatch({ guideId: guide.guideId, stepId: step.stepId, target: 'title' });
  assert.equal(result.ok, false);
  assert.match(result.reason, /changed while AI was generating/i);
  assert.equal(store.getStep(guide.guideId, step.stepId).title, 'user edit during generation');
});

test('an AI patch applies cleanly when nothing changed during generation', async (t) => {
  const { GuideStore } = require('../../core/store');
  const root = makeTmpDir('ai-clean-write');
  t.after(() => rmrf(root));
  const store = new GuideStore(root);
  const guide = store.createGuide({ title: 'G' });
  const step = store.addStep(guide.guideId, { title: '' });

  const service = new TextIntelService({
    store,
    settings: makeSettings(),
    dataDir: root,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/show') {
        return { ok: true, json: async () => ({ capabilities: ['completion'] }) };
      }
      if (pathname === '/api/chat') {
        return {
          ok: true,
          json: async () => ({ message: { content: JSON.stringify({ title: 'Generated title' }) } }),
        };
      }
      throw new Error(`unexpected fetch: ${pathname}`);
    },
  });

  const result = await service.generateStepPatch({ guideId: guide.guideId, stepId: step.stepId, target: 'title' });
  assert.equal(result.ok, true);
  assert.equal(store.getStep(guide.guideId, step.stepId).title, 'Generated title');
});

// ---- source-level guards ----------------------------------------------------

const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..');

test('Windows only gets a keyboard hook when typed text is opted in', () => {
  const src = fs.readFileSync(path.join(ROOT, 'packaging/windows/stepforge-hook.cs'), 'utf8');
  assert.equal(src.match(/SetWindowsHookEx\(WH_KEYBOARD_LL/g).length, 1);
  assert.match(src, /if \(CaptureTypedText\) keyHook = SetWindowsHookEx\(WH_KEYBOARD_LL/);
  const capture = fs.readFileSync(path.join(ROOT, 'app/capture.js'), 'utf8');
  assert.match(capture, /'watch', String\(process\.pid\), \.\.\.\(this\.settings\.get\('capture\.captureTypedText'\) === true \? \['--typed-text'\] : \[\]\)/);
});
