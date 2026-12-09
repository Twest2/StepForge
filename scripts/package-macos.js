#!/usr/bin/env node
'use strict';

// Builds releases/StepForge.v<version>.mac-<arch>.dmg on a Mac.
//
// StepForge isn't notarized by Apple. It's signed with our own certificate
// (MAC_SIGN_IDENTITY: its SHA-1 in an unlocked keychain), or ad hoc without
// one. Our own certificate keeps the app's identity the same from one version
// to the next, so the Screen Recording and Accessibility permissions people
// grant survive updates. Homebrew's cask clears the download quarantine.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const PACKAGE_JSON = require(path.join(ROOT_DIR, 'package.json'));
const APP_ID = 'com.stepforge.app';
const BUILD_VERSION = PACKAGE_JSON.buildVersion || PACKAGE_JSON.version;
const HOOK = path.join(ROOT_DIR, 'build', 'macos', 'stepforge-hook');

/** electron-builder's arch name for `arch` ('arm64' or 'x64'). */
function macArch(arch = process.env.STEPFORGE_MAC_ARCH || process.arch) {
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Unsupported macOS architecture: ${arch}`);
  return arch;
}

function dmgName(version, arch) {
  return `StepForge.v${version}.mac-${arch}.dmg`;
}

function createMacConfig(outputDir) {
  return {
    appId: APP_ID,
    productName: 'StepForge',
    buildVersion: BUILD_VERSION,
    directories: { output: outputDir },
    files: ['app/**/*', 'core/**/*', 'exporters/**/*', 'package.json'],
    extraResources: [{ from: 'build/macos/stepforge-hook', to: 'stepforge-hook' }],
    asar: true,
    compression: 'normal',
    mac: {
      icon: 'app/assets/stepforge.png',
      category: 'public.app-category.productivity',
      target: ['dir'],
      // Signed below with codesign, which also takes our own certificate.
      identity: null,
      hardenedRuntime: false,
      darkModeSupport: true,
    },
  };
}

function run(file, args) {
  execFileSync(file, args, { stdio: 'inherit' });
}

/** run(), retried: hdiutil sometimes fails with "Resource busy" while macOS still holds the image. */
function runRetrying(file, args, tries = 5) {
  for (let attempt = 1; ; attempt++) {
    try {
      return run(file, args);
    } catch (err) {
      if (attempt >= tries) throw err;
      console.warn(`${file} failed (attempt ${attempt} of ${tries}); trying again in ${attempt * 5} s`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 5000);
    }
  }
}

function sign(appPath, identity) {
  const base = ['--force', '--sign', identity, '--timestamp=none'];
  // codesign --deep doesn't reach Resources, so sign the hook on its own first.
  run('codesign', [...base, '--identifier', `${APP_ID}.hook`, path.join(appPath, 'Contents', 'Resources', 'stepforge-hook')]);
  run('codesign', [...base, '--deep', appPath]);
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
}

function makeDmg(appPath, dmgPath) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'stepforge-dmg-'));
  try {
    run('ditto', [appPath, path.join(staging, 'StepForge.app')]);
    fs.symlinkSync('/Applications', path.join(staging, 'Applications'));
    fs.rmSync(dmgPath, { force: true });
    runRetrying('hdiutil', ['create', '-volname', 'StepForge', '-srcfolder', staging, '-ov', '-format', 'UDZO', dmgPath]);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function buildMacApp() {
  if (process.platform !== 'darwin') throw new Error('The macOS app can only be built on a Mac.');
  if (!fs.existsSync(HOOK)) throw new Error(`${HOOK} is missing. Run scripts/build-macos-hook.sh first.`);
  const { build, Platform, Arch } = require('electron-builder');
  const arch = macArch();
  const releaseDir = path.resolve(process.env.STEPFORGE_RELEASE_DIR || path.join(ROOT_DIR, 'releases'));
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepforge-mac-'));
  fs.mkdirSync(releaseDir, { recursive: true });

  await build({
    targets: Platform.MAC.createTarget('dir', Arch[arch]),
    config: createMacConfig(outputDir),
    publish: 'never',
  });
  const appPath = path.join(outputDir, arch === 'arm64' ? 'mac-arm64' : 'mac', 'StepForge.app');
  if (!fs.existsSync(appPath)) throw new Error(`No StepForge.app was produced in ${outputDir}`);

  const identity = process.env.MAC_SIGN_IDENTITY || '-';
  if (identity === '-') console.warn('MAC_SIGN_IDENTITY is not set; signing ad hoc. Permissions reset with each update.');
  sign(appPath, identity);

  const dmgPath = path.join(releaseDir, dmgName(BUILD_VERSION, arch));
  makeDmg(appPath, dmgPath);
  fs.rmSync(outputDir, { recursive: true, force: true });
  console.log(`StepForge ${BUILD_VERSION} for macOS (${arch}) written to ${dmgPath}`);
}

if (require.main === module) {
  buildMacApp().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = { macArch, dmgName, createMacConfig };
