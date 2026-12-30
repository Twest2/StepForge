'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTmpDir, rmrf } = require('./helpers');
const { Settings } = require('../../core/settings');
const { API_KEY, FIELDS, readField, writeSettingsFile, parseSettingsFile, planImport } = require('../../core/settings-file');

function computer(t) {
  const dir = makeTmpDir();
  t.after(() => rmrf(dir));
  return { dir, settings: new Settings(dir), reopen: () => new Settings(dir) };
}
const file = (entries) => parseSettingsFile(writeSettingsFile(entries));
const load = (settings, parsed) => settings.importPlan(planImport(settings, parsed));

test('every setting a file can hold survives export and import with its default value', (t) => {
  const { settings } = computer(t);
  const entries = Object.keys(FIELDS).filter((key) => key !== API_KEY)
    .map((key) => [key, FIELDS[key].lockOnly ? true : key === 'placeholders' ? { Company: 'Acme' } : readField(settings.data, key), false]);
  const parsed = file(entries);
  assert.equal(parsed.entries.size, entries.length);
  for (const [key, value] of entries) assert.deepEqual(parsed.entries.get(key).value, value, key);
});

test('a setting whose line was deleted keeps the user’s value', (t) => {
  const { settings, reopen } = computer(t);
  settings.set('appearance', 'dark');
  settings.set('capture.delayMs', 250);
  const lines = writeSettingsFile([['spellcheck', false, false], ['appearance', 'light', false], ['ai.temperature', null, false]]).split('\n');
  load(settings, parseSettingsFile(lines.filter((line) => !line.includes('"appearance"')).join('\n')));
  const now = reopen();
  assert.equal(now.get('appearance'), 'dark');
  assert.equal(now.get('capture.delayMs'), 250);
  assert.equal(now.get('spellcheck'), false);
  assert.equal(now.get('ai.temperature'), null);
});

test('locked settings win over the user’s, survive a restart, and give theirs back when unlocked', (t) => {
  const { dir, settings, reopen } = computer(t);
  settings.set('ai.ollama.host', 'http://mine:11434');
  settings.set('images.format', 'png');
  load(settings, file([['ai.ollama.host', 'http://company:11434', true], ['images.compression', 'lossy', true], ['spellcheck', false, false]]));
  settings.set('ai.ollama.host', 'http://sneaky:11434');
  const now = reopen();
  assert.equal(now.get('ai.ollama.host'), 'http://company:11434');
  assert.equal(now.get('images.format'), 'webp');
  assert.equal(now.get('images.lossless'), false);
  for (const key of ['ai.ollama.host', 'ai.ollama', 'ai', 'images', 'images.format']) assert.equal(now.isLocked(key), true, key);
  for (const key of ['ai.ollama.model', 'spellcheck', 'images.webpQuality']) assert.equal(now.isLocked(key), false, key);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'app-settings.json'), 'utf8'), /company/);
  now.setLocks(null);
  assert.equal(now.get('ai.ollama.host'), 'http://sneaky:11434');
  assert.equal(reopen().get('images.format'), 'png');
});

test('the latest file replaces every earlier lock, whoever made it', (t) => {
  const { settings, reopen } = computer(t);
  settings.set('appearance', 'dark');
  load(settings, file([['appearance', 'light', true], ['ai.enabled', true, true], ['capture.delayMs', 100, true]]));
  const next = planImport(settings, file([['ai.enabled', false, true], ['capture.delayMs', 300, false]]));
  assert.deepEqual(next.unlocked, ['appearance', 'capture.delayMs']);
  settings.importPlan(next);
  const now = reopen();
  assert.equal(now.get('ai.enabled'), false);
  assert.equal(now.isLocked('ai.enabled'), true);
  assert.equal(now.get('appearance'), 'dark');
  assert.equal(now.isLocked('appearance'), false);
  assert.equal(now.get('capture.delayMs'), 300);
  load(now, file([['spellcheck', true, false]]));
  assert.equal(reopen().locks, null);
});

test('a locked API key leaves with the file that brought it; the user’s own stays', (t) => {
  const { settings } = computer(t);
  const key = { server: 'https://ai.example/v1', key: 'sk-secret' };
  const without = file([['spellcheck', true, false]]);
  assert.equal(planImport(settings, without).removesKey, false);
  load(settings, file([[API_KEY, key, false]]));
  assert.equal(planImport(settings, without).removesKey, false);
  load(settings, file([[API_KEY, key, true]]));
  assert.equal(planImport(settings, without).removesKey, true);
  assert.equal(planImport(settings, file([[API_KEY, key, false]])).removesKey, false);
});

test('blocking sync turns it off without forgetting the user’s choice', (t) => {
  const { settings } = computer(t);
  settings.set('cloud.enabled', true);
  load(settings, file([['accounts.blockSync', true, false], ['accounts.blockPublishing', true, true]]));
  assert.equal(settings.get('cloud.enabled'), false);
  assert.equal(settings.get('accounts.blockPublishing'), true);
  settings.setLocks(null);
  assert.equal(settings.get('cloud.enabled'), true);
  assert.equal(settings.get('accounts.blockPublishing'), false);
});

test('locked placeholders replace the list; included ones join the user’s', (t) => {
  const { settings } = computer(t);
  settings.setGlobalPlaceholders({ Mine: 'x', Company: 'Old' });
  load(settings, file([['placeholders', { Company: 'Acme' }, false]]));
  assert.deepEqual(settings.getGlobalPlaceholders(), { Mine: 'x', Company: 'Acme' });
  load(settings, file([['placeholders', { Only: 'this' }, true]]));
  assert.deepEqual(settings.getGlobalPlaceholders(), { Only: 'this' });
  assert.throws(() => settings.setGlobalPlaceholders({}), /organization/);
  assert.deepEqual(settings.getOwnPlaceholders(), { Mine: 'x', Company: 'Acme' });
});

test('locked values never count as the user’s own for sync', (t) => {
  const { settings } = computer(t);
  load(settings, file([['language', 'de', true]]));
  assert.equal(settings.get('language'), 'de');
  assert.equal(settings.getOwn('language'), 'system');
  assert.equal(Object.hasOwn(settings.getSharedChangeTimes(), 'setting:language'), false);
});

test('an API key is never saved with the locks', (t) => {
  const { dir, settings } = computer(t);
  load(settings, file([[API_KEY, { server: 'https://ai.example/v1', key: 'sk-secret' }, true]]));
  assert.equal(settings.isLocked(API_KEY), true);
  for (const name of fs.readdirSync(dir)) assert.doesNotMatch(fs.readFileSync(path.join(dir, name), 'utf8'), /sk-secret/, name);
});

test('files that are broken, unsafe or from a newer version are refused whole', () => {
  const wrap = (settings, version = 1) => JSON.stringify({ stepforgeSettings: version, settings });
  for (const [source, reason] of [
    ['{"a":', /valid JSON/],
    ['[]', /isn’t a StepForge settings file/],
    [wrap({}, 2), /newer version/],
    [wrap({ spellcheck: { value: true }, 'ai.enabled': { value: 'yes' } }), /ai\.enabled/],
    [wrap({ appearance: 'dark' }), /appearance/],
    [wrap({ 'ai.ollama.host': { value: { deep: 1 } } }), /ai\.ollama\.host/],
    [wrap({ 'library.trashDays': { value: -1 } }), /trashDays/],
  ]) assert.throws(() => parseSettingsFile(source), reason, source);
  const odd = parseSettingsFile(`{"stepforgeSettings":1,"settings":{"__proto__":{"value":1},"constructor":{"value":1},"capture.clickLeadMs":{"value":1}}}`);
  assert.equal(odd.entries.size, 0);
  assert.equal(odd.unknown.length, 3);
});

/** Puts an administrator's settings-managed.json in place, as text or entries. */
const manage = (dir, content) => fs.writeFileSync(path.join(dir, 'settings-managed.json'), typeof content === 'string' ? content : writeSettingsFile(content));

test('settings-managed.json is enforced whole, follows its file, and leaves the rest to the user', (t) => {
  const { dir, settings, reopen } = computer(t);
  settings.set('ai.ollama.model', 'mine');
  settings.set('appearance', 'dark');
  manage(dir, [['ai.ollama.model', 'company', false], ['placeholders', { Company: 'Acme' }, false]]);
  let now = reopen();
  assert.equal(now.get('ai.ollama.model'), 'company');
  assert.equal(now.isLocked('ai.ollama.model'), true, 'also when it isn’t marked locked');
  assert.deepEqual(now.getGlobalPlaceholders(), { Company: 'Acme' });
  assert.equal(now.get('appearance'), 'dark');
  assert.equal(now.isLocked('appearance'), false);
  now.set('appearance', 'light');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'app-settings.json'), 'utf8'), /company/);
  manage(dir, [['ai.ollama.model', 'newer', false]]);
  assert.equal(reopen().get('ai.ollama.model'), 'newer');
  fs.rmSync(path.join(dir, 'settings-managed.json'));
  now = reopen();
  assert.equal(now.get('ai.ollama.model'), 'mine');
  assert.equal(now.locks, null);
});

test('importing a file changes nothing the administrator manages', (t) => {
  const { dir, settings, reopen } = computer(t);
  const key = { server: 'https://ai.example/v1', key: 'sk-company' };
  load(settings, file([['ai.enabled', false, true], ['spellcheck', false, true]]));
  manage(dir, [['ai.enabled', true, false], [API_KEY, key, false]]);
  const now = reopen();
  assert.equal(now.get('ai.enabled'), true, 'wins over an imported lock');
  assert.equal(now.get('spellcheck'), false, 'which otherwise stays');
  const plan = planImport(now, file([['ai.enabled', false, true], [API_KEY, { ...key, key: 'sk-other' }, true], ['appearance', 'dark', false]]));
  assert.deepEqual(plan.apply, [['appearance', 'dark']]);
  assert.deepEqual([plan.locked, plan.unlocked, plan.key, plan.removesKey], [[], ['spellcheck'], null, false]);
  now.importPlan(plan);
  now.setLocks({ values: { [API_KEY]: true } });
  assert.equal(planImport(now, file([[API_KEY, key, true]])).removesKey, true, 'the earlier file’s key still leaves with it');
  assert.equal(reopen().get('ai.enabled'), true);
  assert.equal(reopen().isLocked('ai.enabled'), true);
});

test('a managed file StepForge can’t use is ignored whole and says why', (t) => {
  const { dir, reopen } = computer(t);
  for (const bad of ['{"a":', '[]', JSON.stringify({ stepforgeSettings: 1, settings: { appearance: { value: 'dark' }, 'ai.enabled': { value: 'yes' } } })]) {
    manage(dir, bad);
    const now = reopen();
    assert.ok(now.managed.error, bad);
    assert.equal(now.locks, null);
    assert.equal(now.get('appearance'), 'system');
  }
});
