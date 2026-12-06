'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { dmgVersion, renderCask } = require('../../scripts/homebrew-cask');
const { macArch, dmgName, createMacConfig } = require('../../scripts/package-macos');
const { macHookPath } = require('../../app/platform/macos/hook');

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

test('the cask points each Mac at its own disk image from the release', () => {
  const cask = renderCask({ tag: 'v1.8', version: '1.8.0', arm64: A, x64: B });
  assert.match(cask, /version "1\.8\.0"/);
  assert.match(cask, new RegExp(`sha256 arm: +"${A}",\\s+intel: "${B}"`));
  assert.match(cask, /releases\/download\/v1\.8\/StepForge\.v#\{version\}\.mac-#\{arch\}\.dmg"/);
  assert.match(cask, /arch arm: "arm64", intel: "x64"/);
  assert.match(cask, /postflight_steps do\n    run "\/usr\/bin\/xattr",\n +args: +\["-dr", "com\.apple\.quarantine", "\{\{appdir\}\}\/StepForge\.app"\]/);
  assert.doesNotMatch(cask, /~\/StepForge"/, 'zap must never delete the guides');
  assert.throws(() => renderCask({ tag: 'v1.8; rm', version: '1.8.0', arm64: A, x64: B }), /Not a release tag/);
  assert.throws(() => renderCask({ tag: 'v1.8', version: '1.8.0', arm64: 'x', x64: B }), /Not a SHA-256/);
});

test('disk image names round-trip through the packager and the cask writer', () => {
  assert.equal(dmgName('1.8.0', 'arm64'), 'StepForge.v1.8.0.mac-arm64.dmg');
  assert.equal(dmgVersion(`/tmp/${dmgName('1.8.0.1', 'x64')}`, 'x64'), '1.8.0.1');
  assert.throws(() => dmgVersion('StepForge.v1.8.0.mac-x64.dmg', 'arm64'), /Not a StepForge arm64/);
  assert.equal(macArch('x64'), 'x64');
  assert.throws(() => macArch('ia32'), /Unsupported/);
});

test('the Mac app ships the input hook and is signed by our own step, not electron-builder', () => {
  const config = createMacConfig('/out');
  assert.deepEqual(config.extraResources, [{ from: 'build/macos/stepforge-hook', to: 'stepforge-hook' }]);
  assert.equal(config.mac.identity, null);
  const hook = path.join('/Resources', 'stepforge-hook');
  const exists = (file) => file === hook;
  assert.equal(macHookPath({ resourcesPath: '/Resources', exists }), hook);
  assert.equal(macHookPath({ resourcesPath: '/Elsewhere', exists }), null);
});
