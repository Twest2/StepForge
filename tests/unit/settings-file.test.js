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
const file = (entries, lockId = 'admin') => parseSettingsFile(writeSettingsFile({ entries, lockId }));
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
  const lines = writeSettingsFile({ entries: [['spellcheck', false, false], ['appearance', 'light', false], ['ai.temperature', null, false]], lockId: 'a' }).split('\n');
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

test('only a file from the same author changes the locks', (t) => {
  const { settings } = computer(t);
  load(settings, file([['ai.enabled', false, true], ['appearance', 'dark', true]]));
  const mine = planImport(settings, file([['ai.enabled', true, false], ['spellcheck', false, false]], 'me'));
  assert.deepEqual(mine.skipped, ['ai.enabled']);
  settings.importPlan(mine);
  assert.equal(settings.get('ai.enabled'), false);
  assert.equal(settings.get('spellcheck'), false);
  assert.throws(() => planImport(settings, file([['ai.enabled', true, true]], 'me')), /already locked/);

  const update = planImport(settings, file([['ai.enabled', true, true]]));
  assert.deepEqual(update.unlocked, ['appearance']);
  settings.importPlan(update);
  assert.equal(settings.get('ai.enabled'), true);
  assert.equal(settings.isLocked('appearance'), false);
});

test('only the computer that made the locks may remove them', (t) => {
  const admin = computer(t).settings;
  const user = computer(t).settings;
  const parsed = file([['ai.enabled', false, true]], admin.saveExportChoices({}).lockId);
  load(admin, parsed);
  load(user, parsed);
  user.saveExportChoices({});
  assert.equal(admin.madeLocks(), true);
  assert.equal(user.madeLocks(), false);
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
