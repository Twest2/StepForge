'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { rendererI18n } = require('./helpers');

// A small DOM stand-in with working classes, so visibility can be asserted.
function ui({ realLoading = false } = {}) {
  function el(spec, props = {}, ...children) {
    const [tag, ...classes] = spec.split('.');
    const classSet = new Set(classes.filter((c) => !c.includes('#')));
    const node = {
      tag, hidden: false, disabled: false, children: [], isConnected: true, dataset: {}, style: {},
      get className() { return [...classSet].join(' '); },
      set className(value) { classSet.clear(); for (const c of String(value).split(/\s+/)) if (c) classSet.add(c); },
      classList: {
        add: (c) => classSet.add(c), remove: (c) => classSet.delete(c), contains: (c) => classSet.has(c),
        toggle: (c, on = !classSet.has(c)) => { if (on) classSet.add(c); else classSet.delete(c); return on; },
      },
      get textContent() { return this._text ?? this.children.map((c) => (typeof c === 'object' ? c.textContent : String(c))).join(''); },
      set textContent(value) { this.children = []; this._text = String(value); },
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; },
      append(...items) {
        this._text = undefined;
        for (const child of items.flat()) {
          if (child == null || child === false) continue;
          this.children.push(child);
          if (typeof child === 'object') child.parent = this;
        }
      },
      // Like the real DOM, replaceChildren() turns null into the text "null".
      replaceChildren(...items) { this.children = []; this._text = undefined; this.append(...items.map((item) => (item === null ? 'null' : item))); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((n) => n !== this); this.isConnected = false; },
      get firstChild() { return this.children[0] ?? null; },
      removeChild(child) { this.children = this.children.filter((n) => n !== child); return child; },
      addEventListener(type, fn) { (this.listeners ||= {})[type] = fn; },
      focus() {},
      getBoundingClientRect: () => ({ left: 0, bottom: 0 }),
    };
    for (const [key, value] of Object.entries(props || {})) {
      if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key === 'className') node.className = value;
      else node[key] = value;
    }
    node.append(...children);
    if (tag === 'select') node.value = node.children.find((c) => c.selected)?.value ?? node.children[0]?.value;
    return node;
  }
  const root = el('div');
  const windowListeners = {};
  const toasts = [];
  const context = { ...rendererI18n(),
    document: { activeElement: null, getElementById: () => root, addEventListener() {}, removeEventListener() {} },
    window: {
      addEventListener: (type, fn) => { (windowListeners[type] ||= new Set()).add(fn); },
      removeEventListener: (type, fn) => { windowListeners[type]?.delete(fn); },
    },
    setTimeout, clearTimeout, console,
    // Screenshots in the private-details review load as they scroll into view; here they're only recorded.
    IntersectionObserver: class { observe(node) { (context.observed ||= []).push(node); } unobserve() {} disconnect() {} },
  };
  vm.createContext(context);
  const load = (file) => vm.runInContext(fs.readFileSync(path.join(__dirname, '../../app/renderer', file), 'utf8'), context);
  load('util.js');
  context.el = el;
  // realLoading keeps util.js's own, which swaps the label and puts it back.
  if (!realLoading) context.setButtonLoading = (button, loading, label) => { button.loadingLabel = loading ? label : undefined; };
  context.toast = (message, options) => { toasts.push([message, options?.error === true]); };
  load('cloud.js');
  load('privacy.js');
  load('compare.js');
  load('quality.js');
  load('confluence.js');
  load('wikijs.js');
  load('publishing.js');
  load('github.js');
  load('dialogs.js');

  const visible = (node) => {
    for (let n = node; n; n = n.parent) if (n.hidden || n.classList?.contains('hidden')) return false;
    return true;
  };
  const all = (node, out = []) => {
    if (node && typeof node === 'object') { out.push(node); for (const child of node.children) all(child, out); }
    return out;
  };
  const find = (within, text, tag = 'button') => all(within).find((n) => n.tag === tag && visible(n) && n.textContent.includes(text));
  const click = (node) => node.listeners.click({ preventDefault() {}, currentTarget: node });
  const focusWindow = () => { for (const fn of windowListeners.focus || []) fn(); };
  return { context, root, el, visible, all, find, click, toasts, focusWindow, windowListeners };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeApi(github = {}) {
  const calls = [];
  const progressListeners = new Set();
  const api = {
    calls,
    progress: (update) => { for (const fn of progressListeners) fn(update); },
    shell: { openExternal: async ({ url }) => { calls.push(['open', url]); return { ok: true }; } },
    settings: {
      saved: { wikijs: { published: false, tags: [], locale: 'en' } },
      async all() { return JSON.parse(JSON.stringify(this.saved)); },
      async set({ keyPath, value }) { calls.push(['settings:set', keyPath, value]); this.saved[keyPath] = value; return JSON.parse(JSON.stringify(this.saved)); },
    },
    confluence: {
      status: async () => ({ connected: false }),
      onStatus: () => () => {},
    },
    wikijs: {
      status: async () => ({ connected: false }),
      onStatus: () => () => {},
    },
    publish: {
      status: async ({ service }) => (service === 'notion' ? { connected: true, available: true, account: 'Team space', site: 'notion.so' } : { connected: false, available: true }),
      connect: async (args) => { calls.push(['publish:connect', args]); return { connected: true, available: true, account: 'docs.example.com' }; },
      disconnect: async (args) => { calls.push(['publish:disconnect', args]); return { connected: false, available: true }; },
      cancel: async () => ({ ok: true }),
    },
    redact: {
      check: async (args) => { calls.push(['redact:check', args]); return { checked: 1, added: 0, blurs: [], text: [], steps: 0 }; },
      onProgress: () => () => {},
    },
    cloud: {
      status: async () => ({ connected: true, enabled: true, email: 'casey@example.com', phase: 'synced' }),
      onStatus: () => () => {},
      guides: async () => [], storage: async () => ({ bytes: 0 }), deletedGuides: async () => [],
    },
    github: {
      status: async () => ({ available: true, connected: false, links: { install: 'https://github.com/apps/stepforge/installations/new', newRepository: 'https://github.com/new?name=stepforge-guides' }, expiryDays: [1, 7, 30], defaultExpiryDays: 7, ...github }),
      onStatus: () => () => {},
      onProgress: (fn) => { progressListeners.add(fn); return () => progressListeners.delete(fn); },
      repositories: async () => { calls.push(['repositories']); return []; },
      published: async () => [],
      publish: async (args) => { calls.push(['publish', args]); return { slug: 'a'.repeat(24), url: 'https://octo.github.io/guides/g/aaa/', expiresAt: '2026-10-06T12:00:00Z', pagesReady: true }; },
      unpublish: async (args) => { calls.push(['unpublish', args]); return []; },
      extend: async (args) => { calls.push(['extend', args]); return []; },
      waitUntilLive: async (args) => { calls.push(['waitUntilLive', args]); return { live: true }; },
      copy: async (args) => { calls.push(['copy', args]); return { ok: true }; },
      connect: async () => { calls.push(['connect']); return { connected: true, login: 'octo' }; },
      cancel: async () => { calls.push(['cancel']); return { ok: true }; },
    },
  };
  return api;
}

test('Accounts opens with Syncing and Publishing; each lists its services, and each service opens its panel', async () => {
  const u = ui();
  const accounts = u.context.makeAccountsSettings(fakeApi());
  await settle();
  const tiles = u.all(accounts.node).filter((n) => n.tag === 'button' && n.classList.contains('account-group'));
  assert.deepEqual(tiles.map((tile) => tile.children[1].children[0].textContent), ['Syncing', 'Publishing']);
  assert.deepEqual(tiles.map((tile) => tile.children[0].children[0].src), ['../assets/icons/syncing.svg', '../assets/icons/publishing.svg']);
  assert.ok(tiles.every((tile) => tile.children[1].children[1].textContent.length > 20), 'each tile has a line of text under its name');
  assert.ok(tiles.every((tile) => tile.children[1].children.length === 2), 'just a name and a line of text, no connection status');

  const rows = u.all(accounts.node).filter((n) => n.tag === 'button' && n.classList.contains('account-row'));
  const names = rows.map((row) => row.children[1].children[0]);
  assert.deepEqual(names.map((name) => name.children[0]), ['Google Drive', 'OneDrive', 'Dropbox', 'Nextcloud or WebDAV',
    'GitHub', 'Confluence', 'Wiki.js', 'Notion', 'SharePoint', 'BookStack', 'GitLab Pages', 'Zendesk']);
  // Confluence, Notion, SharePoint and Zendesk publishing are still new, and say so; Wiki.js and BookStack are not Beta.
  assert.deepEqual(names.map((name) => name.children.find((c) => c.classList?.contains('beta-badge'))?.textContent || ''),
    ['', '', '', '', '', 'Beta', '', 'Beta', 'Beta', '', '', 'Beta']);
  const logos = rows.map((row) => row.children[0].children[0].src);
  for (const logo of [...logos, '../assets/icons/syncing.svg', '../assets/icons/publishing.svg']) {
    assert.match(fs.readFileSync(path.join(__dirname, '../../app/renderer', logo), 'utf8'), /^<svg /, `${logo} ships with the app as a local SVG`);
  }
  assert.equal(rows[0].textContent.includes('casey@example.com'), true, 'Drive row shows who is signed in');
  assert.equal(rows[7].textContent.includes('Team space'), true, 'Notion row shows the workspace');
  for (const row of [...rows.slice(1, 7), ...rows.slice(8)]) assert.equal(row.textContent.includes('Not connected'), true);
  const panels = u.all(accounts.node).filter((n) => n.tag === 'fieldset');
  assert.equal(panels.length, 12);
  const [drivePanel, oneDrivePanel, , , githubPanel, confluencePanel, wikijsPanel, notionPanel, , bookstackPanel] = panels;
  assert.equal(rows.some((row) => u.visible(row)), false, 'only the two tiles to start with');

  u.click(tiles[0]);
  assert.deepEqual(rows.map((row) => u.visible(row)), [true, true, true, true, false, false, false, false, false, false, false, false]);
  u.click(rows[0]);
  assert.equal(u.visible(drivePanel), true);
  assert.equal(u.visible(oneDrivePanel), false);
  assert.equal(u.visible(rows[0]), false);
  u.click(u.find(accounts.node, '‹ Syncing'));
  assert.equal(u.visible(rows[1]), true, 'back to the list of sync services');
  assert.equal(u.visible(drivePanel), false);
  u.click(u.find(accounts.node, 'All accounts'));
  assert.equal(u.visible(tiles[1]), true);

  u.click(tiles[1]);
  assert.equal(u.visible(rows[0]), false);
  assert.equal(rows.slice(4).every((row) => u.visible(row)), true);
  u.click(rows[4]);
  assert.equal(u.visible(githubPanel), true);
  u.click(u.find(accounts.node, '‹ Publishing'));
  u.click(rows[5]);
  assert.equal(u.visible(confluencePanel), true);
  assert.match(confluencePanel.textContent, /Publish guides as Confluence pages/);
  u.click(u.find(accounts.node, '‹ Publishing'));
  u.click(rows[6]);
  assert.equal(u.visible(wikijsPanel), true);
  assert.equal(u.visible(confluencePanel), false);
  assert.match(wikijsPanel.textContent, /Publish guides as Wiki\.js pages/);
  u.click(u.find(accounts.node, '‹ Publishing'));
  u.click(rows[7]);
  assert.equal(u.visible(notionPanel), true);
  assert.match(notionPanel.textContent, /Team space/, 'a connected service shows its account');
  accounts.dispose();

  const direct = u.context.makeAccountsSettings(fakeApi(), { view: 'github' });
  const directPanels = u.all(direct.node).filter((n) => n.tag === 'fieldset');
  assert.equal(u.visible(directPanels[4]), true, 'Settings can open straight to a service');
  direct.dispose();
  const dropbox = u.context.makeAccountsSettings(fakeApi(), { view: 'dropbox' });
  assert.equal(u.visible(u.all(dropbox.node).filter((n) => n.tag === 'fieldset')[2]), true);
  dropbox.dispose();
  const publishing = u.context.makeAccountsSettings(fakeApi(), { view: 'publishing' });
  const publishingRows = u.all(publishing.node).filter((n) => n.tag === 'button' && n.classList.contains('account-row'));
  assert.deepEqual([u.visible(publishingRows[0]), u.visible(publishingRows[11])], [false, true], 'or straight to a list');
  publishing.dispose();
});

test('a publishing service connects with what is typed, asks for anything missing, and disconnects', async () => {
  const u = ui();
  const api = fakeApi();
  const accounts = u.context.makeAccountsSettings(api, { view: 'bookstack' });
  await settle();
  const panel = u.all(accounts.node).filter((n) => n.tag === 'fieldset')[9];
  assert.equal(u.visible(panel), true);
  const inputs = u.all(panel).filter((n) => n.tag === 'input');
  assert.deepEqual(inputs.map((i) => i.type), ['url', 'text', 'password']);
  inputs[0].value = ' docs.example.com ';
  u.click(u.find(panel, 'Connect'));
  await settle();
  assert.match(panel.textContent, /Enter the Token ID/);
  assert.equal(api.calls.some(([name]) => name === 'publish:connect'), false);
  inputs[1].value = 'id';
  inputs[2].value = 'secret';
  u.click(u.find(panel, 'Connect'));
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'publish:connect')[1])),
    { service: 'bookstack', fields: { address: 'docs.example.com', tokenId: 'id', tokenSecret: 'secret' } });
  assert.equal(inputs[2].value, '', 'the secret is not kept on screen');
  assert.match(panel.textContent, /docs\.example\.com/);
  u.click(u.find(panel, 'Disconnect'));
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1))), ['publish:disconnect', { service: 'bookstack' }]);
  accounts.dispose();
});

test('the GitHub panel explains setup step by step and warns that guides are public', async () => {
  const u = ui();
  const api = fakeApi();
  const panel = u.context.makeGitHubSettings(api);
  await settle();
  const text = panel.node.textContent;
  assert.match(text, /Shared guides are public\./);
  const heroIcon = u.all(panel.node).find((n) => n.classList?.contains('cloud-hero-icon'));
  assert.equal(heroIcon.children[0].src, '../assets/icons/github.svg', 'the panel shows the GitHub mark');
  assert.match(text, /Sign in to GitHub/);
  assert.match(text, /Give StepForge one repository/);
  assert.match(text, /use a repository you already have/);
  assert.match(text, /install StepForge on only that repository/);
  assert.match(text, /Only select repositories/);
  assert.match(text, /Choose the repository/);
  u.click(u.find(panel.node, 'Install StepForge on GitHub'));
  u.click(u.find(panel.node, 'Create a repository'));
  assert.deepEqual(api.calls, [
    ['open', 'https://github.com/apps/stepforge/installations/new'],
    ['open', 'https://github.com/new?name=stepforge-guides'],
  ]);
  panel.dispose();
});

test('without a GitHub App the panel says why Install and Sign in are off', async () => {
  const u = ui();
  const panel = u.context.makeGitHubSettings(fakeApi({ available: false, links: { install: '', newRepository: 'https://github.com/new' } }));
  await settle();
  const note = u.all(panel.node).find((n) => n.role === 'note' && n.textContent.includes('isn’t connected to a StepForge GitHub App'));
  assert.ok(note && u.visible(note), 'the explanation is visible');
  assert.equal(u.find(panel.node, 'Install StepForge on GitHub').disabled, true);
  assert.equal(u.find(panel.node, 'Sign in with GitHub').disabled, true);
  assert.equal(u.find(panel.node, 'Create a repository').disabled, false, 'creating a repository still works');
  panel.dispose();

  const ready = u.context.makeGitHubSettings(fakeApi());
  await settle();
  assert.equal(u.visible(u.all(ready.node).find((n) => n.role === 'note' && n.textContent.includes('isn’t connected'))), false);
  ready.dispose();
});

test('choosing an existing repository shows what StepForge will add and waits for confirmation', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo' });
  api.github.repositories = async () => [{ fullName: 'octo/widget', private: false }];
  // Stands in for the main process reporting each setup step.
  api.github.selectRepository = async (args) => {
    api.progress({ task: 'setup', message: 'Checking octo/widget…' });
    api.calls.push(['select', JSON.parse(JSON.stringify(args))]);
    return args.useExisting ? { connected: true, repo: 'octo/widget', setupNote: '' }
      : { needsConfirmation: true, repo: 'octo/widget', changes: ['Add .github/workflows/stepforge-expire.yml to the main branch.', 'Create a gh-pages branch.'] };
  };
  const panel = u.context.makeGitHubSettings(api);
  await settle();
  await settle();
  // The stand-in <select> does not track options added later; pick the one shown.
  u.all(panel.node).find((n) => n.tag === 'select').value = 'octo/widget';
  const useRepo = u.find(panel.node, 'Use this repository');
  const choosing = useRepo.listeners.click();
  await settle();
  assert.equal(useRepo.loadingLabel, 'Checking octo/widget…', 'the button says which setup step is running');
  const confirm = u.root.children.at(-1);
  assert.match(confirm.textContent, /Use octo\/widget for shared guides\?/);
  assert.match(confirm.textContent, /stepforge-expire\.yml to the main branch/);
  assert.match(confirm.textContent, /Nothing else in the repository changes/);
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls)), [['select', { fullName: 'octo/widget' }]], 'waits for the user');
  u.click(u.find(confirm, 'Use this repository'));
  await choosing;
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls)), [
    ['select', { fullName: 'octo/widget' }],
    ['select', { fullName: 'octo/widget', useExisting: true }],
  ]);
  panel.dispose();
});

test('publishing needs the public-page acknowledgement and then shows the link', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  const done = u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset a password' });
  await settle();
  await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /Shared guides are public\./);
  assert.match(modal.textContent, /Blur tool/);
  assert.doesNotMatch(modal.textContent, /null/, 'optional notes that are not shown leave no stray text');
  const publish = u.find(modal, 'Publish');
  assert.equal(publish.disabled, true, 'cannot publish before acknowledging it will be public');

  const consent = u.all(modal).find((n) => n.tag === 'input' && n.type === 'checkbox');
  consent.checked = true;
  consent.listeners.change();
  assert.equal(publish.disabled, false);
  await publish.listeners.click();
  await settle();
  // Arguments come from the sandboxed renderer realm, so compare by value.
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls)), [
    ['redact:check', { guideId: 'guide-1' }],
    ['publish', { guideId: 'guide-1', days: 7 }],
    ['waitUntilLive', { slug: 'a'.repeat(24) }],
  ]);
  assert.match(modal.textContent, /https:\/\/octo\.github\.io\/guides\/g\/aaa\//);
  assert.match(modal.textContent, /Live\. Anyone with the link can open it now\./);
  assert.equal(await done, true);
});

test('publishing an already shared guide offers removal', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  api.github.published = async () => [{ slug: 'b'.repeat(24), guideId: 'guide-1', title: 'Reset', expiresAt: '2026-10-01T00:00:00Z', url: 'https://x/' }];
  void u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset' });
  await settle();
  await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /already shared/);
  assert.equal(u.visible(u.find(modal, 'Remove from the web')), true);
});

test('the Publish dialog says when a shared guide has changed since', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  api.github.published = async () => [{ slug: 'b'.repeat(24), guideId: 'guide-1', title: 'Reset', publishedAt: '2026-09-30T00:00:00Z', expiresAt: '2026-10-07T00:00:00Z', url: 'https://x/' }];
  api.library = { list: async () => ({ guides: [{ guideId: 'guide-1', updatedAt: '2026-10-02T00:00:00Z' }] }) };
  void u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset' });
  await settle();
  await settle();
  assert.match(u.root.children.at(-1).textContent, /The guide has changed since you shared it\./);

  const quiet = ui();
  api.library = { list: async () => ({ guides: [{ guideId: 'guide-1', updatedAt: '2026-09-29T00:00:00Z' }] }) };
  void quiet.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset' });
  await settle();
  await settle();
  assert.doesNotMatch(quiet.root.children.at(-1).textContent, /changed since/);
});

test('the shared list marks edited guides, opens Publish from the marker, and extends a link', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  const entry = (slug, guideId, title) => ({ slug: slug.repeat(24), guideId, title, publishedAt: '2026-09-30T00:00:00Z', expiresAt: '2026-10-07T00:00:00Z', url: `https://x/${slug}/` });
  api.github.published = async () => [entry('a', 'edited', 'Edited guide'), entry('b', 'same', 'Same guide'), entry('c', 'gone', 'Deleted guide')];
  api.library = { list: async () => ({ guides: [
    { guideId: 'edited', updatedAt: '2026-10-02T00:00:00Z' },
    { guideId: 'same', updatedAt: '2026-09-29T00:00:00Z' },
  ] }) };
  const menus = [];
  u.context.contextMenu = (x, y, items) => { menus.push(items); };
  const panel = u.context.makeGitHubSettings(api);
  await settle();
  await settle();
  const markers = u.all(panel.node).filter((n) => n.tag === 'button' && n.textContent === 'Edited since you shared it');
  assert.equal(markers.length, 1, 'only the guide that changed after publishing is marked');

  // The marker opens the ordinary Publish dialog, which still needs the consent checkbox.
  u.click(markers[0]);
  await settle();
  await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /Publish to GitHub Pages|already shared/);
  const publish = u.find(modal, 'Publish');
  assert.equal(publish.disabled, true, 'nothing is published until the person ticks the public-content box');
  assert.deepEqual(api.calls.filter(([name]) => name === 'publish'), []);

  const extend = u.all(panel.node).filter((n) => n.tag === 'button' && n.textContent === 'Extend');
  assert.equal(extend.length, 3);
  u.click(extend[1]);
  assert.deepEqual([...menus[0].map((item) => item.label)], ['Keep online for 1 day from now', 'Keep online for 7 days from now', 'Keep online for 30 days from now']);
  await menus[0][2].action();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.filter(([name]) => name === 'extend'))), [['extend', { slug: 'b'.repeat(24), days: 30 }]]);
  panel.dispose();
});

test('from Settings, the edited marker publishes through the app, so unsaved editor edits are saved first', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  api.github.published = async () => [{ slug: 'a'.repeat(24), guideId: 'edited', title: 'Edited guide', publishedAt: '2026-09-30T00:00:00Z', expiresAt: '2026-10-07T00:00:00Z', url: 'https://x/' }];
  api.library = { list: async () => ({ guides: [{ guideId: 'edited', updatedAt: '2026-10-02T00:00:00Z' }] }) };
  const published = [];
  const accounts = u.context.makeAccountsSettings(api, { view: 'github', onPublishToWeb: async (guideId, title) => { published.push([guideId, title]); } });
  await settle();
  await settle();
  const marker = u.all(accounts.node).find((n) => n.tag === 'button' && n.textContent === 'Edited since you shared it');
  const dialogs = u.root.children.length;
  u.click(marker);
  await settle();
  assert.deepEqual(published, [['edited', 'Edited guide']]);
  assert.equal(u.root.children.length, dialogs, 'the app opens the dialog, not the panel');
  accounts.dispose();
});

test('publishing before GitHub is set up points to Settings → Accounts', async () => {
  const u = ui();
  let opened = 0;
  const done = u.context.showPublishToWebDialog({ api: fakeApi(), guideId: 'g', guideTitle: 'G', onOpenAccounts: () => { opened += 1; } });
  await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /Settings → Accounts → GitHub/);
  u.click(u.find(modal, 'Set up GitHub'));
  assert.equal(opened, 1);
  assert.equal(await done, false);
});

function openExport(u, webPublish) {
  const exported = [];
  const done = u.context.window.StepForgeDialogs.showExportDialog({
    formats: [{ id: 'pdf', label: 'PDF' }, { id: 'html-rich', label: 'Interactive HTML' }, { id: 'html-simple', label: 'HTML' }],
    defaultFormat: 'pdf',
    onLoadDefaults: async () => ({}),
    onExport: async (payload) => { exported.push(JSON.parse(JSON.stringify(payload))); return true; },
    webPublish,
  });
  const modal = u.root.children.at(-1);
  const box = u.all(modal).find((n) => n.tag === 'fieldset' && n.classList.contains('export-publish'));
  const format = u.all(modal).find((n) => n.tag === 'select');
  const choose = (value) => { format.value = value; format.listeners.change(); };
  const toggle = u.all(box).find((n) => n.tag === 'input' && n.type === 'checkbox');
  return { done, modal, box, choose, toggle, exported };
}

test('Export offers Publish on the web for HTML formats and passes the choice to the export', async () => {
  const u = ui();
  const { done, modal, box, choose, toggle, exported } = openExport(u, { ready: true, formats: ['html-simple', 'html-rich'], expiryDays: [1, 7, 30], defaultExpiryDays: 7 });
  await settle();
  assert.equal(u.visible(box), false, 'not offered for PDF');
  choose('html-simple');
  assert.equal(u.visible(box), true, 'offered for HTML');
  const warning = u.all(box).find((n) => n.role === 'note');
  assert.equal(u.visible(warning), false);

  toggle.checked = true;
  toggle.listeners.change();
  assert.equal(u.visible(warning), true);
  assert.match(warning.textContent, /Published guides are public\./);
  const days = u.all(box).find((n) => n.tag === 'select');
  days.value = '30';

  // Switching to a format that can't be published drops the request.
  choose('pdf');
  assert.equal(u.find(modal, 'Export and publish'), undefined);
  choose('html-rich');
  await u.find(modal, 'Export and publish').listeners.click();
  assert.equal(exported.length, 1);
  assert.equal(exported[0].format, 'html-rich');
  assert.deepEqual(exported[0].publish, { days: 30 });
  assert.equal(await done, true);
});

test('Export without publishing sends no publish request, and says how to set up GitHub when it is not', async () => {
  const u = ui();
  const plain = openExport(u, { ready: true, formats: ['html-simple', 'html-rich'], expiryDays: [1, 7, 30], defaultExpiryDays: 7 });
  plain.choose('html-rich');
  await u.find(plain.modal, 'Export').listeners.click();
  assert.equal(plain.exported[0].publish, null);

  const notSetUp = openExport(u, { ready: false, formats: ['html-simple', 'html-rich'], expiryDays: [1, 7, 30], defaultExpiryDays: 7 });
  notSetUp.choose('html-rich');
  assert.equal(notSetUp.toggle.disabled, true);
  assert.match(notSetUp.box.textContent, /Connect GitHub in Settings → Accounts → GitHub/);

  const noApp = openExport(u, null);
  noApp.choose('html-rich');
  assert.equal(u.visible(noApp.box), false, 'hidden when this build has no GitHub App');
});

const stepStates = (u, node) => u.all(node).filter((n) => n.tag === 'li' && n.classList.contains('gh-step'))
  .map((n) => ['done', 'current', 'upcoming'].find((state) => n.classList.contains(state)));

test('setup steps tick off as the user signs in, installs StepForge, and can choose a repository', async () => {
  const u = ui();
  const signedOut = u.context.makeGitHubSettings(fakeApi());
  await settle();
  assert.deepEqual(stepStates(u, signedOut.node), ['current', 'upcoming', 'upcoming']);
  assert.equal(u.find(signedOut.node, 'Use this repository'), undefined, 'no empty repository picker before there is anything to pick');
  assert.equal(u.visible(u.find(signedOut.node, 'Install StepForge on GitHub')), true, 'installing first is fine too');
  signedOut.dispose();

  const api = fakeApi({ connected: true, login: 'octo' });
  const panel = u.context.makeGitHubSettings(api);
  await settle();
  await settle();
  assert.deepEqual(stepStates(u, panel.node), ['done', 'current', 'upcoming']);
  assert.match(panel.node.textContent, /Signed in as @octo\./);
  const waiting = u.all(panel.node).find((n) => n.classList?.contains('gh-waiting') && n.textContent.includes('Waiting for StepForge to be installed'));
  assert.equal(u.visible(waiting), true);

  // Coming back to StepForge after installing the App on GitHub.
  api.github.repositories = async () => { api.calls.push(['repositories']); return [{ fullName: 'octo/stepforge-guides', private: false }]; };
  u.focusWindow();
  await settle();
  await settle();
  assert.deepEqual(stepStates(u, panel.node), ['done', 'done', 'current']);
  assert.match(panel.node.textContent, /StepForge is installed on octo\/stepforge-guides\./);
  assert.equal(u.visible(u.find(panel.node, 'Use this repository')), true);

  panel.dispose();
  assert.equal(u.windowListeners.focus.size, 0, 'stops listening when Settings closes');
});

test('while signing in, the code is shown with how to use it, and Cancel stops only the sign-in', async () => {
  const u = ui();
  const api = fakeApi({ pending: { userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', copied: true } });
  const panel = u.context.makeGitHubSettings(api);
  await settle();
  const code = u.all(panel.node).find((n) => n.tag === 'code' && n.classList.contains('gh-code'));
  assert.equal(u.visible(code), true);
  assert.equal(code.textContent, 'WDJB-MJHT');
  assert.match(code.parent.textContent, /It’s copied\. Paste it on the GitHub page/);
  u.click(u.find(code.parent, 'Cancel'));
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls)), [['cancel']]);

  // Closing Settings doesn't throw the sign-in away.
  api.calls.length = 0;
  panel.dispose();
  assert.deepEqual(api.calls, []);
});

test('signing in from the panel calls GitHub once and moves on to the repository', async () => {
  const u = ui();
  const api = fakeApi();
  const panel = u.context.makeGitHubSettings(api);
  await settle();
  await u.find(panel.node, 'Sign in with GitHub').listeners.click();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls)), [['connect'], ['repositories']]);
  assert.match(panel.node.textContent, /Signed in\./);
  panel.dispose();
});

test('an expired sign-in offers Sign in again and keeps the site on screen', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, needsSignIn: true, login: 'octo', repo: 'octo/guides', siteUrl: 'https://octo.github.io/guides/', pagesReady: true,
    error: 'Your GitHub sign-in has expired or was revoked. Sign in again to keep sharing guides.' });
  const renewed = { available: true, connected: true, login: 'octo', repo: 'octo/guides', siteUrl: 'https://octo.github.io/guides/', pagesReady: true };
  api.github.connect = async () => {
    api.calls.push(['connect']);
    api.github.status = async () => renewed;
    return renewed;
  };
  const panel = u.context.makeGitHubSettings(api);
  await settle();
  const again = u.find(panel.node, 'Sign in again');
  assert.ok(again && u.visible(again));
  assert.match(panel.node.textContent, /Sign in again to keep sharing/);
  assert.equal(api.calls.some(([name]) => name === 'repositories'), false, 'does not ask to choose a repository again');
  assert.match(panel.node.textContent, /Sign in again to see and manage your shared guides\./);
  api.github.published = async () => { api.calls.push(['published']); return []; };
  await again.listeners.click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls)), [['connect'], ['published']], 'the shared guides load once signed in again');
  assert.match(panel.node.textContent, /Signed in again\. You can keep sharing guides\./);
  panel.dispose();

  const accounts = u.context.makeAccountsSettings(fakeApi({ connected: true, needsSignIn: true, login: 'octo', repo: 'octo/guides' }));
  await settle();
  const row = u.all(accounts.node).filter((n) => n.tag === 'button' && n.classList.contains('account-row')).find((n) => n.textContent.includes('GitHub'));
  assert.match(row.textContent, /Sign in again/);
  accounts.dispose();
});

test('publishing shows each stage, the upload as it happens, and when the link is live', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  let finish;
  api.github.publish = (args) => { api.calls.push(['publish', args]); return new Promise((resolve) => { finish = resolve; }); };
  let goLive;
  api.github.waitUntilLive = () => new Promise((resolve) => { goLive = resolve; });
  void u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset a password' });
  await settle();
  await settle();
  const modal = u.root.children.at(-1);
  const consent = u.all(modal).find((n) => n.tag === 'input' && n.type === 'checkbox');
  consent.checked = true;
  consent.listeners.change();
  const publishing = u.find(modal, 'Publish').listeners.click();
  await settle();

  const stages = () => u.all(modal).filter((n) => n.tag === 'li' && n.classList.contains('gh-stage'))
    .map((n) => `${n.children[1].textContent}:${['done', 'active', 'upcoming'].find((s) => n.classList.contains(s))}`);
  const bar = () => u.all(modal).find((n) => n.role === 'progressbar');
  assert.deepEqual(stages(), ['Prepare the page:active', 'Upload to GitHub:upcoming', 'Update your site:upcoming']);
  assert.equal(bar().classList.contains('indeterminate'), true);
  assert.match(modal.textContent, /You can close this window/);

  api.progress({ task: 'publish', guideId: 'someone-else', stage: 'commit' });
  assert.equal(stages()[0], 'Prepare the page:active', 'ignores other guides');
  api.progress({ task: 'publish', guideId: 'guide-1', stage: 'upload', loaded: 3 * 1024 * 1024, total: 12 * 1024 * 1024, bytesPerSecond: 1024 * 1024 });
  assert.deepEqual(stages(), ['Prepare the page:done', 'Upload to GitHub:active', 'Update your site:upcoming']);
  assert.equal(bar().classList.contains('indeterminate'), false);
  assert.equal(bar().children[0].style.width, '25%');
  assert.equal(bar()['aria-valuenow'], '25');
  assert.match(modal.textContent, /3\.0 MB of 12\.0 MB · 1\.0 MB\/s/);
  api.progress({ task: 'publish', guideId: 'guide-1', stage: 'commit' });
  assert.deepEqual(stages(), ['Prepare the page:done', 'Upload to GitHub:done', 'Update your site:active']);

  finish({ slug: 'a'.repeat(24), url: 'https://octo.github.io/guides/g/aaa/', expiresAt: '2026-10-06T12:00:00Z', pagesReady: true });
  await publishing;
  assert.match(modal.textContent, /“Reset a password” is shared until/);
  assert.match(modal.textContent, /Going live on GitHub Pages/);
  assert.equal(u.visible(u.find(modal, 'Done')), true);
  goLive({ live: true });
  await settle();
  assert.match(modal.textContent, /Live\. Anyone with the link can open it now\./);
});

test('a failed publish goes back to the form and says why', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  api.github.publish = async () => { throw new Error('GitHub request failed (502).'); };
  const done = u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset' });
  await settle();
  await settle();
  const modal = u.root.children.at(-1);
  const consent = u.all(modal).find((n) => n.tag === 'input' && n.type === 'checkbox');
  consent.checked = true;
  consent.listeners.change();
  await u.find(modal, 'Publish').listeners.click();
  const alert = u.all(modal).find((n) => n.role === 'alert');
  assert.equal(u.visible(alert), true);
  assert.match(alert.textContent, /502/);
  assert.equal(u.find(modal, 'Publish').disabled, false, 'can try again straight away');
  u.click(u.find(modal, 'Cancel'));
  assert.equal(await done, false);
});

test('Export and publish shows the same progress, then the link', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  const done = u.context.showPublishProgressDialog({ api, guideId: 'guide-1', guideTitle: 'Reset', request: { days: 30, format: 'html-simple', options: { theme: 'dark' } } });
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /Publishing “Reset”/);
  await settle();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls[0])), ['publish', { guideId: 'guide-1', days: 30, format: 'html-simple', options: { theme: 'dark' } }]);
  assert.match(modal.textContent, /https:\/\/octo\.github\.io\/guides\/g\/aaa\//);
  u.click(u.find(modal, 'Done'));
  await done;
});

test('closing the dialog while publishing still reports the result', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  let fail;
  api.github.publish = () => new Promise((resolve, reject) => { fail = reject; });
  const done = u.context.showPublishProgressDialog({ api, guideId: 'guide-1', guideTitle: 'Reset', request: { days: 7 } });
  const modal = u.root.children.at(-1);
  u.click(u.find(modal, 'Close'));
  await done;
  fail(new Error('GitHub request failed (500).'));
  await settle();
  assert.deepEqual(u.toasts, [['The guide was exported, but publishing it on the web failed: GitHub request failed (500).', true]]);
});

test('the publish dialog checks screenshots for private details first and lets you review the blurs', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  let finish;
  const found = { checked: 2, added: 2, steps: 2,
    blurs: [{ stepId: 's1', stepNumber: 1, annotationId: 'a1', kind: 'email', label: 'Email address' },
      { stepId: 's2', stepNumber: 2, annotationId: 'a2', kind: 'ip', label: 'IP address' }],
    text: [{ stepId: 's2', stepNumber: 2, field: 'title', kind: 'email', key: 'email:abc', label: 'Email address', preview: 'c•••@contoso.com' }] };
  api.redact.check = () => new Promise((resolve) => { finish = resolve; });
  api.redact.keepVisible = async (args) => { api.calls.push(['keepVisible', args]); return { ...found, blurs: found.blurs.slice(1), steps: 1 }; };
  u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset a password' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const consent = u.all(modal).find((n) => n.tag === 'input' && n.type === 'checkbox');
  consent.checked = true;
  consent.listeners.change();
  const publish = u.find(modal, 'Publish');
  assert.equal(publish.disabled, true, 'Publish waits for the check');
  assert.match(modal.textContent, /Checking screenshots for private details/);
  finish(found);
  await settle();
  assert.equal(publish.disabled, false);
  assert.match(modal.textContent, /Blurred 2 possible private details and found 1 more in step text in 2 steps\./);
  u.click(u.find(modal, 'Review'));
  const review = u.root.children.at(-1);
  assert.match(review.textContent, /Step 1.*Email address/);
  assert.match(review.textContent, /c•••@contoso\.com/, 'text findings are masked');
  u.click(u.all(review).find((n) => n.tag === 'button' && n.textContent === 'Not private'));
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1))), ['keepVisible', { guideId: 'guide-1', stepId: 's1', annotationId: 'a1' }]);
  assert.doesNotMatch(review.textContent, /Step 1/);
});

test('reviewing a blur shows the screenshot before and after it, and Accept takes it off the list', async () => {
  const u = ui();
  const api = fakeApi();
  const annotations = [{ id: 'a1', type: 'blur', redact: { kind: 'email' } }, { id: 'arrow', type: 'arrow' }];
  const blur = { stepId: 's1', stepNumber: 1, annotationId: 'a1', kind: 'email', label: 'Email address', file: 'steps/s1/working.png', annotations };
  const ip = { ...blur, annotationId: 'a2', kind: 'ip', label: 'IP address' };
  const review = { blurs: [blur, ip], text: [], steps: 1 };
  api.redact.accept = async (args) => { api.calls.push(['accept', args]); return { ...review, blurs: [ip] }; };
  const changes = [];
  const list = u.context.privacyReviewList(api, 'guide-1', review, { onChange: (next) => changes.push(next) });
  const panes = u.all(list).filter((n) => n.classList?.contains('cmp-image-pane'));
  assert.deepEqual(panes.map((p) => p.textContent).slice(0, 2), ['−BeforeLoading screenshot…', '+AfterLoading screenshot…']);
  // Before is drawn without this blur, after with it; both from the step's screenshot.
  assert.equal(u.context.observed.length, 4);
  assert.match(list.textContent, /Step 1.*Email address · blurred in the screenshot/);

  // Drawn screenshots hold their image until destroyed: redrawing the list lets go of them.
  let destroyed = 0;
  const drawn = () => { for (const holder of u.context.observed) holder.cmpCanvas ||= { destroy: () => { destroyed += 1; } }; };
  drawn();
  await u.find(list, 'Accept').listeners.click();
  await settle();
  assert.equal(destroyed, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1))), ['accept', { guideId: 'guide-1', stepId: 's1', annotationId: 'a1' }]);
  assert.equal(changes.length, 1);
  assert.doesNotMatch(list.textContent, /Email address/, 'an accepted blur leaves the list');
  assert.match(list.textContent, /IP address · blurred in the screenshot/);

  // From a Publish dialog's Review button: Done lets go of them too.
  u.context.observed = [];
  destroyed = 0;
  u.context.showPrivacyReview(api, 'guide-1', review, 'These are blurred on the published page.', () => {});
  drawn();
  u.click(u.find(u.root.children.at(-1), 'Done'));
  assert.equal(destroyed, 4);
});

test('cancelling Publish while the private-detail check runs resolves only after the check has written its blurs', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  let finish;
  api.redact.check = () => new Promise((resolve) => { finish = resolve; });
  let resolved = false;
  const dialog = u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'Reset' }).then(() => { resolved = true; });
  await settle(); await settle();
  u.click(u.find(u.root.children.at(-1), 'Cancel'));
  await settle();
  assert.equal(resolved, false, 'the caller would reload the editor before the blurs are on disk');
  finish({ checked: 1, added: 1, steps: 1, blurs: [{ stepId: 's1', stepNumber: 1, annotationId: 'a1', kind: 'email', label: 'Email address' }], text: [] });
  await dialog;
  assert.equal(resolved, true);
});

test('App.publishToWeb (the marker\'s route) saves the open guide first and reloads it after a cancelled check', async () => {
  const context = vm.createContext({ ...rendererI18n(), window: {}, document: { addEventListener() {} } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/util.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/app.js'), 'utf8').replace('\nboot();', '\n'), context);
  const events = [];
  let finishCheck;
  // The dialog: cancelled at once, but its check finishes (and writes blurs) later.
  context.showPublishToWebDialog = () => new Promise((resolve) => { finishCheck = () => { events.push('check wrote blurs'); resolve(false); }; });
  const app = Object.create(context.window.StepForgeApp.prototype);
  app.state = { view: 'editor' };
  app.editor = { guideId: 'g1', saveAll: async () => { events.push('save'); }, reload: async () => { events.push('reload'); } };
  const done = app.publishToWeb('g1', 'Guide');
  await settle();
  finishCheck();
  await done;
  assert.deepEqual(events, ['save', 'check wrote blurs', 'reload']);
});

function wikiApi(overrides = {}) {
  const api = fakeApi();
  const progressListeners = new Set();
  api.wikijs = {
    status: async () => ({ connected: false }),
    onStatus: () => () => {},
    onProgress: (fn) => { progressListeners.add(fn); return () => progressListeners.delete(fn); },
    probe: async (args) => { api.calls.push(['probe', args]); return { baseUrl: 'https://wiki.example.com', host: 'wiki.example.com', apiKeyUrl: 'https://wiki.example.com/a/api', strategies: [{ key: 'local', name: 'Local', usernameType: 'email' }] }; },
    connect: async (args) => { api.calls.push(['connect', args]); return { connected: true, host: 'wiki.example.com', method: args.method, user: args.method === 'password' ? 'Casey Jones' : '', strategy: 'Local' }; },
    disconnect: async () => { api.calls.push(['disconnect']); return { connected: false }; },
    cancel: async () => ({ ok: true }),
    defaults: async (args) => { api.calls.push(['defaults', args]); return { path: 'guides/reset-a-password', title: 'Reset a password', locale: 'en', published: null }; },
    publish: async (args) => { api.calls.push(['publish', args]); return { id: 4, url: 'https://wiki.example.com/en/guides/reset-a-password', title: args.title, updated: false }; },
    ...overrides,
  };
  api.wikiProgress = (update) => { for (const fn of progressListeners) fn(update); };
  return api;
}

test('the Wiki.js panel asks for the site, then a username and password or an API key', async () => {
  const u = ui();
  const api = wikiApi();
  const panel = u.context.makeWikiJsSettings(api);
  await settle();
  const inputs = () => u.all(panel.node).filter((n) => n.tag === 'input' || n.tag === 'select');
  const field = (label) => inputs().find((n) => n['aria-label'] === label);
  assert.equal(u.visible(field('Password')), false, 'nothing to sign in to until the site is known');
  field('Wiki.js site address').value = 'wiki.example.com';
  await u.find(panel.node, 'Continue').listeners.click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls[0])), ['probe', { address: 'wiki.example.com' }]);
  assert.equal(u.visible(field('Sign in with')), false, 'no choice when the wiki has one sign-in');
  assert.equal(u.visible(field('Email address')), true, 'local accounts sign in with an email address');
  assert.equal(u.visible(field('API key')), true);
  u.click(u.find(panel.node, 'Open API Access on your wiki'));
  assert.deepEqual(api.calls.at(-1), ['open', 'https://wiki.example.com/a/api']);

  field('Email address').value = 'casey@example.com';
  field('Password').value = 'hunter2';
  await u.find(panel.node, 'Sign in').listeners.click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1))), ['connect', { address: 'wiki.example.com', method: 'password', username: 'casey@example.com', password: 'hunter2', strategy: 'local' }]);
  assert.equal(field('Password').value, '', 'the password isn’t kept on screen');
  assert.match(panel.node.textContent, /Signed in as Casey Jones\./);
  assert.match(panel.node.textContent, /wiki\.example\.com · Wiki\.js · signed in with Local/);
  await u.find(panel.node, 'Sign out').listeners.click();
  await settle();
  assert.deepEqual(api.calls.at(-1), ['disconnect']);
  assert.match(panel.node.textContent, /Signed out\. Pages you published stay on the wiki\./);
  panel.dispose();
});

test('a Wiki.js 3 site asks for a personal access token only', async () => {
  const u = ui();
  const api = wikiApi();
  api.wikijs.probe = async () => ({ version: 3, baseUrl: 'https://wiki.example.com', host: 'wiki.example.com', apiKeyUrl: 'https://wiki.example.com/_profile/tokens', strategies: [] });
  const panel = u.context.makeWikiJsSettings(api);
  await settle();
  const field = (label) => u.all(panel.node).find((n) => n.tag === 'input' && n['aria-label'] === label);
  field('Wiki.js site address').value = 'wiki.example.com';
  await u.find(panel.node, 'Continue').listeners.click();
  await settle();
  assert.equal(u.visible(field('Password')), false);
  assert.match(panel.node.textContent, /Use a personal access token/);
  assert.doesNotMatch(panel.node.textContent, /only offers single sign-on/);
  u.click(u.find(panel.node, 'Open Access Tokens on your wiki'));
  assert.deepEqual(api.calls.at(-1), ['open', 'https://wiki.example.com/_profile/tokens']);
  field('Access token').value = 'eyJ.token.sig';
  await u.find(panel.node, 'Connect').listeners.click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1))), ['connect', { address: 'wiki.example.com', method: 'token', apiKey: 'eyJ.token.sig' }]);
  assert.match(panel.node.textContent, /signed in with an access token/);
  const site = { host: 'wiki.example.com', version: 3, primaryLocale: 'pt-BR' };
  assert.equal(u.context.wikiJsAddress(site, 'pt-br', 'guides/x'), 'wiki.example.com/guides/x');
  assert.equal(u.context.wikiJsAddress(site, 'en', 'guides/x'), 'wiki.example.com/en/guides/x');
  assert.equal(u.context.wikiJsAddress({ host: 'wiki.example.com', version: 2 }, 'en', 'guides/x'), 'wiki.example.com/en/guides/x');
  panel.dispose();
});

test('“Sign in with” appears only for several sign-ins, and an SSO-only wiki points to API keys', async () => {
  const u = ui();
  const strategies = [{ key: 'ldap-1', name: 'Company LDAP', usernameType: 'username' }, { key: 'local', name: 'Local', usernameType: 'email' }];
  const api = wikiApi();
  api.wikijs.probe = async () => ({ baseUrl: 'https://wiki.example.com', host: 'wiki.example.com', apiKeyUrl: 'https://wiki.example.com/a/api', strategies });
  const panel = u.context.makeWikiJsSettings(api);
  await settle();
  const field = (label) => u.all(panel.node).find((n) => ['input', 'select'].includes(n.tag) && n['aria-label'] === label);
  field('Wiki.js site address').value = 'wiki.example.com';
  await u.find(panel.node, 'Continue').listeners.click();
  await settle();
  const choose = field('Sign in with');
  assert.equal(u.visible(choose), true);
  assert.deepEqual(choose.children.map((o) => o.textContent), ['Company LDAP', 'Local']);
  assert.equal(u.visible(field('Username')), true, 'LDAP signs in with a username');
  choose.value = 'local';
  choose.listeners.change();
  assert.equal(u.visible(field('Email address')), true);
  field('Email address').value = 'casey@example.com';
  field('Password').value = 'pw';
  await u.find(panel.node, 'Sign in').listeners.click();
  assert.equal(api.calls.at(-1)[1].strategy, 'local');
  panel.dispose();

  const sso = wikiApi();
  sso.wikijs.probe = async () => ({ baseUrl: 'https://wiki.example.com', host: 'wiki.example.com', apiKeyUrl: 'https://wiki.example.com/a/api', strategies: [] });
  const ssoPanel = u.context.makeWikiJsSettings(sso);
  await settle();
  u.all(ssoPanel.node).find((n) => n['aria-label'] === 'Wiki.js site address').value = 'wiki.example.com';
  await u.find(ssoPanel.node, 'Continue').listeners.click();
  await settle();
  assert.match(ssoPanel.node.textContent, /only offers single sign-on.*Use an API key instead/);
  assert.equal(u.find(ssoPanel.node, 'Sign in'), undefined, 'no password sign-in to offer');
  const key = u.all(ssoPanel.node).find((n) => n['aria-label'] === 'API key');
  key.value = 'eyJ.key.sig';
  await u.find(ssoPanel.node, 'Connect').listeners.click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(sso.calls.at(-1))), ['connect', { address: 'wiki.example.com', method: 'apikey', apiKey: 'eyJ.key.sig' }]);
  assert.match(ssoPanel.node.textContent, /Connected to wiki\.example\.com with an API key\./);
  assert.match(ssoPanel.node.textContent, /signed in with an API key/);
  ssoPanel.dispose();
});

test('a two-step account enters a code after its password, and can sign in again when Wiki.js ends the session', async () => {
  const u = ui({ realLoading: true });
  const api = wikiApi({
    connect: async (args) => {
      api.calls.push(['connect', args]);
      return args.code ? { connected: true, host: 'wiki.example.com', method: 'password', user: 'Casey Jones', strategy: 'Local', twoStep: true, needsCode: false }
        : { needsCode: true };
    },
  });
  const panel = u.context.makeWikiJsSettings(api);
  await settle();
  const field = (label) => u.all(panel.node).find((n) => ['input', 'select'].includes(n.tag) && n['aria-label'] === label);
  field('Wiki.js site address').value = 'wiki.example.com';
  await u.find(panel.node, 'Continue').listeners.click();
  await settle();
  assert.equal(u.visible(field('Verification code')), false, 'no code until Wiki.js asks');
  field('Email address').value = 'casey@example.com';
  field('Password').value = 'hunter2';
  await u.find(panel.node, 'Sign in').listeners.click();
  await settle();
  assert.equal(u.visible(field('Verification code')), true);
  assert.match(panel.node.textContent, /two-step verification\. Enter the 6-digit code from your authenticator app/);
  field('Verification code').value = '123456';
  await u.find(panel.node, 'Verify').listeners.click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1))), ['connect', { address: 'wiki.example.com', method: 'password',
    username: 'casey@example.com', password: 'hunter2', strategy: 'local', code: '123456' }]);
  assert.match(panel.node.textContent, /Signed in as Casey Jones\./);
  assert.match(panel.node.textContent, /signed in with Local and two-step verification/);
  assert.equal(field('Password').value, '');
  panel.dispose();

  // Signed out on the wiki: the panel asks for a code.
  const later = wikiApi({
    status: async () => ({ connected: true, host: 'wiki.example.com', method: 'password', user: 'Casey Jones', strategy: 'Local', twoStep: true, needsCode: true }),
    signInAgain: async (args) => { later.calls.push(['signInAgain', args]); return { connected: true, host: 'wiki.example.com', method: 'password', user: 'Casey Jones', twoStep: true, needsCode: false }; },
  });
  const again = u.context.makeWikiJsSettings(later);
  await settle();
  assert.match(again.node.textContent, /Signed out on the wiki/);
  const code = u.all(again.node).find((n) => n['aria-label'] === 'Verification code' && u.visible(n));
  code.value = '654321';
  await u.find(again.node, 'Sign in again').listeners.click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(later.calls.at(-1))), ['signInAgain', { code: '654321' }]);
  assert.equal(u.find(again.node, 'Sign in again'), undefined, 'hidden once signed in');
  again.dispose();
});

test('Publish to Wiki.js starts with the title as exported, placeholders filled in, unless it was already edited', async () => {
  const u = ui();
  const defaults = { path: 'guides/set-up-acmesync', title: 'Set up AcmeSync', locale: 'en', published: null };
  const api = wikiApi({
    status: async () => ({ connected: true, host: 'wiki.example.com', method: 'apikey' }),
    defaults: async () => defaults,
  });
  u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'Set up [[Product]]' });
  await settle(); await settle();
  const field = (modal, label) => u.all(modal).find((n) => n.tag === 'input' && n['aria-label'] === label);
  const modal = u.root.children.at(-1);
  assert.deepEqual([field(modal, 'Page path').value, field(modal, 'Page title').value], ['guides/set-up-acmesync', 'Set up AcmeSync']);

  // A title typed before the defaults arrive is kept.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  api.wikijs.defaults = async () => { await gate; return defaults; };
  const check = api.redact.check;
  api.redact.check = async (args) => { await gate; return check(args); };
  u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'Set up [[Product]]' });
  await settle();
  const second = u.root.children.at(-1);
  field(second, 'Page title').value = 'AcmeSync setup';
  release(); await settle(); await settle();
  assert.equal(field(second, 'Page title').value, 'AcmeSync setup');
  assert.equal(field(second, 'Page path').value, 'guides/set-up-acmesync');
});

test('Publish to Wiki.js asks for a code when Wiki.js ended the session, then publishes', async () => {
  const u = ui();
  let answers = [{ needsCode: true }];
  const api = wikiApi({
    status: async () => ({ connected: true, host: 'wiki.example.com', method: 'password', twoStep: true }),
    publish: async (args) => { api.calls.push(['publish', args]); return answers.shift() || { id: 4, url: 'https://wiki.example.com/en/guides/vpn', title: args.title, updated: true }; },
    signInAgain: async (args) => {
      api.calls.push(['signInAgain', args]);
      if (args.code !== '123456') throw new Error('Wiki.js didn’t accept that code.');
      return { connected: true, needsCode: false };
    },
    defaults: async () => ({ path: 'guides/vpn', title: 'VPN', locale: 'en', published: null }),
  });
  u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  u.find(modal, 'Publish').listeners.click();
  await settle();
  const ask = u.root.children.at(-1);
  assert.match(ask.textContent, /Sign in to Wiki\.js again.*Wiki\.js ended your session/);
  const code = u.all(ask).find((n) => n['aria-label'] === 'Verification code');
  code.value = '000000';
  await u.find(ask, 'Sign in').listeners.click();
  assert.match(ask.textContent, /didn’t accept that code/);
  assert.equal(u.root.children.at(-1), ask, 'stays open to try again');
  code.value = '123456';
  await u.find(ask, 'Sign in').listeners.click();
  await settle(); await settle();
  assert.deepEqual(api.calls.filter(([name]) => name === 'publish').length, 2, 'publishes after signing in');
  assert.match(modal.textContent, /Updated “VPN” on Wiki\.js\./);

  // Cancelling goes back to the form and says why.
  answers = [{ needsCode: true }];
  u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const second = u.root.children.at(-1);
  u.find(second, 'Publish').listeners.click();
  await settle();
  u.click(u.find(u.root.children.at(-1), 'Cancel'));
  await settle();
  assert.equal(u.visible(u.find(second, 'Publish')), true);
  assert.match(second.textContent, /Publishing needs a code from your authenticator app/);
});

test('Accounts shows who is signed in to Wiki.js', async () => {
  const u = ui();
  const api = wikiApi({ status: async () => ({ connected: true, host: 'wiki.example.com', user: 'Casey Jones', method: 'password' }) });
  const accounts = u.context.makeAccountsSettings(api);
  await settle();
  const wikiRow = (node) => u.all(node).filter((n) => n.tag === 'button' && n.classList.contains('account-row')).find((n) => n.textContent.startsWith('Wiki.js'));
  const row = wikiRow(accounts.node);
  assert.match(row.textContent, /Wiki\.js.*Casey Jones/);
  assert.doesNotMatch(row.textContent, /Beta/, 'Wiki.js is no longer Beta');
  accounts.dispose();
  const keyed = u.context.makeAccountsSettings(wikiApi({ status: async () => ({ connected: true, host: 'wiki.example.com', user: '', method: 'apikey' }) }));
  await settle();
  assert.match(wikiRow(keyed.node).textContent, /wiki\.example\.com/);
  keyed.dispose();
});

test('Publish to Wiki.js prefills the path, warns before replacing a page edited on the wiki, and links to the page', async () => {
  const u = ui();
  let answers = [{ edited: { path: 'guides/reset-a-password', title: 'Reset a password', url: 'https://wiki.example.com/en/guides/it/reset',
    by: 'Jane Doe', when: `${new Date().getFullYear()}-10-20T12:00:00Z` } }];
  const api = wikiApi({
    status: async () => ({ connected: true, host: 'wiki.example.com', method: 'apikey' }),
    publish: async (args) => {
      api.calls.push(['publish', args]);
      api.wikiProgress({ guideId: 'guide-1', stage: 'upload', index: 1, count: 2, loaded: 10, total: 20 });
      return answers.shift() || { id: 4, url: 'https://wiki.example.com/en/guides/reset-a-password', title: args.title, updated: true };
    },
  });
  const done = u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'Reset a password' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const field = (label) => u.all(modal).find((n) => n.tag === 'input' && n['aria-label'] === label);
  assert.deepEqual([field('Page path').value, field('Page title').value, field('Language').value], ['guides/reset-a-password', 'Reset a password', 'en']);
  assert.match(modal.textContent, /The page will be at wiki\.example\.com\/en\/guides\/reset-a-password/);
  assert.match(modal.textContent, /No private details found|Blurred|private/);
  const publish = u.find(modal, 'Publish');
  assert.equal(publish.disabled, false);
  field('Page path').value = 'guides/it/reset';
  field('Page path').listeners.input();
  publish.listeners.click();
  await settle();
  // Asked first, with nothing replaced yet.
  const confirm = u.root.children.at(-1);
  assert.match(confirm.textContent, /This page was edited on the wiki by Jane Doe on Oct 20 since you last published\. Publishing will replace those edits\./);
  assert.match(confirm.textContent, /Wiki\.js keeps the edited version in the page history\./);
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.filter(([name]) => name === 'publish').map(([, args]) => args))),
    [{ guideId: 'guide-1', path: 'guides/it/reset', title: 'Reset a password', locale: 'en', published: true, startDate: '', endDate: '', tags: [], replace: false }]);
  // Open page shows the edits and leaves the question open.
  u.click(u.find(confirm, 'Open page'));
  assert.deepEqual(api.calls.at(-1), ['open', 'https://wiki.example.com/en/guides/it/reset']);
  assert.equal(u.root.children.at(-1), confirm);
  u.click(u.find(confirm, 'Publish anyway'));
  await settle(); await settle();
  assert.equal(api.calls.filter(([name]) => name === 'publish').at(-1)[1].replace, true);
  assert.match(modal.textContent, /Updated “Reset a password” on Wiki\.js\./);
  assert.match(modal.textContent, /https:\/\/wiki\.example\.com\/en\/guides\/reset-a-password/);
  u.click(u.find(modal, 'Open in browser'));
  assert.deepEqual(api.calls.at(-1), ['open', 'https://wiki.example.com/en/guides/reset-a-password']);
  u.click(u.find(modal, 'Done'));
  assert.equal(await done, true);

  // Saying no keeps the wiki's version and goes back to the form.
  answers = [{ conflict: { path: 'guides/shared', title: 'Shared' } }];
  u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'Reset a password' });
  await settle(); await settle();
  const second = u.root.children.at(-1);
  u.find(second, 'Publish').listeners.click();
  await settle();
  const ask = u.root.children.at(-1);
  assert.match(ask.textContent, /A page already exists at guides\/shared\. Replace it\?/);
  u.click(u.find(ask, 'Cancel'));
  await settle();
  assert.equal(api.calls.filter(([name]) => name === 'publish').at(-1)[1].replace, false);
  assert.equal(u.visible(u.find(second, 'Publish')), true);
});

test('Publish to BookStack picks the book the guide went to before, shows progress, and links to the page', async () => {
  const u = ui();
  const api = fakeApi();
  const listeners = new Set();
  api.publish = {
    status: async () => ({ connected: true, available: true, account: 'docs.example.com', site: 'https://docs.example.com' }),
    targets: async () => [{ id: 'book:1', name: 'Handbook' }, { id: 'chapter:4', name: 'Handbook › Backups' }],
    defaults: async () => ({ title: 'Back up AcmeSync', published: { id: 7, target: 'chapter:4', publishedAt: '2026-01-01T00:00:00Z' } }),
    onProgress: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    run: async (args) => {
      api.calls.push(['run', args]);
      for (const fn of listeners) fn({ service: 'bookstack', guideId: 'guide-1', stage: 'upload', index: 1, count: 2, loaded: 5, total: 10 });
      return { url: 'https://docs.example.com/link/7', title: args.title, updated: true };
    },
  };
  const done = u.context.showPublishToServiceDialog({ api, service: 'bookstack', guideId: 'guide-1', guideTitle: 'Back up [[Product]]' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const field = (label) => u.all(modal).find((n) => (n.tag === 'input' || n.tag === 'select') && n['aria-label'] === label);
  assert.equal(field('Page title').value, 'Back up AcmeSync', 'placeholders filled in');
  assert.equal(field('Book or chapter').value, 'chapter:4');
  assert.match(modal.textContent, /Published before\. Publishing again updates the same page\./);
  u.find(modal, 'Publish').listeners.click();
  await settle(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'run')[1])),
    { service: 'bookstack', guideId: 'guide-1', title: 'Back up AcmeSync', target: 'chapter:4', replace: false });
  assert.match(modal.textContent, /Updated “Back up AcmeSync” on BookStack\./);
  assert.doesNotMatch(modal.textContent, /null/, 'no empty line shown as "null"');
  u.click(u.find(modal, 'Open in browser'));
  assert.deepEqual(api.calls.at(-1), ['open', 'https://docs.example.com/link/7']);
  u.click(u.find(modal, 'Done'));
  assert.equal(await done, true);
});

test('closing Publish to a service while screenshots are checked waits for the check, so the editor reloads its blurs', async () => {
  const u = ui();
  const api = fakeApi();
  let finishCheck;
  api.redact.check = () => new Promise((resolve) => { finishCheck = resolve; });
  api.publish = {
    status: async () => ({ connected: true, available: true, account: 'docs.example.com' }),
    targets: async () => [{ id: 'book:1', name: 'Handbook' }],
    defaults: async () => ({ title: 'Guide', published: null }),
    onProgress: () => () => {},
  };
  let result = 'not yet';
  u.context.showPublishToServiceDialog({ api, service: 'bookstack', guideId: 'guide-1', guideTitle: 'Guide' }).then((changed) => { result = changed; });
  await settle(); await settle();
  u.click(u.find(u.root.children.at(-1), 'Cancel'));
  await settle();
  assert.equal(result, 'not yet', 'waits for the check');
  finishCheck({ checked: 1, added: 2, blurs: [], text: [], steps: 1 });
  await settle(); await settle();
  assert.equal(result, true, 'the blurs it added are reported');
});

test('Publish to GitLab Pages asks how long, and for the same public-content consent as GitHub Pages', async () => {
  const u = ui();
  const api = fakeApi();
  api.publish = {
    status: async () => ({ connected: true, available: true, account: '@casey', site: 'https://gitlab.com' }),
    defaults: async () => ({ title: 'Backups', published: { slug: 'a'.repeat(24), expiresAt: '2030-05-01T12:00:00Z', publishedAt: '2030-04-01T12:00:00Z' } }),
    onProgress: () => () => {},
    run: async (args) => { api.calls.push(['run', args]); return { url: 'https://casey.gitlab.io/stepforge-guides/g/aaa/', title: 'Backups', updated: true, live: true, expiresAt: '2030-05-31T12:00:00Z' }; },
  };
  u.context.showPublishToServiceDialog({ api, service: 'gitlab', guideId: 'guide-1', guideTitle: 'Backups' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /Shared guides are public\./);
  assert.match(modal.textContent, /This guide is already shared until/);
  assert.doesNotMatch(modal.textContent, /repository on GitHub/, 'GitLab’s files aren’t public, so the warning doesn’t say they are');
  const publish = u.find(modal, 'Publish');
  assert.equal(publish.disabled, true, 'not until the guide is understood to be public');
  const consent = u.all(modal).find((n) => n.tag === 'input' && n.type === 'checkbox');
  consent.checked = true;
  consent.listeners.change();
  assert.equal(publish.disabled, false);
  const days = u.all(modal).find((n) => n.tag === 'select' && n['aria-label'] === 'How long to keep the guide online');
  assert.equal(days.value, '7');
  days.value = '30';
  publish.listeners.click();
  await settle(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'run')[1])),
    { service: 'gitlab', guideId: 'guide-1', title: 'Backups', target: '', replace: false, days: 30 });
  assert.match(modal.textContent, /Until /);
});

test('Settings → GitLab Pages lists shared guides, extends them and stops sharing them', async () => {
  const u = ui();
  const api = fakeApi();
  let guides = [{ slug: 'a'.repeat(24), guideId: 'g1', title: 'Backups', publishedAt: '2030-01-01T00:00:00Z', expiresAt: new Date(Date.now() + 86400000).toISOString(), url: 'https://casey.gitlab.io/stepforge-guides/g/aaa/' }];
  api.publish = {
    status: async () => ({ connected: true, available: true, account: '@casey', site: 'https://gitlab.com' }),
    shared: async () => guides,
    extend: async (args) => { api.calls.push(['extend', args]); return guides; },
    unpublish: async (args) => { api.calls.push(['unpublish', args]); guides = []; return guides; },
    cancel: async () => ({ ok: true }),
  };
  api.library = { list: async () => ({ guides: [] }) };
  const accounts = u.context.makeAccountsSettings(api, { view: 'gitlab' });
  await settle(); await settle(); await settle();
  const panel = u.all(accounts.node).filter((n) => n.tag === 'fieldset').find((n) => /GitLab Pages/.test(n.children[0]?.textContent || ''));
  assert.match(panel.textContent, /Shared guides1 shared/);
  assert.match(panel.textContent, /Backups/);
  let menu = null;
  u.context.contextMenu = (x, y, items) => { menu = items; };
  u.find(panel, 'Extend').listeners.click({ currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) } });
  assert.deepEqual(JSON.parse(JSON.stringify(menu.map((item) => item.label))), ['Keep online for 1 day from now', 'Keep online for 7 days from now', 'Keep online for 30 days from now']);
  await menu[2].action();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'extend')[1])), { service: 'gitlab', slug: 'a'.repeat(24), days: 30 });
  u.find(panel, 'Remove').listeners.click();
  await settle();
  const confirm = u.root.children.at(-1);
  assert.match(confirm.textContent, /The page is removed from your GitLab Pages site/);
  u.click(u.find(confirm, 'Remove from the web'));
  await settle(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'unpublish')[1])), { service: 'gitlab', slug: 'a'.repeat(24) });
  assert.match(panel.textContent, /No guides are shared right now/);
  accounts.dispose();
});

test('Wiki.js settings choose whether new pages are published, their tags and language', async () => {
  const u = ui();
  const api = wikiApi({ status: async () => ({ connected: true, host: 'wiki.example.com', user: 'Casey Jones', method: 'password' }) });
  api.settings.saved.wikijs = { published: false, tags: ['how-to'], locale: 'en' };
  const panel = u.context.makeWikiJsSettings(api);
  await settle();
  const field = (label) => u.all(panel.node).find((n) => (n.tag === 'input' || n.tag === 'select') && n['aria-label'] === label);
  assert.deepEqual([field('New pages').value, field('Tags for new pages').value, field('Language for new pages').value], ['unpublished', 'how-to', 'en']);
  assert.match(panel.node.textContent, /Only people who can edit pages on the wiki can open the page/);

  field('New pages').value = 'published';
  field('New pages').listeners.change();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1))), ['settings:set', 'wikijs', { published: true, tags: ['how-to'], locale: 'en' }]);
  assert.match(panel.node.textContent, /Anyone who can read the wiki can open the page/);
  field('Tags for new pages').value = 'How-To, IT,, it ';
  field('Tags for new pages').listeners.change();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1)[2].tags)), ['how-to', 'it']);
  assert.equal(field('Tags for new pages').value, 'how-to, it');

  // A language Wiki.js wouldn't accept isn't saved.
  const saves = api.calls.length;
  field('Language for new pages').value = 'english';
  field('Language for new pages').listeners.change();
  await settle();
  assert.equal(api.calls.length, saves);
  assert.equal(field('Language for new pages').value, 'en');
  assert.match(panel.node.textContent, /Enter a language code such as en, de or pt-br\./);
  field('Language for new pages').value = 'PT-BR';
  field('Language for new pages').listeners.change();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1)[2])), { published: true, tags: ['how-to', 'it'], locale: 'pt-br' });

  // A second change made while the first is still saving keeps both.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const set = api.settings.set.bind(api.settings);
  api.settings.set = async (args) => { await gate; return set(args); };
  field('New pages').value = 'unpublished';
  field('New pages').listeners.change();
  field('Tags for new pages').value = 'vpn';
  field('Tags for new pages').listeners.change();
  release(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.at(-1)[2])), { published: false, tags: ['vpn'], locale: 'pt-br' });
  panel.dispose();
});

test('Publish to Wiki.js starts unpublished from the settings, sends the period and tags, and says when a page isn’t published', async () => {
  const u = ui();
  const api = wikiApi({
    status: async () => ({ connected: true, host: 'wiki.example.com', method: 'apikey' }),
    defaults: async () => ({ path: 'guides/vpn', title: 'VPN', locale: 'en', published: null, options: { published: false, startDate: '', endDate: '', tags: ['how-to'] } }),
    publish: async (args) => { api.calls.push(['publish', args]); return { id: 4, url: 'https://wiki.example.com/en/guides/vpn', title: args.title, updated: false, isPublished: args.published }; },
  });
  u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const field = (label) => u.all(modal).find((n) => (n.tag === 'input' || n.tag === 'select') && n['aria-label'] === label);
  const schedule = u.all(modal).find((n) => n.classList?.contains('wikijs-schedule'));
  assert.deepEqual([field('Visibility').value, field('Tags').value], ['unpublished', 'how-to']);
  assert.equal(u.visible(schedule), false, 'no publishing period for a page that isn’t published');
  assert.match(modal.textContent, /Only people who can edit pages on the wiki can open the page/);
  field('Visible from').value = '2026-12-01';
  field('Tags').value = 'how-to, VPN';
  await u.find(modal, 'Publish').listeners.click();
  await settle(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.filter(([name]) => name === 'publish').at(-1)[1])),
    { guideId: 'guide-1', path: 'guides/vpn', title: 'VPN', locale: 'en', published: false, startDate: '', endDate: '', tags: ['how-to', 'vpn'], replace: false });
  assert.match(modal.textContent, /Saved “VPN” on Wiki\.js, not published\./);

  // Published, with a period: the dates go along, and it reads as published.
  u.context.showPublishToWikiJsDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const second = u.root.children.at(-1);
  const field2 = (label) => u.all(second).find((n) => (n.tag === 'input' || n.tag === 'select') && n['aria-label'] === label);
  field2('Visibility').value = 'published';
  field2('Visibility').listeners.change();
  assert.equal(u.visible(u.all(second).find((n) => n.classList?.contains('wikijs-schedule'))), true);
  field2('Visible from').value = '2026-12-01';
  field2('Visible until').value = '2027-06-30';
  await u.find(second, 'Publish').listeners.click();
  await settle(); await settle();
  const sent = api.calls.filter(([name]) => name === 'publish').at(-1)[1];
  assert.deepEqual([sent.published, sent.startDate, sent.endDate], [true, '2026-12-01', '2027-06-30']);
  assert.match(second.textContent, /Published “VPN” to Wiki\.js\./);
  assert.doesNotMatch(second.textContent, /null/, 'no stray text when there’s no draft note');
});

function confluenceApi(overrides = {}) {
  const api = fakeApi();
  api.confluence = {
    status: async () => ({ connected: true, host: 'wiki.example.mil', space: { key: 'OPS', name: 'Operations', id: '1' }, parent: null }),
    onStatus: () => () => {},
    onProgress: () => () => {},
    spaces: async () => [{ key: 'OPS', name: 'Operations', id: '1' }],
    findPages: async (args) => { api.calls.push(['findPages', args]); return []; },
    published: async () => null,
    publish: async (args) => { api.calls.push(['publish', args]); return { id: '100', url: 'https://wiki.example.mil/display/OPS/VPN', title: 'VPN', updated: true }; },
    ...overrides,
  };
  return api;
}

test('Publish to Confluence warns before replacing a page edited there, says who and when, and can open it', async () => {
  const u = ui();
  const edited = { edited: { title: 'VPN', url: 'https://wiki.example.mil/display/OPS/VPN', by: 'Jane Doe', when: `${new Date().getFullYear()}-10-20T12:00:00Z` } };
  let answers = [edited];
  const api = confluenceApi({
    publish: async (args) => {
      api.calls.push(['publish', args]);
      return answers.shift() || { id: '100', url: 'https://wiki.example.mil/display/OPS/VPN', title: 'VPN', updated: true };
    },
  });
  u.context.showPublishToConfluenceDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const space = u.all(modal).find((n) => n.tag === 'select');
  space.value = 'OPS';
  space.listeners.change();
  u.find(modal, 'Publish').listeners.click();
  await settle();
  const confirm = u.root.children.at(-1);
  assert.match(confirm.textContent, /This page was edited in Confluence by Jane Doe on Oct 20 since you last published\. Publishing will replace those edits\./);
  assert.match(confirm.textContent, /Confluence keeps the edited version in the page history\./);
  u.click(u.find(confirm, 'Open page'));
  assert.deepEqual(api.calls.at(-1), ['open', 'https://wiki.example.mil/display/OPS/VPN']);
  assert.equal(u.root.children.at(-1), confirm, 'the question stays open');

  // Cancel keeps Confluence's version and goes back to the form.
  u.click(u.find(confirm, 'Cancel'));
  await settle();
  assert.equal(u.visible(u.find(modal, 'Publish')), true);
  assert.deepEqual(api.calls.filter(([name]) => name === 'publish').map(([, args]) => args.replace), [false]);

  // Publish anyway replaces it.
  answers = [edited];
  u.find(modal, 'Publish').listeners.click();
  await settle();
  u.click(u.find(u.root.children.at(-1), 'Publish anyway'));
  await settle(); await settle();
  assert.deepEqual(api.calls.filter(([name]) => name === 'publish').map(([, args]) => args.replace), [false, false, true]);
  assert.match(modal.textContent, /Updated “VPN” in Confluence\./);
});

test('Publish to Confluence picks the parent page: the default, a search, or the top of the space', async () => {
  const u = ui();
  const api = confluenceApi({
    status: async () => ({ connected: true, host: 'wiki.example.mil', space: { key: 'OPS', name: 'Operations', id: '1' }, parent: { id: '7', title: 'How-to guides' } }),
    spaces: async () => [{ key: 'DOC', name: 'Docs', id: '2' }, { key: 'OPS', name: 'Operations', id: '1' }],
    findPages: async (args) => { api.calls.push(['findPages', args]); return [{ id: '8', title: 'Runbooks' }]; },
  });
  u.context.showPublishToConfluenceDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const space = u.all(modal).find((n) => n.tag === 'select');
  const choose = (key) => { space.value = key; space.listeners.change(); };
  choose('OPS');
  assert.match(modal.textContent, /Parent page: How-to guides/);
  assert.match(modal.textContent, /The page goes under “How-to guides”\./);

  const search = u.all(modal).find((n) => n['aria-label'] === 'Search for a parent page');
  search.value = 'run';
  search.listeners.input();
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.deepEqual(JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'findPages'))), ['findPages', { spaceKey: 'OPS', query: 'run' }]);
  u.click(u.find(modal, 'Runbooks'));
  assert.match(modal.textContent, /The page goes under “Runbooks”\./);
  u.click(u.find(modal, 'Top of the space'));
  assert.match(modal.textContent, /The page goes at the top of Operations\./);

  // Another space starts at its top, unless it's the default space.
  choose('DOC');
  assert.match(modal.textContent, /The page goes at the top of Docs\./);
  choose('OPS');
  assert.match(modal.textContent, /The page goes under “How-to guides”\./);
  u.find(modal, 'Publish').listeners.click();
  await settle();
  const sent = JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'publish')[1]));
  assert.deepEqual([sent.parent, sent.parentPicked], [{ id: '7', title: 'How-to guides' }, false]);
});

test('a guide already published to the space keeps its page where it is unless another parent is picked', async () => {
  const u = ui();
  const api = confluenceApi({
    published: async () => ({ id: '100', spaceKey: 'OPS', url: 'https://wiki.example.mil/display/OPS/VPN', parent: { id: '8', title: 'Runbooks' }, publishedAt: '2026-10-01T10:00:00Z' }),
    findPages: async () => [{ id: '7', title: 'How-to guides' }],
  });
  u.context.showPublishToConfluenceDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const space = u.all(modal).find((n) => n.tag === 'select');
  space.value = 'OPS';
  space.listeners.change();
  assert.match(modal.textContent, /Parent page: Runbooks/);
  assert.match(modal.textContent, /Publishing again updates the page where it is\./);
  assert.equal(u.find(modal, 'Top of the space'), undefined, 'can’t be moved to the top from StepForge');

  const search = u.all(modal).find((n) => n['aria-label'] === 'Search for a parent page');
  search.value = 'how';
  search.listeners.input();
  await new Promise((resolve) => setTimeout(resolve, 350));
  u.click(u.find(modal, 'How-to guides'));
  assert.match(modal.textContent, /The page moves under “How-to guides”\./);
  u.find(modal, 'Publish').listeners.click();
  await settle();
  const sent = JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'publish')[1]));
  assert.deepEqual([sent.parent, sent.parentPicked], [{ id: '7', title: 'How-to guides' }, true]);
});

test('Publish waits for the guide’s last publish before it can be used, so its page isn’t moved to the default', async () => {
  const u = ui();
  let answer;
  const api = confluenceApi({
    status: async () => ({ connected: true, host: 'wiki.example.mil', space: { key: 'OPS', name: 'Operations', id: '1' }, parent: { id: '7', title: 'How-to guides' } }),
    published: () => new Promise((resolve) => { answer = resolve; }),
  });
  u.context.showPublishToConfluenceDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const space = u.all(modal).find((n) => n.tag === 'select');
  space.value = 'OPS';
  space.listeners.change();
  const publish = u.find(modal, 'Publish');
  assert.equal(publish.disabled, true, 'not until StepForge knows where the page is');
  answer({ id: '100', spaceKey: 'OPS', url: 'https://wiki.example.mil/display/OPS/VPN', parent: { id: '8', title: 'Runbooks' }, publishedAt: '2026-10-01T10:00:00Z' });
  await settle(); await settle();
  assert.equal(publish.disabled, false);
  assert.match(modal.textContent, /Parent page: Runbooks/);
  publish.listeners.click();
  await settle();
  const sent = JSON.parse(JSON.stringify(api.calls.find(([name]) => name === 'publish')[1]));
  assert.deepEqual([sent.parent, sent.parentPicked], [{ id: '8', title: 'Runbooks' }, false]);
});

test('if the guide’s last publish can’t be read, Publish still works and doesn’t ask to move the page', async () => {
  const u = ui();
  const api = confluenceApi({
    status: async () => ({ connected: true, host: 'wiki.example.mil', space: { key: 'OPS', name: 'Operations', id: '1' }, parent: { id: '7', title: 'How-to guides' } }),
    published: async () => { throw new Error('unreadable'); },
  });
  api.library = { list: async () => { throw new Error('no library'); } };
  u.context.showPublishToConfluenceDialog({ api, guideId: 'guide-1', guideTitle: 'VPN' });
  await settle(); await settle();
  const modal = u.root.children.at(-1);
  const space = u.all(modal).find((n) => n.tag === 'select');
  space.value = 'OPS';
  space.listeners.change();
  const publish = u.find(modal, 'Publish');
  assert.equal(publish.disabled, false);
  publish.listeners.click();
  await settle();
  assert.equal(api.calls.find(([name]) => name === 'publish')[1].parentPicked, false);
});

test('without a name or date, the edited warning still reads cleanly', async () => {
  const u = ui();
  const api = confluenceApi();
  const answer = u.context.confirmReplaceEdits(api, { url: '', by: '', when: '' }, { where: 'in Confluence', history: 'Kept in history.' });
  const confirm = u.root.children.at(-1);
  assert.match(confirm.textContent, /^Page edited since you published.*This page was edited in Confluence since you last published\. Publishing will replace those edits\./);
  assert.equal(u.find(confirm, 'Open page'), undefined, 'no page to open');
  u.click(u.find(confirm, 'Publish anyway'));
  assert.equal(await answer, true);
});

test('Publish to Wiki.js before signing in points to Settings → Accounts', async () => {
  const u = ui();
  let opened = 0;
  const done = u.context.showPublishToWikiJsDialog({ api: wikiApi(), guideId: 'g', guideTitle: 'G', onOpenAccounts: () => { opened += 1; } });
  await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /Settings → Accounts → Wiki\.js/);
  u.click(u.find(modal, 'Set up Wiki.js'));
  assert.equal(opened, 1);
  assert.equal(await done, false);
});

test('Export marks the Confluence format as Beta', async () => {
  const u = ui();
  u.context.window.StepForgeDialogs.showExportDialog({
    formats: [{ id: 'pdf', label: 'PDF', description: 'A document.' }, { id: 'confluence', label: 'Confluence', description: 'A Confluence page.', badge: 'Beta' }],
    defaultFormat: 'pdf',
    onLoadDefaults: async () => ({}),
  });
  const modal = u.root.children.at(-1);
  const format = u.all(modal).find((n) => n.tag === 'select');
  assert.deepEqual(format.children.map((o) => o.textContent), ['PDF', 'Confluence (Beta)']);
  const desc = u.all(modal).find((n) => n.classList?.contains('export-format-desc'));
  assert.equal(u.all(desc).some((n) => n.classList?.contains('beta-badge')), false);
  format.value = 'confluence';
  format.listeners.change();
  assert.equal(u.all(desc).find((n) => n.classList?.contains('beta-badge'))?.textContent, 'Beta');
  assert.match(desc.textContent, /A Confluence page\./);

  const { FORMAT_INFO } = require('../../exporters');
  assert.deepEqual(Object.keys(FORMAT_INFO).filter((id) => FORMAT_INFO[id].badge === 'Beta'), ['confluence']);
});

test('the guide menus list signed-in publishing services directly, and the rest under Publish to the web', async () => {
  const connected = new Set(['confluence', 'bookstack']);
  const status = (id) => async () => ({ connected: connected.has(id), repo: '' });
  const stepforge = { github: { status: async () => ({ connected: true, repo: '', needsSignIn: false }) },
    confluence: { status: status('confluence') }, wikijs: { status: status('wikijs') },
    publish: { status: async ({ service }) => ({ connected: connected.has(service) }) } };
  const context = vm.createContext({ ...rendererI18n(), window: { stepforge }, document: { addEventListener() {} } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/util.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/publishing.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/app.js'), 'utf8').replace('\nboot();', '\n'), context);
  let items = null;
  context.contextMenu = (x, y, list) => { items = list; };
  const opened = [];
  context.showPublishToWikiJsDialog = async (args) => { opened.push(args.guideId); return false; };
  const app = Object.create(context.window.StepForgeApp.prototype);
  app.state = { view: 'library', library: { guideFolders: {}, folders: [] } };
  app.editor = { guideId: null };
  await app.guideContextMenu({ clientX: 0, clientY: 0 }, { guideId: 'g1', title: 'Guide' });
  const plain = (list) => JSON.parse(JSON.stringify(list.map((item) => [item.label, item.badge ?? null])));
  const publishing = items.filter((item) => /^Publish to /.test(item.label));
  assert.deepEqual(plain(publishing), [['Publish to Confluence', 'Beta'], ['Publish to BookStack', null], ['Publish to the web', null]]);
  // GitHub without a repository isn't ready to publish yet, so it stays in the submenu.
  const web = publishing[2].submenu;
  assert.deepEqual(plain(web), [['Publish to GitHub Pages', null], ['Publish to Wiki.js', null], ['Publish to Notion', 'Beta'],
    ['Publish to SharePoint', 'Beta'], ['Publish to GitLab Pages', null], ['Publish to Zendesk', 'Beta']]);
  await web[1].action();
  assert.deepEqual(opened, ['g1']);
  // Signed in everywhere: everything is in the menu itself, with no submenu.
  for (const id of ['wikijs', 'notion', 'sharepoint', 'gitlab', 'zendesk']) connected.add(id);
  stepforge.github.status = async () => ({ connected: true, repo: 'octo/guides', needsSignIn: false });
  assert.equal((await app.publishMenuItems('g1', 'Guide')).some((item) => item.submenu), false);

  // The menu draws the badge as the same chip Settings uses.
  const appended = [];
  const ui2 = ui();
  ui2.context.document.querySelectorAll = () => [];
  ui2.context.document.body = { append: (node) => appended.push(node) };
  ui2.context.innerWidth = 1000; ui2.context.innerHeight = 800;
  ui2.context.contextMenu(0, 0, [{ label: 'Publish to Confluence', badge: 'Beta', action() {} }]);
  const chip = ui2.all(appended[0]).find((n) => n.classList?.contains('beta-badge'));
  assert.ok(chip && chip.classList.contains('settings-chip'));
});

// Guide quality checks (app/renderer/quality.js) sit at the top of the
// Export and Publish dialogs. A finding is a button: the dialog closes and
// the caller jumps to it. Nothing is blocked.
const qualityFinding = { kind: 'title', stepId: 'step-2', stepNumber: '2', detail: 'empty' };

test('the Publish dialog lists quality findings, and clicking one closes it and reports which', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  api.guide = { quality: async (args) => { api.calls.push(['quality', args]); return [qualityFinding]; } };
  const shown = [];
  const done = u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'G', onShowFinding: (f) => shown.push(f) });
  await settle();
  await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /1 thing to check before sharing/);
  assert.match(modal.textContent, /Shared guides are public\./, 'the rest of the dialog is still there');
  u.click(u.find(modal, 'No title'));
  assert.deepEqual(JSON.parse(JSON.stringify(shown)), [qualityFinding]);
  assert.equal(u.root.children.includes(modal), false, 'the dialog closed');
  assert.equal(await done, false);
});

test('the quality findings go away once publishing starts', async () => {
  const u = ui();
  const api = fakeApi({ connected: true, login: 'octo', repo: 'octo/guides', pagesReady: true });
  api.guide = { quality: async () => [qualityFinding] };
  u.context.showPublishToWebDialog({ api, guideId: 'guide-1', guideTitle: 'G' });
  await settle();
  await settle();
  const modal = u.root.children.at(-1);
  const consent = u.all(modal).find((n) => n.tag === 'input' && n.type === 'checkbox');
  consent.checked = true;
  consent.listeners.change();
  await u.find(modal, 'Publish').listeners.click();
  assert.doesNotMatch(modal.textContent, /to check before sharing/);
});

test('Export shows quality findings above the options, and a clicked one closes the dialog without exporting', async () => {
  const u = ui();
  const shown = [];
  const done = u.context.window.StepForgeDialogs.showExportDialog({
    formats: [{ id: 'pdf', label: 'PDF' }],
    defaultFormat: 'pdf',
    onLoadDefaults: async () => ({}),
    onExport: async () => { throw new Error('should not export'); },
    quality: [qualityFinding, { kind: 'placeholder', stepId: null, stepNumber: null, names: ['Team'] }],
    onShowFinding: (f) => shown.push(f),
  });
  await settle();
  const modal = u.root.children.at(-1);
  assert.match(modal.textContent, /2 things to check before sharing · you can still export as it is/);
  u.click(u.find(modal, '[[Team]] has no value'));
  assert.deepEqual(JSON.parse(JSON.stringify(shown)), [{ kind: 'placeholder', stepId: null, stepNumber: null, names: ['Team'] }]);
  assert.equal(await done, false);
});

test('Find private details with nothing found does not ask to check blurs', async () => {
  for (const blurs of [[], [{ stepId: 's1', annotationId: 'a1', kind: 'email', stepNumber: 1 }]]) {
    const u = ui();
    const api = fakeApi();
    api.redact.check = async () => ({ checked: 1, added: blurs.length, blurs, text: [], steps: blurs.length });
    u.context.showPrivacyDialog({ api, guideId: 'guide-1' });
    await settle(); await settle();
    const modal = u.root.children.at(-1);
    const note = u.all(modal).find((n) => n.tag === 'p' && /Blurs are drawn into every export/.test(n.textContent));
    assert.equal(u.visible(note), blurs.length > 0, `${blurs.length} blurs`);
    if (!blurs.length) assert.match(modal.textContent, /No private details found\..*Nothing to review\./);
  }
});
