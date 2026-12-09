'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { rendererI18n } = require('./helpers');

function ui() {
  function el(spec, props = {}, ...children) {
    const [tag, ...classes] = spec.split('.');
    const node = {
      tag, hidden: false, disabled: false, children: [], classes: new Set(classes), dataset: {}, style: {},
      classList: { add() {}, remove() {}, contains: (c) => node.classes.has(c), toggle() {} },
      get firstChild() { return this.children[0]; },
      removeChild(child) { this.children = this.children.filter(n => n !== child); },
      get textContent() { return this._text ?? this.children.map((c) => (typeof c === 'object' ? c.textContent : String(c))).join(''); },
      set textContent(value) { this.children = []; this._text = String(value); },
      append(...items) {
        this._text = undefined;
        for (const child of items.flat()) {
          if (child == null || child === false) continue;
          this.children.push(child);
          if (typeof child === 'object') child.parent = this;
        }
      },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((n) => n !== this); },
      addEventListener(type, fn) { (this.listeners ||= {})[type] = fn; },
      setAttribute(name, value) { this[name] = value; },
      focus() {},
    };
    for (const [key, value] of Object.entries(props || {})) {
      if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else node[key] = value;
    }
    node.append(...children);
    if (tag === 'select') node.value = node.children.find((c) => c.selected)?.value ?? node.children[0]?.value;
    if (tag === 'textarea') node.value = node.textContent;
    return node;
  }
  const root = el('div');
  const context = { ...rendererI18n(),
    document: { activeElement: null, getElementById: () => root, addEventListener() {}, removeEventListener() {} },
    window: { StepForgeReview: require('../../core/review'), addEventListener() {}, removeEventListener() {} },
    setTimeout, clearTimeout, console,
  };
  vm.createContext(context);
  const load = (file) => vm.runInContext(fs.readFileSync(path.join(__dirname, '../../app/renderer', file), 'utf8'), context);
  load('util.js');
  context.el = el;
  load('quality.js');
  load('dialogs.js');
  const visible = (node) => { for (let n = node; n; n = n.parent) if (n.hidden) return false; return true; };
  const all = (node, out = []) => {
    if (node && typeof node === 'object') { out.push(node); for (const child of node.children) all(child, out); }
    return out;
  };
  return { context, root, visible, all };
}

test('Plasma recording reminder explains its tray controls and Continue completes the dialog', async () => {
  const u = ui();
  u.context.document.body = { classList: { contains: name => ['desktop-plasma', 'platform-linux'].includes(name) } };
  const done = u.context.window.StepForgeDialogs.showRecordingReminder();
  assert.match(u.root.textContent, /StepForge tray icon beside the clock/);
  assert.doesNotMatch(u.root.textContent, /GNOME|floating bar/);
  assert.doesNotMatch(u.root.textContent, /Recording tip/i);
  await u.all(u.root).find(n => n.tag === 'button' && n.textContent === 'Continue').listeners.click();
  assert.ok(!(await done).dontShowAgain);
  assert.equal(u.root.children.length, 0);
});

test('the recording reminder can be cancelled or turned off', async () => {
  const u = ui();
  u.context.document.body = { classList: { contains: () => false } };
  let done = u.context.window.StepForgeDialogs.showRecordingReminder();
  await u.all(u.root).find(n => n.tag === 'button' && n.textContent === 'Cancel').listeners.click();
  assert.equal(await done, false);
  done = u.context.window.StepForgeDialogs.showRecordingReminder();
  u.all(u.root).find(n => n.tag === 'input' && n.type === 'checkbox').checked = true;
  assert.match(u.root.textContent, /Don’t show this again/);
  await u.all(u.root).find(n => n.tag === 'button' && n.textContent === 'Continue').listeners.click();
  assert.equal((await done).dontShowAgain, true);
});

test('offline Guide information hides cloud controls and preserves existing metadata and sharing', async () => {
  const u = ui(); let saved;
  const done = u.context.window.StepForgeDialogs.showGuideInfoDialog({
    values: { description: 'Keep **Markdown**', sharingEnabled: false }, onSave: async value => { saved = value; },
  });
  const cloud = u.all(u.root).find(n => n.classes?.has('guide-info-cloud'));
  assert.equal(cloud.hidden, true);
  const footer = u.all(u.root).find(n => n.tag === 'footer');
  assert.deepEqual(u.all(footer).filter(n => n.tag === 'button').map(n => n.textContent), ['Cancel', 'Save']);
  await u.all(footer).find(n => n.textContent === 'Save').listeners.click();
  assert.equal(await done, true);
  assert.equal(saved.sharingEnabled, false);
  assert.equal(saved.description, 'Keep **Markdown**');
});

test('description guidance follows its label and describes the textarea; Preview shows the Markdown rendered', () => {
  const u = ui();
  u.context.window.StepForgeMarkdown = require('../../core/markdown-description');
  u.context.window.StepForgeSanitize = require('../../core/sanitize');
  u.context.window.StepForgeDialogs.showGuideInfoDialog({ values: { description: 'Keep **Markdown**\n\n<script>x()</script>' } });
  const row = u.all(u.root).find(n => n.classes?.has('guide-description'));
  const [label, help, box] = row.children;
  const [input, preview, previewBtn] = box.children;
  assert.equal(label.htmlFor, input.id);
  assert.equal(input['aria-describedby'], help.id);
  assert.match(help.textContent, /first page of the PDF/);
  assert.match(help.textContent, /Markdown formatting works here\./);
  assert.equal(input.tag, 'textarea');

  assert.equal(preview.hidden, true);
  previewBtn.listeners.click();
  assert.equal(input.hidden, true);
  assert.equal(preview.hidden, false);
  assert.match(preview.innerHTML, /<strong>Markdown<\/strong>/);
  assert.doesNotMatch(preview.innerHTML, /script/);
  previewBtn.listeners.click();
  assert.equal(input.hidden, false);
  assert.equal(preview.hidden, true);
});

test('connected cloud actions are outside the footer and successful removal cannot be undone by Save', async () => {
  for (const removed of [false, true, { sharingEnabled: false }]) {
    const u = ui(); let saved; let history = 0;
    u.context.window.StepForgeDialogs.showGuideInfoDialog({ cloudConnected: true,
      values: { sharingEnabled: true }, onSave: async value => { saved = value; },
      onCloudSnapshots: async () => { history++; }, onDeleteCloudSnapshots: async () => removed,
    });
    const cloud = u.all(u.root).find(n => n.classes?.has('guide-info-cloud'));
    assert.equal(cloud.hidden, false);
    await u.all(cloud).find(n => n.tag === 'button' && n.textContent === 'Cloud snapshots').listeners.click();
    assert.equal(history, 1);
    await u.all(cloud).find(n => n.tag === 'button' && n.textContent === 'Remove cloud copies').listeners.click();
    const footer = u.all(u.root).find(n => n.tag === 'footer');
    assert.deepEqual(u.all(footer).filter(n => n.tag === 'button').map(n => n.textContent), ['Cancel', 'Save']);
    await u.all(footer).find(n => n.tag === 'button' && n.textContent === 'Save').listeners.click();
    assert.equal(saved.sharingEnabled, removed === false);
  }
});

test('partial cloud removal reports the persisted opt-out state back to the dialog', async () => {
  let shown;
  const context = { ...rendererI18n(), confirmDialog: async () => true, window: {
    stepforge: {
      guide: { descriptionToMarkdown: async () => '', get: async () => ({ guide: { cloud: { sharingEnabled: false } } }) },
      cloud: { status: async () => ({ connected: true, provider: 'google' }), deleteGuideSnapshots: async () => { throw Error('Transfer interrupted'); } },
    },
    StepForgeDialogs: { showGuideInfoDialog: async options => { shown = options; } },
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/editor.js'), 'utf8'), context);
  const editor = Object.create(context.window.GuideEditor.prototype);
  editor.guideId = 'g'; editor.guide = { metadata: {}, cloud: { sharingEnabled: true } }; editor.onToast = () => {};
  await editor.openGuideInfo();
  const result = await shown.onDeleteCloudSnapshots();
  assert.equal(result.sharingEnabled, false);
  assert.equal(editor.guide.cloud.sharingEnabled, false);
});

test('Guide information only offers cloud actions for a connected compatible active provider', async () => {
  for (const [status, expected] of [
    ...['google', 'onedrive', 'dropbox', 'webdav'].map(provider => [{ provider, connected: true }, true]),
    [{ provider: 'google', connected: false }, false], [{ provider: 'github', connected: true }, false],
    [{ provider: 'google', connected: true, providers: { google: { available: false } } }, false], [null, false],
  ]) {
    let shown;
    const context = { ...rendererI18n(), window: {
      stepforge: { guide: { descriptionToMarkdown: async () => 'Description' }, cloud: { status: async () => { if (!status) throw Error('Unavailable'); return status; } } },
      StepForgeDialogs: { showGuideInfoDialog: async options => { shown = options; } },
    } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/editor.js'), 'utf8'), context);
    const editor = Object.create(context.window.GuideEditor.prototype);
    editor.guide = { guideId: 'g', metadata: {}, descriptionHtml: '' };
    await editor.openGuideInfo();
    assert.equal(shown.cloudConnected, expected, JSON.stringify(status));
  }
});

test('Guide version sits under Review, above Software version, and saves trimmed', async () => {
  const u = ui(); let saved;
  u.context.window.StepForgeDialogs.showGuideInfoDialog({ values: { guideVersion: '1.0' }, onSave: async value => { saved = value; } });
  const body = u.all(u.root).find(n => n.classes?.has('guide-info-body'));
  const labels = body.children.map(n => (n.tag === 'h3' ? `# ${n.textContent}` : n.children?.[0]?.textContent));
  assert.equal(labels.indexOf('Guide version'), labels.indexOf('# Review') + 1);
  assert.equal(labels.indexOf('Software version'), labels.indexOf('Guide version') + 1);
  const input = body.children[labels.indexOf('Guide version')].children[1];
  assert.equal(input.value, '1.0');
  input.value = ' 1.1 ';
  await u.all(u.all(u.root).find(n => n.tag === 'footer')).find(n => n.textContent === 'Save').listeners.click();
  assert.equal(saved.guideVersion, '1.1');
});

test('Last verified repeats the chosen date in the app’s date format', async () => {
  const u = ui();
  u.context.window.StepForgeDialogs.showGuideInfoDialog({ values: { lastVerified: '2026-03-04' } });
  const input = u.all(u.root).find(n => n.tag === 'input' && n.type === 'date');
  const shown = input.parent.children.at(-1);
  assert.equal(shown.textContent, '04-Mar-2026');
  input.value = '';
  input.listeners.input();
  assert.equal(shown.textContent, '');
  await u.all(input.parent).find(n => n.tag === 'button' && n.textContent === 'Today').listeners.click();
  assert.match(shown.textContent, /^\d\d-[A-Z][a-z]{2}-\d{4}$/);
});

test('Estimated time shows the saved minutes, saves a new number, and saves empty as none', async () => {
  const open = (values) => {
    const u = ui(); const result = {};
    u.context.window.StepForgeDialogs.showGuideInfoDialog({ values, onSave: async value => { result.saved = value; } });
    result.minutes = u.all(u.root).find(n => n.tag === 'input' && n.type === 'number');
    result.save = () => u.all(u.all(u.root).find(n => n.tag === 'footer')).find(n => n.textContent === 'Save').listeners.click();
    return result;
  };
  const edited = open({ estimatedMinutes: 15 });
  assert.equal(edited.minutes.value, '15');
  edited.minutes.value = '20';
  await edited.save();
  assert.equal(edited.saved.estimatedMinutes, 20);
  assert.equal(edited.saved.estimateSetByUser, true, 'recording stops filling it in');

  const untouched = open({ estimatedMinutes: 15 });
  await untouched.save();
  assert.equal(untouched.saved.estimateSetByUser, false, 'recording keeps filling it in');

  const cleared = open({ estimatedMinutes: 15 });
  cleared.minutes.value = '';
  await cleared.save();
  assert.equal(cleared.saved.estimatedMinutes, null);
  assert.equal(cleared.saved.estimateSetByUser, true);
});
