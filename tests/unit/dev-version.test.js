'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

// `npm start` from a source checkout shows 0.0.0-dev in About, so a dev run is
// never mistaken for a release. Releases keep the version stamped into
// package.json, and the update check still compares against it.
test('About shows 0.0.0-dev only for a source checkout', () => {
  const main = read('app/main.js');
  assert.match(main, /const DEV_VERSION = '0\.0\.0-dev';/);
  assert.match(main, /version: devBuild \? DEV_VERSION : app\.getVersion\(\),/);
  assert.match(main, /buildVersion: devBuild \? DEV_VERSION : PACKAGE_JSON\.buildVersion \|\| app\.getVersion\(\),/);
  assert.match(main, /currentVersion: PACKAGE_JSON\.buildVersion \|\| app\.getVersion\(\),/);
});

test('package.json keeps a real version for the release workflow to stamp', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.notEqual(pkg.version, '0.0.0');
  assert.match(pkg.buildVersion, /^\d+\.\d+\.\d+(\.\d+)?$/);
});
