'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { previewView, previewFrameAllowed, standIn } = require('../../core/export-preview');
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

  fs.mkdirSync(path.join(dir, 'steps a'));
  fs.writeFileSync(path.join(dir, 'steps a', '002.png'), 'PNG');
  const md = write('a.md', '---\ntitle: "A"\n---\n# Title\n\n![Step 1](steps-a/001.png =800x)\n\n![Step 2](<steps a/002.png>)\n\n![Outside](../x.png)\n\n<div class="sf-callout">Note</div>\n');
  const view = previewView(md);
  assert.equal(view.kind, 'plain');
  const page = fs.readFileSync(path.join(dir, 'preview.html'), 'utf8');
  assert.match(page, /<h1>Title<\/h1>/);
  assert.match(page, /<img src="steps-a\/001\.png" alt="Step 1" width="800">/, 'the =WIDTHx size Wiki.js reads');
  assert.doesNotMatch(page, /title: "A"/, 'no front matter');
  assert.match(page, /<img src="data:image\/png;base64,UE5H" alt="Step 2">/, 'images beside the page are inlined');
  assert.match(page, /<img src="\.\.\/x\.png"/, 'nothing outside the folder is read');
  assert.match(page, /Content-Security-Policy" content="default-src 'none'/);
});

test('Word, PowerPoint and Confluence preview as a PDF or web page with their own options; an image folder as a gallery', (t) => {
  assert.deepEqual(standIn('docx', { includeToc: false, imageWidthTwips: 5000 }), { format: 'pdf', options: { includeToc: false }, note: 'Shown as a PDF. Word’s own layout differs a little.' });
  assert.equal(standIn('pptx', {}), null, 'PowerPoint shows its own slides');
  assert.equal(standIn('confluence', {}).format, 'html-simple');
  assert.equal(standIn('pdf', {}), null);

  const dir = makeTmpDir('exportgallery');
  t.after(() => rmrf(dir));
  const folder = path.join(dir, 'guide images');
  fs.mkdirSync(folder);
  for (const name of ['002-b.png', '001-a.png', 'index.json']) fs.writeFileSync(path.join(folder, name), name);
  assert.equal(previewView(folder).kind, 'plain');
  // In order, and inlined: the sandboxed frame can't load files itself.
  const page = fs.readFileSync(path.join(dir, 'preview-gallery.html'), 'utf8');
  assert.deepEqual([...page.matchAll(/<img src="data:image\/png;base64,([^"]+)"/g)].map((m) => Buffer.from(m[1], 'base64').toString()), ['001-a.png', '002-b.png']);
  fs.rmSync(path.join(folder, '001-a.png')); fs.rmSync(path.join(folder, '002-b.png'));
  assert.equal(previewView(folder), null, 'nothing to show');
});

test('the Markdown preview shows callouts the way each site does', (t) => {
  const root = makeTmpDir('previewcallouts');
  t.after(() => rmrf(root));
  const { buildFixtureGuide } = require('./fixture-guide');
  const { buildRenderAst } = require('../../core/renderast');
  const { exportMarkdown } = require('../../exporters/markdown');
  const { exportWikiJs } = require('../../exporters/wikijs');
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const page = (file) => { previewView(file); return fs.readFileSync(path.join(path.dirname(file), 'preview.html'), 'utf8'); };
  const callouts = (html) => [...html.matchAll(/class="callout (\w+)"><p class="callout-label">([^<]*)<\/p>/g)].map((m) => `${m[1]}:${m[2]}`);
  const outputs = {
    github: page(exportMarkdown(ast, path.join(root, 'gh'), { target: 'github' }).file),
    mkdocs: page(exportMarkdown(ast, path.join(root, 'mk'), { target: 'mkdocs' }).file),
    docusaurus: page(exportMarkdown(ast, path.join(root, 'docu'), { target: 'docusaurus' }).file),
  };
  // The fixture has a Warning titled "Access" with the body "Admins only."
  for (const [target, html] of Object.entries(outputs)) {
    assert.ok(callouts(html).some((c) => c.startsWith('warn:')), `${target}: ${callouts(html)}`);
    assert.doesNotMatch(html, /\[!WARNING\]|!!! warning|:::warning/, target);
    assert.match(html, /Admins only\./, target);
  }
  const wiki = page(exportWikiJs(ast, path.join(root, 'wiki'), {}).file);
  assert.match(wiki, /<div class="callout warn">\s*<p><strong>Access<\/strong>\s*Admins only\.<\/p>/);
  assert.doesNotMatch(wiki, /\{\.is-warning\}/);
});

test('the PowerPoint preview draws each slide from the .pptx itself', (t) => {
  const root = makeTmpDir('previewpptx');
  t.after(() => rmrf(root));
  const { buildFixtureGuide } = require('./fixture-guide');
  const { buildRenderAst } = require('../../core/renderast');
  const { exportPptx } = require('../../exporters/pptx');
  const { unzipSync } = require('../../core/zip');
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const { file } = exportPptx(buildRenderAst(store, guide.guideId), path.join(root, 'out'), {});
  const view = previewView(file);
  assert.equal(view.kind, 'plain');
  const page = fs.readFileSync(path.join(root, 'out', 'preview-slides.html'), 'utf8');
  const slideCount = unzipSync(fs.readFileSync(file)).filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).length;
  assert.equal((page.match(/<section class='slide'/g) || []).length, slideCount);
  assert.match(page, /Configure AcmeSync backups/, 'the title slide');
  assert.match(page, /Open AcmeSync settings/, 'a step slide');
  assert.match(page, /<img class='shape' alt='' src='data:image\/png;base64,/, 'screenshots inlined');
  assert.match(page, /container-type: inline-size/);
  assert.doesNotMatch(page, />Title</, 'no placeholder prompt text');
  assert.doesNotMatch(page, /‹#›/);
});

test('the slide reader keeps spaces in text runs and decodes entities', () => {
  const { parseXml } = require('../../core/pptx-preview');
  const doc = parseXml('<?xml version="1.0"?><a:p><a:r><a:t> </a:t></a:r><a:r><a:t>A &amp; B &lt;C&gt; &#169;</a:t></a:r></a:p>');
  const runs = doc.children[0].children.map((r) => r.children[0].children[0]);
  assert.deepEqual(runs, [' ', 'A & B <C> ©']);
});
