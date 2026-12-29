'use strict';

(() => {
let settingsDialogCount = 0;

/**
 * Small modal factories used by the renderer. They stay intentionally plain:
 * a modal title, a few form rows, and action buttons. No decorative clutter.
 */

function labeledRow(labelText, control, { stacked = false } = {}) {
  const label = el('label', {}, labelText);
  labelControl(label, control);
  return el(stacked ? 'div.form-row.stacked' : 'div.form-row', {},
    label,
    control
  );
}

function makeInput(value = '', type = 'text', attrs = {}) {
  return el('input', { type, value, ...attrs });
}

function makeSelect(value, options) {
  return el('select', {},
    options.map((opt) => el('option', { value: opt.value, selected: opt.value === value }, opt.label))
  );
}

// Review dates (core/review.js, loaded with a script tag before this file).
const review = window.StepForgeReview;

const AI_GUIDE_URL = 'https://github.com/Twest2/StepForge/blob/main/docs/getting_started_with_ai.md';

// Settings → Exports → Code theme. Mirrors CODE_THEME_CHOICES in
// core/code-highlight.js (a unit test keeps the two in step).
const CODE_THEME_CHOICES = [
  { value: 'atom-one-dark', label: 'Atom One Dark' },
  { value: 'atom-one-light', label: 'Atom One Light' },
  { value: 'github-light', label: 'GitHub Light' },
  { value: 'github-dark', label: 'GitHub Dark' },
  { value: 'dracula', label: 'Dracula' },
  { value: 'monokai', label: 'Monokai' },
  { value: 'solarized-light', label: 'Solarized Light' },
  { value: 'nord', label: 'Nord' },
  { value: 'plain', label: t('Plain (no highlighting)') },
];

const HOTKEY_LABELS = {
  CommandOrControl: 'Ctrl',
  Control: 'Ctrl',
  Command: 'Cmd',
  Alt: 'Alt',
  Shift: 'Shift',
  Super: 'Super',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
  Space: 'Space',
  Escape: 'Esc',
  Return: 'Enter',
};

function hotkeyLabel(part) {
  if ((part === 'CommandOrControl' || part === 'CmdOrCtrl') && document.body.classList.contains('platform-mac')) return 'Cmd';
  return HOTKEY_LABELS[part] || part;
}

/** Turn a keydown event into accelerator parts, or null if it's a bare modifier. */
function hotkeyFromEvent(e) {
  const modifiers = [];
  if (e.ctrlKey || e.metaKey) modifiers.push('CommandOrControl');
  if (e.altKey) modifiers.push('Alt');
  if (e.shiftKey) modifiers.push('Shift');

  const { key } = e;
  if (key === 'Control' || key === 'Meta' || key === 'Alt' || key === 'Shift') {
    return { modifiers, key: null };
  }

  const SPECIAL_KEYS = {
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Escape: 'Escape',
    Enter: 'Return',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
  };

  let keyName = SPECIAL_KEYS[key];
  if (!keyName) {
    if (/^[a-zA-Z0-9]$/.test(key)) keyName = key.toUpperCase();
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) keyName = key;
    else return { modifiers, key: null };
  }
  return { modifiers, key: keyName };
}

/**
 * A "press to record" shortcut field, styled like a row of keycaps. Exposes
 * a `.value` getter/setter holding an Electron accelerator string (e.g.
 * "CommandOrControl+Shift+1"), so it slots in like a text input.
 */
function makeHotkeyInput(value = '') {
  let current = value || '';

  const keys = el('div.hotkey-keys');
  const clearBtn = el('button.hotkey-clear', {
    type: 'button',
    title: t('Clear shortcut'),
    onClick: (e) => {
      e.stopPropagation();
      current = '';
      render();
      wrap.dispatchEvent(new Event('change'));
    },
  }, '×');

  const wrap = el('div.hotkey-input', { tabindex: '0', role: 'button', title: t('Click, then press a key combination') },
    keys, clearBtn);

  function renderKeys(parts) {
    keys.replaceChildren();
    parts.forEach((part, i) => {
      if (i > 0) keys.append(el('span.hotkey-sep', {}, '+'));
      keys.append(el('kbd', {}, hotkeyLabel(part)));
    });
  }

  function render() {
    if (wrap.classList.contains('recording')) {
      keys.replaceChildren(el('span.hotkey-placeholder', {}, t('Press a key combination…')));
      clearBtn.hidden = true;
      return;
    }
    if (!current) {
      keys.replaceChildren(el('span.hotkey-placeholder', {}, t('Click to set shortcut')));
      clearBtn.hidden = true;
      return;
    }
    renderKeys(current.split('+').filter(Boolean));
    clearBtn.hidden = false;
  }

  // While recording, a window-level capturing listener intercepts keydown
  // before the modal's own Escape handler can see it (capture order is
  // window -> document -> ... -> target), so Escape cancels recording
  // instead of closing the whole dialog.
  let recordingKeyHandler = null;

  wrap.addEventListener('focus', () => {
    wrap.classList.add('recording');
    render();
    recordingKeyHandler = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        wrap.blur();
        return;
      }
      const { modifiers, key } = hotkeyFromEvent(e);
      if (key) {
        current = [...modifiers, key].join('+');
        wrap.blur();
        wrap.dispatchEvent(new Event('change'));
      } else if (modifiers.length) {
        renderKeys([...modifiers, '…']);
      } else {
        render();
      }
    };
    window.addEventListener('keydown', recordingKeyHandler, true);
  });
  wrap.addEventListener('blur', () => {
    wrap.classList.remove('recording');
    if (recordingKeyHandler) {
      window.removeEventListener('keydown', recordingKeyHandler, true);
      recordingKeyHandler = null;
    }
    render();
  });

  Object.defineProperty(wrap, 'value', {
    get() { return current; },
    set(v) { current = v || ''; render(); },
  });

  render();
  return wrap;
}

/**
 * "Move to" for a step: pick the place (after which step) and the level
 * there. `positions` is [{ value, label, current?, levels: [{ value, label }] }];
 * resolves { gap, depth } (the chosen values) or null.
 */
function showMoveStepDialog({ title = t('Move step'), hint = '', positions = [], currentDepth = 0 } = {}) {
  return new Promise((resolve) => {
    const where = el('select', {}, positions.map((p) => el('option', { value: p.value }, p.current ? t('{place} (current place)', { place: p.label }) : p.label)));
    const level = el('select', {});
    const fillLevels = () => {
      const position = positions.find((p) => p.value === where.value) || positions[0];
      clearNode(level);
      for (const l of position.levels) level.append(el('option', { value: l.value }, l.label));
      // Keep the step's present level where the new place allows it.
      const keep = position.levels.reduce((best, l) => (Math.abs(l.depth - currentDepth) < Math.abs(best.depth - currentDepth) ? l : best), position.levels[0]);
      if (keep) level.value = keep.value;
    };
    const current = positions.find((p) => p.current) || positions[0];
    if (current) where.value = current.value;
    where.addEventListener('change', fillLevels);
    fillLevels();

    const done = (value) => { close(); resolve(value); };
    const { close } = openModal({
      title,
      body: el('div', {},
        hint ? el('div.muted', { style: { marginBottom: '8px' } }, hint) : null,
        labeledRow(t('Place'), where),
        labeledRow(t('Level'), level),
      ),
      footer: [
        el('button', { onClick: () => done(null) }, t('Cancel')),
        el('button.primary', { onClick: () => done({ gap: where.value, depth: level.value }) }, t('Move')),
      ],
      onClose: () => resolve(null),
    });
    setTimeout(() => where.focus(), 0);
  });
}

async function promptText({
  title,
  label = t('Value'),
  value = '',
  placeholder = '',
  multiline = false,
  onInput = null,
  confirmLabel = t('OK'),
} = {}) {
  return new Promise((resolve) => {
    const field = multiline
      ? el('textarea', { rows: 6, placeholder }, value)
      : el('input', { type: 'text', value, placeholder, style: { flex: 1, minWidth: 0 } });

    const { close, requestDismiss } = openModal({
      title,
      body: labeledRow(label, field, { stacked: multiline }),
      footer: [
        el('button', { onClick: () => requestDismiss() }, t('Cancel')),
        el('button.primary', { onClick: () => { close(); resolve(field.value); } }, confirmLabel),
      ],
      isDirty: unsavedChanges(() => field.value),
      onClose: () => resolve(null),
    });

    field.addEventListener('keydown', (e) => {
      if (multiline && e.key === 'Enter') {
        // Let the textarea keep the Enter key for a new line.
        e.stopPropagation();
        return;
      }
      if (!multiline && e.key === 'Enter') {
        e.preventDefault();
        close();
        resolve(field.value);
      }
    });
    field.addEventListener('input', () => {
      if (typeof onInput === 'function') onInput(field.value);
    });

    // Select the prefilled value so typing replaces it. Now, not on a timer:
    // a late select() would swallow what was already typed (openModal focused the field).
    field.select();
  });
}

function showQuickActions({ query = '', commands = [], searchFn, onOpenItem, onClose } = {}) {
  return new Promise((resolve) => {
    const input = el('input', {
      type: 'search',
      value: query,
      placeholder: t('Search guides, steps, and commands'),
      autocomplete: 'off',
      spellcheck: false,
    });
    const results = el('div.qa-results');
    const hint = el('div.muted', {}, t('Type to search, arrows to move, Enter to open.'));
    let items = [];
    let active = 0;

    function updateActiveItem() {
      [...results.children].forEach((row, idx) => row.classList.toggle('active', idx === active));
    }

    function renderItems() {
      clearNode(results);
      if (!items.length) {
        results.append(el('div.muted', { style: { padding: '8px 2px' } }, t('No matches.')));
        return;
      }
      items.forEach((item, idx) => {
        results.append(el('div.qa-item', {
          className: `qa-item${idx === active ? ' active' : ''}`,
          onMouseenter: () => { active = idx; updateActiveItem(); },
          onClick: () => choose(idx),
        },
        el('div', {},
          el('div', { style: { fontWeight: 600 } }, item.label),
          item.description ? el('div.snippet', {}, item.description) : null,
        ),
        // Search results say what they are; commands need no label.
        item.kind === 'guide' || item.kind === 'step' ? el('span.kind', {}, item.kind === 'guide' ? t('Guide') : t('Step')) : null));
      });
    }

    function choose(idx = active) {
      const item = items[idx];
      if (!item) return;
      close();
      if (item.action) item.action();
      if (onOpenItem) onOpenItem(item);
      resolve(item);
    }

    async function refresh() {
      const q = input.value.trim();
      const commandMatches = commands.filter((cmd) => {
        if (!q) return true;
        const needle = q.toLowerCase();
        return `${cmd.label} ${cmd.description || ''}`.toLowerCase().includes(needle);
      }).map((cmd) => ({ ...cmd, kind: cmd.kind || 'cmd' }));
      const searchResults = q && searchFn ? await searchFn(q) : [];
      items = [...commandMatches, ...searchResults];
      if (active >= items.length) active = 0;
      renderItems();
    }

    const { close } = openModal({
      title: t('Quick actions'),
      body: el('div.quick-actions', {},
        input,
        hint,
        results,
      ),
      wide: true, // no footer: × and Escape close it
      onClose: () => {
        if (onClose) onClose();
        resolve(null);
      },
    });

    const debounced = debounce(refresh, 60);
    input.addEventListener('input', debounced);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.max(0, Math.min(items.length - 1, active + 1)); updateActiveItem(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); updateActiveItem(); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); resolve(null); }
    });

    refresh();
    setTimeout(() => input.focus(), 0);
  });
}

/**
 * Ctrl+H. `find({ query, replacement, caseSensitive, wholeWord })` resolves to
 * { matches, truncated } (see core/find-replace.js); `replace(matches,
 * replacement)` replaces the ticked ones and resolves to how many it replaced.
 * Matches the replacement cannot go into (`blocked`) are listed but locked.
 */
function showFindReplace({ stepNumbers = {}, find, replace } = {}) {
  return new Promise((resolve) => {
    const query = el('input', { type: 'search', placeholder: t('Find'), autocomplete: 'off', spellcheck: false });
    const replacement = el('input', { type: 'text', placeholder: t('Replace with'), autocomplete: 'off', spellcheck: false });
    const matchCase = el('input', { type: 'checkbox' });
    const wholeWord = el('input', { type: 'checkbox' });
    const summary = el('span.muted');
    const list = el('div.qa-results.fr-results');
    const replaceButton = el('button.primary', { disabled: true }, t('Replace'));
    let matches = [];
    let unticked = new Set(); // ids the user unticked; everything else is ticked
    let lastSearch = '';
    let token = 0;
    let busy = false;
    // True from the moment Find, Replace or an option changes until the search
    // for exactly those inputs comes back: the listed matches (and which of
    // them the replacement can go into) belong to the old inputs meanwhile.
    let stale = false;

    const chosen = () => matches.filter((m) => !m.blocked && !unticked.has(m.id));

    function updateSummary() {
      const n = chosen().length;
      const blocked = matches.filter((m) => m.blocked).length;
      summary.textContent = !query.value ? t('Type something to find.')
        : stale ? t('Searching…')
          : !matches.length ? t('No matches.')
            : blocked ? tn(matches.length, '{count} match, {selected} selected, {blocked} cannot take this replacement.',
              '{count} matches, {selected} selected, {blocked} cannot take this replacement.', { selected: n, blocked })
              : tn(matches.length, '{count} match, {selected} selected.', '{count} matches, {selected} selected.', { selected: n });
      replaceButton.disabled = busy || stale || n === 0;
      replaceButton.textContent = n ? t('Replace {count}', { count: n }) : t('Replace');
    }

    function renderList(truncated) {
      clearNode(list);
      for (const m of matches) {
        const box = el('input', { type: 'checkbox', checked: !m.blocked && !unticked.has(m.id), disabled: Boolean(m.blocked) });
        box.addEventListener('change', () => {
          if (box.checked) unticked.delete(m.id); else unticked.add(m.id);
          updateSummary();
        });
        list.append(el('label.qa-item.fr-item', { title: m.blocked || '' },
          box,
          el('div', {},
            el('div.snippet', {}, el('b', {}, t('Step {number}', { number: stepNumbers[m.stepId] || m.stepIndex + 1 })), ` · ${m.where}`),
            el('div', {}, m.before, el('mark', {}, m.matched), m.after),
            m.blocked ? el('div.muted', {}, m.blocked) : null,
          )));
      }
      if (truncated) list.append(el('div.muted', { style: { padding: '8px 2px' } }, t('Showing the first {count} matches. Narrow the search to see the rest.', { count: matches.length })));
      updateSummary();
    }

    /** The inputs changed: drop any search in flight and lock Replace until the new one is back. */
    function invalidate() {
      token += 1;
      stale = true;
      updateSummary();
    }

    async function refresh() {
      const mine = ++token;
      stale = true;
      const search = JSON.stringify([query.value, matchCase.checked, wholeWord.checked]);
      if (search !== lastSearch) { unticked = new Set(); lastSearch = search; }
      let result = { matches: [], truncated: false };
      if (query.value) {
        try {
          result = await find({
            query: query.value, replacement: replacement.value,
            caseSensitive: matchCase.checked, wholeWord: wholeWord.checked,
          });
        } catch { /* keep the empty result; the next keystroke retries */ }
      }
      if (mine !== token) return;
      matches = result.matches;
      stale = false;
      renderList(result.truncated);
    }

    async function doReplace() {
      const picked = chosen();
      if (!picked.length || busy || stale) return;
      busy = true;
      updateSummary();
      try {
        await replace(picked.map((m) => ({
          id: m.id, stepId: m.stepId, path: m.path, node: m.node, start: m.start, end: m.end, matched: m.matched, kind: m.kind,
        })), replacement.value);
        close();
        resolve(true);
      } catch (err) {
        busy = false;
        summary.textContent = t('Could not replace: {error}', { error: (err && err.message) || err });
      }
    }

    const { close } = openModal({
      title: t('Find and replace'),
      wide: true,
      body: el('div.quick-actions', {},
        query,
        el('div', { style: { height: '8px' } }),
        replacement,
        el('div.form-row', { style: { gap: '16px', margin: '8px 0' } },
          el('label', {}, matchCase, ' ', t('Match case')),
          el('label', {}, wholeWord, ' ', t('Whole word')),
          summary),
        list,
        el('div.muted', { style: { marginTop: '8px' } },
          t('Searches step titles and descriptions, text, code and table blocks, and annotation labels. Screenshots are not changed. Ctrl+Z undoes the whole replacement.')),
      ),
      footer: [
        el('button', { onClick: () => { close(); resolve(false); } }, t('Close')),
        replaceButton,
      ],
      onClose: () => resolve(false),
    });

    const debounced = debounce(refresh, 120);
    for (const field of [query, replacement]) field.addEventListener('input', () => { invalidate(); return debounced(); });
    for (const box of [matchCase, wholeWord]) box.addEventListener('change', () => { invalidate(); return refresh(); });
    replaceButton.addEventListener('click', doReplace);
    query.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); refresh(); } });
    replacement.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doReplace(); } });

    updateSummary();
    setTimeout(() => query.focus(), 0);
  });
}

/**
 * What an available update offers: the version, how to install it on this
 * computer, and its buttons. For Chocolatey, APT, DNF and Homebrew installs
 * that is a command to copy; a Microsoft Store install gets its Store page
 * instead of a download. Settings → About and the "Update available" dialog
 * both show it.
 */
function updateAvailableContent(api, result, { openLink }) {
  const commandRow = (command) => {
    const copy = el('button.primary', { type: 'button' }, t('Copy'));
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(command); } catch { return; } // it can still be selected
      copy.textContent = t('Copied');
      setTimeout(() => { copy.textContent = t('Copy'); }, 1500);
    });
    return el('div.update-command', {}, el('code', {}, command), copy);
  };

  // The Store installs the update; this only opens StepForge's Store page.
  const storeButton = () => {
    const button = el('button.primary', { type: 'button' }, t('Open Microsoft Store'));
    const note = el('div.setting-desc.update-now-note', {});
    button.addEventListener('click', async () => {
      note.textContent = '';
      note.classList.remove('error');
      let outcome;
      try {
        outcome = await api.app.openStore();
      } catch {
        outcome = null;
      }
      if (!outcome || !outcome.ok) {
        note.textContent = t('Couldn’t open the Microsoft Store. Open it from the Start menu, then choose Library → Get updates.');
        note.classList.add('error');
      }
    });
    return { button, note };
  };

  const title = el('div.update-status-title', {}, t('Version {version} is available', { version: result.latestVersion }));
  const desc = el('div', {},
    el('div.setting-desc', {}, `${t('You have {version}.', { version: result.currentVersion })} ${result.hint || ''}`),
    result.command ? commandRow(result.command) : null);
  if (result.store) {
    const store = storeButton();
    return [title, desc, el('div.settings-actions', {}, store.button), store.note];
  }
  // With a command to copy, downloading stays available as the secondary action.
  const download = el(result.command ? 'button' : 'button.primary', { type: 'button', onClick: openLink(result.releaseUrl) }, t('View release and download'));
  return [title, desc, el('div.settings-actions', {}, download)];
}

/**
 * "Update available" next to StepForge in the top bar: the new release's
 * notes (its GitHub release text, Markdown) and the buttons to install it.
 * The notes are sanitized like a description; links open in the browser.
 */
function showUpdateDialog(api, result) {
  const openLink = (url) => () => { void api.shell.openExternal({ url }).catch(() => {}); };
  const [, desc, actions, note] = updateAvailableContent(api, result, { openLink });
  const notes = el('div.update-notes', {});
  notes.innerHTML = window.StepForgeSanitize.sanitizeHtml(window.StepForgeMarkdown.render(result.notes || ''));
  notes.addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (!link) return;
    e.preventDefault();
    if (/^https?:/i.test(link.href)) openLink(link.href)();
  });
  openModal({
    title: t('Version {version} is available', { version: result.latestVersion }),
    body: el('div', {}, desc, note || null, notes),
    footer: [actions],
    wide: true,
  });
}

/**
 * Settings → About "Check for updates". The check runs in the main process
 * (app/update-check.js); what an update offers is updateAvailableContent.
 */
function makeUpdateCheck(api, { openLink }) {
  const updateStatus = el('div.update-status', { role: 'status', 'aria-live': 'polite' });
  const checkUpdatesBtn = el('button', { type: 'button' }, t('Check for updates'));

  checkUpdatesBtn.addEventListener('click', async () => {
    setButtonLoading(checkUpdatesBtn, true, t('Checking…'));
    clearNode(updateStatus);
    updateStatus.className = 'update-status';
    let result;
    try {
      result = await api.app.checkForUpdates();
    } catch {
      result = { status: 'error', message: t('Couldn’t check for updates. Try again later.') };
    } finally {
      setButtonLoading(checkUpdatesBtn, false);
    }
    if (result.status === 'update-available') {
      updateStatus.classList.add('available');
      updateStatus.append(...updateAvailableContent(api, result, { openLink }));
    } else if (result.status === 'up-to-date') {
      updateStatus.classList.add('current');
      updateStatus.append(el('div.update-status-title', {}, t('You’re up to date')),
        el('div.setting-desc', {}, t('Version {version} is the latest release.', { version: result.currentVersion })));
    } else {
      updateStatus.classList.add('error');
      updateStatus.append(el('div.setting-desc', {}, result.message || t('Couldn’t check for updates.')));
      checkUpdatesBtn.textContent = t('Try again');
    }
  });
  return { checkUpdatesBtn, updateStatus };
}

/**
 * Settings → Guide storage: the warning for a library, or a pending move, in
 * a folder that OneDrive, Dropbox, Google Drive or Nextcloud syncs
 * (`syncedBy` from storage:status, app/synced-folders.js). Null when there's
 * nothing to warn about.
 */
function storageWarning(info) {
  const syncedBy = (info && info.syncedBy) || {};
  const service = info && info.pending ? syncedBy.pending : syncedBy.current;
  if (!service) return null;
  return {
    title: info.pending ? t('The folder you chose is in a folder that {service} syncs', { service })
      : t('Your guides are in a folder that {service} syncs', { service }),
    text: t('{service} uploads every guide and screenshot in it, even with StepForge’s sync turned off, and the two can get in each other’s way if you use both. Choose a folder {service} doesn’t sync. To keep guides in step across computers, use StepForge’s own sync in Settings → Accounts.', { service }),
  };
}

function showSettingsDialog({
  api,
  settings,
  placeholders = {},
  onSettingsChanged = null,
  onPublishToWeb = null,
  flushEdits = null,
  section: initialSection = 'general',
  highlightSupport = false,
} = {}) {
  return new Promise((done) => {
    // Keep remote updates out of the open placeholder list while it is being edited.
    api.cloud?.setSettingsOpen?.(true);
    const form = el('form', { className: 'settings-form', noValidate: true });
    const saveError = el('span.settings-save-error.setting-desc.error', { role: 'alert', hidden: true });
    const showSaveError = (message) => {
      saveError.hidden = !message;
      saveError.textContent = message;
    };
    let currentSettings = settings;
    let pendingChanges = Promise.resolve();
    // A failed write keeps Settings open; closing then asks before discarding it.
    let changeFailed = false;
    const enqueueChange = (apply) => {
      pendingChanges = pendingChanges.then(() => {
        showSaveError('');
        return apply();
      }).then(() => { changeFailed = false; }, (error) => {
        changeFailed = true;
        showSaveError(t('Could not apply the setting: {error}', { error: error.message || error }));
      });
      return pendingChanges;
    };
    const writeSetting = async (keyPath, value) => {
      currentSettings = await api.settings.set({ keyPath, value });
      onSettingsChanged?.(currentSettings);
    };
    const persist = (keyPath, value) => enqueueChange(() => writeSetting(keyPath, value));
    // A service's id ("drive", "github", "notion" and so on) opens Accounts
    // with that service's panel showing; "syncing" or "publishing" its list.
    const accountView = ['syncing', 'publishing', 'drive', 'onedrive', 'dropbox', 'webdav', 'github', 'confluence', 'wikijs',
      ...Object.keys(PUBLISH_SERVICES)].includes(initialSection) ? initialSection : null;
    if (accountView) initialSection = 'accounts';
    const accountsPanel = makeAccountsSettings(api, { view: accountView, onPublishToWeb });
    const brandingPanel = makeBrandingSettings(api, {
      activeProfileId: settings.branding?.activeProfileId || '',
      onChange: (id) => persist('branding.activeProfileId', id),
    });
    const storagePath = el('code.settings-path', {}, t('Checking guide storage location…'));
    const storageNote = el('div.setting-desc', {}, '');
    const showStorageError = (message) => { storageNote.textContent = message; storageNote.classList.add('error'); };
    const chooseStorageBtn = el('button', { type: 'button' }, t('Choose folder'));
    const resetStorageBtn = el('button', { type: 'button' }, t('Use default'));
    const cancelStorageBtn = el('button', { type: 'button', hidden: true }, t('Cancel pending move'));
    const storageWarningNote = el('div.storage-warning', { role: 'note', hidden: true });
    let storageInfo = null;
    const refreshStorage = async () => {
      try {
        storageInfo = await api.storage.status();
        storagePath.textContent = storageInfo.current;
        storagePath.title = storageInfo.current;
        const notes = [storageInfo.current === storageInfo.defaultPath ? t('Default location.') : t('Default: {path}', { path: storageInfo.defaultPath })];
        if (storageInfo.pending) notes.push(t('Moving to {path} the next time StepForge starts.', { path: storageInfo.pending }));
        if (storageInfo.portable) notes.splice(0, notes.length, t('The portable version keeps its guides in a temporary folder and deletes them when it closes.'));
        else if (storageInfo.locked) notes.push(t('Set by STEPFORGE_DATA_DIR for this session.'));
        if (storageInfo.error) notes.push(storageInfo.error);
        storageNote.textContent = notes.join(' ');
        storageNote.classList.toggle('error', Boolean(storageInfo.error));
        const warning = storageWarning(storageInfo);
        storageWarningNote.hidden = !warning;
        storageWarningNote.replaceChildren(...(warning ? [
          el('span.gh-warning-icon', { 'aria-hidden': 'true' }, '!'),
          el('div', {}, el('strong', {}, warning.title), el('p', {}, warning.text)),
        ] : []));
        chooseStorageBtn.disabled = storageInfo.locked;
        resetStorageBtn.disabled = storageInfo.locked || storageInfo.current === storageInfo.defaultPath;
        cancelStorageBtn.hidden = !storageInfo.pending;
      } catch (error) {
        showStorageError(error.message || t('Could not read guide storage location.'));
      }
    };
    chooseStorageBtn.addEventListener('click', async () => {
      try { await api.storage.choose(); await refreshStorage(); } catch (error) { showStorageError(error.message || t('Could not schedule the library move.')); }
    });
    resetStorageBtn.addEventListener('click', async () => {
      try { await api.storage.reset(); await refreshStorage(); } catch (error) { showStorageError(error.message || t('Could not schedule the library move.')); }
    });
    cancelStorageBtn.addEventListener('click', async () => { await api.storage.cancelMove(); await refreshStorage(); });
    void refreshStorage();
    const versionLabel = el('span', {}, '—');
    const buildLabel = el('span.settings-chip', {}, '');
    const licenseLabel = el('span', {}, '—');
    const dataDirLabel = el('code.settings-path', {}, '—');
    api.app.info().then((info) => {
      recordingControlsRow.hidden = info.platform !== 'win32';
      versionLabel.textContent = info.buildVersion || info.version;
      buildLabel.textContent = info.devBuild ? t('Development build') : t('Release');
      buildLabel.classList.toggle('dev', Boolean(info.devBuild));
      licenseLabel.textContent = info.license || '—';
      dataDirLabel.textContent = info.dataDir || '—';
      dataDirLabel.title = info.dataDir || '';
    }).catch(() => { versionLabel.textContent = t('Unavailable'); });
    const openLink = (url) => () => { void api.shell.openExternal({ url }).catch(() => {}); };
    // An inline link in a setting's description; opens in the browser.
    const docLink = (label, url) => el('a', { href: url, onClick: (e) => { e.preventDefault(); openLink(url)(); } }, label);
    const { checkUpdatesBtn, updateStatus } = makeUpdateCheck(api, { openLink });

    const appearance = makeSelect(settings.appearance || 'system', [
      { value: 'system', label: t('System') },
      { value: 'light', label: t('Light') },
      { value: 'dark', label: t('Dark') },
    ]);
    const spellcheck = el('input', { type: 'checkbox', checked: Boolean(settings.spellcheck) });
    const checkOnStart = el('input', { type: 'checkbox', checked: settings.updates?.checkOnStart !== false });
    const imageCompression = makeSelect(settings.images?.format === 'png' ? 'off' : settings.images?.lossless === false ? 'lossy' : 'lossless', [
      { value: 'lossless', label: t('Lossless WebP (recommended)') },
      { value: 'lossy', label: t('Lossy WebP (smaller files)') },
      { value: 'off', label: t('No automatic optimization') },
    ]);
    imageCompression.setAttribute('aria-label', t('Image compression'));
    // Wide enough for its longest choice in any language, not the 220px other settings use.
    Object.assign(imageCompression.style, { width: 'auto', minWidth: '220px' });
    const imageQuality = makeInput(Math.round((settings.images?.webpQuality ?? 0.95) * 100), 'number', { min: 95, max: 100, step: 1, 'aria-label': t('Lossy quality (%)') });
    const imageQualityRow = settingRow(t('Lossy quality (%)'), t('Text and small UI details are protected by falling back to lossless when needed.'), imageQuality);
    const syncImageQuality = () => { imageQualityRow.hidden = imageCompression.value !== 'lossy'; };
    imageCompression.addEventListener('change', syncImageQuality);
    syncImageQuality();
    // Each language is listed in its own name, so anyone can find theirs.
    // Translations are new, so every language but English is marked Beta.
    const language = makeSelect(settings.language || 'system', [
      { value: 'system', label: t('System default') },
      ...StepForgeI18n.LANGUAGES.map((l) => ({ value: l.code, label: l.code === 'en' ? l.name : `${l.name} (${t('Beta')})` })),
    ]);
    const languageBeta = betaBadge();
    const syncLanguageBeta = () => {
      languageBeta.hidden = StepForgeI18n.resolveLanguage(language.value, navigator.languages) === 'en';
    };
    language.addEventListener('change', syncLanguageBeta);
    syncLanguageBeta();
    const delayMs = makeInput(settings.capture?.delayMs ?? 0, 'number', { min: 0, step: 50 });
    const captureMode = makeSelect(['window', 'region'].includes(settings.capture?.mode) ? settings.capture.mode : 'fullscreen', [
      { value: 'fullscreen', label: t('Fullscreen') },
      { value: 'window', label: t('Window') },
      { value: 'region', label: t('Region') },
    ]);
    const recordingControls = makeSelect(settings.capture?.recordingControls === 'tray' ? 'tray' : 'floating', [
      { value: 'floating', label: t('Floating bar') },
      { value: 'tray', label: t('Tray icon (red dot)') },
    ]);
    const recordingControlsRow = settingRow(t('Recording controls'), t('Choose how to pause and finish a recording.'), recordingControls);
    recordingControlsRow.hidden = true;
    const smartCropping = el('input', { type: 'checkbox', checked: settings.capture?.smartCropping !== false });
    const redactOnCapture = el('input', { type: 'checkbox', checked: settings.redaction?.onCapture === true });
    const redactTerms = el('textarea.redact-terms', { rows: 4, spellcheck: false, placeholder: t('One per line, for example a name or project code'),
      'aria-label': t('Words to always hide') });
    redactTerms.value = (settings.redaction?.terms || []).join('\n');
    const focusValue = Number(settings.capture?.focusAmount ?? 1.25);
    const focusAmount = el('input', { type: 'range', min: 1, max: 2, step: 0.05,
      'aria-label': t('Default focus amount'), value: Number.isFinite(focusValue) ? Math.max(1, Math.min(2, focusValue)) : 1.25 });
    const focusLabel = el('output', {}, `${Number(focusAmount.value).toFixed(2)}×`);
    focusAmount.addEventListener('input', () => { focusLabel.textContent = `${Number(focusAmount.value).toFixed(2)}×`; });
    const focusControl = el('div.row.settings-range', {}, focusAmount, focusLabel, el('button', { type: 'button', onClick: () => {
      focusAmount.value = '1.25'; focusLabel.textContent = '1.25×';
      focusAmount.dispatchEvent(new Event('change'));
    } }, t('Reset')));
    const clickMarker = el('input', { type: 'checkbox', checked: Boolean(settings.capture?.clickMarker) });
    const captureHotkey = makeHotkeyInput(settings.capture?.hotkeyCapture || '');
    const pauseHotkey = makeHotkeyInput(settings.capture?.hotkeyPauseResume || '');
    const focusedDefault = el('input', { type: 'checkbox', checked: settings.editor?.focusedViewDefaultForNewSteps !== false });
    const returnToSelect = el('input', { type: 'checkbox', checked: settings.editor?.returnToSelect !== false });
    const openFolder = el('input', { type: 'checkbox', checked: Boolean(settings.exports?.openFolderAfterExport) });
    const codeTheme = makeSelect(CODE_THEME_CHOICES.some((t) => t.value === settings.exports?.codeTheme) ? settings.exports.codeTheme : 'atom-one-dark',
      CODE_THEME_CHOICES);
    const captureOutside = el('input', { type: 'checkbox', checked: Boolean(settings.capture?.captureOutsideClicks) });
    const hideCursor = el('input', { type: 'checkbox', checked: Boolean(settings.capture?.hideCursor) });
    const fallbackTrigger = makeSelect(settings.capture?.fallbackTrigger === 'interval' ? 'interval' : 'hotkey', [
      { value: 'hotkey', label: t('Hotkey') },
      { value: 'interval', label: t('Timed interval') },
    ]);
    const autoIntervalSec = makeInput(settings.capture?.autoIntervalSec ?? 5, 'number', { min: 1, step: 1 });
    const keepLast = makeInput(settings.backups?.keepLast ?? 10, 'number', { min: 0, step: 1 });
    const trashDays = makeSelect(String(settings.library?.trashDays ?? 30), [
      { value: '7', label: t('After 7 days') },
      { value: '30', label: t('After 30 days') },
      { value: '90', label: t('After 90 days') },
      { value: '0', label: t('Never') },
    ]);
    const reviewAfterDays = review.normalizeReviewDays(settings.library?.reviewAfterDays) ?? review.DEFAULT_REVIEW_DAYS;
    const reviewDefault = makeSelect(String(reviewAfterDays), [
      ...review.REVIEW_INTERVALS.map((i) => ({ value: String(i.days), label: t('After {interval}', { interval: intervalText(i.days) }) })),
      ...(reviewAfterDays > 0 && !review.REVIEW_INTERVALS.some((i) => i.days === reviewAfterDays)
        ? [{ value: String(reviewAfterDays), label: t('After {interval}', { interval: intervalText(reviewAfterDays) }) }] : []),
      { value: '0', label: t('Never') },
    ]);
    const aiEnabled = el('input', { type: 'checkbox', checked: Boolean(settings.ai?.enabled) });
    const aiAutoDoc = el('input', { type: 'checkbox', checked: Boolean(settings.ai?.autoDoc) });
    const ollamaHost = makeInput(settings.ai?.ollama?.host || 'http://127.0.0.1:11434');
    const ollamaModel = makeInput(settings.ai?.ollama?.model || 'llama3.2:1b');
    // Filled with the installed models after Test connection, so the model box suggests them.
    const ollamaModels = el('datalist', { id: 'ollama-models' });
    ollamaModel.setAttribute('list', 'ollama-models');
    // Where prompts go: Ollama, or a server with an OpenAI-style API (app/openai-compatible.js).
    const aiProvider = makeSelect(settings.ai?.provider === 'openai' ? 'openai' : 'ollama', [
      { value: 'ollama', label: t('Ollama') },
      { value: 'openai', label: t('OpenAI-compatible server') },
    ]);
    const openaiUrl = makeInput(settings.ai?.openai?.baseUrl || 'http://127.0.0.1:8000/v1', 'url', { spellcheck: false });
    const openaiModel = makeInput(settings.ai?.openai?.model || '', 'text', { spellcheck: false, placeholder: 'qwen2.5-7b-instruct' });
    // The key is never shown again once saved: the field only says whether one is.
    const openaiKey = makeInput('', 'password', { autocomplete: 'off', spellcheck: false, 'aria-label': t('API key (optional)') });
    const removeKeyBtn = el('button', { type: 'button', hidden: true }, t('Remove key'));
    const keyDesc = el('span', { role: 'status', 'aria-live': 'polite' });
    const openaiVision = el('input', { type: 'checkbox', checked: Boolean(settings.ai?.openai?.vision) });
    // Filled with the server's models after Test connection, when it lists them.
    const openaiModels = el('datalist', { id: 'openai-models' });
    openaiModel.setAttribute('list', 'openai-models');
    // Temperature (ai.temperature) for either provider: a number from 0 to 2,
    // or null so the model uses its own default, for models that refuse any other.
    const savedTemperature = settings.ai?.temperature === null ? null
      : Number.isFinite(settings.ai?.temperature) ? settings.ai.temperature : 0.2;
    const temperatureMode = makeSelect(savedTemperature === null ? 'default' : 'custom', [
      { value: 'default', label: t('Model default') },
      { value: 'custom', label: t('Custom') },
    ]);
    const temperatureValue = makeInput(String(savedTemperature ?? 0.2), 'number',
      { min: '0', max: '2', step: '0.01', inputMode: 'decimal', 'aria-label': t('Temperature value') });
    const temperatureChoice = () => {
      if (temperatureMode.value === 'default') return null;
      return temperatureValue.value && temperatureValue.validity.valid
        ? Number(temperatureValue.value)
        : currentSettings.ai?.temperature ?? 0.2;
    };
    const syncTemperature = () => { temperatureValue.hidden = temperatureMode.value === 'default'; };
    temperatureMode.addEventListener('change', syncTemperature);
    syncTemperature();
    let keySaved = false;
    let keySave = null;
    const aiScreenshots = el('input', { type: 'checkbox', checked: settings.ai?.attachScreenshots !== false });
    const agentsEnabled = el('input', { type: 'checkbox', checked: Boolean(settings.ai?.agents?.enabled) });
    const agentsScreenshots = el('input', { type: 'checkbox', checked: settings.ai?.agents?.screenshots !== false });
    const agentsBranding = el('input', { type: 'checkbox', checked: Boolean(settings.ai?.agents?.branding) });
    // How Claude Code, Codex, or any MCP app starts StepForge for agents.
    const agentSetup = el('div.agent-setup', {}, el('div.setting-desc', {}, t('Loading the setup commands…')));
    const agentsPortableNote = el('div.setting-desc', { hidden: true }, t('The portable version of StepForge can’t connect to AI agents. Install StepForge to use them.'));
    const AGENT_SETUPS = [
      ['claude', 'Claude Code', t('Run this in a terminal once.')],
      ['codex', 'Codex', t('Run this in a terminal once.')],
      ['json', t('Claude Desktop, Cursor, and other apps'), t('Add this to the app’s MCP servers settings.')],
    ];
    api.agents.setup().then((texts) => {
      // The portable build has no MCP server (app/boot.js): the switch is off
      // and can't be turned on. The saved setting isn't changed.
      if (texts.unavailable) {
        agentsEnabled.checked = false;
        agentsEnabled.disabled = true;
        agentsPortableNote.hidden = false;
        updateAiVisibility();
        return;
      }
      agentSetup.replaceChildren(...AGENT_SETUPS.map(([kind, label, hint]) => {
        const copy = el('button', {
          type: 'button',
          onClick: async () => {
            await api.agents.copy({ kind });
            copy.textContent = t('Copied');
            setTimeout(() => { copy.textContent = t('Copy'); }, 1500);
          },
        }, t('Copy'));
        return el('div.agent-setup-row', {},
          el('div.setting-text', {}, el('div.setting-title', {}, label), el('div.setting-desc', {}, hint)),
          el('pre.agent-command', {}, texts[kind]),
          copy);
      }));
    }).catch((err) => {
      agentSetup.replaceChildren(el('div.setting-desc.error', {}, t('Could not build the setup commands: {error}', { error: err.message || err })));
    });
    // Test connection's result: a message, buttons that fix what it found, and
    // the request and the server's own reply under Details.
    const aiStatusText = el('div.ai-status-text', {}, t('Not tested yet. Vision-capable models can also inspect each step’s screenshot.'));
    const aiStatusActions = el('div.ai-status-actions', { hidden: true });
    const aiStatusDetails = el('details.ai-status-details', { hidden: true });
    const aiStatus = el('div', { className: 'ai-status', role: 'status', 'aria-live': 'polite' }, aiStatusText, aiStatusActions, aiStatusDetails);
    const testAiBtn = el('button', { type: 'button' }, t('Test connection'));

    const syncFallbackUi = () => {
      // The timer only matters for timed captures, so hide it otherwise.
      intervalRow.hidden = fallbackTrigger.value !== 'interval';
    };
    const intervalRow = el('div');
    fallbackTrigger.addEventListener('change', syncFallbackUi);
    syncFallbackUi();

    const updateAiStatus = (message, { error = false, ok = false, diagnosis = null, actions = [] } = {}) => {
      aiStatusText.textContent = message;
      aiStatus.classList.toggle('error', Boolean(error));
      aiStatus.classList.toggle('ok', Boolean(ok));
      aiStatusActions.replaceChildren(...actions);
      aiStatusActions.hidden = !actions.length;
      const details = diagnosis ? [
        [t('Request'), diagnosis.url ? `POST ${diagnosis.url}` : ''],
        [t('HTTP status'), diagnosis.status ? String(diagnosis.status) : ''],
        [t('Server message'), diagnosis.serverMessage || ''],
        [t('Error'), diagnosis.detail || ''],
        [t('Temperature'), diagnosis.kind === 'temperature' ? String(diagnosis.temperature) : ''],
      ].filter(([, value]) => value) : [];
      aiStatusDetails.replaceChildren(el('summary', {}, t('Details')),
        el('dl', {}, ...details.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)])));
      aiStatusDetails.open = false;
      aiStatusDetails.hidden = !details.length;
    };
    const fixButton = (label, control, value) => el('button', {
      type: 'button',
      onClick: async () => {
        control.value = value;
        control.dispatchEvent(new Event('change'));
        await pendingChanges;
        void testAiConnection();
      },
    }, label);

    const testAiConnection = async () => {
      setButtonLoading(testAiBtn, true, t('Testing…'));
      updateAiStatus(aiProvider.value === 'openai' ? t('Checking the server…') : t('Checking Ollama at the configured host…'));
      try {
        const result = await api.ai.test({
          provider: aiProvider.value,
          openai: { baseUrl: openaiUrl.value.trim(), model: openaiModel.value.trim(), apiKey: openaiKey.value, vision: openaiVision.checked },
          ollama: {
            host: ollamaHost.value.trim(),
            model: ollamaModel.value.trim(),
          },
          temperature: temperatureChoice(),
        });
        const listed = result.models || result.diagnosis?.models;
        if (aiProvider.value === 'openai' && listed?.length) {
          openaiModels.replaceChildren(...listed.map((model) => el('option', { value: model })));
        }
        if (!result.ok) {
          const diagnosis = result.diagnosis || null;
          const actions = [];
          if (diagnosis?.kind === 'temperature' && temperatureMode.value !== 'default' && !temperatureMode.disabled) {
            actions.push(fixButton(t('Use model default'), temperatureMode, 'default'));
          }
          if (diagnosis?.suggestion && !openaiModel.disabled) {
            actions.push(fixButton(t('Use “{model}”', { model: diagnosis.suggestion }), openaiModel, diagnosis.suggestion));
          }
          // The fix to make next is the primary (blue) button: the model fix
          // when there are two, since a refused temperature only shows once
          // the server has the model.
          actions.at(-1)?.classList.add('primary');
          updateAiStatus(result.reason || t('Could not connect to Ollama.'), { error: true, diagnosis, actions });
          return;
        }
        if (result.provider === 'openai') {
          const connected = t('Connected to {host} with {model}.', { host: result.host, model: result.model });
          updateAiStatus(connected, { ok: true });
          return;
        }
        ollamaModels.replaceChildren(...(result.models || []).map((model) => el('option', { value: model })));
        if (result.installed) {
          updateAiStatus(result.vision
            ? t('Connected to {host} with {model}. It can inspect screenshots.', { host: result.host, model: result.model })
            : t('Connected to {host} with {model}. This model is text-only, so StepForge will use OCR and metadata only.', { host: result.host, model: result.model }), { ok: true });
        } else {
          const installed = (result.models || []).join(', ');
          updateAiStatus(installed
            ? t('Connected to {host}, but {model} isn’t installed. Installed models: {installed}.', { host: result.host, model: result.model || t('that model'), installed })
            : t('Connected to {host}, but it has no models yet. Run “ollama pull gemma3” first.', { host: result.host }), { error: true });
        }
      } catch (err) {
        updateAiStatus(err.message || t('Could not connect to Ollama.'), { error: true });
      } finally {
        setButtonLoading(testAiBtn, false);
      }
    };
    // Save an entered key on Enter or blur. Removing it still asks for confirmation.
    const showKeyState = (message = '', { error = false } = {}) => {
      keyDesc.textContent = message || (keySaved
        ? t('A key is saved for this server. Entering a new one replaces it.')
        : t('Only if your server needs one. Entering a key saves it, encrypted, on this computer.'));
      keyDesc.classList.toggle('error', error);
      removeKeyBtn.hidden = !keySaved;
      openaiKey.placeholder = keySaved ? '••••••••' : '';
    };
    const refreshKeyState = () => api.ai.keyStatus({ baseUrl: openaiUrl.value.trim() })
      .then((status) => { keySaved = Boolean(status?.saved); showKeyState(); })
      .catch(() => { keySaved = false; showKeyState(); });
    const saveKey = () => {
      const key = openaiKey.value.trim();
      if (!key) return Promise.resolve(true);
      keySave ||= api.ai.setKey({ baseUrl: openaiUrl.value.trim(), apiKey: key })
        .then(() => {
          openaiKey.value = '';
          keySaved = true;
          showKeyState(t('Key saved, encrypted on this computer.'));
          return true;
        })
        .catch((err) => { showKeyState(err.message, { error: true }); return false; })
        .finally(() => { keySave = null; });
      return keySave;
    };
    openaiKey.addEventListener('change', () => { void saveKey(); });
    openaiKey.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      void saveKey();
    });
    openaiUrl.addEventListener('change', () => { void refreshKeyState(); });
    removeKeyBtn.addEventListener('click', async () => {
      if (!await confirmDialog(t('Remove the API key saved for this server?'), { danger: true, okLabel: t('Remove key') })) return;
      removeKeyBtn.disabled = true;
      try {
        await api.ai.setKey({ baseUrl: openaiUrl.value.trim(), apiKey: '' });
        keySaved = false;
        showKeyState(t('Key removed.'));
        openaiKey.focus();
      } catch (err) {
        showKeyState(t('Could not remove the key: {error}', { error: err.message }), { error: true });
      } finally {
        removeKeyBtn.disabled = false;
      }
    });
    showKeyState();
    void refreshKeyState();

    const placeholderHeader = el('div.global-placeholder-header.hidden', {},
      el('span', {}, t('Placeholder name')), el('span', {}, t('Content')));
    const placeholderRows = el('div', { className: 'placeholder-rows global-placeholder-rows' }, placeholderHeader);
    const rows = [];
    const removedRows = []; // Ctrl+Z puts these back, newest first.
    const addPlaceholderRow = (key = '', value = '') => {
      const keyInput = el('textarea.global-placeholder-name', { rows: 4, 'aria-label': t('Placeholder name'), placeholder: '[[placeholder-name]]' }, key);
      keyInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') event.preventDefault(); });
      keyInput.addEventListener('input', () => { keyInput.value = keyInput.value.replace(/[\r\n]/g, ''); });
      const valueInput = el('textarea.global-placeholder-value', { rows: 4, 'aria-label': t('Placeholder content'), placeholder: t('Markdown or regular text') }, typeof value === 'object' ? value.text || '' : value);
      // Same rule as savePlaceholders: an unchanged legacy value is plain text, the rest is Markdown.
      const valueCell = markdownPreviewBox(valueInput, {
        isPlain: () => typeof row.placeholderValue === 'string' && Boolean(row.placeholderValue) && valueInput.value === row.placeholderOriginalText,
      });
      valueCell.classList.add('placeholder-markdown-content');

      const removeBtn = el('button.icon', {
        type: 'button',
        title: t('Remove placeholder'),
        onClick: () => {
          const index = rows.indexOf(row);
          removedRows.push({ row, index });
          row.remove();
          rows.splice(index, 1);
          placeholderHeader.classList.toggle('hidden', rows.length === 0);
          savePlaceholders();
          // Keep focus in the dialog, so the next key (Ctrl+Z among them) still reaches it.
          (rows[index]?.querySelector('button.icon') || addPlaceholderBtn).focus();
        },
      }, '−');
      const row = el('div.placeholder-row', {},
        keyInput,
        valueCell,
        removeBtn,
      );
      keyInput.addEventListener('change', () => savePlaceholders());
      valueInput.addEventListener('change', () => savePlaceholders());
      // Keep unchanged legacy plain-text values intact.
      row.placeholderValue = value;
      row.placeholderOriginalText = valueInput.value;
      rows.push(row);
      placeholderHeader.classList.remove('hidden');
      placeholderRows.append(row);
      return row;
    };
    Object.entries(placeholders || {}).forEach(([k, v]) => addPlaceholderRow(k, v));
    // Ctrl+Z on the Placeholders page restores the last removed placeholder. Text boxes keep their own undo.
    const undoRemovedPlaceholder = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return;
      const target = event.target;
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
      if (!placeholderRows.offsetParent || !removedRows.length) return;
      event.preventDefault();
      const { row, index } = removedRows.pop();
      const at = Math.min(index, rows.length);
      placeholderRows.insertBefore(row, rows[at] || null);
      rows.splice(at, 0, row);
      placeholderHeader.classList.remove('hidden');
      savePlaceholders();
    };
    document.addEventListener('keydown', undoRemovedPlaceholder);

    const addPlaceholderBtn = el('button', {
      type: 'button',
      onClick: () => addPlaceholderRow().querySelector('.global-placeholder-name').focus(),
    }, t('Add placeholder'));

    // Keep controls mounted when switching providers or turning AI off.
    const aiOptions = el('div', { dataset: { aiDependent: 'local' } },
      settingRow(t('Auto-document captures'), t('Write a title and description for each new capture as you record. Turn off to use AI only when you ask.'), makeSwitch(aiAutoDoc, t('Auto-document captures'))),
      settingRow(t('Let the model see screenshots'), t('Models that can read images see each step’s screenshot, with blurred areas already hidden. Turn off to send text only.'), makeSwitch(aiScreenshots, t('Let the model see screenshots'))));
    // Shown only while AI is on (updateAiVisibility). The provider shows Ollama's
    // fields or the OpenAI-compatible server's.
    const ollamaFields = el('div.ai-provider-fields', {},
      settingRow(t('Host'), t('Where Ollama is running.'), ollamaHost),
      settingRow(t('Model'), el('span', {}, t('Any installed model. Choose Test connection to list them.'), ' ',
        docLink(t('AI guide'), AI_GUIDE_URL), ' · ', docLink(t('Recommended models'), `${AI_GUIDE_URL}#recommended-models`)), ollamaModel));
    const openaiFields = el('div.ai-provider-fields', {},
      settingRow(t('Server URL'), t('The address before /chat/completions, often ending in /v1. Works with vLLM, LM Studio, LocalAI, LiteLLM and other OpenAI-compatible servers.'), openaiUrl),
      settingRow(t('Model'), t('The model name exactly as your server lists it. Test connection suggests the server’s models.'), openaiModel),
      settingRow(t('API key (optional)'), keyDesc, el('div.row.ai-key-control', {}, openaiKey, removeKeyBtn)),
      settingRow(t('Model can read images'), t('Turn on only for a model that accepts images. It then sees each step’s screenshot, with blurred areas hidden.'),
        makeSwitch(openaiVision, t('Model can read images'))));
    const providerDesc = el('span');
    const syncProvider = () => {
      const custom = aiProvider.value === 'openai';
      openaiFields.hidden = !custom;
      ollamaFields.hidden = custom;
      providerDesc.textContent = custom
        ? t('Prompts go to your own server, set below.')
        : t('Runs on your computer, so your screenshots and text stay here.');
    };
    aiProvider.addEventListener('change', () => {
      syncProvider();
      // A result from the other provider would be misleading.
      updateAiStatus(t('Not tested yet. Vision-capable models can also inspect each step’s screenshot.'));
    });
    syncProvider();
    const temperatureRow = settingRow(t('Temperature'),
      t('How much the wording varies, from 0 to 2.'),
      el('div.row.ai-temperature', {}, temperatureMode, temperatureValue));
    const ollamaCard = settingsCard(t('AI model'),
      settingRow(t('Provider'), providerDesc, aiProvider),
      ollamaFields,
      openaiFields,
      temperatureRow,
      el('div.settings-test', {}, aiStatus, testAiBtn, ollamaModels, openaiModels));
    const agentOptions = el('div', { dataset: { aiDependent: 'agents' } },
      settingRow(t('Agents can see screenshots'), t('Blurred areas are filled in first. Turn off to share step text only.'), makeSwitch(agentsScreenshots, t('Agents can see screenshots'))),
      settingRow(t('Let AI agents edit brand profiles'), t('Agents can make and change brand profiles: logo, colors, fonts and CSS, and choose the one exports use. They can’t delete a profile.'), makeSwitch(agentsBranding, t('Let AI agents edit brand profiles'))), agentSetup);
    const updateAiVisibility = () => {
      aiOptions.hidden = !aiEnabled.checked;
      ollamaCard.hidden = !aiEnabled.checked;
      agentOptions.hidden = !agentsEnabled.checked;
    };
    updateAiVisibility();
    agentsEnabled.addEventListener('change', updateAiVisibility);

    const support = supportButtons(api, () => rememberSupportDone(api));
    void api.app.info().then((info) => { support.review.hidden = !info.storeReview; }).catch(() => {});
    const supportCard = settingsCard(null,
      settingRow(t('Support StepForge'), t('It’s free and helps other people find StepForge.'),
        el('div.row', {}, support.review, support.star)));
    const supportNote = el('p.support-note', { role: 'status' });
    // Import and export (settings-file.js). `managedNote` shows while an
    // imported file locks settings; only the computer that made it can unlock.
    const exportSettingsBtn = el('button', { type: 'button', disabled: true }, t('Export…'));
    const importSettingsBtn = el('button', { type: 'button', disabled: true }, t('Import…'));
    const unlockSettingsBtn = el('button', { type: 'button' }, t('Remove locks'));
    const unlockSettingsRow = settingRow(t('Locked settings'), t('These locks came from a file you exported on this computer. Removing them brings back your own settings.'), unlockSettingsBtn);
    unlockSettingsRow.hidden = true;
    const managedNote = el('div.settings-managed-note', { role: 'note', hidden: true }, t('Some settings are managed by your organization and can’t be changed here.'));
    const sections = [
      { id: 'general', label: t('General'), description: t('Appearance, exports, where your guides and deleted guides are kept, and when guides are due for review.'), content: [
        settingsCard(t('Appearance'),
          settingRow(t('Theme'), t('Match your system, or always use light or dark.'), appearance),
          settingRow(t('Spellcheck'), t('Underline misspelled words while editing.'), makeSwitch(spellcheck, t('Spellcheck')))),
        settingsCard(t('Exports'),
          settingRow(t('Open folder after export'), t('Show the exported file in your file manager.'), makeSwitch(openFolder, t('Open folder after export'))),
          settingRow(t('Code theme'), t('Syntax colors for code blocks in PDF, Word, HTML and Confluence exports.'), codeTheme)),
        settingsCard(t('Guide storage'),
          el('div.settings-storage', {}, storagePath, storageNote),
          storageWarningNote,
          el('div.settings-actions', {}, chooseStorageBtn, resetStorageBtn, cancelStorageBtn),
          el('div.setting-desc', {}, t('Choose an empty folder. StepForge copies and verifies your library, then switches to it the next time it starts. The old library is kept as a backup.'))),
        settingsCard(t('Trash'),
          settingRow(t('Empty the trash'), t('Deleted guides are removed for good after this long.'), trashDays)),
        settingsCard(t('Guide reviews'),
          settingRow(t('Flag guides for review'), t('Guides that haven’t been saved or marked verified for this long show “May need review” in the library. Each guide can change this in Guide information.'), reviewDefault)),
        settingsCard(t('Language'),
          settingRow(t('Language'), t('The language of StepForge’s menus, buttons and messages, the text it adds to exported guides, and AI writing.'),
            el('div.row', {}, language, languageBeta))),
        settingsCard(t('Import and export settings'),
          settingRow(t('Export settings'), t('Choose which settings to save in a file, and which ones people can’t change after importing it.'), exportSettingsBtn),
          settingRow(t('Import settings'), t('See what a settings file changes before using it.'), importSettingsBtn),
          unlockSettingsRow),
      ] },
      { id: 'branding', label: t('Branding'), description: t('Customize how exported guides appear.'), content: [brandingPanel.node] },
      { id: 'capture', label: t('Capture'), description: t('How StepForge records steps.'), content: [
        settingsCard(t('Recording'),
          recordingControlsRow,
          settingRow(t('Default mode'), t('Record the whole screen, the active window, or a region you drag when recording starts. Only clicks inside the region are recorded.'), captureMode),
          settingRow(t('Delay'), t('Milliseconds to wait before each screenshot.'), delayMs),
          settingRow(t('Click marker'), t('Draw a marker where you clicked.'), makeSwitch(clickMarker, t('Click marker'))),
          settingRow(t('Capture outside clicks'), t('Record clicks in other apps while a capture session is running.'), makeSwitch(captureOutside, t('Capture outside clicks'))),
          settingRow(t('Hide cursor'), t('Leave the mouse pointer out of screenshots.'), makeSwitch(hideCursor, t('Hide cursor')))),
        settingsCard(t('Image compression'),
          settingRow(t('Compression'), t('Applies to new screenshots and imports. Existing guide images are unchanged.'), imageCompression),
          imageQualityRow),
        settingsCard(t('When clicks can’t be detected'),
          settingRow(t('Capture with'), t('Some desktops don’t report clicks. Choose how steps are captured instead.'), fallbackTrigger),
          (intervalRow.append(settingRow(t('Timer interval'), t('Seconds between timed captures.'), autoIntervalSec)), intervalRow)),
        settingsCard(t('Hotkeys'),
          settingRow(t('Capture'), t('Take a step. Also used when clicks can’t be detected.'), captureHotkey),
          settingRow(t('Pause / resume'), t('Pause or resume the capture session.'), pauseHotkey)),
      ] },
      { id: 'editor', label: t('Editor'), description: t('Defaults for new steps, annotation tools and automatic backups.'), content: [
        settingsCard(t('New steps'),
          settingRow(t('Focus recorded clicks'), t('Zoom new screenshots toward where you clicked.'), makeSwitch(smartCropping, t('Focus recorded clicks'))),
          settingRow(t('Default focus amount'), t('More context (1×) to closer focus (2×). Applies to new captures only.'), focusControl),
          settingRow(t('Focused view for new steps'), t('Open new steps in focused view.'), makeSwitch(focusedDefault, t('Focused view for new steps')))),
        settingsCard(t('Annotation tools'),
          settingRow(t('Go back to Select after each use'), t('After you draw a blur, shape, arrow or other annotation, or crop, the Select tool is picked again. Turn off to keep using the same tool.'),
            makeSwitch(returnToSelect, t('Go back to Select after each use')))),
        settingsCard(t('Backups'),
          settingRow(t('Snapshots to keep'), t('Older backup snapshots of each guide are removed. 0 keeps all of them.'), keepLast)),
      ] },
      { id: 'privacy', label: t('Privacy'), description: t('Blur private details in screenshots. Everything is checked on this computer.'), content: [
        settingsCard(t('Private details'),
          el('div.setting-desc', {}, t('Before a guide goes on the web, StepForge reads its screenshots and blurs email addresses, phone and card numbers, Social Security numbers, IP addresses, passwords, keys, and links with private tokens. You can review every blur and undo any that aren’t needed.')),
          settingRow(t('Blur while recording'), t('Check each new capture as soon as it’s taken, instead of waiting until you publish.'), makeSwitch(redactOnCapture, t('Blur while recording'))),
          settingRow(t('Always hide these words'), t('Names, project codes, or anything else to blur wherever it appears. One per line.'), redactTerms)),
      ] },
      { id: 'ai', label: t('AI'), description: t('Two ways to use AI: write guides with a model you choose, or let AI apps such as Claude and Codex edit them through MCP.'), content: [
        settingsCard(t('Write with AI'),
          settingRow(t('Enable AI'), t('Turn on the AI ▾ menu in the guide toolbar: write a whole guide, a step, or one field.'), makeSwitch(aiEnabled, t('Enable AI'))),
          aiOptions),
        ollamaCard,
        settingsCard(t('MCP'),
          el('div.setting-desc', {}, t('AI apps such as Claude and Codex can connect to StepForge and edit your guides. They can create and delete guides and steps, reorder steps, replace or remove screenshots, edit text, add placeholders, and add or delete annotations except blurs. StepForge saves snapshots before step creation, moves, deletions and screenshot changes; restore them from More → Backups & snapshots. Deleted guides go to the Trash.')),
          settingRow(t('Let AI agents edit your guides'), null, makeSwitch(agentsEnabled, t('Let AI agents edit your guides'))),
          agentsPortableNote,
          agentOptions),
      ] },
      { id: 'accounts', label: t('Accounts'), description: t('Sync guides across your computers, or publish them to the web, wikis, help centers and docs sites.'), content: [accountsPanel.node] },
      { id: 'placeholders', label: t('Placeholders'), content: [
        settingsCard(null, el('p.setting-desc', {}, t('Reusable text for every guide. Type [[name]] in a guide to insert it.')),
          placeholderRows, el('div.settings-actions', {}, addPlaceholderBtn)),
      ] },
      { id: 'about', label: t('About'), description: '', content: [
        el('div.settings-about', {},
          el('img.settings-about-mark', { src: '../assets/stepforge.png', alt: '', width: 56, height: 56 }),
          el('div', {}, el('div.settings-about-name', {}, 'StepForge'),
            el('div.setting-desc', {}, t('Local-first step-by-step guides.')))),
        settingsCard(null,
          settingRow(t('Version'), null, el('div.row', {}, versionLabel, buildLabel)),
          settingRow(t('License'), null, licenseLabel),
          settingRow(t('Data folder'), null, dataDirLabel)),
        settingsCard(null,
          settingRow(t('Updates'), t('Checks GitHub for a newer release.'), checkUpdatesBtn),
          updateStatus,
          settingRow(t('Check for updates automatically'), t('Checks GitHub each time StepForge starts, and shows “Update available” next to StepForge at the top.'),
            makeSwitch(checkOnStart, t('Check for updates automatically')))),
        supportCard,
        supportNote,
        el('div.settings-actions', {},
          el('button.icon.settings-github', { type: 'button', title: t('Project on GitHub'), 'aria-label': t('Project on GitHub'), onClick: openLink('https://github.com/Twest2/StepForge') },
            el('img', { src: '../assets/icons/github.svg', alt: '' })),
          el('button', { type: 'button', onClick: openLink('https://github.com/Twest2/StepForge/releases') }, t('Release notes')),
          el('button', { type: 'button', onClick: openLink('https://github.com/Twest2/StepForge/issues') }, t('Report an issue'))),
      ] },
    ];
    const navButtons = new Map();
    const panes = new Map();
    const settingsId = ++settingsDialogCount;
    const showSection = (id) => {
      for (const [key, button] of navButtons) {
        button.classList.toggle('active', key === id);
        button.setAttribute('aria-selected', String(key === id));
        button.tabIndex = key === id ? 0 : -1;
      }
      for (const [key, pane] of panes) pane.hidden = key !== id;
      content.scrollTop = 0;
    };
    const nav = el('nav.settings-nav', { role: 'tablist', 'aria-label': t('Settings sections') });
    const navMedia = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 720px)') : null;
    const syncNavOrientation = () => nav.setAttribute('aria-orientation', navMedia?.matches ? 'horizontal' : 'vertical');
    syncNavOrientation(); navMedia?.addEventListener?.('change', syncNavOrientation);
    const disposeSettings = () => {
      navMedia?.removeEventListener?.('change', syncNavOrientation);
      document.removeEventListener('keydown', undoRemovedPlaceholder);
      accountsPanel.dispose();
    };
    const content = el('div.settings-content');
    for (const item of sections) {
      const button = el('button.settings-nav-item', { type: 'button', role: 'tab', id: `settings-tab-${settingsId}-${item.id}`, 'aria-controls': `settings-pane-${settingsId}-${item.id}`, onClick: () => {
        // Choosing Accounts always starts from the list of services.
        if (item.id === 'accounts') accountsPanel.show(null);
        showSection(item.id);
      }, onKeyDown: event => {
        const horizontal = navMedia?.matches;
        const move = event.key === (horizontal ? 'ArrowRight' : 'ArrowDown') ? 1 : event.key === (horizontal ? 'ArrowLeft' : 'ArrowUp') ? -1 : 0;
        if (!move && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault(); event.stopPropagation();
        const buttons = [...navButtons.values()], at = buttons.indexOf(button);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + move + buttons.length) % buttons.length;
        buttons[next].click(); buttons[next].focus();
      } },
        item.label, item.badge ? betaBadge(item.badge) : null);
      navButtons.set(item.id, button);
      nav.append(button);
      const pane = el('section.settings-pane', { role: 'tabpanel', id: `settings-pane-${settingsId}-${item.id}`, 'aria-labelledby': button.id },
        item.id === 'about' ? null : el('header.settings-pane-head', {},
          el('h3', {}, item.label),
          item.description ? el('p.setting-desc', {}, item.description) : null),
        ...item.content);
      panes.set(item.id, pane);
      content.append(pane);
    }
    content.prepend(managedNote);
    form.append(el('div.settings-layout', {}, nav, content));
    showSection(navButtons.has(initialSection) ? initialSection : 'general');

    // Persist only the changed field, so another surface's edits to related
    // settings (for example, a recording or a cloud account) survive.
    const bind = (input, keyPath, read) => {
      const editable = ['number', 'url', 'text'].includes(input.type);
      if (input.type === 'number') input.required = true;
      if (editable) input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        input.blur();
      });
      input.addEventListener('change', () => {
        if (input.type === 'number' || input.type === 'url') {
          const invalid = !input.validity.valid;
          input.setAttribute('aria-invalid', String(invalid));
          if (invalid) {
            input.reportValidity();
            return;
          }
        }
        void persist(keyPath, read(input));
      });
    };
    const value = (input) => input.value;
    const trimmed = (input) => input.value.trim();
    const checked = (input) => input.checked;
    const number = (input) => Number(input.value);
    const bound = [
      [appearance, 'appearance', value],
      [spellcheck, 'spellcheck', checked],
      [checkOnStart, 'updates.checkOnStart', checked],
      [delayMs, 'capture.delayMs', number],
      [captureMode, 'capture.mode', value],
      [recordingControls, 'capture.recordingControls', value],
      [clickMarker, 'capture.clickMarker', checked],
      [smartCropping, 'capture.smartCropping', checked],
      [focusAmount, 'capture.focusAmount', number],
      [fallbackTrigger, 'capture.fallbackTrigger', value],
      [autoIntervalSec, 'capture.autoIntervalSec', number],
      [captureHotkey, 'capture.hotkeyCapture', trimmed],
      [pauseHotkey, 'capture.hotkeyPauseResume', trimmed],
      [captureOutside, 'capture.captureOutsideClicks', checked],
      [hideCursor, 'capture.hideCursor', checked],
      [focusedDefault, 'editor.focusedViewDefaultForNewSteps', checked],
      [returnToSelect, 'editor.returnToSelect', checked],
      [openFolder, 'exports.openFolderAfterExport', checked],
      [codeTheme, 'exports.codeTheme', value],
      [imageQuality, 'images.webpQuality', (input) => number(input) / 100],
      [keepLast, 'backups.keepLast', number],
      [trashDays, 'library.trashDays', number],
      [reviewDefault, 'library.reviewAfterDays', number],
      [redactOnCapture, 'redaction.onCapture', checked],
      [redactTerms, 'redaction.terms', (input) => [...new Set(input.value.split('\n').map((term) => term.trim()).filter(Boolean))].slice(0, 200)],
      [aiEnabled, 'ai.enabled', checked],
      [aiAutoDoc, 'ai.autoDoc', checked],
      [aiScreenshots, 'ai.attachScreenshots', checked],
      [aiProvider, 'ai.provider', value],
      [ollamaHost, 'ai.ollama.host', trimmed],
      [ollamaModel, 'ai.ollama.model', trimmed],
      [openaiUrl, 'ai.openai.baseUrl', trimmed],
      [openaiModel, 'ai.openai.model', trimmed],
      [openaiVision, 'ai.openai.vision', checked],
      [temperatureMode, 'ai.temperature', temperatureChoice],
      [temperatureValue, 'ai.temperature', temperatureChoice],
      [agentsScreenshots, 'ai.agents.screenshots', checked],
      [agentsBranding, 'ai.agents.branding', checked],
    ];
    for (const [input, keyPath, read] of bound) bind(input, keyPath, read);

    // Turning Hide cursor on also turns the click marker off; nothing else links them.
    hideCursor.addEventListener('change', () => {
      if (!hideCursor.checked || !clickMarker.checked || clickMarker.disabled) return;
      clickMarker.checked = false;
      clickMarker.dispatchEvent(new Event('change'));
    });

    imageCompression.addEventListener('change', () => {
      const choice = imageCompression.value;
      void enqueueChange(async () => {
        await writeSetting('images.format', choice === 'off' ? 'png' : 'webp');
        if (choice !== 'off') await writeSetting('images.lossless', choice !== 'lossy');
      });
    });

    agentsEnabled.addEventListener('change', () => {
      const enabled = agentsEnabled.checked;
      void enqueueChange(async () => {
        try {
          await writeSetting('ai.agents.enabled', enabled);
        } catch (error) {
          if (agentsEnabled.checked === enabled) {
            agentsEnabled.checked = Boolean(currentSettings.ai?.agents?.enabled);
            updateAiVisibility();
          }
          throw error;
        }
      });
    });

    const savePlaceholders = () => {
      const entries = rows.flatMap((row) => {
        const key = row.querySelector('.global-placeholder-name').value.trim().replace(/^\[\[(.*?)\]\]$/, '$1').trim();
        const text = row.querySelector('.global-placeholder-value').value;
        if (!key) return [];
        const value = typeof row.placeholderValue === 'string' && row.placeholderValue && text === row.placeholderOriginalText
          ? row.placeholderValue : { format: 'markdown', text };
        return [[key, value]];
      });
      if (new Set(entries.map(([key]) => key)).size !== entries.length) {
        showSaveError(t('Each placeholder needs a different name.'));
        return;
      }
      void enqueueChange(() => api.settings.setGlobalPlaceholders(Object.fromEntries(entries)));
    };

    language.addEventListener('change', () => {
      const next = language.value;
      void enqueueChange(async () => {
        try {
          if (flushEdits && !await flushEdits()) throw new Error(t('Save your guide before changing the language.'));
          if (!await saveKey()) { language.value = currentSettings.language || 'system'; syncLanguageBeta(); return; }
          await api.app.setLanguage({ language: next });
          currentSettings = { ...currentSettings, language: next };
          onSettingsChanged?.(currentSettings);
        } catch (error) {
          if (language.value === next) {
            language.value = currentSettings.language || 'system';
            syncLanguageBeta();
          }
          throw error;
        }
      });
    });

    const { requestDismiss } = openModal({
      title: t('Settings'),
      body: form,
      wide: true,
      footer: [
        saveError,
        el('button', { type: 'button', onClick: () => requestDismiss() }, t('Close')),
      ],
      isDirty: () => changeFailed,
      beforeDismiss: async () => {
        // Escape can dismiss while an edit still has focus. Blur commits it
        // in exactly the same way as clicking Close or moving to another row.
        const focused = document.activeElement;
        if (form.contains(focused)) focused.blur();
        await pendingChanges;
        if (changeFailed) return false;
        if (await saveKey()) return true;
        showSection('ai');
        openaiKey.focus();
        return false;
      },
      onClose: () => {
        disposeSettings();
        api.cloud?.setSettingsOpen?.(false);
        done();
      },
    });

    // Every setting a file can hold: its section, name and how to show a value,
    // taken from the controls above so the two can't drift apart.
    const settingControls = new Map([
      ...bound.filter(([input]) => input !== temperatureValue).map(([input, keyPath]) => [keyPath, input]),
      ['images.compression', imageCompression], ['ai.agents.enabled', agentsEnabled], ['language', language], ['ai.openai.apiKey', openaiKey],
    ]);
    const settingFields = () => {
      const onOff = (on) => (on ? t('On') : t('Off'));
      const fields = new Map();
      for (const [key, input] of settingControls) {
        const pane = input.closest('.settings-pane');
        const section = navButtons.get([...panes].find(([, node]) => node === pane)[0]).textContent;
        const name = input.closest('.setting-row').querySelector('.setting-title').textContent;
        const group = openaiFields.contains(input) ? t('OpenAI-compatible server') : ollamaFields.contains(input) ? t('Ollama') : '';
        const format = (v) => {
          if (key === 'ai.temperature') return v === null ? t('Model default') : String(v);
          if (key === 'images.webpQuality') return `${Math.round(v * 100)}%`;
          if (typeof v === 'boolean') return onOff(v);
          if (Array.isArray(v)) return v.join(', ') || t('None');
          const option = input.tagName === 'SELECT' && [...input.options].find((o) => o.value === String(v));
          return option ? option.textContent : String(v ?? '') || t('None');
        };
        fields.set(key, { section, title: group ? `${group} · ${name}` : name, format });
      }
      const accounts = t('Accounts');
      fields.set('accounts.blockSync', { section: accounts, title: t('Block cloud sync'), description: t('Turns off syncing with Google Drive, OneDrive, Dropbox and WebDAV.'), format: onOff });
      fields.set('accounts.blockPublishing', { section: accounts, title: t('Block publishing'), description: t('Turns off publishing to GitHub Pages, Confluence, Wiki.js and every other site.'), format: onOff });
      fields.set('wikijs', { section: accounts, title: t('Wiki.js publishing defaults'),
        format: (v) => [v.published ? t('Published') : t('Not published'), v.tags.join(', '), v.locale].filter(Boolean).join(' · ') });
      fields.set('placeholders', { section: t('Placeholders'), title: t('Placeholders'), format: (v) => Object.keys(v).join(', ') || t('None') });
      return fields;
    };
    // Leaves Settings with nothing unsaved, for a change that reloads the window.
    const readyToReload = async () => {
      await pendingChanges;
      if (flushEdits && !await flushEdits()) throw new Error(t('Save your guide first.'));
      api.cloud?.setSettingsOpen?.(false);
    };
    void api.settingsFile?.status().then((status) => {
      for (const key of status.locked) {
        lockSettingRow(settingControls.get(key)?.closest('.setting-row'));
        if (key === 'placeholders') {
          for (const control of [addPlaceholderBtn, ...placeholderRows.querySelectorAll('textarea, button')]) control.disabled = true;
          placeholderRows.before(managedBadge());
        }
      }
      managedNote.hidden = !status.locked.length;
      unlockSettingsRow.hidden = !status.canUnlock;
      exportSettingsBtn.disabled = false;
      importSettingsBtn.disabled = false;
    }).catch((error) => showSaveError(error.message));
    exportSettingsBtn.addEventListener('click', () => {
      void enqueueChange(async () => {
        void showExportSettingsDialog(api, { status: await api.settingsFile.status(), fields: settingFields() });
      });
    });
    importSettingsBtn.addEventListener('click', async () => {
      showSaveError('');
      try {
        await pendingChanges;
        const plan = await api.settingsFile.choose();
        if (!plan.ok) return;
        if (!await confirmSettingsImport(plan, { status: await api.settingsFile.status(), fields: settingFields() })) return;
        await readyToReload();
        sessionStorage.setItem('settings-notice', t('Settings imported.')); // The window reloads.
        await api.settingsFile.import();
      } catch (error) {
        sessionStorage.removeItem('settings-notice');
        showSaveError(error.message);
      }
    });
    unlockSettingsBtn.addEventListener('click', async () => {
      if (!await confirmDialog(t('Remove the locks from this computer? Other computers that imported the file keep theirs.'), { okLabel: t('Remove locks') })) return;
      try {
        await readyToReload();
        sessionStorage.setItem('settings-notice', t('Locks removed.')); // The window reloads.
        await api.settingsFile.unlock();
      } catch (error) {
        sessionStorage.removeItem('settings-notice');
        showSaveError(error.message);
      }
    });

    if (highlightSupport) {
      supportCard.classList.add('support-glow');
      supportCard.scrollIntoView({ block: 'center' });
      // A moment after the dialog appears, so screen readers announce the change.
      setTimeout(() => {
        supportNote.textContent = t('No problem. You’ll find this here if you change your mind.');
        supportNote.scrollIntoView({ block: 'nearest' });
      }, 250);
      // Fades two seconds after the last pulse, then gives up its space.
      setTimeout(() => supportNote.classList.add('fading'), 4650);
      setTimeout(() => { supportNote.textContent = ''; }, 5250);
    }

    form.addEventListener('submit', (event) => event.preventDefault());
    testAiBtn.addEventListener('click', testAiConnection);
    aiEnabled.addEventListener('change', () => {
      updateAiVisibility();
      updateAiStatus(
        aiEnabled.checked
          ? t('Use the AI ▾ menu in a guide. Test connection checks that the model is ready.')
          : t('AI is off. These settings are kept for later.'),
      );
    });
  });
}

// Export options an exporter doesn't name (no OPTION_INFO label) are named
// from their key, as in English here; these give that name in every language.
/** Draft title and image; choosing a file never creates a step. */
function showAddStepDialog({ onChooseImage } = {}) {
  return new Promise(resolve => {
    let image = null;
    let closed = false;
    let choosing = false;
    const title = makeInput('', 'text', { placeholder: t('Untitled step'), maxLength: 1000 });
    const imageStatus = el('p.muted', { role: 'status', 'aria-live': 'polite' }, t('No image selected. The step can be added without one.'));
    const error = el('p', { role: 'alert', hidden: true });
    const refreshImage = () => {
      imageStatus.textContent = image
        ? t('{name} ({width} × {height} px)', { name: image.name, width: image.size.width, height: image.size.height })
        : t('No image selected. The step can be added without one.');
      remove.hidden = !image;
    };
    const remove = el('button', { type: 'button', hidden: true, onClick: () => { image = null; refreshImage(); choose.focus(); } }, t('Remove image'));
    const choose = el('button', { type: 'button', onClick: async () => {
      choosing = true; choose.disabled = true; add.disabled = true; error.hidden = true;
      try {
        const picked = await onChooseImage?.();
        if (!closed && picked) { image = picked; refreshImage(); }
      } catch (cause) {
        error.textContent = t('Could not choose an image: {error}', { error: cause.message });
        error.hidden = false;
      } finally { choosing = false; choose.disabled = false; add.disabled = false; }
    } }, t('Choose image'));
    const accept = () => {
      if (closed || choosing) return;
      const draft = { title: title.value.trim(), image };
      closed = true; close(); resolve(draft);
    };
    const add = el('button.primary', { type: 'button', onClick: accept }, t('Add'));
    const form = el('form.add-step-form', { onSubmit: event => { event.preventDefault(); accept(); } },
      el('label', {}, t('Step title'), title),
      el('div.add-step-image', {}, el('div', {}, t('Image (optional)')), imageStatus, el('div.row', {}, choose, remove)), error);
    const { close, requestDismiss, node } = openModal({
      title: t('Add step'), body: form, initialFocus: title,
      isDirty: () => Boolean(title.value || image),
      footer: [el('button', { type: 'button', onClick: () => requestDismiss() }, t('Cancel')), add],
      onClose: () => { closed = true; resolve(null); },
    });
    node.classList.add('add-step-modal');
  });
}

function showExportDialog({
  formats,
  templatesByFormat = {},
  defaultFormat = 'pdf',
  defaultOutDir = '',
  onChooseDir,
  onCheckDir,
  onExport,
  onPreview,           // async ({ format, options, brandProfileId }) => { file, view, steps }: the live preview
  onOpenFile,          // (file) => open a preview file in its own app
  onLoadDefaults,      // async (format) => exporter DEFAULT_TEMPLATE
  onLoadTemplate,      // async (format, name) => saved options
  onSaveTemplate,      // async (format, name, options)
  onManageTemplates,   // async (format) => refreshed template name list
  onChooseImage,       // async () => picked image path or null
  webPublish = null,   // { ready, formats, expiryDays, defaultExpiryDays }: offer publishing HTML exports
  publishTargets = {}, // format -> site name, for formats the Share menu can publish directly
  onPublishInstead,    // (format) => called after the dialog closes to publish instead of exporting
  quality = [],        // findings from api.guide.quality, shown above the options
  onShowFinding,       // (finding) => jump to it; runs after the dialog closes
  branding = null,     // { profiles: [{ id, name }], activeId }: brand profile choice (Settings → Branding)
  remembered = null,   // { format, templates: { format: name }, options: { format: {...} } } from the last time
  onRemember,          // (same shape) => save it; called whenever the dialog closes
} = {}) {
  return new Promise((resolve) => {
    const formatOptions = (formats || []).map((f) => {
      if (typeof f === 'string') return { value: f, label: f };
      return {
        value: f.id || f.value || f.name,
        label: f.label || f.id || f.value || f.name,
        description: f.description || '',
        options: f.options || {},
        badge: f.badge || '',
      };
    });
    const formatInfo = (value) => formatOptions.find((f) => f.value === value) || {};
    // What was chosen last time, per format: it opens that way again, and
    // whatever is changed here is kept for next time however the dialog closes.
    const memory = {
      templates: { ...(remembered?.templates || {}) },
      options: { ...(remembered?.options || {}) },
    };
    const startFormat = formatOptions.some((f) => f.value === remembered?.format) ? remembered.format : defaultFormat;
    // A list option can only hold text, so the badge goes in its label too.
    const formatSelect = makeSelect(startFormat, formatOptions.map((f) => ({ ...f, label: f.badge ? `${f.label} (${t(f.badge)})` : f.label })));
    formatSelect.value = startFormat;
    const formatDesc = el('div.muted.export-format-desc');
    const templateSelect = makeSelect('', [{ value: '', label: t('Default template') }]);
    const outDirInput = makeInput(defaultOutDir, 'text', { placeholder: t('Choose an output folder') });
    outDirInput.setAttribute('aria-label', t('Output folder'));
    const refreshOutDir = () => {
      outDirInput.title = outDirInput.value;
    };
    outDirInput.addEventListener('input', refreshOutDir);
    refreshOutDir();
    const optionsHost = el('div', { className: 'export-options' });
    // Branding: the active profile unless another (or none) is picked for this export.
    // Your profiles, then the built-in themes, each in its own group (app/renderer/branding.js).
    const brandProfiles = branding?.profiles || [];
    const brandChoice = el('select', {}, ...brandOptions(brandProfiles, brandProfiles.some((p) => p.id === branding?.activeId) ? branding.activeId : ''));
    brandChoice.setAttribute('aria-label', t('Branding'));
    const brandNote = el('span.muted');
    const refreshBrandNote = () => {
      brandNote.textContent = formatSelect.value === 'json' ? t('JSON exports keep the raw data and aren’t branded.') : t('Change the default in Settings → Branding.');
    };

    // The effective option set shown to (and edited by) the user.
    let defaults = {};
    let current = {};
    const optionInputs = [];
    const validOptions = () => optionInputs.every((input) => input.reportValidity?.() !== false);

    const toColorValue = (v) => (/^#[0-9a-f]{6}$/i.test(String(v)) ? String(v).toLowerCase() : '#000000');

    function optionControl(key, defVal, value, info) {
      const set = (v) => {
        current[key] = v;
        schedulePreview();
        // Options that only apply when this one is set show or hide with it.
        if (Object.values(formatInfo(formatSelect.value).options || {}).some((o) => o.dependsOn === key)) renderOptions();
      };
      if (info.choices) {
        const selected = info.choices.some((choice) => choice.value === value) ? value : defVal;
        const input = makeSelect(selected, info.choices);
        input.setAttribute('aria-label', info.label);
        input.addEventListener('change', () => set(input.value));
        return input;
      }
      if (typeof defVal === 'boolean') {
        const input = el('input', { type: 'checkbox', checked: Boolean(value) });
        input.addEventListener('change', () => set(input.checked));
        return makeSwitch(input, info.label);
      }
      if (typeof defVal === 'number') {
        const scale = info.scale || 1;
        const input = makeInput(Math.round((value / scale) * 1000) / 1000, 'number', {
          step: info.step ?? 'any', min: info.min ?? '', max: info.max ?? '', required: true,
        });
        input.setAttribute('aria-label', info.unit ? `${info.label} (${info.unit})` : info.label);
        optionInputs.push(input);
        input.addEventListener('input', () => {
          if (input.value !== '' && Number.isFinite(Number(input.value))) set(Math.round(Number(input.value) * scale * 1000) / 1000);
        });
        return info.unit ? el('div.row.export-number', {}, input, el('span.muted', {}, info.unit)) : input;
      }
      if (info.type === 'color') {
        const input = makeInput(toColorValue(value), 'color');
        input.addEventListener('input', () => set(input.value.toUpperCase()));
        return input;
      }
      if (info.type === 'textarea') {
        const input = el('textarea', { rows: 3, spellcheck: false, placeholder: info.placeholder || '' });
        input.value = value;
        input.addEventListener('input', () => set(input.value));
        return input;
      }
      if (info.type === 'file') {
        const input = makeInput(value, 'text', { readOnly: true, placeholder: t('None') });
        const clear = el('button', { type: 'button', disabled: !value,
          onClick: () => { input.value = ''; clear.disabled = true; set(''); } }, t('Clear'));
        const choose = el('button', { type: 'button', disabled: typeof onChooseImage !== 'function',
          onClick: async () => {
            const picked = await onChooseImage?.();
            if (picked) { input.value = picked; clear.disabled = false; set(picked); }
          } }, t('Choose'));
        return el('div.row', {}, input, choose, clear);
      }
      const input = makeInput(value, 'text', { placeholder: info.placeholder || '' });
      input.addEventListener('input', () => set(input.value));
      return input;
    }

    function renderOptions() {
      clearNode(optionsHost);
      optionInputs.length = 0;
      const meta = formatInfo(formatSelect.value).options || {};
      const entries = Object.entries(defaults)
        .filter(([key, v]) => ['boolean', 'number', 'string'].includes(typeof v) && !meta[key]?.hidden)
        .filter(([key]) => {
          const info = meta[key];
          if (!info?.dependsOn) return true;
          // Shown while the option it depends on is on, or set to dependsOnValue.
          const value = current[info.dependsOn] ?? defaults[info.dependsOn];
          return info.dependsOnValue === undefined ? Boolean(value) : [].concat(info.dependsOnValue).includes(value);
        });
      if (!entries.length) {
        optionsHost.append(el('div.muted', {}, t('This format has no adjustable options.')));
        return;
      }
      let group = null;
      for (const [key, defVal] of entries) {
        const info = meta[key] || {};
        if (info.group && info.group !== group) {
          group = info.group;
          optionsHost.append(el('h3.export-option-group', {}, group));
        }
        const value = current[key] ?? defVal;
        // Every built-in option has a label in its exporter's OPTION_INFO; this fallback is only for unknown keys.
        const label = info.label || key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
        optionsHost.append(settingRow(label, info.hint || '', optionControl(key, defVal, value, { ...info, label })));
      }
    }

    // The format whose options `current` holds, once they have loaded.
    let optionsFormat = null;
    // `restore` brings back what was last chosen for this format; picking a
    // template or a brand loads that afresh instead.
    async function refreshOptions({ restore = false } = {}) {
      const format = formatSelect.value;
      optionsFormat = null;
      const loadedDefaults = (await onLoadDefaults?.(format, brandChoice.value)) || {};
      const saved = templateSelect.value
        ? (await onLoadTemplate?.(format, templateSelect.value)) || {}
        : {};
      if (format !== formatSelect.value) return; // the format changed meanwhile
      defaults = loadedDefaults;
      current = restore && memory.options[format] ? { ...memory.options[format] } : { ...saved };
      optionsFormat = format;
      renderOptions();
      schedulePreview(0);
    }

    function refreshTemplates(list = templatesByFormat[formatSelect.value] || []) {
      clearNode(templateSelect);
      templateSelect.append(el('option', { value: '' }, t('Default template')));
      for (const name of list) templateSelect.append(el('option', { value: name }, name));
    }
    const restoreTemplate = () => {
      const name = memory.templates[formatSelect.value];
      if (name && (templatesByFormat[formatSelect.value] || []).includes(name)) templateSelect.value = name;
    };

    const refreshFormatDesc = () => {
      const info = formatInfo(formatSelect.value);
      formatDesc.replaceChildren(...(info.badge ? [betaBadge(info.badge), ' '] : []), info.description || '');
    };

    // Publish on the web: HTML exports can also go to the user's GitHub Pages
    // site (Settings → Accounts → GitHub), using the options chosen here.
    const publishInput = el('input', { type: 'checkbox', disabled: !webPublish?.ready });
    const publishDays = makeSelect(String(webPublish?.defaultExpiryDays || 7),
      (webPublish?.expiryDays || []).map((days) => ({ value: String(days), label: tn(days, '{count} day', '{count} days') })));
    const publishDaysRow = settingRow(t('Keep it online for'), t('The guide is removed from the web after this.'), publishDays);
    const publishWarning = el('p.gh-note', { role: 'note' },
      el('strong', {}, t('Published guides are public.')), ' ',
      t('Anyone with the link can open it, and anyone who looks at your GitHub repository can find it. Blur passwords and other private details before you export.'));
    const publishBox = el('fieldset.export-publish', {},
      el('legend', {}, t('Publish on the web')),
      settingRow(t('Publish on the web'),
        webPublish?.ready
          ? t('After exporting, also put this guide on your GitHub Pages site and get a link to share.')
          : t('Connect GitHub in Settings → Accounts → GitHub to publish guides on the web.'),
        makeSwitch(publishInput, t('Publish on the web'))),
      publishDaysRow,
      publishWarning);
    const publishing = () => Boolean(webPublish?.ready && publishInput.checked && (webPublish.formats || []).includes(formatSelect.value));
    function refreshPublish() {
      publishBox.hidden = !webPublish || !(webPublish.formats || []).includes(formatSelect.value);
      publishDaysRow.hidden = !publishing();
      publishWarning.hidden = !publishing();
      // Runs only after the footer buttons exist; leaves a busy button alone.
      if (!exportBtn.disabled) exportBtn.textContent = publishing() ? t('Export and publish') : t('Export');
    }
    publishInput.addEventListener('change', () => refreshPublish());

    // Confluence and Wiki.js: publishing makes the page for you, so point to
    // it. The export still works for people who upload by hand.
    const publishInsteadBtn = el('button', { type: 'button' });
    const publishInsteadNote = el('p.gh-note.export-publish-instead', { role: 'note' });
    function refreshPublishInstead() {
      const site = publishTargets[formatSelect.value];
      publishInsteadNote.hidden = !site || typeof onPublishInstead !== 'function';
      if (publishInsteadNote.hidden) return;
      publishInsteadBtn.textContent = t('Publish to {site}', { site });
      publishInsteadNote.replaceChildren(
        el('span', {}, el('strong', {}, t('Publishing to {site} is easier.', { site })), ' ',
          t('Share → Publish to {site} creates the page for you, uploads its screenshots and updates the same page when you publish again. Export only if you’d rather upload the files yourself.', { site })),
        publishInsteadBtn);
    }
    publishInsteadBtn.addEventListener('click', () => {
      const format = formatSelect.value;
      finish(false);
      onPublishInstead(format);
    });

    // The format on screen, and keeping its choices when leaving it.
    let shownFormat = formatSelect.value;
    const keepFormatChoices = () => {
      if (optionsFormat !== shownFormat) return; // never loaded: keep what was remembered
      memory.templates[shownFormat] = templateSelect.value;
      memory.options[shownFormat] = effectiveOptions();
    };
    let rememberedOnClose = false;
    const remember = () => {
      if (rememberedOnClose) return;
      rememberedOnClose = true;
      clearTimeout(previewTimer);
      keepFormatChoices();
      onRemember?.({ format: shownFormat, templates: { ...memory.templates }, options: { ...memory.options } });
    };
    // Every way out of the dialog keeps what was chosen.
    const finish = (value) => { remember(); close(); resolve(value); };

    formatSelect.addEventListener('change', () => {
      keepFormatChoices();
      shownFormat = formatSelect.value;
      refreshFormatDesc(); refreshPublishInstead(); refreshTemplates(); restoreTemplate();
      refreshOptions({ restore: true }); refreshPublish(); refreshBrandNote();
    });
    // The brand's colors are the options' defaults.
    brandChoice.addEventListener('change', () => refreshOptions());
    refreshBrandNote();
    refreshPublishInstead();
    refreshFormatDesc();
    templateSelect.addEventListener('change', () => refreshOptions());
    refreshTemplates();
    restoreTemplate();
    refreshOptions({ restore: true });

    const effectiveOptions = () => {
      // only keep values that differ from defaults, so templates stay minimal
      const out = {};
      for (const [k, v] of Object.entries(current)) {
        if (v !== undefined && v !== defaults[k]) out[k] = v;
      }
      return out;
    };

    const saveTplBtn = el('button', {
      type: 'button',
      onClick: async () => {
        if (!validOptions()) return;
        const name = await promptText({ title: t('Save template'), label: t('Template name'), value: templateSelect.value || '' });
        if (!name || !name.trim()) return;
        await onSaveTemplate?.(formatSelect.value, name.trim(), effectiveOptions());
        const list = await onManageTemplates?.(formatSelect.value, null);
        refreshTemplates(list || []);
        templateSelect.value = name.trim();
      },
    }, t('Save as template'));

    const manageBtn = el('button', {
      type: 'button',
      onClick: async () => {
        const list = await onManageTemplates?.(formatSelect.value, 'manage');
        refreshTemplates(list || []);
        refreshOptions();
      },
    }, t('Manage'));

    /** Choose… : resolves true once a folder is in the field. */
    const chooseOutDir = async () => {
      if (typeof onChooseDir !== 'function') return false;
      const chosen = await onChooseDir(formatSelect.value);
      if (chosen) { outDirInput.value = chosen; refreshOutDir(); }
      return Boolean(chosen);
    };

    // Live preview: the first few steps, exported again shortly after each
    // change, one export at a time.
    const previewHost = el('div.export-preview-frame');
    const previewStatus = el('span.muted', { role: 'status', 'aria-live': 'polite' });
    let previewFile = null;
    const openPreviewBtn = el('button', { type: 'button', disabled: true,
      onClick: () => { if (previewFile) onOpenFile?.(previewFile); } }, t('Open in its own app'));
    const previewPane = el('section.export-preview', { 'aria-label': t('Preview') },
      el('div.export-preview-bar', {}, el('strong', {}, t('Preview')), previewStatus, openPreviewBtn),
      previewHost);
    let previewTimer = null;
    let previewBusy = false;
    let previewAgain = false;
    let previewKey = '';
    // Typing waits a moment; opening the dialog or picking a format or template doesn't.
    function schedulePreview(delay = 400) {
      if (typeof onPreview !== 'function') return;
      clearTimeout(previewTimer);
      previewTimer = setTimeout(runPreview, delay);
    }
    // Each format's last preview, shown again at once when nothing about it changed.
    const previewByFormat = new Map(); // format -> { key, result }
    async function runPreview() {
      if (rememberedOnClose) return;
      if (previewBusy) { previewAgain = true; return; }
      // Wait for the format's options, and for numbers that make sense.
      if (optionsFormat !== formatSelect.value || !optionInputs.every((input) => input.checkValidity?.() !== false)) return;
      const request = { format: formatSelect.value, options: effectiveOptions(), brandProfileId: branding ? brandChoice.value : undefined };
      const key = JSON.stringify(request);
      if (key === previewKey) return;
      const kept = previewByFormat.get(request.format);
      if (kept?.key === key) { showPreview(kept.result); previewKey = key; return; }
      previewBusy = true;
      previewStatus.textContent = t('Updating…');
      try {
        const result = await onPreview(request);
        showPreview(result);
        previewKey = key;
        previewByFormat.set(request.format, { key, result });
      } catch {
        previewStatus.textContent = t('The preview could not be made.');
      } finally {
        previewBusy = false;
        if (previewAgain) { previewAgain = false; void runPreview(); }
      }
    }
    function showPreview(result) {
      previewFile = result?.file || null;
      openPreviewBtn.disabled = !previewFile;
      previewStatus.textContent = '';
      const view = result?.view;
      if (!view) {
        previewHost.replaceChildren(el('p.muted.export-preview-none', {}, t('This format can’t be shown here. Open it in its own app to check it.')));
        return;
      }
      // The new frame stays hidden until it has loaded, so the old one doesn't flash white.
      const frame = el('iframe', { className: view.kind, title: t('Preview'), src: view.url });
      // The PDF viewer can't run in a sandbox; pages keep the scripts their CSP allows but not this window's origin.
      if (view.kind !== 'pdf') frame.setAttribute('sandbox', view.kind === 'html' ? 'allow-scripts' : '');
      frame.style.visibility = 'hidden';
      const old = [...previewHost.children];
      frame.addEventListener('load', () => { frame.style.visibility = ''; old.forEach((node) => node.remove()); }, { once: true });
      previewHost.append(frame);
    }

    const settingsColumn = el('div.export-dialog', {},
      qualityPanel(quality, (finding) => { finish(false); onShowFinding?.(finding); }),
      labeledRow(t('Format'), el('div.export-format', {}, formatSelect, formatDesc, publishInsteadNote)),
      labeledRow(t('Template'), el('div.row', {}, templateSelect, saveTplBtn, manageBtn)),
      branding ? labeledRow(t('Branding'), el('div.row', {}, brandChoice, brandNote)) : null,
      labeledRow(t('Output folder'), el('div.row.export-output-folder', {}, outDirInput, el('button', {
        type: 'button',
        disabled: typeof onChooseDir !== 'function',
        onClick: chooseOutDir,
      }, t('Choose')))),
      el('fieldset', {}, el('legend', {}, t('Options')), optionsHost),
      publishBox,
    );
    const body = el('div.export-layout', {}, settingsColumn, previewPane);

    const payload = () => ({
      format: formatSelect.value,
      templateName: templateSelect.value || null,
      options: effectiveOptions(),
      outDir: outDirInput.value.trim() || null,
      publish: publishing() ? { days: Number(publishDays.value) } : null,
      brandProfileId: branding ? brandChoice.value : undefined,
    });

    const cancelBtn = el('button', { onClick: () => requestDismiss() }, t('Cancel'));
    const exportBtn = el('button.primary', {
      onClick: async () => {
        if (typeof onExport !== 'function' || !validOptions()) return;
        // No usable folder: ask for one before showing "Exporting…"; cancelling leaves the dialog as it was.
        const outDir = outDirInput.value.trim();
        const usable = outDir && (typeof onCheckDir !== 'function' || await onCheckDir(outDir).catch(() => false));
        if (!usable && typeof onChooseDir === 'function' && !(await chooseOutDir())) return;
        cancelBtn.disabled = true;
        setButtonLoading(exportBtn, true, t('Exporting…'));
        try {
          const ok = await onExport(payload());
          if (ok !== false) {
            finish(true);
            return;
          }
        } finally {
          cancelBtn.disabled = false;
          setButtonLoading(exportBtn, false);
          refreshPublish();
        }
      },
    }, t('Export'));
    refreshPublish();

    const { close, requestDismiss, node: modalNode } = openModal({
      title: t('Export'),
      body,
      footer: [cancelBtn, exportBtn],
      wide: true,
      // No discard prompt: ×, Esc and Cancel close the dialog, and what was
      // changed is kept for next time rather than thrown away.
      onClose: () => { remember(); resolve(false); },
    });
    modalNode.classList.add('export-modal');
  });
}

/** Template management list: rename / duplicate / delete / import / export. */
function showTemplateManager({ format, names = [], onRename, onDuplicate, onDelete, onImport, onExport }) {
  return new Promise((resolve) => {
    let list = [...names];
    const rows = el('div', { className: 'card-list' });

    function renderRows() {
      clearNode(rows);
      if (!list.length) {
        rows.append(el('div.muted', {}, t('No templates saved for this format yet.')));
        return;
      }
      for (const name of list) {
        rows.append(el('div.row', { style: { justifyContent: 'space-between', gap: '8px' } },
          el('span', {}, name),
          el('div.row', {},
            el('button', {
              type: 'button',
              onClick: async () => {
                const next = await promptText({ title: t('Rename template'), label: t('Name'), value: name });
                if (next && next.trim() && next.trim() !== name) {
                  if (list.some((n) => n !== name && n.toLowerCase() === next.trim().toLowerCase())) {
                    toast(t('A template named “{name}” already exists.', { name: next.trim() }), { error: true });
                    return;
                  }
                  list = await onRename(name, next.trim());
                  renderRows();
                }
              },
            }, t('Rename')),
            el('button', { type: 'button', onClick: async () => { list = await onDuplicate(name); renderRows(); } }, t('Duplicate')),
            el('button', { type: 'button', onClick: async () => { await onExport(name); } }, t('Share')),
            el('button.danger', { type: 'button', onClick: async () => { list = await onDelete(name); renderRows(); } }, t('Delete')),
          ),
        ));
      }
    }

    const { close } = openModal({
      title: t('Templates — {format}', { format }),
      body: el('div', {},
        el('div.row', { style: { marginBottom: '10px' } },
          el('button', { type: 'button', onClick: async () => { list = await onImport(); renderRows(); } }, t('Import .sfglt')),
          el('span.muted', {}, t('Templates are shareable as .sfglt files.')),
        ),
        rows,
      ),
      footer: [el('button.primary', { onClick: () => { close(); resolve(list); } }, t('Done'))],
      wide: true,
      onClose: () => resolve(list),
    });
    renderRows();
  });
}

function showLinkedGuideDialog({ guide, lock, onSave, onForceSave, onOpenArchive } = {}) {
  return new Promise((resolve) => {
    const linked = guide.linkedSource || {};
    const conflict = lock && !lock.acquired;
    const conflictInfo = lock && lock.conflict ? lock.conflict : {};
    const lockInfo = conflict
      ? t('Locked by {user}@{host}', { user: conflictInfo.user || t('another user'), host: conflictInfo.host || t('another host') })
      : t('No active conflict');

    const body = el('div', { className: 'linked-guide' },
      el('div', { className: 'card-list' },
        el('div.row', {}, el('span.muted', {}, t('Archive')), el('strong', {}, linked.path || t('Not linked'))),
        el('div.row', {}, el('span.muted', {}, t('Opened')), el('span', {}, fmtDate(linked.openedAt) || t('Unknown'))),
        el('div.row', {}, el('span.muted', {}, t('Last saved')), el('span', {}, fmtDate(linked.lastSavedAt) || t('Never'))),
        el('div.row', {}, el('span.muted', {}, t('Lock')), el('span', {}, lockInfo)),
      ),
      conflict ? el('div', { className: 'warn-banner' }, t('Another editor has the archive locked. You can force-save if you intend to overwrite it.')) : null,
    );

    const { close } = openModal({
      title: t('Linked guide'),
      body,
      footer: [
        el('button', { onClick: () => { close(); resolve(false); } }, t('Close')),
        el('button', {
          onClick: async () => {
            await onOpenArchive?.(guide);
          },
        }, t('Show file')),
        conflict ? el('button.primary', {
          onClick: async () => {
            await onForceSave?.(guide);
            close();
            resolve(true);
          },
        }, t('Force save')) : el('button.primary', {
          onClick: async () => {
            await onSave?.(guide);
            close();
            resolve(true);
          },
        }, t('Save now')),
      ],
      wide: true,
      onClose: () => resolve(false),
    });
  });
}

/** "Sep 22, 2026, 3:35 AM · auto" from a snapshot file name. */
function snapshotLabel(name) {
  const match = name.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-(.+?))?\.(?:zip|snapshot)$/);
  if (!match) return name;
  const [, day, h, m, sec, ms, label] = match;
  const when = new Date(`${day}T${h}:${m}:${sec}.${ms}Z`).toLocaleString(dateLocale, { dateStyle: 'medium', timeStyle: 'short' });
  const text = label?.replace(/_/g, ' ');
  return label ? `${when} · ${text === 'before optimizing images' ? t('Before optimizing images') : text}` : when;
}

function showBackupsDialog({ snapshots = [], onCreate, onRestore, onCompare } = {}) {
  return new Promise((resolve) => {
    let list = [...snapshots];
    const rows = el('div', { className: 'card-list' });

    function renderRows() {
      clearNode(rows);
      if (!list.length) {
        rows.append(el('div.muted', {}, t('No snapshots yet. Automatic snapshots are created as you work; create one manually any time.')));
        return;
      }
      for (const name of list) {
        const compareBtn = onCompare ? el('button', {
          type: 'button',
          title: t('See what changed between this snapshot and the guide now'),
          onClick: async () => {
            setButtonLoading(compareBtn, true, t('Comparing…'));
            let restored = false;
            try {
              restored = await onCompare(name);
            } finally {
              if (compareBtn.isConnected) setButtonLoading(compareBtn, false);
            }
            if (restored) { close(); resolve(true); }
          },
        }, t('Compare')) : null;
        rows.append(el('div.row', { style: { justifyContent: 'space-between', gap: '10px' } },
          el('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', flex: '1' }, title: name }, snapshotLabel(name)),
          compareBtn,
          el('button', {
            type: 'button',
            onClick: async () => {
              const restored = await onRestore?.(name);
              if (restored) close();
            },
          }, t('Restore')),
        ));
      }
    }

    const createBtn = el('button.primary', {
      type: 'button',
      onClick: async () => {
        const refreshed = await onCreate?.();
        if (Array.isArray(refreshed)) {
          list = refreshed;
          renderRows();
        }
      },
    }, t('Create snapshot'));

    const { close } = openModal({
      title: t('Backups & snapshots'),
      body: el('div', {},
        el('div.row', { style: { marginBottom: '10px' } }, createBtn,
          el('span.muted', {}, t('Compare shows what changed since a snapshot. Restores are undoable — the current state is snapshotted first.'))),
        rows,
      ),
      footer: [el('button', { onClick: () => { close(); resolve(true); } }, t('Close'))],
      wide: true,
      onClose: () => resolve(true),
    });
    renderRows();
  });
}

function showPlaceholdersDialog({ title = t('Placeholders'), hint = '', values = {}, onSave } = {}) {
  return new Promise((resolve) => {
    const rowsHost = el('div', { className: 'placeholder-rows' });
    const rows = [];
    const addRow = (key = '', value = '') => {
      const keyInput = makeInput(key, 'text', { placeholder: t('Name') });
      const valueInput = makeInput(value, 'text', { placeholder: t('Value') });
      const row = el('div.placeholder-row', {}, keyInput, valueInput,
        el('button.icon', {
          type: 'button', title: t('Remove'),
          onClick: () => { row.remove(); rows.splice(rows.indexOf(row), 1); },
        }, '−'));
      rows.push(row);
      rowsHost.append(row);
    };
    Object.entries(values || {}).forEach(([k, v]) => addRow(k, v));
    if (!Object.keys(values || {}).length) addRow();
    const placeholderState = () => rows.map((row) => {
      const inputs = row.querySelectorAll('input');
      return [inputs[0].value, inputs[1].value];
    });

    const { close, requestDismiss } = openModal({
      title,
      body: el('div', {},
        hint ? el('div.muted', { style: { marginBottom: '10px' } }, hint) : null,
        rowsHost,
        el('div.row', { style: { marginTop: '8px' } },
          el('button', { type: 'button', onClick: () => addRow() }, t('Add placeholder'))),
      ),
      footer: [
        el('button', { onClick: () => requestDismiss() }, t('Cancel')),
        el('button.primary', {
          onClick: async () => {
            const next = rows.reduce((acc, row) => {
              const inputs = row.querySelectorAll('input');
              const key = inputs[0].value.trim();
              if (key) acc[key] = inputs[1].value;
              return acc;
            }, {});
            await onSave?.(next);
            close();
            resolve(true);
          },
        }, t('Save')),
      ],
      isDirty: unsavedChanges(placeholderState),
      onClose: () => resolve(false),
    });
  });
}

/**
 * Optional document metadata (author, co-authors, organization, description)
 * shown at the top of the guide, below the title, and surfaced on the PDF
 * cover page and the top of other export formats.
 */
/**
 * A Markdown text box with a small Preview toggle in its corner. The preview
 * takes the box's place at the same size; isPlain() shows the text as is.
 */
function markdownPreviewBox(input, { isPlain = () => false } = {}) {
  const preview = el('div.rich-editor.description-preview', { hidden: true, 'aria-label': t('Preview') });
  const button = el('button.markdown-preview-toggle', {
    type: 'button',
    'aria-pressed': 'false',
    onClick: () => {
      const show = preview.hidden;
      if (show) {
        preview.style.height = `${input.offsetHeight}px`;
        const plain = isPlain();
        preview.classList.toggle('plain', plain);
        if (plain) preview.textContent = input.value;
        else preview.innerHTML = window.StepForgeSanitize.sanitizeHtml(window.StepForgeMarkdown.render(input.value));
      }
      preview.hidden = !show;
      input.hidden = show;
      button.classList.toggle('active', show);
      button.setAttribute('aria-pressed', String(show));
    },
  }, t('Preview'));
  return el('div.markdown-preview-box', {}, input, preview, button);
}

let guideInfoDialogId = 0;
function showGuideInfoDialog({ values = {}, reviewDefaultDays, cloudConnected = false, onSave, onCloudSnapshots, onDeleteCloudSnapshots } = {}) {
  return new Promise((resolve) => {
    const guideVersionInput = makeInput(values.guideVersion || '', 'text', { placeholder: t('e.g. 1.1'), maxLength: 50 });
    const versionInput = makeInput(values.softwareVersion || '', 'text', { placeholder: t('e.g. Windows 11 24H2'), maxLength: 200 });
    const verifiedInput = makeInput(review.normalizeDateOnly(values.lastVerified), 'date', { max: review.toDateOnly(Date.now()) });
    const reviewDays = review.normalizeReviewDays(values.reviewAfterDays);
    const defaultDays = review.normalizeReviewDays(reviewDefaultDays) ?? review.DEFAULT_REVIEW_DAYS;
    const reviewSelect = makeSelect(reviewDays === null ? '' : String(reviewDays), [
      { value: '', label: defaultDays > 0 ? t('Use the default ({interval})', { interval: intervalText(defaultDays) }) : t('Use the default (off)') },
      ...review.REVIEW_INTERVALS.map((i) => ({ value: String(i.days), label: t('After {interval}', { interval: intervalText(i.days) }) })),
      // A custom interval set elsewhere (an agent, an older import) stays selectable.
      ...(reviewDays > 0 && !review.REVIEW_INTERVALS.some((i) => i.days === reviewDays)
        ? [{ value: String(reviewDays), label: t('After {interval}', { interval: intervalText(reviewDays) }) }] : []),
      { value: '0', label: t('Never') },
    ]);
    // The date input shows the system's format (e.g. 11/20/2026); repeat the date the way the rest of the app writes it.
    const verifiedShown = el('span.muted');
    const readReviewDays = () => (reviewSelect.value === '' ? null : Number(reviewSelect.value));
    const showVerifiedDate = () => {
      verifiedShown.textContent = verifiedInput.value ? formatGuideDate(`${verifiedInput.value}T00:00`) : '';
    };
    const todayBtn = el('button', {
      type: 'button',
      onClick: () => { verifiedInput.value = review.toDateOnly(Date.now()); showVerifiedDate(); },
    }, t('Today'));
    verifiedInput.addEventListener('input', showVerifiedDate);
    showVerifiedDate();
    const authorInput = makeInput(values.author || '', 'text', { placeholder: t('e.g. Jane Doe') });
    const coAuthorsInput = makeInput(values.coAuthors || '', 'text', { placeholder: t('e.g. Alex Lee, Sam Patel') });
    const organizationInput = makeInput(values.organization || '', 'text', { placeholder: t('e.g. Acme Corp') });
    const estimateInput = makeInput(values.estimatedMinutes > 0 ? String(values.estimatedMinutes) : '', 'number',
      { min: 1, max: 100000, step: 1, style: { width: '90px' } });
    const readEstimate = () => {
      const minutes = Math.round(Number(estimateInput.value));
      return estimateInput.value.trim() && minutes >= 1 ? Math.min(minutes, 100000) : null;
    };
    const descriptionId = `guide-description-${++guideInfoDialogId}`;
    const descriptionHelpId = `${descriptionId}-help`;
    const descriptionInput = el('textarea', {
      id: descriptionId, 'aria-describedby': descriptionHelpId,
      rows: 4,
      placeholder: t('A short summary of this guide.'),
    }, values.description || '');
    const shareInput = el('input', { type: 'checkbox', checked: values.sharingEnabled !== false });
    const infoState = () => ({
      author: authorInput.value,
      coAuthors: coAuthorsInput.value,
      organization: organizationInput.value,
      guideVersion: guideVersionInput.value,
      softwareVersion: versionInput.value,
      estimatedMinutes: estimateInput.value,
      lastVerified: verifiedInput.value,
      reviewAfterDays: readReviewDays(),
      description: descriptionInput.value,
      sharingEnabled: shareInput.checked,
    });
    const infoBaseline = { ...infoState() };
    const removeCopies = el('button.danger', { type: 'button', disabled: typeof onDeleteCloudSnapshots !== 'function', onClick: async () => {
      setButtonLoading(removeCopies, true, t('Remove cloud copies'));
      try {
        const result = await onDeleteCloudSnapshots?.();
        if (result === true || result?.sharingEnabled === false) {
          shareInput.checked = false;
          infoBaseline.sharingEnabled = false;
        }
      } finally { setButtonLoading(removeCopies, false); }
    } }, t('Remove cloud copies'));

    const { close, requestDismiss } = openModal({
      title: t('Guide information'),
      body: el('div.guide-info-body', {},
        el('div.muted', { style: { marginBottom: '10px' } },
          t('All fields are optional. They appear below the title on the guide and on the PDF cover page.')),
        labeledRow(t('Author'), authorInput),
        labeledRow(t('Co-authors'), coAuthorsInput),
        labeledRow(t('Organization'), organizationInput),
        labeledRow(t('Estimated time'), el('div.row', {}, estimateInput, el('span', {}, t('min')))),
        el('div.form-row.stacked.guide-description', {},
          el('label', { htmlFor: descriptionId }, t('Description')),
          el('div.muted.guide-description-help', { id: descriptionHelpId },
            t('Shown on the first page of the PDF and at the top of other export formats.'), sentenceGap,
            t('Markdown formatting works here.')),
          markdownPreviewBox(descriptionInput)),
        el('h3', { style: { margin: '14px 0 6px' } }, t('Review')),
        labeledRow(t('Guide version'), guideVersionInput),
        labeledRow(t('Software version'), versionInput),
        labeledRow(t('Last verified'), el('div.row', {}, verifiedInput, todayBtn, verifiedShown)),
        labeledRow(t('Review again'), reviewSelect),
        el('section.guide-info-cloud', { hidden: !cloudConnected, 'aria-label': t('Cloud sync') },
          el('h3', {}, t('Cloud sync')),
          el('label.cloud-enable', {}, shareInput, ' ', t('Include this guide in cloud sync')),
          el('div.muted', {}, t('When off, this guide stays only on this device.')),
          el('div.row', {},
            el('button', { type: 'button', disabled: typeof onCloudSnapshots !== 'function', onClick: () => onCloudSnapshots?.() }, t('Cloud snapshots')),
            removeCopies)),
      ),
      footer: [
        el('button', { onClick: () => requestDismiss() }, t('Cancel')),
        el('button.primary', {
          onClick: async () => {
            await onSave?.({
              author: authorInput.value.trim(),
              coAuthors: coAuthorsInput.value.trim(),
              organization: organizationInput.value.trim(),
              guideVersion: guideVersionInput.value.trim(),
              softwareVersion: versionInput.value.trim(),
              estimatedMinutes: readEstimate(),
              // Recording stops filling it in once the user changes it (store.addRecordedTime).
              estimateSetByUser: values.estimateSetByUser === true || readEstimate() !== (values.estimatedMinutes || null),
              lastVerified: review.normalizeDateOnly(verifiedInput.value),
              reviewAfterDays: readReviewDays(),
              description: descriptionInput.value.trim(),
              sharingEnabled: shareInput.checked,
            });
            close();
            resolve(true);
          },
        }, t('Save')),
      ],
      isDirty: () => JSON.stringify(infoState()) !== JSON.stringify(infoBaseline),
      onClose: () => resolve(false),
    });
  });
}

function showCloudSnapshotsDialog({ snapshots = [], onRestore } = {}) {
  return new Promise((resolve) => {
    const list = snapshots.length
      ? el('div', {}, ...snapshots.map((snapshot, index) => el('div.form-row', {},
        el('div', {}, index === 0 ? t('Current cloud snapshot') : t('Previous snapshot {number}', { number: index }), snapshot.createdTime ? el('div.muted', {}, new Date(snapshot.createdTime).toLocaleString(dateLocale)) : null),
        index === 0 ? el('span.muted', {}, t('Current')) : el('button', { type: 'button', onClick: async () => { await onRestore?.(snapshot); close(); resolve(true); } }, t('Restore')),
      )))
      : el('div.muted', {}, t('No cloud snapshots are available for this guide.'));
    const { close } = openModal({
      title: t('Cloud snapshots'), body: el('div', {},
        el('div.muted', { style: { marginBottom: '10px' } }, t('The current snapshot and up to two previous snapshots are retained.')), list),
      footer: [el('button.primary', { onClick: () => { close(); resolve(false); } }, t('Close'))],
      onClose: () => resolve(false),
    });
  });
}

const SHORTCUTS = [
  [t('Capture & steps'), [
    ['Ctrl+S', t('Save (writes linked archive when guide is linked)')],
    ['Ctrl+/', t('Quick actions palette')],
    ['Ctrl+H', t('Find and replace across the guide')],
    ['PageUp / PageDown', t('Previous / next step')],
    ['Alt+↑ / Alt+↓', t('Move step (and its substeps) up / down')],
    ['Ctrl+Delete', t('Delete current step')],
    ['Ctrl+Z / Ctrl+Shift+Z', t('Undo / redo (including step moves, deleting steps and AI writes)')],
    ['Ctrl+V', t('Paste annotation, or clipboard image as new step')],
  ]],
  [t('Canvas tools'), [
    ['S R O L A T', t('Select · Rectangle · Oval · Line · Arrow · Text')],
    ['G N B H M U C', t('Tooltip · Number · Blur · Highlight · Magnify · Cursor · Crop')],
    ['P J', t('Pen · Curved arrow')],
    ['K', t('Spotlight')],
    ['Ctrl+C', t('Copy selected annotation (in step-select mode, paste it onto many steps)')],
    ['Delete', t('Delete selected annotation')],
    ['Esc', t('Deselect annotation')],
    [t('Arrows / Shift+Arrows'), t('Nudge selection by 1 px / 10 px')],
  ]],
  [t('View'), [
    ['Ctrl+= / Ctrl+-', t('Zoom in / out')],
    ['Ctrl+0', t('Fit image to window')],
  ]],
  [t('Compare with a snapshot'), [
    ['N / Alt+↓', t('Next change')],
    ['P / Alt+↑', t('Previous change')],
    ['V', t('Mark the current change as viewed and go to the next one')],
    ['Esc', t('Close the comparison')],
  ]],
];

function showShortcutsDialog() {
  return new Promise((resolve) => {
    // One table for every section, so the descriptions line up in one column.
    const rows = SHORTCUTS.flatMap(([heading, items]) => [
      el('tr', {}, el('th', { colSpan: 2, style: { textAlign: 'left', fontWeight: 'normal' } }, el('h3', { style: { margin: '8px 0 6px' } }, heading))),
      ...items.map(([keys, what]) => el('tr', {},
        el('td', { style: { padding: '3px 14px 3px 0', whiteSpace: 'nowrap' } }, el('kbd', {}, keys)),
        el('td', { style: { padding: '3px 0' } }, what),
      )),
    ]);
    const { close } = openModal({
      title: t('Keyboard shortcuts'),
      body: el('table', { style: { width: '100%', borderCollapse: 'collapse' } }, el('tbody', {}, ...rows)),
      footer: [el('button.primary', { onClick: () => { close(); resolve(true); } }, t('Close'))],
      onClose: () => resolve(true),
    });
  });
}

/** Records that the user answered the review/star ask for good. */
function rememberSupportDone(api) {
  void api.settings.set({ keyPath: 'support.done', value: true })
    .catch((err) => console.warn('[stepforge] could not save the answer:', err?.message || err));
}

/** The review and star buttons of the popup and Settings → About. Review starts hidden. */
function supportButtons(api, onSupport) {
  const button = (label, open) => el('button', { type: 'button', onClick: async () => {
    const outcome = await open().catch(() => null);
    if (outcome?.ok) onSupport();
    else toast(t('Couldn’t open the page. Try again.'), { error: true });
  } }, label);
  const review = button(t('Leave a review'), () => api.app.reviewStore());
  review.hidden = true;
  const star = button(t('Star on GitHub'), () => api.shell.openExternal({ url: 'https://github.com/Twest2/StepForge' }));
  return { review, star };
}

/** Resolves once no dialog has been open for a moment, so the ask never covers one. */
function whenNoDialog() {
  return new Promise((resolve) => {
    const check = () => { if (modalIsOpen()) setTimeout(check, 400); else resolve(); };
    setTimeout(check, 400);
  });
}

/**
 * Asks for a Store review or a GitHub star. Resolves 'declined' for "No
 * thanks", else 'closed'. Closing the first one means "Maybe later".
 */
function showSupportDialog({ api, storeReview = false, last = false }) {
  return new Promise((resolve) => {
    let answered = false;
    let close;
    const finish = (value) => { close(); resolve(value); };
    const { review, star } = supportButtons(api, () => {
      answered = true;
      rememberSupportDone(api);
      // Both buttons stay, so the user can do both.
      no.hidden = true;
      if (later) later.hidden = true;
      done.hidden = false;
    });
    review.hidden = !storeReview;
    (storeReview ? review : star).className = 'primary';
    const no = el('button', { type: 'button', onClick: () => {
      rememberSupportDone(api);
      finish('declined');
    } }, t('No thanks'));
    const later = last ? null : el('button', { type: 'button', onClick: () => finish('closed') }, t('Maybe later'));
    const done = el('button', { type: 'button', onClick: () => finish('closed') }, t('Close'));
    done.hidden = true;
    ({ close } = openModal({
      title: t('Enjoying StepForge?'),
      compact: true,
      body: el('p', {}, storeReview
        ? t('You can support it for free with a review or a GitHub star. Both help other people find it, and they help me keep improving it.')
        : t('You can support it for free with a GitHub star. It helps other people find it, and it helps me keep improving it.')),
      footer: [no, later, done, star, review].filter(Boolean),
      // Enter must not open a browser for someone still typing.
      initialFocus: later || no,
      onClose: () => { if (!answered && last) rememberSupportDone(api); resolve('closed'); },
    }));
  });
}

function showInfoDialog(title, bodyText) {
  return new Promise((resolve) => {
    const { close } = openModal({
      title,
      body: el('div', {}, bodyText),
      footer: [el('button.primary', { onClick: () => { close(); resolve(true); } }, t('OK'))],
      onClose: () => resolve(false),
    });
  });
}

/**
 * "Before recording starts": how to stop on this desktop. Resolves false on
 * Cancel, else { dontShowAgain } with the checkbox's state.
 */
function showRecordingReminder({
  actionLabel = t('Continue'),
  headline = t('StepForge will hide after you continue.'),
} = {}) {
  return new Promise((resolve) => {
    const dontShowAgain = el('input', { type: 'checkbox' });
    const continueButton = el('button.primary', {
      onClick: () => { close(); resolve({ dontShowAgain: dontShowAgain.checked }); },
    }, actionLabel);
    const { close } = openModal({
      title: t('Before recording starts'),
      body: el('div.recording-notice', {},
        el('div.recording-notice__title', {}, headline),
        el('div.recording-notice__text', {},
          document.body.classList.contains('desktop-plasma')
            ? t('To pause or finish, use the StepForge tray icon beside the clock, or restore StepForge from the taskbar.')
            : document.body.classList.contains('platform-linux')
            ? t('To stop, use StepForge REC in the GNOME top panel, or restore StepForge from the dock.')
            : document.body.classList.contains('platform-mac')
            ? t('To pause or finish, click the red dot in the menu bar.')
            : t('Use the floating bar to pause or finish. If you use the tray icon, look for the red dot beside the clock.'),
        ),
        el('label', {}, dontShowAgain, ' ', t('Don’t show this again')),
      ),
      footer: [
        el('button', { onClick: () => { close(); resolve(false); } }, t('Cancel')),
        continueButton,
      ],
      initialFocus: continueButton,
      onClose: () => resolve(false),
    });
  });
}

const COPY_STAGES = [
  ['check', t('Check screenshots for private details')],
  ['build', t('Build the copy with its screenshots')],
  ['copy', t('Put it on the clipboard')],
];

/**
 * Share → Copy to clipboard: a window that shows each stage as it happens,
 * like publishing to GitHub Pages or Wiki.js, then what was copied.
 * `run(onProgress)` does the copy and resolves with its result
 * ({ review }); `onProgress` takes { stage, done, total }. Closing the window
 * early lets the copy finish and says so with a toast. Resolves with the
 * result (or null when it failed) once the copy is over.
 */
function showCopyToClipboardDialog({ guideTitle, run }) {
  const fill = el('span.gh-progress-fill', { style: {} });
  const bar = el('div.gh-progress.indeterminate', { role: 'progressbar', 'aria-label': t('Copying progress'), 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);
  const detail = el('span.gh-progress-detail.muted', {}, '');
  const stages = COPY_STAGES.map(([id, label]) => {
    const icon = el('span.gh-stage-icon', { 'aria-hidden': 'true' });
    const note = el('span.gh-stage-note.muted', {}, '');
    return { id, icon, note, node: el('li.gh-stage', {}, icon, el('span.gh-stage-label', {}, label), note) };
  });
  const body = el('div.gh-publish', {}, el('div.gh-publishing', { role: 'status', 'aria-live': 'polite' },
    el('p', {}, el('strong', {}, t('Copying “{title}”', { title: guideTitle }))),
    el('ol.gh-stages', {}, ...stages.map((stage) => stage.node)),
    el('div.gh-upload', {}, bar, detail),
    el('p.muted', {}, t('You can close this window. StepForge keeps copying and lets you know when it’s done.'))));

  const set = ({ stage, done, total } = {}) => {
    const at = Math.max(0, COPY_STAGES.findIndex(([id]) => id === stage));
    stages.forEach((entry, index) => {
      const state = index < at ? 'done' : index === at ? 'active' : 'upcoming';
      entry.node.className = `gh-stage ${state}`;
      entry.icon.replaceChildren(state === 'done' ? '✓' : state === 'active' ? el('span.spinner') : '');
      entry.note.textContent = '';
    });
    if (stage === 'check' && total) {
      const percent = Math.min(100, Math.floor((done / total) * 100));
      bar.classList.remove('indeterminate');
      fill.style.width = `${percent}%`;
      bar.setAttribute('aria-valuenow', String(percent));
      stages[0].note.textContent = t('{done} of {total}', { done, total });
      detail.textContent = t('Checking screenshot {done} of {total}…', { done: Math.min(done + 1, total), total });
    } else {
      bar.classList.add('indeterminate');
      bar.removeAttribute('aria-valuenow');
      detail.textContent = stage === 'build' ? t('Drawing the annotated screenshots…')
        : stage === 'copy' ? t('Putting the guide on the clipboard…') : t('Checking screenshots for private details…');
    }
  };
  set({ stage: 'check' });

  let open = true;
  const closeBtn = el('button', { type: 'button', onClick: () => { open = false; close(); } }, t('Close'));
  const { close } = openModal({
    title: t('Copy to clipboard'),
    body,
    footer: [closeBtn],
    onClose: () => { open = false; },
  });

  return Promise.resolve().then(() => run(set)).then((result) => {
    const found = result?.review && (result.review.blurs?.length || result.review.text?.length);
    if (!open) {
      toast(found ? `${t('Guide copied to the clipboard.')} ${privacySummary(result.review)}` : t('Guide copied to the clipboard.'), { ms: found ? 6000 : 2600 });
      return result;
    }
    body.replaceChildren(el('div.gh-publishing', { role: 'status', 'aria-live': 'polite' },
      el('p', {}, el('strong', {}, t('Copied “{title}” to the clipboard.', { title: guideTitle }))),
      el('p', {}, t('Paste it into an email, a chat message or a document.')),
      el('p.muted', {}, privacySummary(result?.review))));
    closeBtn.textContent = t('Done');
    closeBtn.classList.add('primary');
    closeBtn.focus();
    return result;
  }).catch((err) => {
    const message = t('Couldn’t copy the guide: {error}', { error: err?.message || err });
    if (!open) toast(message, { error: true });
    else body.replaceChildren(el('p.gh-note.error', { role: 'alert' }, message));
    return null;
  });
}

window.StepForgeDialogs = {
  showSupportDialog,
  whenNoDialog,
  snapshotLabel,
  promptText,
  showMoveStepDialog,
  showQuickActions,
  showFindReplace,
  showSettingsDialog,
  makeUpdateCheck,
  showUpdateDialog,
  storageWarning,
  showExportDialog,
  showAddStepDialog,
  showLinkedGuideDialog,
  showInfoDialog,
  showBackupsDialog,
  showPlaceholdersDialog,
  showGuideInfoDialog,
  showCloudSnapshotsDialog,
  showShortcutsDialog,
  showTemplateManager,
  showRecordingReminder,
  showCopyToClipboardDialog,
};
})();
