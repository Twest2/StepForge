'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');

const { makeTmpDir, rmrf } = require('./helpers');
const {
  createWindowsInstallerConfig,
  createWindowsInstallerBuildOptions,
  findInstallerExe,
  BUILD_VERSION,
} = require('../../scripts/package-windows');

test('Windows packaging uses an assisted NSIS installer', (t) => {
  const config = createWindowsInstallerConfig('/tmp/stepforge-output');

  assert.deepEqual(config.win.target, ['nsis']);
  assert.equal(config.win.icon, 'app/assets/stepforge.ico');
  assert.equal(config.nsis.installerIcon, config.win.icon);
  assert.equal(config.nsis.uninstallerIcon, config.win.icon);
  const ico = fs.readFileSync(path.resolve(__dirname, '../..', config.win.icon));
  assert.equal(ico.readUInt16LE(2), 1, 'Windows icon must be an ICO');
  assert.ok(ico.readUInt16LE(4) > 0, 'Windows icon must contain an image');
  assert.equal(config.nsis.oneClick, false);
  assert.equal(config.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(config.nsis.createDesktopShortcut, true);
  assert.equal(config.nsis.createStartMenuShortcut, true);
  assert.equal(config.nsis.shortcutName, 'StepForge');
  assert.equal(config.buildVersion, BUILD_VERSION);
  assert.equal(config.nsis.artifactName, '${productName}.v${buildVersion}.${ext}');
  assert.equal(config.nsis.include, 'build/installer.nsh');
  assert.equal(config.nsis.packElevateHelper, false, 'no unused elevation tool in the app');
  assert.equal(config.asar, true);
  assert.ok(config.files.includes('app/**/*'));
  assert.ok(config.files.includes('core/**/*'));
  assert.ok(config.files.includes('exporters/**/*'));
  assert.ok(!config.files.includes('assets/**/*'));

  const buildOptions = createWindowsInstallerBuildOptions('/tmp/stepforge-output');
  assert.equal(buildOptions.publish, 'never');
  assert.equal(buildOptions.config.publish, undefined);

  const tmp = makeTmpDir('windows-installer');
  t.after(() => rmrf(tmp));
  fs.mkdirSync(path.join(tmp, 'nested', 'deeper'), { recursive: true });
  const installer = path.join(tmp, 'nested', 'deeper', 'StepForge.v0.3.2.1.exe');
  fs.writeFileSync(installer, Buffer.from('fake installer'));
  assert.equal(findInstallerExe(tmp), installer);
});

const root = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const nsis = read('build/installer.nsh');
const installerPart = nsis.slice(nsis.indexOf('!ifndef BUILD_UNINSTALLER'), nsis.indexOf('!ifdef BUILD_UNINSTALLER'));
const uninstallerPart = nsis.slice(nsis.indexOf('!ifdef BUILD_UNINSTALLER'));

test('release.yml accepts the installer file name this build gives it', () => {
  const job = read('.github/workflows/release.yml').split('  publish-chocolatey:')[1];
  const releaseName = new RegExp(job.match(/-notmatch '(\^StepForge\\.v[^']+)'/)[1]);
  const fileName = createWindowsInstallerConfig('/tmp/x').nsis.artifactName
    .replace('${productName}', 'StepForge').replace('${buildVersion}', BUILD_VERSION).replace('${ext}', 'exe');
  assert.equal(fileName.match(releaseName)[1], BUILD_VERSION);
});

test('the installer never starts PowerShell or sets up Chocolatey', () => {
  assert.doesNotMatch(nsis.replace(/^\s*;.*$/gm, ''), /powershell|\.ps1/i);
  assert.doesNotMatch(installerPart, /choco|ExecShell|runas/i);
  assert.equal(nsis.match(/^\s*PageEx /gm).length, 1, 'only the desktop icon page is added');
});

test('the installer waits for its own StepForge, and lists or closes no process', () => {
  const check = nsis.slice(nsis.indexOf('!macro customCheckAppRunning'), nsis.indexOf('!ifndef BUILD_UNINSTALLER'));
  assert.match(check, /CreateFile\(t "\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"/);
  assert.doesNotMatch(check, /powershell|taskkill|_CHECK_APP_RUNNING/i);
});

test('the uninstaller unregisters only for interactive uninstalls of a registered StepForge', () => {
  assert.match(uninstallerPart, /\$\{If\} \$\{Silent\}\s+\$\{OrIf\} \$\{isUpdated\}\s+StrCpy \$0 "false"/);
  // Only the machine-wide ChocolateyInstall (administrators only) and an
  // actual registration trigger a UAC prompt.
  assert.match(uninstallerPart, /ReadRegStr \$1 HKLM "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment" ChocolateyInstall/);
  assert.match(uninstallerPart, /\$\{AndIf\} \$\{FileExists\} "\$1\\lib\\stepforge\\stepforge\.nuspec"/);
  for (const name of ['ChocolateyPackageName', 'ChocolateyPackageFolder', 'ChocolateyPackageVersion']) {
    assert.match(uninstallerPart, new RegExp(`ReadEnvStr \\$1 ${name}\\s+\\$\\{If\\} \\$1 != ""\\s+StrCpy \\$0 "false"`), 'choco itself is uninstalling');
  }
  assert.equal(nsis.match(/^\s*ExecShellWait /gm).length, 1);
  assert.match(uninstallerPart, /ExecShellWait "runas" "\$1\\bin\\choco\.exe" "uninstall stepforge -y --skip-automation-scripts --skip-autouninstaller" SW_SHOWNORMAL/);
  // Nothing after it can stop the uninstall.
  assert.doesNotMatch(uninstallerPart, /\b(Abort|Quit|SetErrorLevel)\b/);
});

test('Chocolatey packages do not shim the embedded installer', () => {
  const job = read('.github/workflows/release.yml').split('  publish-chocolatey:')[1];
  const copy = job.indexOf('Copy-Item -LiteralPath $installer.FullName');
  const ignore = job.indexOf('New-Item -ItemType File -Force -Path "packaging/windows/chocolatey/tools/$($installer.Name).ignore"');
  const pack = job.indexOf('choco pack');
  assert.ok(copy > 0 && ignore > copy && pack > ignore);
});

test('the portable build is StepForge.v<version>.portable.exe, runs without admin rights, and has no installer pages', () => {
  const { createWindowsPortableConfig, createWindowsPortableBuildOptions } = require('../../scripts/package-windows');
  const config = createWindowsPortableConfig('/tmp/stepforge-output');
  assert.deepEqual(config.win.target, ['portable']);
  assert.equal(config.win.icon, 'app/assets/stepforge.ico');
  // build/installer.nsh adds the desktop icon page, which only the installer has.
  assert.equal(config.nsis, undefined);
  assert.equal(config.portable.requestExecutionLevel, 'user');
  // Each launch unpacks to its own folder, so a second launch can't empty the
  // folder (and the guides) of one that's running.
  assert.equal(config.portable.unpackDirName, true);
  assert.equal(config.buildVersion, BUILD_VERSION);
  assert.deepEqual(config.files, createWindowsInstallerConfig('/tmp/stepforge-output').files);
  const fileName = config.portable.artifactName.replace('${productName}', 'StepForge').replace('${buildVersion}', '1.8.6').replace('${ext}', 'exe');
  assert.equal(fileName, 'StepForge.v1.8.6.portable.exe');

  const buildOptions = createWindowsPortableBuildOptions('/tmp/stepforge-output');
  assert.equal(buildOptions.publish, 'never');
  assert.deepEqual([...buildOptions.targets.keys()].map((platform) => platform.name), ['windows']);

  // The Chocolatey package must never take the portable .exe for the installer.
  const job = read('.github/workflows/release.yml').split('  publish-chocolatey:')[1];
  const installerName = new RegExp(job.match(/-notmatch '(\^StepForge\\.v[^']+)'/)[1]);
  assert.equal(installerName.test(fileName), false);
});

// Stands in for electron-builder's build(): writes what its portable target
// leaves in the output folder, named from the options it was given.
function fakePortableBuilder(calls, { produce = true } = {}) {
  return async (options) => {
    calls.push(options);
    const { config } = options;
    const out = config.directories.output;
    fs.mkdirSync(path.join(out, 'win-unpacked'), { recursive: true });
    fs.writeFileSync(path.join(out, 'win-unpacked', 'StepForge.exe'), 'the unpacked app, not for release');
    fs.writeFileSync(path.join(out, 'builder-debug.yml'), 'x: 1');
    if (!produce) return;
    const name = config.portable.artifactName
      .replace('${productName}', config.productName).replace('${buildVersion}', config.buildVersion).replace('${ext}', 'exe');
    fs.writeFileSync(path.join(out, name), `portable ${config.buildVersion}`);
  };
}

test('every Windows package ships the helpers, and a build without them fails', (t) => {
  const { createWindowsPortableConfig } = require('../../scripts/package-windows');
  const { createStorePackageConfig, TEST_IDENTITY } = require('../../scripts/package-windows-store');
  for (const config of [createWindowsInstallerConfig('/tmp/x'), createWindowsPortableConfig('/tmp/x'),
    createStorePackageConfig('/tmp/x', { identity: TEST_IDENTITY, manifestPath: '/tmp/m.xml' })]) {
    assert.deepEqual(config.extraResources, [
      { from: 'build/windows', to: '.', filter: ['stepforge-hook.exe', 'stepforge-vault.exe'] },
    ]);
    const appOutDir = makeTmpDir('windows-helpers-packed');
    t.after(() => rmrf(appOutDir));
    fs.mkdirSync(path.join(appOutDir, 'resources'));
    fs.writeFileSync(path.join(appOutDir, 'resources', 'stepforge-hook.exe'), 'x');
    assert.throws(() => config.afterPack({ appOutDir, targets: [] }), /stepforge-vault\.exe is missing/);
    fs.writeFileSync(path.join(appOutDir, 'resources', 'stepforge-vault.exe'), 'x');
    config.afterPack({ appOutDir, targets: [] });
  }
});

test('building the portable .exe puts only StepForge.v<version>.portable.exe in the release folder', async (t) => {
  const { buildWindowsPortable } = require('../../scripts/package-windows');
  const releaseDir = makeTmpDir('windows-portable-release');
  t.after(() => rmrf(releaseDir));
  const calls = [];

  const written = await buildWindowsPortable({ builder: fakePortableBuilder(calls), releaseDir });

  assert.equal(calls.length, 1);
  assert.deepEqual([...calls[0].targets.keys()].map((platform) => platform.name), ['windows']);
  assert.equal(calls[0].config.win.target[0], 'portable');
  assert.equal(written, path.join(releaseDir, `StepForge.v${BUILD_VERSION}.portable.exe`));
  // Not win-unpacked's StepForge.exe, nor anything else the build leaves.
  assert.deepEqual(fs.readdirSync(releaseDir), [`StepForge.v${BUILD_VERSION}.portable.exe`]);
  assert.equal(fs.readFileSync(written, 'utf8'), `portable ${BUILD_VERSION}`);
});

test('the portable build leaves out elevate.exe, and still needs the helpers', async (t) => {
  const { CopyElevateHelper } = require('app-builder-lib/out/targets/nsis/nsisUtil');
  const { createWindowsPortableConfig } = require('../../scripts/package-windows');
  const { afterPack } = createWindowsPortableConfig('/tmp/stepforge-output');
  const appOutDir = makeTmpDir('windows-portable-elevate');
  t.after(() => rmrf(appOutDir));
  const target = { options: {}, packager: { info: { framework: { isCopyElevateHelper: true } }, config: {} } };
  assert.throws(() => afterPack({ appOutDir, targets: [target] }), /stepforge-hook\.exe is missing/);

  const resources = path.join(appOutDir, 'resources');
  fs.mkdirSync(resources);
  for (const name of ['stepforge-hook.exe', 'stepforge-vault.exe']) fs.writeFileSync(path.join(resources, name), '');
  afterPack({ appOutDir, targets: [target] });
  await new CopyElevateHelper().copy(appOutDir, target);
  assert.deepEqual(fs.readdirSync(resources).sort(), ['stepforge-hook.exe', 'stepforge-vault.exe']);
});

test('a failed package build exits with an error code', (t) => {
  const dir = makeTmpDir('windows-package-exit');
  t.after(() => rmrf(dir));
  // The real electron-builder, with only its build() failing. A real build also
  // gets temporary folders from temp-file, which sets its own exit code.
  const stub = path.join(dir, 'stub.js');
  fs.writeFileSync(stub, `const Module = require('node:module');
const load = Module._load;
Module._load = function (name, ...rest) {
  const loaded = load.call(this, name, ...rest);
  return name === 'electron-builder' ? { ...loaded, build: async () => {
    await new (require(${JSON.stringify(require.resolve('temp-file'))}).TmpDir)('test').getTempDir();
    throw new Error('makensis exited with 1');
  } } : loaded;
};`);
  for (const args of [['package-windows.js'], ['package-windows.js', '--portable'], ['package-windows-store.js', '--test-identity']]) {
    const [script, ...flags] = args;
    const run = spawnSync(process.execPath, ['--require', stub, path.resolve(__dirname, '../../scripts', script), ...flags], {
      encoding: 'utf8', env: { ...process.env, STEPFORGE_RELEASE_DIR: path.join(dir, 'releases'), TEMP: dir, TMP: dir, TMPDIR: dir },
    });
    assert.equal(run.status, 1, `${args.join(' ')}: ${run.stderr}`);
    assert.match(run.stderr, /build failed: makensis exited with 1/);
  }
});

test('a portable build that produces no .exe, or fails, fails the release', async (t) => {
  const { buildWindowsPortable } = require('../../scripts/package-windows');
  const releaseDir = makeTmpDir('windows-portable-missing');
  t.after(() => rmrf(releaseDir));

  await assert.rejects(buildWindowsPortable({ builder: fakePortableBuilder([], { produce: false }), releaseDir }),
    /No portable \.exe artifact was produced/);
  await assert.rejects(buildWindowsPortable({ builder: async () => { throw new Error('makensis exited with 1'); }, releaseDir }),
    /Windows portable build failed: makensis exited with 1/);
  assert.deepEqual(fs.readdirSync(releaseDir), []);
});
