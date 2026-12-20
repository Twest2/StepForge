'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { makeTmpDir, rmrf } = require('./helpers');
const {
  createWindowsInstallerConfig,
  createWindowsInstallerBuildOptions,
  findInstallerExe,
  BUILD_VERSION,
  chocolateyPackageVersion,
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

test('the version registered with Chocolatey is the one release.yml publishes', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(BUILD_VERSION, pkg.buildVersion || pkg.version);

  // release.yml takes the package version from the installer file name.
  const job = read('.github/workflows/release.yml').split('  publish-chocolatey:')[1];
  const pattern = job.match(/-notmatch '(\^StepForge\\.v[^']+)'/)[1];
  const releaseName = new RegExp(pattern);
  const artifactName = createWindowsInstallerConfig('/tmp/x').nsis.artifactName;
  for (const version of ['1.4.0', '1.4.0.2', '0.3.2.1', '10.20.30.40', '1.4', '1.4.0-beta.1', '1.4.0"; calc', '']) {
    const fileName = artifactName.replace('${productName}', 'StepForge').replace('${buildVersion}', version).replace('${ext}', 'exe');
    const published = (fileName.match(releaseName) || [])[1] || null;
    assert.equal(chocolateyPackageVersion(version), published, `build version ${JSON.stringify(version)}`);
  }

  // package-windows.js hands it to makensis, and the installer passes it on.
  const script = read('scripts/package-windows.js');
  assert.match(script, /const chocoVersion = chocolateyPackageVersion\(BUILD_VERSION\);/);
  assert.match(script, /process\.env\.STEPFORGE_CHOCO_VERSION = chocoVersion;/);
  assert.match(script, /delete process\.env\.STEPFORGE_CHOCO_VERSION;/);
  assert.match(installerPart, /"\$%STEPFORGE_CHOCO_VERSION%"/);
  assert.match(installerPart, /-Version "\$\{STEPFORGE_CHOCO_VERSION\}"/);
});

test('an installer built without the version still builds, without the Updates page', () => {
  // makensis keeps an unset $%VAR% as literal text, so "!if ... == ''" alone
  // never fires; the "%" check does.
  assert.match(installerPart, /!searchreplace STEPFORGE_CHOCO_VERSION_NO_PCT "\$\{STEPFORGE_CHOCO_VERSION_ENV\}" "%" ""/);
  assert.doesNotMatch(nsis, /!error/);
  const init = installerPart.slice(installerPart.indexOf('!macro customInit'));
  assert.match(init, /!ifndef STEPFORGE_CHOCO_VERSION\s+StrCpy \$StepForgeChocoSkip "true"\s+!endif/);
  const install = installerPart.slice(installerPart.indexOf('!macro customInstall'));
  assert.match(install, /!ifdef STEPFORGE_CHOCO_VERSION\s+\$\{If\} \$StepForgeChocoSkip != "true"/);
});

test('the installer offers Chocolatey updates on a page after the desktop icon page, unchecked by default', () => {
  const desktop = nsis.indexOf('PageCallbacks StepForgeDesktopShortcutPagePre');
  const choco = nsis.indexOf('PageCallbacks StepForgeChocoPagePre');
  assert.ok(desktop > 0 && choco > desktop);
  assert.match(nsis, /"Keep StepForge updated with Chocolatey"/);
  assert.match(nsis, /"Install Chocolatey and keep StepForge updated with it"/);
  assert.match(nsis, /needs internet access and administrator approval/);
  assert.match(nsis, /switches StepForge to an all-users install/);
  // It runs PowerShell as administrator, so only /chocolatey or a tick turns it on.
  const init = installerPart.slice(installerPart.indexOf('!macro customInit'), installerPart.indexOf('!macro customHeader'));
  assert.match(init, /StrCpy \$StepForgeChocoState "false"/);
  assert.match(init, /\$\{If\} \$R9 == "true"\s+StrCpy \$StepForgeChocoState "true"\s+\$\{Else\}\s+StrCpy \$StepForgeChocoSkip "true"/);
  assert.match(nsis, /\$\{If\} \$StepForgeChocoSkip == "true"\s+Abort/);
});

test('the installer waits for its own StepForge, and lists or closes no process', () => {
  const check = nsis.slice(nsis.indexOf('!macro customCheckAppRunning'), nsis.indexOf('!macro StepForgeRunChocoHelper'));
  assert.match(check, /CreateFile\(t "\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"/);
  assert.doesNotMatch(check, /powershell|taskkill|_CHECK_APP_RUNNING/i);
});

test('the installer skips Chocolatey for silent installs without /chocolatey, upgrades and choco itself', () => {
  // StdUtils matches option names without their "/" (electron-builder's own
  // flags are tested the same way: "updated" for --updated).
  assert.match(installerPart, /\$\{If\} \$\{Silent\}\s+\$\{StdUtils\.TestParameter\} \$R9 "chocolatey"/);
  assert.doesNotMatch(nsis, /TestParameter \$R9 "\//);
  assert.match(installerPart, /\$\{If\} \$\{isUpdated\}\s+StrCpy \$StepForgeChocoSkip "true"/);
  for (const name of ['ChocolateyPackageName', 'ChocolateyPackageFolder', 'ChocolateyPackageVersion']) {
    assert.match(installerPart, new RegExp(`ReadEnvStr \\$0 ${name}\\s+\\$\\{If\\} \\$0 != ""\\s+StrCpy \\$StepForgeChocoSkip "true"`));
    assert.match(uninstallerPart, new RegExp(`ReadEnvStr \\$1 ${name}\\s+\\$\\{If\\} \\$1 != ""\\s+StrCpy \\$0 "false"`));
  }
  // ChocolateyInstall is permanent on any machine with choco, so it never means "choco is running us".
  assert.doesNotMatch(nsis, /ReadEnvStr \$[01] ChocolateyInstall\s+\$\{If\} \$[01] != ""\s+StrCpy \$(StepForgeChocoSkip|0)/);
});

test('the helper runs elevated once and any failure only shows a note', () => {
  const start = nsis.indexOf('!macro StepForgeRunChocoHelper');
  const run = nsis.slice(start, nsis.indexOf('!macroend', start));
  assert.equal((nsis.match(/^\s*ExecShellWait /gm) || []).length, 1, 'one launcher macro');
  assert.match(run, /ExecShellWait "runas" "\$2" "\$\{ARGS\}" SW_HIDE/);
  assert.match(run, /\$\{If\} \$\{Errors\}\s+StrCpy \$4 "administrator approval was declined/);
  assert.match(run, /StrCpy \$3 "failed"/);
  assert.equal((nsis.match(/!insertmacro StepForgeRunChocoHelper \$1/g) || []).length, 2, 'install and uninstall');
  assert.match(installerPart, /\$\{If\} \$StepForgeChocoPresent != "true"\s+StrCpy \$1 "\$1 -InstallChocolatey"/);
  assert.match(installerPart, /MessageBox MB_OK\|MB_ICONINFORMATION "StepForge was installed, but Chocolatey updates were not set up\.[^"]*Details: \$4[^"]*docs\/windows\/chocolatey\.md"/);
  // Nothing after the helper can abort the install or uninstall.
  const after = nsis.slice(nsis.indexOf('!macro customInstall'));
  assert.doesNotMatch(after, /\b(Abort|Quit|SetErrorLevel)\b/);
});

test('the uninstaller unregisters only for interactive uninstalls of a registered StepForge', () => {
  assert.match(uninstallerPart, /\$\{If\} \$\{Silent\}\s+\$\{OrIf\} \$\{isUpdated\}\s+StrCpy \$0 "false"/);
  // Only the machine-wide ChocolateyInstall (administrators only) and an
  // actual registration trigger a UAC prompt.
  assert.match(uninstallerPart, /ReadRegStr \$1 HKLM "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment" ChocolateyInstall/);
  assert.match(uninstallerPart, /\$\{AndIf\} \$\{FileExists\} "\$1\\lib\\stepforge\\stepforge\.nuspec"/);
  // The helper comes from inside the uninstaller, never from a copy on disk.
  assert.match(uninstallerPart, /File "\/oname=\$PLUGINSDIR\\chocolatey-setup\.ps1"/);
  assert.match(uninstallerPart, /-Uninstall -ResultFile/);
  assert.doesNotMatch(nsis, /ProgramData\\StepForge\\chocolatey-setup\.ps1|\$1\\StepForge\\chocolatey-setup\.ps1/);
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
  // build/installer.nsh adds the Chocolatey page, which only the installer has.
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
    assert.throws(() => config.afterPack({ appOutDir }), /stepforge-vault\.exe is missing/);
    fs.writeFileSync(path.join(appOutDir, 'resources', 'stepforge-vault.exe'), 'x');
    config.afterPack({ appOutDir });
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
