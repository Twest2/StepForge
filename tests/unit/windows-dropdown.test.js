'use strict';

// What Window mode shows for a click in an open dropdown list, with real
// Windows controls (tests/fixtures/windows-dropdown.cs) and the real code.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseWindowBounds } = require('../../app/platform/windows/window-bounds');
const { makeTmpDir, rmrf } = require('./helpers');

// It opens a window that takes the focus, so it doesn't run during someone's work.
const run = process.platform === 'win32' && (process.env.GITHUB_ACTIONS === 'true' || process.env.STEPFORGE_DESKTOP_TESTS);

test('a click in a dropdown list shows the window the list belongs to',
  { skip: !run && 'opens a window on Windows: set STEPFORGE_DESKTOP_TESTS=1' }, (t) => {
    const dir = makeTmpDir('windows-dropdown');
    t.after(() => rmrf(dir));
    const root = path.resolve(__dirname, '../..');
    const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
    const exe = path.join(dir, 'dropdown.exe');
    execFileSync(path.join(framework, 'csc.exe'), [
      '/nologo', '/platform:x64', '/main:DropdownFixture', `/out:${exe}`,
      ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map((dll) => `/reference:${path.join(framework, 'WPF', `${dll}.dll`)}`),
      path.join(root, 'tests', 'fixtures', 'windows-dropdown.cs'), path.join(root, 'packaging', 'windows', 'stepforge-hook.cs'),
    ], { stdio: 'inherit' });
    const out = execFileSync(exe, { encoding: 'utf8', timeout: 30000 });
    if (out.includes('lost focus')) return t.skip('another window has the focus');

    const shown = new Map(out.trim().split(/\r?\n/).map((line) => {
      const [name, list, area] = line.split('|');
      return [name, { list: list.split(' ').map(Number), area: parseWindowBounds(area) }];
    }));
    const { area: window } = shown.get('window');
    assert.ok(window, out);
    assert.deepEqual(shown.get('list inside').area, window);
    assert.deepEqual(shown.get('suggestions').area, window);
    // The picture grows to fit a list that sticks out below the window.
    const past = shown.get('list past the edge');
    assert.ok(past.list[3] > window.bottom, out);
    assert.deepEqual(past.area, { ...window, bottom: past.list[3] });
  });
