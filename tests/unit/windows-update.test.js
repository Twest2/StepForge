'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { DEFAULT_CHOCOLATEY_ROOT, updatedByChocolatey } = require('../../app/windows-update');

/** An fs with just statSync, holding the given files (and their folders). */
function fakeFs(files) {
  const all = new Set(files.map((f) => f.toLowerCase()));
  return {
    statSync(file) {
      const key = String(file).toLowerCase();
      if (all.has(key)) return { isFile: () => true };
      if ([...all].some((f) => f.startsWith(`${key}\\`))) return { isFile: () => false };
      throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    },
  };
}

const registeredAt = (root) => fakeFs([`${root}\\lib\\stepforge\\stepforge.nuspec`, `${root}\\bin\\choco.exe`]);

const updated = (overrides) => updatedByChocolatey({ platform: 'win32', env: {}, fs: registeredAt(DEFAULT_CHOCOLATEY_ROOT), ...overrides });

test('a package in %ChocolateyInstall%, or its default folder, with choco.exe beside it', () => {
  const root = 'D:\\Tools\\chocolatey';
  assert.equal(updated(), true);
  assert.equal(updated({ env: { ChocolateyInstall: root }, fs: registeredAt(root) }), true);
  assert.equal(updated({ env: { ChocolateyInstall: root } }), false, 'a set variable is used as is');
  assert.equal(updated({ fs: fakeFs([`${DEFAULT_CHOCOLATEY_ROOT}\\bin\\choco.exe`]) }), false, 'Chocolatey without StepForge');
  assert.equal(updated({ fs: fakeFs([`${DEFAULT_CHOCOLATEY_ROOT}\\lib\\stepforge\\stepforge.nuspec`]) }), false, 'no choco.exe');
  assert.equal(updated({ fs: fakeFs([]) }), false);
});

test('only the packaged Windows app, and never a Microsoft Store install', () => {
  assert.equal(updated({ platform: 'linux' }), false);
  assert.equal(updated({ packaged: false }), false);
  assert.equal(updated({ store: true }), false, 'the Store updates it, even beside a registered installer copy');
});
