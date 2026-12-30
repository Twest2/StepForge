'use strict';

/**
 * Settings → General → Import and export: the screen that picks what goes in
 * a settings file, the warning before a file with an API key, and the summary
 * before an import. The file itself is core/settings-file.js, in the main
 * process. `fields` is a Map(key → { section, card, title, description, format })
 * in the order Settings shows them, built by showSettingsDialog.
 */

const SETTING_CHOICES = {
  include: { icon: 'check', label: () => t('Included') },
  lock: { icon: 'lock', label: () => t('Locked') },
  skip: { icon: 'x', label: () => t('Left out') },
};
const SECRET_SETTING = 'ai.openai.apiKey';
const SECRET_WAIT_SECONDS = 10;
// What Recommended includes. It locks AI, and leaves out personal preferences,
// the API key and the account blocks.
const RECOMMENDED_SETTINGS = ['library.reviewAfterDays', 'language', 'redaction.onCapture', 'redaction.terms', 'wikijs', 'placeholders', 'updates.checkOnStart'];
const recommendedChoice = (key) => (RECOMMENDED_SETTINGS.includes(key) ? 'include' : key.startsWith('ai.') && key !== SECRET_SETTING ? 'lock' : 'skip');

const CHOICE_ICONS = {
  check: 'M3.5 8.5l3 3 6-7',
  x: 'M4 4l8 8M12 4l-8 8',
  lock: 'M5 7V5a3 3 0 0 1 6 0v2M3.5 7h9v6.5h-9z',
};
function choiceIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'choice-icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', CHOICE_ICONS[name]);
  svg.append(path);
  return svg;
}

const managedBadge = (text = t('Managed by your organization')) => el('div.setting-managed', {}, choiceIcon('lock'), text);

/** Greys out a setting's row and says why. */
function lockSettingRow(row) {
  if (!row || row.classList.contains('managed')) return;
  row.classList.add('managed');
  for (const control of row.querySelectorAll('.setting-control :is(input, select, textarea, button)')) control.disabled = true;
  row.querySelector('.setting-text').append(managedBadge());
}

/**
 * ‹ ✓ Included › : arrows, a click or the arrow keys go through the choices.
 * It's one tab stop, since there is one for every setting.
 */
function makeChoiceCarousel(name, choices, value, onChange) {
  const face = el('span.choice-face');
  const node = el('div.choice-carousel', { tabIndex: 0, role: 'spinbutton', 'aria-label': name, 'aria-valuemin': 1, 'aria-valuemax': choices.length });
  let current = value;
  const show = (direction = 0) => {
    const choice = SETTING_CHOICES[current];
    node.dataset.choice = current;
    node.setAttribute('aria-valuenow', String(choices.indexOf(current) + 1));
    node.setAttribute('aria-valuetext', choice.label());
    const slide = el('span.choice-slide', {}, choiceIcon(choice.icon), choice.label());
    if (direction) slide.classList.add(direction > 0 ? 'from-right' : 'from-left');
    face.replaceChildren(slide);
  };
  const step = (by) => {
    current = choices[(choices.indexOf(current) + by + choices.length) % choices.length];
    show(by);
    onChange(current);
  };
  const arrow = (label, by) => el('span.choice-arrow', { 'aria-hidden': 'true', onClick: (event) => { event.stopPropagation(); step(by); } }, label);
  node.append(arrow('‹', -1), face, arrow('›', 1));
  node.addEventListener('click', () => step(1));
  node.addEventListener('keydown', (event) => {
    const by = { ArrowRight: 1, ArrowUp: 1, ' ': 1, Enter: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    step(by);
  });
  show();
  return { node, set(next) { if (choices.includes(next) && next !== current) { current = next; show(1); onChange(current); } } };
}

/** "Export secrets as plain text?" Resolves true only after the wait and a click. */
function confirmSecretExport(secrets) {
  return new Promise((resolve) => {
    let left = SECRET_WAIT_SECONDS;
    const seconds = el('span.countdown-number', {}, String(left));
    const ring = el('span.countdown', { 'aria-hidden': 'true', style: { animationDuration: `${SECRET_WAIT_SECONDS}s` } }, seconds);
    const go = el('button.danger.countdown-button', { type: 'button', disabled: true, onClick: () => { finish(); close(); resolve(true); } }, t('I understand, export anyway'), ring);
    const back = el('button.primary', { type: 'button', onClick: () => requestDismiss() }, t('Go back'));
    const timer = setInterval(() => {
      left -= 1;
      seconds.textContent = String(left);
      if (left > 0) return;
      clearInterval(timer);
      ring.remove();
      go.disabled = false;
    }, 1000);
    const finish = () => clearInterval(timer);
    const { close, requestDismiss } = openModal({
      title: t('Export secrets as plain text?'),
      compact: true,
      body: el('div.secret-warning', {},
        el('p', {}, t('You chose to include secrets. Anyone who can open this file will be able to read and use:')),
        el('ul', {}, ...secrets.map((name) => el('li', {}, name))),
        el('p', {}, t('Including secrets is a security risk and isn’t recommended. You can still continue.'))),
      footer: [back, go],
      initialFocus: back,
      onClose: () => { finish(); resolve(false); },
    });
  });
}

/** Pick what goes in the file, then save it. */
function showExportSettingsDialog(api, { status, fields }) {
  return new Promise((done) => {
    const choices = {};
    const carousels = new Map(); // key → carousel
    const secretName = t('AI API key ({server})', { server: status.apiKeyServer });
    const summary = el('div.export-settings-summary.setting-desc', { role: 'status' });
    const error = el('div.setting-desc.error', { role: 'alert' });
    const count = (choice) => Object.values(choices).filter((value) => value === choice).length;
    const update = () => {
      summary.textContent = [
        tn(count('include'), '{count} setting included', '{count} settings included'),
        tn(count('lock'), '{count} locked', '{count} locked'),
        tn(count('skip'), '{count} left out', '{count} left out'),
      ].join(' · ');
      exportBtn.disabled = !count('include') && !count('lock');
    };
    const exportBtn = el('button.primary', { type: 'button', onClick: async () => {
      error.textContent = '';
      if ((choices[SECRET_SETTING] || 'skip') !== 'skip' && !await confirmSecretExport([secretName])) return;
      setButtonLoading(exportBtn, true, t('Exporting'));
      try {
        const result = await api.settingsFile.export({ choices });
        if (result.ok) {
          close();
          toast(t('Settings exported to {path}', { path: result.path }), { ms: 5000 });
          done();
        }
      } catch (err) {
        error.textContent = err.message;
      } finally {
        setButtonLoading(exportBtn, false);
      }
    } }, t('Export'));

    const bySection = new Map(); // section → Map(card title → rows), the same boxes as in Settings
    for (const { key, lockOnly } of status.fields) {
      const field = fields.get(key);
      if (!field) continue;
      const secret = key === SECRET_SETTING;
      if (secret && !status.apiKeyServer) continue; // No key is saved.
      const offered = lockOnly ? ['skip', 'lock'] : ['include', 'lock', 'skip'];
      // The choices from the last export, or Recommended. Secrets are left out
      // every time until someone turns them on.
      const start = !secret && offered.includes(status.choices[key]) ? status.choices[key] : recommendedChoice(key);
      choices[key] = start;
      const title = secret ? secretName : field.title;
      const carousel = makeChoiceCarousel(title, offered, start, (choice) => { choices[key] = choice; update(); });
      carousels.set(key, carousel);
      const description = secret ? t('Saved in the file as plain text.') : field.description;
      const value = secret || lockOnly ? null : field.format(status.values[key]);
      const row = el('div.setting-row', {},
        el('div.setting-text', {},
          el('div.setting-title', {}, title),
          description ? el('div.setting-desc', {}, description) : null),
        el('div.setting-control', {}, value ? el('span.export-setting-value', { title: value }, value) : null, carousel.node));
      if (!bySection.has(field.section)) bySection.set(field.section, new Map());
      const cards = bySection.get(field.section);
      if (!cards.has(field.card)) cards.set(field.card, []);
      cards.get(field.card).push(row);
    }
    const setAll = (choice) => el('button', { type: 'button', onClick: () => { for (const [key, carousel] of carousels) if (key !== SECRET_SETTING) carousel.set(choice); } },
      choiceIcon(SETTING_CHOICES[choice].icon), SETTING_CHOICES[choice].label());
    const recommended = el('button', { type: 'button', title: t('Locks the AI settings, includes the ones a team usually shares, and leaves out personal preferences and the API key.'),
      onClick: () => {
        for (const [key, carousel] of carousels) carousel.set(recommendedChoice(key));
      } }, t('Recommended'));
    const { close } = openModal({
      title: t('Export settings'),
      wide: true,
      body: el('div.export-settings', {},
        el('p.setting-desc', {}, t('Choose what goes in the file. Included settings are applied when someone imports it, and they can change them later. Locked settings can’t be changed after importing. Settings left out aren’t touched.')),
        el('div.export-settings-all', {}, el('span', {}, t('Set all to')), recommended, setAll('include'), setAll('lock'), setAll('skip')),
        ...[...bySection].map(([section, cards]) => el('section.export-settings-section', {},
          el('h3', {}, section),
          ...[...cards].map(([card, rows]) => settingsCard(card, ...rows))))),
      footer: [el('div.export-settings-foot', {}, summary, error), el('button', { type: 'button', onClick: () => { close(); done(); } }, t('Cancel')), exportBtn],
      onClose: done,
    });
    update();
  });
}

/** What importing the chosen file changes. Resolves true to go ahead. */
function confirmSettingsImport(plan, { status, fields }) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const describe = (key, value) => (key === SECRET_SETTING ? t('A key for {server}. It replaces any key you saved.', { server: value }) : fields.get(key).format(value));
  const title = (key) => fields.get(key)?.title || key;
  const blocks = new Set(status.fields.filter((f) => f.lockOnly).map((f) => f.key));
  const known = plan.entries.filter(({ key }) => fields.has(key));
  const changed = known.filter(({ key, value, locked }) => locked || !same(value, status.values[key]));
  const unchanged = known.length - changed.length;
  const rows = (list) => list.map(({ key, value, locked }) => el('div.setting-row', {},
    el('div.setting-text', {},
      el('div.setting-title', {}, title(key)),
      el('div.setting-desc.import-change', {}, blocks.has(key) ? fields.get(key).description
        : key === SECRET_SETTING || same(value, status.values[key]) ? describe(key, value)
          : t('{before} → {after}', { before: describe(key, status.values[key]), after: describe(key, value) }))),
    locked ? el('div.setting-control', {}, managedBadge(t('Locked'))) : null));
  const isAi = ({ key }) => key.startsWith('ai.');
  const ai = changed.filter(isAi);
  const others = changed.filter((entry) => !isAi(entry));
  const notes = [
    changed.some(({ locked }) => locked) ? t('You won’t be able to change the locked settings after importing.') : '',
    plan.unlocked.length ? t('No longer locked: {settings}', { settings: plan.unlocked.map(title).join(', ') }) : '',
    plan.removesKey ? t('The API key from the earlier file is removed.') : '',
    plan.unknown.length ? t('Skipped because this version of StepForge doesn’t have them: {settings}', { settings: plan.unknown.join(', ') }) : '',
    unchanged ? tn(unchanged, '{count} setting is already the same.', '{count} settings are already the same.') : '',
  ].filter(Boolean);
  const nothing = !changed.length && !plan.unlocked.length;
  return new Promise((resolve) => {
    const cancel = el('button', { type: 'button', onClick: () => { close(); resolve(false); } }, nothing ? t('Close') : t('Cancel'));
    const { close } = openModal({
      title: t('Import {file}?', { file: plan.name }),
      wide: true,
      body: el('div.export-settings', {},
        nothing ? el('p', {}, t('Nothing in this file would change your settings.')) : null,
        ...notes.map((note) => el('p.setting-desc', {}, note)),
        ai.length ? el('div.settings-card.import-ai', {}, el('h4.settings-card-title', {}, t('AI')),
          el('p.setting-desc', {}, t('These decide where AI sends your guide text and screenshots. Import them only from someone you trust.')), ...rows(ai)) : null,
        others.length ? settingsCard(t('Other settings'), ...rows(others)) : null),
      footer: [cancel, nothing ? null : el('button.primary', { type: 'button', onClick: () => { close(); resolve(true); } }, t('Import'))].filter(Boolean),
      initialFocus: cancel,
      onClose: () => resolve(false),
    });
  });
}
