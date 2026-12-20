#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { build, Platform } = require('electron-builder');
const { HELPERS } = require('./build-windows-helpers');

const ROOT_DIR = path.resolve(__dirname, '..');
const PACKAGE_JSON = require(path.join(ROOT_DIR, 'package.json'));
const APP_ID = 'com.stepforge.app';
const BUILD_VERSION = PACKAGE_JSON.buildVersion || PACKAGE_JSON.version;
// Built by scripts/build-windows-helpers.js, which the npm scripts run first.
const HELPER_FILES = HELPERS.map((name) => `${name}.exe`);

/** electron-builder only warns about a missing extra file, and StepForge can't record without its helpers. */
function checkHelpers({ appOutDir }) {
  for (const file of HELPER_FILES) {
    if (!fs.existsSync(path.join(appOutDir, 'resources', file))) {
      throw new Error(`${file} is missing from the app. Run npm run build:windows-helpers first.`);
    }
  }
}

function findInstallerExe(dir) {
  if (!fs.existsSync(dir)) return null;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) return abs;
    }
  }
  return null;
}

// The Chocolatey package version release.yml publishes for an installer built
// from this build version: the numbers in "StepForge.v<version>.exe".
// Null when release.yml would reject the name.
function chocolateyPackageVersion(buildVersion) {
  const version = String(buildVersion || '');
  return /^\d+(\.\d+){2,3}$/.test(version) ? version : null;
}

function createWindowsInstallerConfig(outputDir) {
  return {
    appId: APP_ID,
    productName: 'StepForge',
    buildVersion: BUILD_VERSION,
    directories: {
      output: outputDir,
    },
    files: [
      'app/**/*',
      'core/**/*',
      'exporters/**/*',
      'package.json',
    ],
    // A folder, not single files: electron-builder signs only what it copies
    // out of a folder.
    extraResources: [{ from: 'build/windows', to: '.', filter: HELPER_FILES }],
    afterPack: checkHelpers,
    asar: true,
    compression: 'normal',
    win: {
      icon: 'app/assets/stepforge.ico',
      target: ['nsis'],
    },
    nsis: {
      installerIcon: 'app/assets/stepforge.ico',
      uninstallerIcon: 'app/assets/stepforge.ico',
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'StepForge',
      artifactName: '${productName}.v${buildVersion}.${ext}',
      include: 'build/installer.nsh',
      // Only electron-updater uses elevate.exe, and StepForge doesn't have it.
      packElevateHelper: false,
    },
  };
}

// The portable build: one .exe that runs StepForge without installing it.
// electron-builder's launcher unpacks the app into a temporary folder, runs
// it, and deletes the folder when StepForge exits; app/portable.js keeps
// everything StepForge writes in that folder. It runs without administrator
// rights. Signed like the installer when the signing secrets are set.
const PORTABLE_SUFFIX = '.portable.exe';

function createWindowsPortableConfig(outputDir) {
  const { nsis, ...config } = createWindowsInstallerConfig(outputDir);
  return {
    ...config,
    win: { ...config.win, target: ['portable'] },
    portable: {
      artifactName: '${productName}.v${buildVersion}.portable.${ext}',
      requestExecutionLevel: 'user',
      // true: unpack to a new folder each launch (NSIS's own temporary
      // folder). Without it electron-builder unpacks every launch of this
      // .exe to the same %TEMP% folder, which the launcher empties first, so
      // opening it a second time would delete the running copy's guides.
      unpackDirName: true,
    },
  };
}

function createWindowsPortableBuildOptions(outputDir) {
  return {
    targets: Platform.WINDOWS.createTarget('portable'),
    config: createWindowsPortableConfig(outputDir),
    publish: 'never',
  };
}

function createWindowsInstallerBuildOptions(outputDir) {
  return {
    targets: Platform.WINDOWS.createTarget('nsis'),
    config: createWindowsInstallerConfig(outputDir),
    publish: 'never',
  };
}

async function buildWindowsInstaller() {
  const releaseDir = path.resolve(process.env.STEPFORGE_RELEASE_DIR || path.join(ROOT_DIR, 'releases'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepforge-win-'));
  const outputDir = path.join(workDir, 'output');

  fs.mkdirSync(releaseDir, { recursive: true });
  fs.rmSync(outputDir, { recursive: true, force: true });

  // build/installer.nsh reads this at compile time: the exact Chocolatey package
  // version the release pipeline publishes, which is the installer file name's.
  // Without a valid one the installer is built without the Chocolatey page.
  const chocoVersion = chocolateyPackageVersion(BUILD_VERSION);
  if (chocoVersion) {
    process.env.STEPFORGE_CHOCO_VERSION = chocoVersion;
  } else {
    delete process.env.STEPFORGE_CHOCO_VERSION;
    console.warn(`Build version ${BUILD_VERSION} is not a Chocolatey package version; the installer will not offer Chocolatey updates.`);
  }

  try {
    await build(createWindowsInstallerBuildOptions(outputDir));
  } catch (err) {
    throw new Error(`Windows installer build failed: ${err.message}`);
  }

  const builtInstaller = findInstallerExe(outputDir);
  if (!builtInstaller) {
    throw new Error(`No installer .exe artifact was produced in ${outputDir}`);
  }

  const releaseInstaller = path.join(releaseDir, path.basename(builtInstaller));
  fs.copyFileSync(builtInstaller, releaseInstaller);

  console.log(`StepForge ${BUILD_VERSION} Windows installer written to ${releaseInstaller}`);
}

/**
 * Builds the portable .exe and copies it, alone, into the release folder
 * (STEPFORGE_RELEASE_DIR, else releases/). Returns its path. `builder` is
 * electron-builder's build(); tests pass their own.
 */
async function buildWindowsPortable({
  builder = build,
  releaseDir = path.resolve(process.env.STEPFORGE_RELEASE_DIR || path.join(ROOT_DIR, 'releases')),
} = {}) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepforge-win-portable-'));
  const outputDir = path.join(workDir, 'output');
  fs.mkdirSync(releaseDir, { recursive: true });

  try {
    await builder(createWindowsPortableBuildOptions(outputDir));
  } catch (err) {
    throw new Error(`Windows portable build failed: ${err.message}`);
  }

  // Only the top folder: win-unpacked holds StepForge.exe too.
  const built = fs.existsSync(outputDir)
    && fs.readdirSync(outputDir).find((name) => name.toLowerCase().endsWith(PORTABLE_SUFFIX));
  if (!built) throw new Error(`No portable .exe artifact was produced in ${outputDir}`);
  const releasePortable = path.join(releaseDir, built);
  fs.copyFileSync(path.join(outputDir, built), releasePortable);

  console.log(`StepForge ${BUILD_VERSION} portable Windows .exe written to ${releasePortable}`);
  return releasePortable;
}

if (require.main === module) {
  const run = process.argv.includes('--portable') ? buildWindowsPortable : buildWindowsInstaller;
  run().catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}

module.exports = {
  APP_ID,
  BUILD_VERSION,
  chocolateyPackageVersion,
  createWindowsInstallerConfig,
  createWindowsInstallerBuildOptions,
  createWindowsPortableConfig,
  createWindowsPortableBuildOptions,
  PORTABLE_SUFFIX,
  findInstallerExe,
  buildWindowsInstaller,
  buildWindowsPortable,
};
