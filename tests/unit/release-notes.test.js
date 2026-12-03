'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Runs the workflow's own script with a fake gh that prints what it was asked to create.
function createRelease(NOTES) {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');
  const step = workflow.split('      - name: Create or reuse GitHub Release\n')[1].split('        run: |\n')[1].split('\n      # ')[0];
  const script = 'gh() { [ "$2" = view ] && return 1; printf "%s\\0" "$@"; }\n'
    + step.replace('${{ github.sha }}', 'abc123');
  return execFileSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, TAG: 'v9.9', PRERELEASE: 'false', NOTES } }).split('\0');
}

const skip = process.platform === 'win32' && 'the release job runs on Linux';

test('typed release text replaces the generated notes, with \\n as a line break', { skip }, () => {
  const args = createRelease('### Fixes\\n- It\'s "quoted", $HOME stays.\\n\\nDone');
  const body = args[args.indexOf('--notes') + 1];
  assert.ok(body.startsWith('**On Windows'));
  assert.ok(body.endsWith('\n\n## What\'s new\n\n### Fixes\n- It\'s "quoted", $HOME stays.\n\nDone'));
  assert.ok(!args.includes('--generate-notes'));
});

test('blank release text keeps the generated notes', { skip }, () => {
  const args = createRelease('');
  assert.ok(args.includes('--generate-notes'));
  assert.ok(!args[args.indexOf('--notes') + 1].includes("What's new"));
});
