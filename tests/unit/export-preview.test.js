'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { previewView, previewFrameAllowed } = require('../../core/export-preview');
const { makeTmpDir, rmrf } = require('./helpers');

test('preview frames load only preview files and the built-in PDF viewer', () => {
  const temp = path.resolve('/tmp/sf-temp');
  const url = (p) => pathToFileURL(path.join(temp, p)).href;
  assert.equal(previewFrameAllowed(`${url('preview-g1-pdf/a.pdf')}?v=1#view=FitH`, temp), true);
  assert.equal(previewFrameAllowed(url('preview-g1-markdown/steps-a/001.png'), temp), true);
  assert.equal(previewFrameAllowed('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/abc', temp), true);
  for (const bad of [url('other/a.pdf'), url('preview-x/../../etc/passwd'), pathToFileURL('/etc/passwd').href,
    'https://example.com/', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/x', 'javascript:alert(1)', 'not a url', url('')]) {
    assert.equal(previewFrameAllowed(bad, temp), false, bad);
  }
});

test('the preview view: PDF in the PDF viewer, HTML as is, Markdown as a page, Word not in the app', (t) => {
  const dir = makeTmpDir('exportpreview');
  t.after(() => rmrf(dir));
  const write = (name, text = 'x') => { const file = path.join(dir, name); fs.writeFileSync(file, text); return file; };
  assert.match(previewView(write('a.pdf')).url, /^file:.*a\.pdf\?v=\d+#toolbar=0&navpanes=0&view=FitH$/);
  assert.equal(previewView(write('a.pdf')).kind, 'pdf');
  assert.equal(previewView(write('a.html')).kind, 'html');
  assert.equal(previewView(write('a.docx')), null);
  assert.equal(previewView(dir), null, 'folder exports');

  const md = write('a.md', '---\ntitle: "A"\n---\n# Title\n\n![Step 1](steps-a/001.png =800x)\n\n<div class="sf-callout">Note</div>\n');
  const view = previewView(md);
  assert.equal(view.kind, 'plain');
  const page = fs.readFileSync(path.join(dir, 'preview.html'), 'utf8');
  assert.match(page, /<h1>Title<\/h1>/);
  assert.match(page, /<img src="steps-a\/001\.png" alt="Step 1" width="800">/, 'the =WIDTHx size Wiki.js reads');
  assert.doesNotMatch(page, /title: "A"/, 'no front matter');
  assert.match(page, /Content-Security-Policy" content="default-src 'none'/);
});
