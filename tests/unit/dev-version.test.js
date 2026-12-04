'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// The committed version is a placeholder, so `npm start` and local builds show
// 0.0.0. Each release job stamps the real version (scripts/stamp-version.js)
// before it builds anything; the stamp is never committed back.
test('package.json and package-lock.json carry the 0.0.0 dev placeholder', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.version, '0.0.0');
  assert.equal(pkg.buildVersion, '0.0.0');
  assert.equal(lock.version, '0.0.0');
  assert.equal(lock.packages[''].version, '0.0.0');
});

test('every release job that builds stamps the version before packaging', () => {
  const release = read('.github/workflows/release.yml').replace(/\r\n/g, '\n');
  const packaging = [...release.matchAll(/npm run package:/g)].map((m) => m.index);
  assert.ok(packaging.length > 0);
  for (const at of packaging) {
    const job = release.lastIndexOf('\n  build-', at);
    const stamp = release.indexOf('node scripts/stamp-version.js', job);
    assert.ok(job > 0 && stamp > job && stamp < at, `missing stamp-version before ${release.slice(at, at + 40)}`);
  }
});
