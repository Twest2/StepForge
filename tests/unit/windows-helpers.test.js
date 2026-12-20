'use strict';

// StepForge's Windows helpers (packaging/windows/*.cs). On Windows they are
// built here with the same script the packages use, then run for real.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { windowsHelperPath } = require('../../app/platform/windows/helpers');
const { createWindowsWindowContextProvider } = require('../../app/platform/windows/window-context');
const { readActiveWindow } = require('../../app/platform/windows/window-bounds');
const { versionSource, buildWindowsHelpers } = require('../../scripts/build-windows-helpers');
const { makeTmpDir, rmrf } = require('./helpers');

const skip = process.platform === 'win32' ? false : 'needs Windows';

test('the helpers come from the app Resources, then from a checkout build', () => {
  const packed = path.join('/Resources', 'stepforge-hook.exe');
  assert.equal(windowsHelperPath('stepforge-hook', { resourcesPath: '/Resources', exists: (file) => file === packed }), packed);
  assert.equal(windowsHelperPath('stepforge-hook', { resourcesPath: '/Resources', exists: () => false }), null);
  assert.match(windowsHelperPath('stepforge-vault', { resourcesPath: undefined, exists: () => true }), /build[\\/]windows[\\/]stepforge-vault\.exe$/);
});

test('the window context is read from the helper, and any failure gives none', async () => {
  const b64 = (text) => Buffer.from(text).toString('base64');
  const answer = (out, error = null) => createWindowsWindowContextProvider({
    file: 'hook.exe',
    run: (file, args, options, done) => { answer.args = args; done(error, out); },
  });
  const out = `windowTitle ${b64('Отчёт — Notepad')}\r\nappName ${b64('notepad')}\r\nelementIsPassword -\r\nelementLabel ${b64('Save')}\r\nelementRole ${b64('button')}\r\n`;
  assert.deepEqual(await answer(out).collect({ x: -10.4, y: 20 }), {
    windowTitle: 'Отчёт — Notepad', appName: 'notepad', elementIsPassword: false, elementLabel: 'Save', elementRole: 'button',
  });
  assert.deepEqual(answer.args, ['context', '-10', '20']);
  assert.equal((await answer(`elementIsPassword ${b64('true')}\r\n`).collect()).elementIsPassword, true);
  assert.deepEqual(answer.args, ['context']);
  assert.deepEqual(await answer('', new Error('timeout')).collect(), {});
  assert.deepEqual(await createWindowsWindowContextProvider({ file: null }).collect(), {});
});

test('the active window is null when the helper fails, is blocked or finds none', async () => {
  const read = (run) => readActiveWindow({ file: 'hook.exe', run });
  assert.deepEqual(await read((f, a, o, done) => done(null, '1 2 30 40 5\r\n')), { left: 1, top: 2, right: 30, bottom: 40, pid: 5 });
  assert.equal(await read((f, a, o, done) => done(null, '-\r\n')), null);
  assert.equal(await read((f, a, o, done) => done(new Error('exit 1'))), null);
  assert.equal(await read(() => { throw new Error('spawn UNKNOWN'); }), null);
});

test('the helpers carry the app version, and a version Windows cannot hold is refused', () => {
  assert.match(versionSource('1.8.8'), /AssemblyFileVersion\("1\.8\.8\.0"\)/);
  assert.match(versionSource('1.8.8.2'), /AssemblyFileVersion\("1\.8\.8\.2"\)/);
  for (const bad of ['1.8"', '1.2.3.4.5', '1.70000', 'v1']) assert.throws(() => versionSource(bad), /Not a Windows file version/);
});

test('the real helpers', { skip }, async (t) => {
  const dir = makeTmpDir('windows-helpers');
  t.after(() => rmrf(dir));
  buildWindowsHelpers(dir);
  const hook = path.join(dir, 'stepforge-hook.exe');
  const vault = path.join(dir, 'stepforge-vault.exe');
  const run = (file, args) => new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: 30000, windowsHide: true }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout: stdout.trim(), stderr }));
  });

  /** The exit code; a helper that never exits is killed, which fails the test. */
  const exitCode = (child) => new Promise((resolve) => {
    const timer = setTimeout(() => child.kill(), 15000);
    child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
  });

  await t.test('one-off reads answer', async () => {
    assert.match((await run(hook, ['active-window'])).stdout, /^(-|-?\d+ -?\d+ -?\d+ -?\d+ \d+)$/);
    assert.match((await run(hook, ['context', '10', '10'])).stdout, /^windowTitle \S+\r?\nappName \S+/);
    assert.equal((await run(hook, ['capture-excluded', '0'])).stdout, 'unavailable');
    assert.equal((await run(hook, ['responsive', String(process.pid)])).code, 0);
    assert.equal((await run(hook, [])).code, 2);
    assert.equal((await run(vault, ['read', '..\\Other'])).code, 1, 'only StepForge keys');
  });

  await t.test('watch hooks on record, lets go on pause and exits when StepForge does', async () => {
    const child = spawn(hook, ['watch', String(process.pid)], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    t.after(() => child.kill());
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    const ready = async (count) => {
      for (let i = 0; i < 100 && out.split('READY').length - 1 < count; i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.equal(out.split('READY').length - 1, count, out);
    };
    child.stdin.write('record\n');
    await ready(1);
    child.stdin.write('pause\nrecord\n');
    await ready(2);
    child.stdin.end();
    assert.equal(await exitCode(child), 0);
  });

  // CI only: it writes to the real registry key, and security software
  // reports the DPAPI call from PowerShell that earlier versions made.
  await t.test('the vault saves and reads a sign-in, in the format earlier versions used', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'CI only' }, async () => {
    for (const slot of ['google', 'onedrive', 'dropbox', 'webdav', 'wikijs', 'notion', 'sharepoint', 'bookstack', 'gitlab', 'zendesk']) {
      assert.equal((await run(vault, ['read', slot])).code, 0, slot);
    }
    const secret = Buffer.from('{"token":"tëst"}').toString('base64');
    const write = spawn(vault, ['write', 'wikijs', 'a'.repeat(64)], { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
    write.stdin.end(secret);
    assert.equal(await exitCode(write), 0);
    assert.equal((await run(vault, ['read', 'wikijs'])).stdout, secret);
    const old = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -AssemblyName System.Security; $v = (Get-ItemProperty 'HKCU:\\Software\\StepForge\\Cloud-wikijs').SignIn; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v), [Text.Encoding]::UTF8.GetBytes('StepForge Google Drive'), 'CurrentUser'))"],
    { encoding: 'utf8' });
    assert.equal(old.trim(), secret);
  });
});
