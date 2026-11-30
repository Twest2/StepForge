'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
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

test('the preview view: PDF in the PDF viewer, HTML as is, Markdown as a page', (t) => {
  const dir = makeTmpDir('exportpreview');
  t.after(() => rmrf(dir));
  const write = (name, text = 'x') => { const file = path.join(dir, name); fs.writeFileSync(file, text); return file; };
  assert.match(previewView(write('a.pdf')).url, /^file:.*a\.pdf\?v=\d+#toolbar=0&navpanes=0&view=FitH$/);
  assert.equal(previewView(write('a.pdf')).kind, 'pdf');
  assert.equal(previewView(write('a.html')).kind, 'html');
  assert.equal(previewView(dir), null, 'folder exports');

  fs.mkdirSync(path.join(dir, 'steps a'));
  fs.writeFileSync(path.join(dir, 'steps a', '002.png'), 'PNG');
  const md = write('a.md', '---\ntitle: "A"\n---\n# Title\n\n![Step 1](steps-a/001.png =800x)\n\n![Step 2](<steps a/002.png>)\n\n![Outside](../x.png)\n\n<div class="sf-callout">Note</div>\n');
  const view = previewView(md);
  assert.equal(view.kind, 'html', 'its contents links run a script');
  const page = fs.readFileSync(path.join(dir, 'preview.html'), 'utf8');
  assert.match(page, /<h1>Title<\/h1>/);
  assert.match(page, /<img src="steps-a\/001\.png" alt="Step 1" width="800">/, 'the =WIDTHx size Wiki.js reads');
  assert.doesNotMatch(page, /title: "A"/, 'no front matter');
  assert.match(page, /<img src="data:image\/png;base64,UE5H" alt="Step 2">/, 'images beside the page are inlined');
  assert.match(page, /<img src="\.\.\/x\.png"/, 'nothing outside the folder is read');
  assert.match(page, /Content-Security-Policy" content="default-src 'none'/);
});

test('an image folder previews as a gallery', (t) => {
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
  assert.equal(view.kind, 'html');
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

test('the Word preview draws the .docx: styles, callouts, contents fields, pictures and page breaks', (t) => {
  const root = makeTmpDir('previewdocx');
  t.after(() => rmrf(root));
  const { buildFixtureGuide } = require('./fixture-guide');
  const { buildRenderAst } = require('../../core/renderast');
  const { exportDocx } = require('../../exporters/docx');
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const { file } = exportDocx(buildRenderAst(store, guide.guideId), path.join(root, 'out'), {});
  assert.equal(previewView(file).kind, 'html', 'its pages are laid out by a script');
  const page = fs.readFileSync(path.join(root, 'out', 'preview-document.html'), 'utf8');
  assert.match(page, /Configure AcmeSync backups/);
  assert.match(page, /data-field="PAGEREF" data-ref="toc_1"/, 'contents page numbers are filled in per page');
  assert.match(page, /data-bookmark="toc_1"/);
  assert.match(page, /data-break-only/, 'the page break after the cover');
  assert.match(page, /data-keep-next/, 'a step title stays with its text');
  assert.match(page, /<img alt="Screenshot for step 1[^"]*" src="data:image\/png;base64,/);
  assert.match(page, /border-left:3\.00pt solid #/, 'the callout bar');
  assert.match(page, /width: 595\.30pt; height: 841\.90pt/, 'an A4 page');
  assert.match(page, /script-src 'unsafe-inline'/);
});

test('the Confluence preview shows what its Word import keeps, in Confluence’s look', (t) => {
  const root = makeTmpDir('previewconfluence');
  t.after(() => rmrf(root));
  const { buildFixtureGuide } = require('./fixture-guide');
  const { buildRenderAst } = require('../../core/renderast');
  const { exportConfluence } = require('../../exporters/confluence');
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const { file } = exportConfluence(buildRenderAst(store, guide.guideId), path.join(root, 'out'), {});
  assert.equal(previewView(file, { format: 'confluence' }).kind, 'html');
  const page = fs.readFileSync(path.join(path.dirname(file), 'preview-document.html'), 'utf8');
  assert.match(page, /<h2>(?:(?!<\/h2>).)*1\. Open AcmeSync settings<\/span><\/h2>/, 'step titles are Confluence headings');
  assert.match(page, /<div class="panel warning">/, 'callouts are Confluence panels');
  assert.match(page, /\.panel\.warning::before \{ background-image: url\("data:image\/svg\+xml,/, 'with their icon');
  assert.match(page, /color: #172b4d/);
  assert.equal((page.match(/<script/g) || []).length, 1, 'only the links script');
  assert.doesNotMatch(page, /unsafe-inline'"|script-src 'unsafe-inline/);
});

test('Markdown after a callout still renders (an image right after a MkDocs admonition)', () => {
  const { calloutsBefore } = require('../../core/export-preview');
  const MarkdownIt = require('markdown-it');
  const html = new MarkdownIt({ html: true }).render(calloutsBefore('!!! tip "Tip"\n    Done.\n\n![Shot](a.png)\n'));
  assert.match(html, /<img src="a\.png" alt="Shot">/);
});

test('the Word preview keeps spaces between runs, and shows list bullets and numbers', (t) => {
  const { parseXml } = require('../../core/pptx-preview');
  const doc = parseXml('<w:p><w:r><w:t>one</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:t>two</w:t></w:r></w:p>');
  assert.equal(doc.children[0].children.map((r) => r.children[0].children.join('')).join(''), 'one two');

  const root = makeTmpDir('previewlists');
  t.after(() => rmrf(root));
  const { GuideStore } = require('../../core/store');
  const { buildRenderAst } = require('../../core/renderast');
  const { exportDocx } = require('../../exporters/docx');
  const { exportConfluence } = require('../../exporters/confluence');
  const store = new GuideStore(path.join(root, 'data'));
  const guide = store.createGuide({ title: 'Lists' });
  store.addStep(guide.guideId, { kind: 'empty', title: 'Steps', descriptionHtml: '<ul><li>Apple</li><li>Pear<ul><li>Nested</li></ul></li></ul><ol><li>First</li><li>Second</li></ol><p><b>bold</b> <i>italic</i></p>' });
  const ast = buildRenderAst(store, guide.guideId);
  const word = (() => { const { file } = exportDocx(ast, path.join(root, 'w'), {}); previewView(file); return fs.readFileSync(path.join(root, 'w', 'preview-document.html'), 'utf8'); })();
  const markers = [...word.matchAll(/class="marker"[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(markers, ['•', '•', '•', '1.', '2.']);
  assert.match(word, /data-keep-lines/);
  assert.match(word, />bold<\/span><span[^>]*> <\/span><span[^>]*>italic</, 'the space between them is kept');
  const { file } = exportConfluence(ast, path.join(root, 'c'), {});
  previewView(file, { format: 'confluence' });
  const page = fs.readFileSync(path.join(path.dirname(file), 'preview-document.html'), 'utf8');
  assert.deepEqual([...page.matchAll(/<p class="li" style="margin-left:(\d+)px"><span class="marker">([^<]*)</g)].map((m) => `${m[1]}${m[2]}`), ['24•', '24•', '48•', '241.', '242.']);
});

test('contents and step links jump within every preview', (t) => {
  const crypto = require('node:crypto');
  const root = makeTmpDir('previewlinks');
  t.after(() => rmrf(root));
  const { GuideStore } = require('../../core/store');
  const { buildRenderAst } = require('../../core/renderast');
  const store = new GuideStore(path.join(root, 'data'));
  const guide = store.createGuide({ title: 'Links' });
  const steps = [1, 2, 3].map((n) => store.addStep(guide.guideId, { kind: 'empty', title: `Step ${n}` }));
  const first = store.getStep(guide.guideId, steps[0].stepId);
  first.descriptionHtml = `<p>See <a href="step:${steps[2].stepId}">step three</a>.</p>`;
  store.saveStep(guide.guideId, first);
  const ast = buildRenderAst(store, guide.guideId);
  const pageOf = (view) => fs.readFileSync(fileURLToPath(view.url.replace(/\?.*$/, '')), 'utf8');
  const targets = (page) => [...page.matchAll(/href=['"]#([^'"]+)['"]/g)].map((m) => [m[1], new RegExp(`id=['"]${m[1]}['"]`).test(page)]);
  const views = {
    word: previewView(require('../../exporters/docx').exportDocx(ast, path.join(root, 'w'), {}).file),
    confluence: previewView(require('../../exporters/confluence').exportConfluence(ast, path.join(root, 'c'), {}).file, { format: 'confluence' }),
    slides: previewView(require('../../exporters/pptx').exportPptx(ast, path.join(root, 'p'), {}).file),
    markdown: previewView(require('../../exporters/markdown').exportMarkdown(ast, path.join(root, 'm'), {}).file),
    html: previewView(require('../../exporters/html').exportHtmlRich(ast, path.join(root, 'h'), {}).file),
  };
  for (const [name, view] of Object.entries(views)) {
    const page = pageOf(view);
    const links = targets(page);
    assert.ok(links.length >= (name === 'confluence' ? 1 : 3), `${name} has its links`);
    assert.ok(links.every(([, found]) => found), `${name}: every link has its target`);
    const script = page.match(/<script>([^<]*)<\/script>\s*<\/body>/)?.[1];
    assert.ok(script && /scrollIntoView/.test(script), `${name} scrolls to link targets`);
    const csp = page.match(/Content-Security-Policy" content="([^"]*)"/)?.[1];
    if (csp && !/script-src 'unsafe-inline'/.test(csp)) {
      assert.ok(csp.includes(`'sha256-${crypto.createHash('sha256').update(script).digest('base64')}'`), `${name}: the CSP allows only that script`);
    }
  }
  assert.match(pageOf(views.slides), /<a href='#slide-\d+'>/, 'contents slide entries jump to their slide');
  assert.match(pageOf(views.html), /<section[^>]*id="step-3"/, 'the exported HTML is shown from a copy');
  assert.equal(views.html.url.includes('preview-page.html'), true);
});

test('callout syntax inside a code block stays as written in the Markdown preview', (t) => {
  const dir = makeTmpDir('previewfence');
  t.after(() => rmrf(dir));
  const file = path.join(dir, 'a.md');
  fs.writeFileSync(file, '!!! tip "Tip"\n    Real one.\n\n```markdown\n!!! warning "Example"\n    Shown as code.\n\n![x](a.png =800x)\n```\n\n~~~\n:::note\nAlso code.\n:::\n~~~\n');
  previewView(file, { site: 'mkdocs' });
  const page = fs.readFileSync(path.join(dir, 'preview.html'), 'utf8');
  assert.equal((page.match(/<div class="callout/g) || []).length, 1, 'only the real callout');
  assert.match(page, /<code class="language-markdown">!!! warning &quot;Example&quot;\n    Shown as code\.\n\n!\[x\]\(a\.png =800x\)\n<\/code>/);
  assert.match(page, /<code>:::note\nAlso code\.\n:::\n<\/code>/);
});

test('the Word and PowerPoint previews keep code indentation and repeated spaces', (t) => {
  const root = makeTmpDir('previewcode');
  t.after(() => rmrf(root));
  const { GuideStore } = require('../../core/store');
  const { buildRenderAst } = require('../../core/renderast');
  const { exportDocx } = require('../../exporters/docx');
  const store = new GuideStore(path.join(root, 'data'));
  const guide = store.createGuide({ title: 'Code' });
  store.addStep(guide.guideId, { kind: 'content', title: 'Run it', codeBlocks: [{ id: 'c1', language: 'python', code: 'if ready:\n    run()   # note' }] });
  previewView(exportDocx(buildRenderAst(store, guide.guideId), path.join(root, 'w'), {}).file);
  const page = fs.readFileSync(path.join(root, 'w', 'preview-document.html'), 'utf8');
  assert.match(page.replace(/<br>/g, '\n').replace(/<[^>]+>/g, ''), /if ready:\n    run\(\)   # note/, 'the runs keep their spaces');
  assert.match(page, /\.p span \{ white-space: pre-wrap; \}/, 'and the page shows them');

  const { file } = require('../../exporters/pptx').exportPptx(buildRenderAst(store, guide.guideId), path.join(root, 'p'), {});
  previewView(file);
  const slides = fs.readFileSync(path.join(root, 'p', 'preview-slides.html'), 'utf8');
  assert.match(slides.replace(/<[^>]+>/g, ''), /    run\(\)   # note/, 'slides keep them too');
  assert.match(slides, /\.shape span \{ white-space: pre-wrap; \}/);
});

test('an Obsidian preview shows the Important callout purple, under its own title', (t) => {
  const dir = makeTmpDir('previewobsidian');
  t.after(() => rmrf(dir));
  const file = path.join(dir, 'guide.md');
  fs.writeFileSync(file, '> [!example] Important\n> **Back up first**\n> It overwrites.\n');
  const html = fs.readFileSync(fileURLToPath(previewView(file, { format: 'markdown', site: 'obsidian' }).url.split('?')[0]), 'utf8');
  assert.match(html, /<blockquote class="callout example"><p class="callout-label">Important<\/p>/);
  assert.match(html, /\.callout\.example \{ background: rgba\(120,82,238,\.1\)/);
});
