'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { rendererI18n } = require('./helpers');

/**
 * Settings → About: "Check for updates" and, for installs that a package
 * manager updates, the command to run (makeUpdateCheck in app/renderer/dialogs.js),
 * driven through a DOM stand-in with scripted main-process answers.
 */

function setup({ check, openStore = async () => ({ ok: true }) }) {
  function el(spec, props = {}, ...children) {
    const [tag, ...classes] = spec.split('.');
    const classSet = new Set(classes);
    const node = {
      tag, disabled: false, children: [], listeners: {},
      get className() { return [...classSet].join(' '); },
      set className(value) { classSet.clear(); for (const c of String(value).split(/\s+/)) if (c) classSet.add(c); },
      classList: {
        add: (c) => classSet.add(c), remove: (c) => classSet.delete(c), contains: (c) => classSet.has(c),
        toggle: (c, on = !classSet.has(c)) => { if (on) classSet.add(c); else classSet.delete(c); return on; },
      },
      get textContent() { return this._text ?? this.children.map((c) => (typeof c === 'object' ? c.textContent : String(c))).join(''); },
      set textContent(value) { this.children = []; this._text = String(value); },
      // Like the DOM's append(): anything that isn't a node becomes text, so a stray null shows as "null".
      append(...items) {
        this._text = undefined;
        for (const child of items) this.children.push(child && typeof child === 'object' ? child : String(child));
      },
      addEventListener(type, fn) { this.listeners[type] = fn; },
    };
    for (const [key, value] of Object.entries(props || {})) {
      if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else node[key] = value;
    }
    node.append(...children.flat().filter((child) => child != null && child !== false));
    return node;
  }
  const calls = [];
  const context = { ...rendererI18n(),
    window: {}, setTimeout: () => {}, el,
    navigator: { clipboard: { writeText: async (text) => { calls.push(['copied', text]); } } },
    clearNode: (node) => { node.children = []; node._text = undefined; },
    setButtonLoading: (button, loading, label) => { button.disabled = loading; button.loadingLabel = loading ? label : undefined; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/dialogs.js'), 'utf8'), context);
  const api = {
    app: {
      checkForUpdates: async () => { calls.push('check'); return check; },
      openStore: async (args) => { calls.push(['openStore', args]); return openStore(); },
    },
  };
  const openLink = (url) => () => calls.push(['open', url]);
  const { checkUpdatesBtn, updateStatus } = context.window.StepForgeDialogs.makeUpdateCheck(api, { openLink });
  const all = (node, out = []) => {
    if (node && typeof node === 'object') { out.push(node); for (const child of node.children) all(child, out); }
    return out;
  };
  const buttons = () => all(updateStatus).filter((n) => n.tag === 'button');
  const button = (text) => buttons().find((n) => n.textContent === text);
  const press = (node) => node.listeners.click({ preventDefault() {} });
  return { checkUpdatesBtn, updateStatus, calls, buttons, button, press };
}

const available = (extra = {}) => ({
  status: 'update-available', currentVersion: '1.4', latestVersion: '1.4.1',
  releaseUrl: 'https://github.com/Twest2/StepForge/releases/tag/v1.4.1', hint: 'Some hint.', ...extra,
});

test('without a package manager, only the download button is offered, as the main action', async () => {
  const u = setup({ check: available() });
  await u.press(u.checkUpdatesBtn);
  assert.deepEqual(u.buttons().map((b) => b.textContent), ['View release and download']);
  assert.equal(u.button('View release and download').classList.contains('primary'), true);
  assert.match(u.updateStatus.textContent, /You have 1\.4\. Some hint\./);
  assert.doesNotMatch(u.updateStatus.textContent, /null/, 'no stray "null" after the download button');
});

test('a package manager install gets the command to copy, with download as the secondary action', async () => {
  const u = setup({ check: available({ command: 'choco upgrade stepforge -y' }) });
  await u.press(u.checkUpdatesBtn);
  assert.deepEqual(u.buttons().map((b) => b.textContent), ['Copy', 'View release and download']);
  assert.equal(u.button('View release and download').classList.contains('primary'), false);
  assert.match(u.updateStatus.textContent, /choco upgrade stepforge -y/);
  const copy = u.button('Copy');
  await u.press(copy);
  assert.deepEqual(u.calls.at(-1), ['copied', 'choco upgrade stepforge -y']);
  assert.equal(copy.textContent, 'Copied');
});

test('a Microsoft Store install is offered only its Store page, which the main process opens', async () => {
  const u = setup({ check: available({ store: true, hint: 'The Store updates it.' }) });
  await u.press(u.checkUpdatesBtn);
  assert.deepEqual(u.buttons().map((b) => b.textContent), ['Open Microsoft Store'], 'no installer download');
  assert.equal(u.button('Open Microsoft Store').classList.contains('primary'), true);
  assert.match(u.updateStatus.textContent, /Version 1\.4\.1 is available/);
  assert.match(u.updateStatus.textContent, /You have 1\.4\. The Store updates it\./);
  await u.press(u.button('Open Microsoft Store'));
  assert.deepEqual(u.calls.at(-1), ['openStore', undefined], 'no URL comes from the renderer');
  assert.equal(u.updateStatus.children.at(-1).textContent, '');
});

test('when the Store cannot be opened, the user is told where to find the update', async () => {
  for (const openStore of [async () => ({ ok: false }), async () => { throw new Error('boom'); }]) {
    const u = setup({ check: available({ store: true }), openStore });
    await u.press(u.checkUpdatesBtn);
    await u.press(u.button('Open Microsoft Store'));
    const note = u.updateStatus.children.at(-1);
    assert.match(note.textContent, /Library → Get updates/);
    assert.equal(note.classList.contains('error'), true);
  }
});
