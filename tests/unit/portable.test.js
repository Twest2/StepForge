'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { portableMode, clearLauncherVariables, usePortablePaths, LAUNCHER_VARIABLES } = require('../../app/portable');
const { libraryLocationFor } = require('../../app/data-dir');
const { GuideStore } = require('../../core/store');
const { makeTmpDir, rmrf } = require('./helpers');

const UNPACKED_EXE = path.join('C:', 'Users', 'tech', 'AppData', 'Local', 'Temp', 'ns1234.tmp', 'app', 'StepForge.exe');
const LAUNCHER_ENV = { PORTABLE_EXECUTABLE_DIR: path.join('C:', 'Users', 'tech', 'Desktop'), PORTABLE_EXECUTABLE_FILE: 'x', PORTABLE_EXECUTABLE_APP_FILENAME: 'StepForge' };

test('the portable launcher makes StepForge keep its data in the folder the launcher deletes on exit', () => {
  const portable = portableMode({ env: LAUNCHER_ENV, platform: 'win32', execPath: UNPACKED_EXE, packaged: true });
  const unpacked = path.dirname(UNPACKED_EXE);
  assert.equal(portable.root, path.join(unpacked, 'portable-data'));
  for (const dir of [portable.userData, portable.library]) {
    assert.ok(dir.startsWith(unpacked + path.sep), `${dir} is inside the launcher's folder`);
  }
  assert.notEqual(portable.userData, portable.library);
});

test('installed, Store, Linux, macOS and source builds are not portable', () => {
  assert.equal(portableMode({ env: {}, platform: 'win32', execPath: UNPACKED_EXE, packaged: true }), null);
  assert.equal(portableMode({ env: LAUNCHER_ENV, platform: 'linux', execPath: '/opt/stepforge/stepforge', packaged: true }), null);
  assert.equal(portableMode({ env: LAUNCHER_ENV, platform: 'darwin', execPath: '/Applications/StepForge.app/Contents/MacOS/StepForge', packaged: true }), null);
  assert.equal(portableMode({ env: LAUNCHER_ENV, platform: 'win32', execPath: UNPACKED_EXE, packaged: false }), null);
});

test('STEPFORGE_PORTABLE_DIR turns portable mode on with a chosen folder, for tests and screenshots', (t) => {
  const dir = makeTmpDir('portable-dir');
  t.after(() => rmrf(dir));
  const portable = portableMode({ env: { STEPFORGE_PORTABLE_DIR: dir }, platform: 'linux', packaged: false });
  assert.equal(portable.root, path.resolve(dir));
  assert.equal(portable.library, path.join(path.resolve(dir), 'library'));
});

test('programs StepForge starts do not inherit the portable launcher variables', () => {
  const env = { ...LAUNCHER_ENV, PATH: 'C:\\Windows', STEPFORGE_PORTABLE_DIR: 'kept' };
  clearLauncherVariables(env);
  for (const name of LAUNCHER_VARIABLES) assert.equal(env[name], undefined, name);
  assert.equal(env.PATH, 'C:\\Windows');
  assert.equal(env.STEPFORGE_PORTABLE_DIR, 'kept');
});

test('Electron profile, logs and crash reports all go in the portable folder', () => {
  const portable = portableMode({ env: LAUNCHER_ENV, platform: 'win32', execPath: UNPACKED_EXE, packaged: true });
  const set = {};
  usePortablePaths({ setPath: (name, value) => { set[name] = value; } }, portable);
  assert.deepEqual(Object.keys(set).sort(), ['crashDumps', 'logs', 'sessionData', 'userData']);
  for (const [name, value] of Object.entries(set)) {
    assert.ok(value.startsWith(portable.root + path.sep), `${name}: ${value}`);
  }
});

test('a portable session uses its own library and never moves or writes to the computer\'s library', (t) => {
  const home = makeTmpDir('portable-home');
  t.after(() => rmrf(home));
  // The computer's own StepForge: a library in the default place, and one in
  // the old Windows folder that an installed StepForge would move.
  const ownLibrary = path.join(home, 'StepForge');
  new GuideStore(ownLibrary).createGuide({ title: 'The customer\'s guide' });
  const appData = path.join(home, 'AppData', 'Roaming');
  const legacyLibrary = path.join(appData, 'stepforge');
  new GuideStore(legacyLibrary).createGuide({ title: 'An old guide' });
  const before = (dir) => fs.readdirSync(path.join(dir, 'library', 'guides')).sort();
  const ownGuides = before(ownLibrary);
  const legacyGuides = before(legacyLibrary);

  const portable = portableMode({ env: { STEPFORGE_PORTABLE_DIR: path.join(home, 'unpacked', 'portable-data') } });
  const savedAppData = process.env.APPDATA;
  const savedDataDir = process.env.STEPFORGE_DATA_DIR;
  process.env.APPDATA = appData;
  delete process.env.STEPFORGE_DATA_DIR;
  t.after(() => {
    if (savedAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = savedAppData;
    if (savedDataDir !== undefined) process.env.STEPFORGE_DATA_DIR = savedDataDir;
  });

  const location = libraryLocationFor(portable.userData, { homeDir: home, override: portable.library });
  assert.equal(location.scheduleMigration(), false);
  assert.equal(location.applyPending(), portable.library);
  const status = location.status();
  assert.equal(status.current, portable.library);
  assert.equal(status.locked, true);
  assert.throws(() => location.schedule(path.join(home, 'elsewhere')));

  const store = new GuideStore(status.current);
  const guide = store.createGuide({ title: 'How to attach a photo' });
  assert.deepEqual(store.listGuides().map((g) => g.guideId), [guide.guideId]);
  assert.ok(fs.existsSync(path.join(portable.library, 'library', 'guides', guide.guideId, 'guide.json')));

  assert.deepEqual(before(ownLibrary), ownGuides);
  assert.deepEqual(before(legacyLibrary), legacyGuides);
});
