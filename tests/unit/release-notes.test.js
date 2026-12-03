'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Runs the workflow's own script with a fake gh: `pr list` returns PR_BODY, `release create` is printed.
function createRelease(PR_BODY) {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/release.yml'), 'utf8');
  const step = workflow.split('      - name: Create or reuse GitHub Release\n')[1].split('        run: |\n')[1].split('\n      # ')[0];
  const script = `gh() {
    case "$1 $2" in
      "release view") return 1 ;;
      "pr list") [[ "$*" == *"--state merged --base main --head release/v9.9 "* ]] && printf '%s' "$PR_BODY" ;;
      *) printf '%s\\0' "$@" ;;
    esac
  }
  ${step.replace('${{ github.sha }}', 'abc123')}`;
  const args = execFileSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, TAG: 'v9.9', PRERELEASE: 'false', PR_BODY } }).split('\0');
  return { args, body: args[args.indexOf('--notes') + 1] };
}

// The release job runs on Linux; Windows has other line endings and macOS an older bash.
const skip = process.platform !== 'linux' && 'the release job runs on Linux';

test('the release pull request\'s What\'s new section replaces the generated notes', { skip }, () => {
  const { args, body } = createRelease('## Summary\r\n\r\nNot this.\r\n\r\n## What’s new\r\n\r\n### Fixes\r\n- It\'s "quoted", $HOME and \\n stay.\r\n\r\n### More\r\n- Done\r\n\r\n## Testing\r\n\r\nNor this.');
  assert.ok(body.startsWith('**On Windows'));
  assert.ok(body.endsWith('`\n\n## What\'s new\n\n### Fixes\n- It\'s "quoted", $HOME and \\n stay.\n\n### More\n- Done'), body);
  assert.ok(!args.includes('--generate-notes'));
});

test('without a release pull request or its What\'s new text, the notes are generated', { skip }, () => {
  for (const prBody of ['', '## Summary\n\nNo release text.', '## What\'s new\n\n## Testing\n\nEmpty section.']) {
    const { args, body } = createRelease(prBody);
    assert.ok(args.includes('--generate-notes'), prBody);
    assert.ok(!body.includes('What\'s new'), prBody);
  }
});
