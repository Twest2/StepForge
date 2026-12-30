'use strict';

/**
 * Settings files: Settings → General → Import and export. A file holds the
 * settings its author picked, one per line, each either changeable or locked:
 *
 *   { "stepforgeSettings": 1, "settings": {
 *     "appearance": { "value": "dark" },
 *     "ai.enabled": { "value": false, "locked": true } } }
 *
 * A setting that isn't in the file keeps the user's value. Locked ones are kept
 * apart from the user's own (core/settings.js), which come back when the lock
 * goes. The latest file wins: its locks replace every earlier one, whoever made
 * it, so nobody depends on one admin or computer to change them.
 *
 * settings-managed.json in the settings folder is the same kind of file, put
 * there by an administrator and read at every start. All of it is enforced,
 * `locked` or not, and importing another file doesn't replace it.
 */

const fs = require('node:fs');
const { deepClone } = require('./util');
const { t } = require('./ui-text');
const { LANGUAGES } = require('./i18n');
const { CODE_THEMES } = require('./code-themes');

const FORMAT = 1;
const MAX_FILE_BYTES = 1024 * 1024;
const API_KEY = 'ai.openai.apiKey';
const PLACEHOLDERS = 'placeholders';

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const valueAt = (data, keyPath) => keyPath.split('.').reduce((value, key) => value?.[key], data);
const setAt = (data, keyPath, value) => {
  const keys = keyPath.split('.');
  let obj = data;
  for (const key of keys.slice(0, -1)) {
    if (!isObject(obj[key])) obj[key] = {};
    obj = obj[key];
  }
  obj[keys[keys.length - 1]] = value;
};

const bool = (v) => typeof v === 'boolean';
const oneOf = (...choices) => (v) => choices.includes(v);
const number = (min, max) => (v) => Number.isFinite(v) && v >= min && v <= max;
const whole = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;
const text = (max) => (v) => typeof v === 'string' && v.length <= max && !/[\r\n]/.test(v);
const texts = (count, max) => (v) => Array.isArray(v) && v.length <= count && v.every(text(max));
const compression = (images) => (images?.format === 'png' ? 'off' : images?.lossless === false ? 'lossy' : 'lossless');

/**
 * Every setting a file can hold, in the order Settings shows them. `valid`
 * checks a value from a file. `read` and `write` are for settings that aren't
 * stored under their own key. `lockOnly` ones only exist as locks.
 */
const FIELDS = {
  appearance: { valid: oneOf('system', 'light', 'dark') },
  spellcheck: { valid: bool },
  'exports.openFolderAfterExport': { valid: bool },
  'exports.codeTheme': { valid: (v) => v === 'plain' || Object.hasOwn(CODE_THEMES, v) },
  'library.trashDays': { valid: whole(0, 3650) },
  'library.reviewAfterDays': { valid: whole(0, 3650) },
  language: { valid: oneOf('system', ...LANGUAGES.map((l) => l.code)) },
  'capture.recordingControls': { valid: oneOf('floating', 'tray') },
  'capture.mode': { valid: oneOf('fullscreen', 'window', 'region') },
  'capture.delayMs': { valid: whole(0, 600000) },
  'capture.clickMarker': { valid: bool },
  'capture.captureOutsideClicks': { valid: bool },
  'capture.hideCursor': { valid: bool },
  'images.compression': {
    valid: oneOf('lossless', 'lossy', 'off'),
    paths: ['images.format', 'images.lossless'],
    read: (data) => compression(data.images),
    write: (data, value) => {
      setAt(data, 'images.format', value === 'off' ? 'png' : 'webp');
      if (value !== 'off') setAt(data, 'images.lossless', value === 'lossless');
    },
  },
  'images.webpQuality': { valid: number(0.95, 1) },
  'capture.fallbackTrigger': { valid: oneOf('hotkey', 'interval') },
  'capture.autoIntervalSec': { valid: whole(1, 86400) },
  'capture.hotkeyCapture': { valid: text(100) },
  'capture.hotkeyPauseResume': { valid: text(100) },
  'capture.smartCropping': { valid: bool },
  'capture.focusAmount': { valid: number(1, 2) },
  'editor.focusedViewDefaultForNewSteps': { valid: bool },
  'editor.returnToSelect': { valid: bool },
  'backups.keepLast': { valid: whole(0, 100000) },
  'redaction.onCapture': { valid: bool },
  'redaction.terms': { valid: texts(200, 10000) },
  'ai.enabled': { valid: bool },
  'ai.autoDoc': { valid: bool },
  'ai.attachScreenshots': { valid: bool },
  'ai.provider': { valid: oneOf('ollama', 'openai') },
  'ai.ollama.host': { valid: text(2000) },
  'ai.ollama.model': { valid: text(500) },
  'ai.openai.baseUrl': { valid: text(2000) },
  'ai.openai.model': { valid: text(500) },
  // Stored encrypted by app/openai-compatible.js, for one server only.
  [API_KEY]: { valid: (v) => isObject(v) && text(2000)(v.server) && text(16384)(v.key) && v.server !== '' && v.key !== '' },
  'ai.openai.vision': { valid: bool },
  'ai.temperature': { valid: (v) => v === null || number(0, 2)(v) },
  'ai.agents.enabled': { valid: bool },
  'ai.agents.screenshots': { valid: bool },
  'ai.agents.branding': { valid: bool },
  'accounts.blockSync': {
    valid: oneOf(true), lockOnly: true,
    write: (data) => { setAt(data, 'accounts.blockSync', true); setAt(data, 'cloud.enabled', false); },
  },
  'accounts.blockPublishing': { valid: oneOf(true), lockOnly: true },
  wikijs: { valid: (v) => isObject(v) && bool(v.published) && texts(30, 100)(v.tags) && /^[a-z]{2}(-[a-z]{2})?$/.test(v.locale) },
  // Kept in their own file by core/settings.js.
  [PLACEHOLDERS]: {
    valid: (v) => isObject(v) && Object.keys(v).length <= 5000
      && Object.values(v).every((item) => typeof item === 'string' || (isObject(item) && typeof item.text === 'string')),
  },
  'updates.checkOnStart': { valid: bool },
};

const fieldFor = (key) => (Object.hasOwn(FIELDS, key) ? FIELDS[key] : null);
const readField = (data, key) => (FIELDS[key].read ? FIELDS[key].read(data) : valueAt(data, key));
const writeField = (data, key, value) => {
  if (FIELDS[key].write) FIELDS[key].write(data, value);
  else setAt(data, key, deepClone(value));
};
/** Where a setting is stored: what a lock on it protects. */
const pathsOf = (key) => FIELDS[key].paths || [key];

/** The locks saved on this computer, without any this version can't use. Null when there are none. */
function normalizeLocks(stored) {
  if (!isObject(stored) || !isObject(stored.values)) return null;
  const values = Object.fromEntries(Object.entries(stored.values)
    .filter(([key, value]) => (key === API_KEY ? value === true : fieldFor(key)?.valid(value))));
  return Object.keys(values).length ? { values } : null;
}

/** The text of a settings file. `entries` are [key, value, locked]. */
function writeSettingsFile(entries) {
  const lines = entries.map(([key, value, locked]) => {
    if (!fieldFor(key)?.valid(value)) throw new Error(t('“{setting}” has a value that can’t be exported. Change it in Settings, or leave it out.', { setting: key }));
    return `    ${JSON.stringify(key)}: ${JSON.stringify(locked ? { value, locked: true } : { value })}`;
  });
  return `{\n  "stepforgeSettings": ${FORMAT},\n  "settings": {\n${lines.join(',\n')}\n  }\n}\n`;
}

/** Reads and checks a settings file: { entries: Map(key → { value, locked }), unknown }. */
function parseSettingsFile(source) {
  let file;
  try {
    file = JSON.parse(String(source).replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(t('This file isn’t valid JSON: {error}', { error: err.message }));
  }
  if (!isObject(file) || !isObject(file.settings) || !Number.isInteger(file.stepforgeSettings)) throw new Error(t('This isn’t a StepForge settings file.'));
  if (file.stepforgeSettings > FORMAT) throw new Error(t('This settings file was made by a newer version of StepForge. Update StepForge to import it.'));
  const entries = new Map();
  const unknown = [];
  for (const [key, entry] of Object.entries(file.settings)) {
    const field = fieldFor(key);
    if (!field) { unknown.push(key); continue; }
    if (!isObject(entry) || !Object.hasOwn(entry, 'value') || !field.valid(entry.value)
        || (entry.locked !== undefined && !bool(entry.locked))) {
      throw new Error(t('“{setting}” in this file has a value StepForge can’t use. Nothing was imported.', { setting: key }));
    }
    entries.set(key, { value: entry.value, locked: entry.locked === true || field.lockOnly === true });
  }
  return { entries, unknown };
}

/**
 * The administrator's settings-managed.json: its values as locks, and its API
 * key, which is only ever used from the file. A file StepForge can't use is
 * ignored whole, with the reason in `error`.
 */
function readManagedFile(file) {
  const none = { locks: null, key: null, error: null };
  try {
    if (fs.statSync(file).size > MAX_FILE_BYTES) throw new Error(t('This isn’t a StepForge settings file.'));
    const { entries } = parseSettingsFile(fs.readFileSync(file, 'utf8'));
    const values = Object.fromEntries([...entries].map(([key, { value }]) => [key, key === API_KEY ? true : value]));
    return { locks: normalizeLocks({ values }), key: entries.get(API_KEY)?.value || null, error: null };
  } catch (error) {
    return error.code === 'ENOENT' ? none : { ...none, error };
  }
}

/**
 * What importing a parsed file does here: `apply` are the user's own settings
 * it changes, `locks` the locks afterwards, `unlocked` the ones it lifts, and
 * `key` the API key to save. Settings the administrator manages are left out.
 */
function planImport(settings, parsed) {
  const managed = settings.managed.locks?.values || {};
  const imported = settings.importedLocks?.values || {};
  const entries = [...parsed.entries].filter(([key]) => !Object.hasOwn(managed, key));
  const locked = entries.filter(([, entry]) => entry.locked);
  const locks = normalizeLocks({ values: Object.fromEntries(locked.map(([key, { value }]) => [key, key === API_KEY ? true : value])) });
  return {
    apply: entries.filter(([, entry]) => !entry.locked).map(([key, { value }]) => [key, value]),
    locks,
    locked: locked.map(([key]) => key),
    unlocked: Object.keys(imported).filter((key) => !Object.hasOwn(locks?.values || {}, key) && !Object.hasOwn(managed, key)),
    key: entries.find(([key]) => key === API_KEY)?.[1].value || null,
    // A locked key belongs to the file that brought it, so it leaves with it.
    removesKey: Object.hasOwn(imported, API_KEY) && !entries.some(([key]) => key === API_KEY),
    unknown: parsed.unknown,
  };
}

module.exports = { API_KEY, PLACEHOLDERS, MAX_FILE_BYTES, FIELDS, readField, writeField, pathsOf, normalizeLocks, writeSettingsFile, parseSettingsFile, readManagedFile, planImport };
