'use strict';

// What a click is named after on Windows, with real controls
// (tests/fixtures/windows-click-target.cs) and the real hook code.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeTmpDir, rmrf } = require('./helpers');

// It opens a window on top of the others, so it doesn't run during someone's work.
const run = process.platform === 'win32' && (process.env.GITHUB_ACTIONS === 'true' || process.env.STEPFORGE_DESKTOP_TESTS);

test('a click on part of a control is named after the control, never after typed text',
  { skip: !run && 'opens a window on Windows: set STEPFORGE_DESKTOP_TESTS=1' }, (t) => {
    const dir = makeTmpDir('windows-click-target');
    t.after(() => rmrf(dir));
    const root = path.resolve(__dirname, '../..');
    const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
    const exe = path.join(dir, 'target.exe');
    execFileSync(path.join(framework, 'csc.exe'), [
      '/nologo', '/platform:x64', '/main:ClickTargetFixture', `/out:${exe}`, `/reference:${path.join(framework, 'System.Xaml.dll')}`,
      ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'PresentationCore', 'PresentationFramework']
        .map((dll) => `/reference:${path.join(framework, 'WPF', `${dll}.dll`)}`),
      path.join(root, 'tests', 'fixtures', 'windows-click-target.cs'), path.join(root, 'packaging', 'windows', 'stepforge-hook.cs'),
    ], { stdio: 'inherit' });
    const out = execFileSync(exe, { encoding: 'utf8', timeout: 30000 });
    assert.deepEqual(out.trim().split(/\r?\n/), [
      'button text|button|Save changes|False',
      'icon|button|Delete file|False',
      'field|edit|Comment|False',
      'password|edit|Password|True',
      'list item|list item|Report.xlsx|False',
      'plain text|text|Plain words|False',
    ]);
  });
