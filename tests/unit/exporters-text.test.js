'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const MarkdownIt = require('markdown-it');

const { buildRenderAst, renderStepImage } = require('../../core/renderast');
const { exportJson } = require('../../exporters/json');
const { exportMarkdown, TARGETS } = require('../../exporters/markdown');
const { exportWikiJs } = require('../../exporters/wikijs');
const { exportHtmlSimple, exportHtmlRich } = require('../../exporters/html');
const { exportConfluence } = require('../../exporters/confluence');
const { htmlToMarkdown } = require('../../exporters/htmlmd');
const { tableRowsFromText, tableRowsToText } = require('../../core/table-text');
const { stepContentGroups } = require('../../exporters/common');
const { decodePng } = require('../../core/png');
const { unzipSync } = require('../../core/zip');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

test('render AST: numbering, placeholder expansion, hidden steps left out', (t) => {
  const root = makeTmpDir('ast');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));

  const ast = buildRenderAst(store, guide.guideId, { globals: { Author: 'GlobalAuthor' } });

  assert.equal(ast.guide.title, 'Configure AcmeSync backups');
  // Guide-level placeholder wins over global.
  assert.ok(ast.guide.descriptionHtml.includes('Casey'));

  // Hidden steps are left out; skipped ones stay, marked.
  const titles = ast.steps.map((s) => s.title);
  assert.ok(!titles.includes('Internal-only note'));
  assert.deepEqual(ast.steps.filter((s) => s.skipped).map((s) => s.title), ['Legacy path']);

  // Hierarchical numbering: 1, 1.1, 2, 3
  assert.deepEqual(ast.steps.map((s) => s.number), ['1', '1.1', '2', '3']);
  assert.equal(ast.steps[0].title, 'Open AcmeSync settings');
  assert.equal(ast.steps[1].depth, 1);

  // Step images resolve to real decodable files with annotations burned in.
  const img = renderStepImage(ast.steps[0]);
  assert.equal(img.width, 320);
  // Red rect stroke on the left border (x=0.125*320=40), away from the badge.
  const p = (100 * 320 + 40) * 4;
  assert.deepEqual([img.data[p], img.data[p + 1], img.data[p + 2]], [255, 0, 0]);
});

test('render AST: guide metadata defaults to empty strings and expands placeholders', (t) => {
  const root = makeTmpDir('astmeta');
  t.after(() => rmrf(root));
  const { store, guide: bare } = buildFixtureGuide(path.join(root, 'data'));

  // Fixture guide has no metadata set: all fields default to ''.
  const noMeta = buildRenderAst(store, bare.guideId);
  const empty = { author: '', coAuthors: '', organization: '', lastVerified: '', softwareVersion: '', guideVersion: '', estimatedMinutes: 0, reviewAgainOn: '' };
  assert.deepEqual(noMeta.guide.metadata, empty);

  // Set metadata with placeholders and re-check expansion against guide + global scope.
  const guide = store.getGuide(bare.guideId);
  guide.metadata = {
    author: '[[Author]]',
    coAuthors: 'Alex Lee, [[CoAuthor]]',
    organization: '[[Org]]',
  };
  store.saveGuide(guide);

  const ast = buildRenderAst(store, guide.guideId, { globals: { CoAuthor: 'Sam Patel', Org: 'GlobalOrg' } });
  // Guide-level placeholder (Author -> Casey) wins over global; CoAuthor/Org fall back to globals.
  assert.deepEqual(ast.guide.metadata, {
    ...empty,
    author: 'Casey',
    coAuthors: 'Alex Lee, Sam Patel',
    organization: 'GlobalOrg',
  });
});

test('JSON export produces a parseable document with real image files', (t) => {
  const root = makeTmpDir('expjson');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const out = path.join(root, 'out');

  const ast = buildRenderAst(store, guide.guideId);
  const { file, imageCount } = exportJson(ast, out);

  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.guide.title, 'Configure AcmeSync backups');
  assert.deepEqual(doc.steps.map((s) => s.skipped), [false, false, false, true]);
  assert.equal(imageCount, 2);
  assert.deepEqual(doc.steps.map((s) => s.number), ['1', '1.1', '2', '3']);

  // Image paths are relative to the JSON file and decode as PNGs of the
  // declared dimensions.
  for (const step of doc.steps.filter((s) => s.image)) {
    const imgFile = path.join(out, step.image.relPath);
    const img = decodePng(fs.readFileSync(imgFile));
    assert.equal(img.width, step.image.width);
    assert.equal(img.height, step.image.height);
  }

  // Code/table blocks survive structurally.
  const s2 = doc.steps.find((s) => s.number === '2');
  assert.equal(s2.codeBlocks[0].language, 'cron');
  assert.equal(s2.tableBlocks[0].rows[1][0], 'Weekdays');
});

test('Markdown export: TOC anchors resolve, images exist, blocks rendered', (t) => {
  const root = makeTmpDir('expmd');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const out = path.join(root, 'out');

  const ast = buildRenderAst(store, guide.guideId);
  const { file } = exportMarkdown(ast, out);
  const md = fs.readFileSync(file, 'utf8');

  // Every TOC link points at an anchor that exists in the document.
  const tocLinks = [...md.matchAll(/\]\(#([a-z0-9-]+)\)/g)].map((m) => m[1]);
  assert.equal(tocLinks.length, 4);
  for (const anchor of tocLinks) {
    assert.ok(md.includes(`<a id="${anchor}"></a>`), `anchor ${anchor} exists`);
  }

  // Every image reference resolves to a real PNG on disk.
  const imgRefs = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.equal(imgRefs.length, 2);
  for (const rel of imgRefs) {
    const img = decodePng(fs.readFileSync(path.join(out, rel)));
    assert.equal(img.width, 320);
  }

  // Structure: title heading, step headings with numbers, fenced code, table.
  const lines = md.split('\n');
  assert.equal(lines[0], '# Configure AcmeSync backups');
  assert.ok(lines.some((l) => l.startsWith('## 1. Open AcmeSync settings')));
  assert.ok(lines.some((l) => l.startsWith('### 1.1. Verify the gear icon')));
  const fenceStart = lines.indexOf('```cron');
  assert.ok(fenceStart > 0, 'code fence present');
  assert.equal(lines[fenceStart + 1], '0 2 * * * /usr/local/bin/acmesync --backup');
  assert.equal(lines[fenceStart + 2], '```');
  assert.ok(lines.some((l) => /^\| Day \| Window \|$/.test(l)), 'table header row');
  // Warning text block became a styled HTML callout with its content.
  assert.ok(md.includes('<div class="sf-callout sf-callout-warning"'));
  assert.ok(md.includes('border-left: 4px solid #f59e0b'));
  assert.ok(!md.includes('background: #fffbeb'));
  assert.ok(md.includes('color: inherit;'));
  assert.ok(md.includes('Warning: Access'));
  assert.ok(md.includes('<p>Admins only.</p>'));
});

test('Markdown export: GitHub mode writes GitHub alerts instead of styled HTML', (t) => {
  const root = makeTmpDir('expmdgh');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));

  const ast = buildRenderAst(store, guide.guideId);
  const { file } = exportMarkdown(ast, path.join(root, 'out'), { githubAlerts: true });
  const md = fs.readFileSync(file, 'utf8');

  const lines = md.split('\n');
  assert.equal(lines[0], '# Configure AcmeSync backups');
  assert.ok(!md.includes('<div'), 'no styled HTML');
  const alert = lines.indexOf('> [!WARNING]');
  assert.ok(alert > 0, 'warning alert present');
  assert.equal(lines[alert + 1], '> **Access**  ', 'a hard break, or GitHub joins the title and the text');
  assert.equal(lines[alert + 2], '> Admins only.');
});

test('text block positions render around the title, description, and image', (t) => {
  const root = makeTmpDir('exppositions');
  t.after(() => rmrf(root));
  const { store, guide, s1 } = buildFixtureGuide(path.join(root, 'data'));

  const step = store.getStep(guide.guideId, s1.stepId);
  step.textBlocks = [
    { id: 'tb-before-title', order: 1, position: 'before-title', level: 'info', title: 'Before title', descriptionHtml: '<p>Before title.</p>' },
    { id: 'tb-after-title', order: 2, position: 'after-title', level: 'info', title: 'After title', descriptionHtml: '<p>After title.</p>' },
    { id: 'tb-before-description', order: 3, position: 'before-description', level: 'info', title: 'Before description', descriptionHtml: '<p>Before description.</p>' },
    { id: 'tb-after-description', order: 4, position: 'after-description', level: 'info', title: 'After description', descriptionHtml: '<p>After description.</p>' },
    { id: 'tb-before-image', order: 5, position: 'before-image', level: 'info', title: 'Before image', descriptionHtml: '<p>Before image.</p>' },
    { id: 'tb-after-image', order: 6, position: 'after-image', level: 'info', title: 'After image', descriptionHtml: '<p>After image.</p>' },
  ];
  store.saveStep(guide.guideId, step);

  const ast = buildRenderAst(store, guide.guideId);
  const groups = stepContentGroups(ast.steps[0]);
  assert.equal(groups.beforeTitle.length, 1);
  assert.equal(groups.afterTitle.length, 1);
  assert.equal(groups.beforeDescription.length, 1);
  assert.equal(groups.afterDescription.length, 1);
  assert.equal(groups.beforeImage.length, 1);
  assert.equal(groups.afterImage.length, 1);

  const assertIncreasingOrder = (text, markers) => {
    let previous = -1;
    for (const marker of markers) {
      const index = text.indexOf(marker);
      assert.ok(index >= 0, `missing marker: ${marker}`);
      assert.ok(index > previous, `marker out of order: ${marker}`);
      previous = index;
    }
  };

  const mdOut = path.join(root, 'md');
  const md = fs.readFileSync(exportMarkdown(ast, mdOut).file, 'utf8');
  assertIncreasingOrder(md, [
    'Before title',
    '## 1. Open AcmeSync settings',
    'After title',
    'Before description',
    'docs.example.com',
    'After description',
    'Before image',
    '![Screenshot for step 1: Open AcmeSync settings](',
    'After image',
  ]);

  const htmlOut = path.join(root, 'html');
  const html = fs.readFileSync(exportHtmlSimple(ast, htmlOut).file, 'utf8');
  assertIncreasingOrder(html, [
    'Before title',
    '<span class="step-num">1</span>\n    <h2>Open AcmeSync settings</h2>',
    'After title',
    'Before description',
    'docs.example.com',
    'After description',
    'Before image',
    'alt="Screenshot for step 1: Open AcmeSync settings"',
    'After image',
  ]);
});

test('Wiki.js export: wiki callouts, no raw HTML decoration, images exist', (t) => {
  const root = makeTmpDir('expwikijs');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const out = path.join(root, 'out');

  const ast = buildRenderAst(store, guide.guideId);
  const { file } = exportWikiJs(ast, out);
  const md = fs.readFileSync(file, 'utf8');

  const lines = md.split('\n');
  // Wiki.js shows the page title itself, so the body starts with the summary.
  assert.ok(!lines.some((l) => l.startsWith('# ')));
  assert.equal(lines[0], '*4 steps · created on ' + ast.generatedAt.slice(0, 10) + '*');
  // Wiki.js shows its own page TOC; no inline one or HTML anchors by default.
  assert.ok(!lines.includes('## Contents'));
  assert.ok(!md.includes('<div') && !md.includes('<a id='), 'no raw HTML');
  assert.ok(lines.some((l) => l.startsWith('## 1. Open AcmeSync settings')));
  assert.ok(lines.some((l) => l.startsWith('> **Access**')));
  assert.ok(lines.includes('> Admins only.'));
  assert.ok(lines.includes('{.is-warning}'));

  const imgRefs = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.equal(imgRefs.length, 2);
  for (const rel of imgRefs) {
    const img = decodePng(fs.readFileSync(path.join(out, rel)));
    assert.equal(img.width, 320);
  }
});

test('Wiki.js export: contents list, asset folder links and page metadata are opt-in', (t) => {
  const root = makeTmpDir('expwikijsopts');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const { file } = exportWikiJs(ast, path.join(root, 'out'), { toc: true, assetFolder: 'guides/images/', frontMatter: true });
  const md = fs.readFileSync(file, 'utf8');
  const lines = md.split('\n');

  assert.equal(lines[0], '---');
  assert.ok(lines.includes('title: "Configure AcmeSync backups"'));
  assert.ok(lines.includes('editor: markdown'));
  assert.ok(lines.includes('## Contents'));
  const tocAnchors = [...md.matchAll(/\]\(#(step-[^)]+)\)/g)].map((m) => m[1]);
  assert.ok(tocAnchors.length >= 3);
  for (const anchor of tocAnchors) assert.match(md, new RegExp(`^##+ .* \\{#${anchor}\\}$`, 'm'), `heading ID ${anchor} exists`);
  assert.ok(!md.includes('<a id='), 'no raw HTML');
  const imgRefs = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.equal(imgRefs.length, 2);
  for (const ref of imgRefs) assert.match(ref, /^\/guides\/images\/\d{3}-[a-z0-9-]+\.png$/);
});

test('Confluence export: a Word document for the website importer, plus instructions', (t) => {
  const root = makeTmpDir('expconfword');
  t.after(() => rmrf(root));
  const { store, guide, s1, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const step = store.getStep(guide.guideId, s2.stepId);
  step.descriptionHtml = `<p>See <a href="step:${s1.stepId}">step one</a>, caf&eacute;.</p><ol><li>First</li><li>Second</li></ol><ul><li>Dot</li></ul>`;
  store.saveStep(guide.guideId, step);

  const { file, folder, imageCount, apiPage } = exportConfluence(buildRenderAst(store, guide.guideId), path.join(root, 'out'));
  assert.equal(path.basename(folder), 'configure-acmesync-backups-confluence');
  assert.equal(path.basename(file), 'Configure AcmeSync backups.docx');
  assert.equal(imageCount, 2);
  assert.equal(apiPage, null);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['Configure AcmeSync backups.docx', 'HOW-TO-IMPORT.txt']);

  const parts = new Map(unzipSync(fs.readFileSync(file)).map((e) => [e.name, e.data]));
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels']) {
    assert.ok(parts.has(name), `missing ${name}`);
  }
  const doc = parts.get('word/document.xml').toString('utf8');
  const rels = parts.get('word/_rels/document.xml.rels').toString('utf8');
  // What Confluence's Word importer turns into native content: heading styles,
  // real lists, inline images, links, tables. Nothing it drops (TOC fields, page breaks).
  assert.ok(doc.includes('<w:pStyle w:val="Heading2"/>') && doc.includes('<w:pStyle w:val="Heading3"/>'));
  assert.ok(!/instrText|w:type="page"|pageBreakBefore|txbx/.test(doc));
  assert.equal((doc.match(/<w:numId w:val="\d+"\/>/g) || []).length, 3, 'list items use Word numbering');
  assert.ok(doc.includes('<w:hyperlink w:anchor="step_1">'));
  assert.ok(doc.includes('café'));
  for (const id of [...doc.matchAll(/r:(?:embed|id)="([^"]+)"/g)].map((m) => m[1])) {
    const target = new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels);
    assert.ok(target, `relationship ${id} exists`);
    if (!/TargetMode="External"/.test(new RegExp(`<Relationship Id="${id}"[^>]*>`).exec(rels)[0])) {
      assert.ok(parts.has(`word/${target[1]}`), `part for ${id}`);
    }
  }
  assert.deepEqual([...doc.matchAll(/<wp:docPr [^>]*descr="([^"]*)"/g)].map((m) => m[1]), [
    'Screenshot for step 1: Open AcmeSync settings',
    'Screenshot for step 2: Enable nightly backups',
  ]);
  assert.equal((doc.match(/<pic:cNvPr [^>]*descr="Screenshot for step \d/g) || []).length, 2);
  const media = [...parts.keys()].filter((k) => k.startsWith('word/media/'));
  assert.equal(media.length, 2);
  assert.equal(decodePng(parts.get(media[0])).width, 320);
  // Well-formed: tags balance.
  const stack = [];
  for (const m of doc.replace(/<\?xml[^>]*>/, '').matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) assert.equal(stack.pop(), m[2]);
    else stack.push(m[2]);
  }
  assert.deepEqual(stack, []);

  const howTo = fs.readFileSync(path.join(folder, 'HOW-TO-IMPORT.txt'), 'utf8');
  assert.ok(howTo.includes('Templates and import') && howTo.includes('Import Word Document'));
  assert.ok(howTo.includes("Split by heading: Don't split"));
  assert.ok(!howTo.includes('curl'), 'API steps only when asked for');
});

test('Confluence export: optional REST API files (storage-format page, request bodies, attachments)', (t) => {
  const root = makeTmpDir('expconf');
  t.after(() => rmrf(root));
  const { store, guide, s1, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const step = store.getStep(guide.guideId, s2.stepId);
  step.descriptionHtml = `<p>Line one<br>line&nbsp;two, see <a href="step:${s1.stepId}">the first step</a>.</p>`;
  store.saveStep(guide.guideId, step);
  const out = path.join(root, 'out');

  const ast = buildRenderAst(store, guide.guideId);
  const { folder: exportDir, apiPage } = exportConfluence(ast, out, { apiFiles: true });
  const folder = path.join(exportDir, 'rest-api');
  assert.equal(apiPage, path.join(folder, 'page.xhtml'));
  const xml = fs.readFileSync(apiPage, 'utf8');

  // Body only (no <html> wrapper), XML-safe markup.
  assert.ok(!xml.includes('<html') && !xml.includes('<?xml'));
  assert.ok(xml.includes('<br />') && !/<br>/.test(xml));
  assert.ok(xml.includes('&#160;') && !xml.includes('&nbsp;'));
  assert.ok(xml.includes('<ac:link ac:anchor="step-1"><ac:plain-text-link-body><![CDATA[the first step]]>'));
  assert.ok(xml.includes('<ac:parameter ac:name="">step-1</ac:parameter>'), 'anchor macro per step');
  assert.ok(xml.includes('ac:name="toc"'));
  assert.ok(xml.includes('<ac:structured-macro ac:name="note"><ac:parameter ac:name="title">Access</ac:parameter>'));
  // "cron" isn't a Confluence code language, so the block falls back to plain text.
  assert.ok(xml.includes('<ac:structured-macro ac:name="code"><ac:plain-text-body>'));
  assert.ok(!xml.includes('ac:name="language">cron'));

  // Tags balance, so the fragment is well-formed once wrapped in a root.
  const stack = [];
  for (const m of xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) assert.equal(stack.pop(), m[2]);
    else stack.push(m[2]);
  }
  assert.deepEqual(stack, []);

  const refs = [...xml.matchAll(/ri:filename="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(refs.length, 2);
  for (const name of refs) {
    const img = decodePng(fs.readFileSync(path.join(folder, 'attachments', name)));
    assert.equal(img.width, 320);
  }

  // Cloud: REST API v2 (POST /wiki/api/v2/pages).
  const cloud = JSON.parse(fs.readFileSync(path.join(folder, 'page-cloud.json'), 'utf8'));
  assert.deepEqual(Object.keys(cloud).sort(), ['body', 'spaceId', 'status', 'title']);
  assert.equal(cloud.spaceId, 'SPACE_ID');
  assert.equal(cloud.status, 'current');
  assert.equal(cloud.title, 'Configure AcmeSync backups');
  assert.deepEqual(cloud.body, { representation: 'storage', value: xml.trim() });
  // Data Center: POST /rest/api/content.
  const dc = JSON.parse(fs.readFileSync(path.join(folder, 'page-datacenter.json'), 'utf8'));
  assert.equal(dc.type, 'page');
  assert.equal(dc.space.key, 'SPACEKEY');
  assert.deepEqual(dc.body.storage, { value: xml.trim(), representation: 'storage' });
  const howTo = fs.readFileSync(path.join(exportDir, 'HOW-TO-IMPORT.txt'), 'utf8');
  assert.ok(howTo.includes('/wiki/api/v2/pages') && howTo.includes('X-Atlassian-Token: nocheck'));
  // Multi-line commands keep their shell line continuations.
  assert.ok(howTo.includes('-X POST -d @page-cloud.json \\\n'));
});

test('Confluence export stays well-formed with messy descriptions', (t) => {
  const root = makeTmpDir('expconfmessy');
  t.after(() => rmrf(root));
  const { store, guide, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const step = store.getStep(guide.guideId, s2.stepId);
  step.title = 'Save & exit <now> ]]> done';
  // Unclosed and stray tags, HTML-only entities and a bare ampersand.
  step.descriptionHtml = '<p>caf&eacute; &hellip; A & B <b>bold <i>both</p></b></i><ul><li>one</ul><p>&bogus;</p>';
  step.codeBlocks = [{ id: 'c', language: 'Python', code: 'print("]]>")' }];
  store.saveStep(guide.guideId, step);

  const { apiPage } = exportConfluence(buildRenderAst(store, guide.guideId), path.join(root, 'out'), { apiFiles: true });
  const xml = fs.readFileSync(apiPage, 'utf8');
  assert.ok(xml.includes('caf&#233; &#8230; A &amp; B'));
  assert.ok(xml.includes('&amp;bogus;'));
  assert.ok(xml.includes('<ac:parameter ac:name="language">py</ac:parameter>'));

  const bare = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/.test(bare), 'every & starts an XML entity');
  const stack = [];
  for (const m of bare.matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) assert.equal(stack.pop(), m[2]);
    else stack.push(m[2]);
  }
  assert.deepEqual(stack, []);
});

test('Simple HTML export is self-contained with valid embedded images', (t) => {
  const root = makeTmpDir('exphtml');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const out = path.join(root, 'out');

  const ast = buildRenderAst(store, guide.guideId);
  const { file } = exportHtmlSimple(ast, out);
  const html = fs.readFileSync(file, 'utf8');

  // No external references: every src/href is data:, #anchor, or https user link.
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    assert.ok(
      ref.startsWith('data:') || ref.startsWith('#') || ref.startsWith('https://docs.example.com'),
      `unexpected external ref: ${ref.slice(0, 60)}`
    );
  }

  // Embedded images decode back to the original dimensions.
  const uris = [...html.matchAll(/src="data:image\/png;base64,([^"]+)"/g)].map((m) => m[1]);
  assert.equal(uris.length, 2);
  for (const b64 of uris) {
    const img = decodePng(Buffer.from(b64, 'base64'));
    assert.equal(img.width, 320);
    assert.equal(img.height, 200);
  }

  // One section per exported step, with the right ids.
  const ids = [...html.matchAll(/<section class="step[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['step-1', 'step-1-1', 'step-2', 'step-3']);
});

test('Rich HTML export: TOC matches sections, checkboxes per step, local-only persistence', (t) => {
  const root = makeTmpDir('exprich');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const out = path.join(root, 'out');

  const ast = buildRenderAst(store, guide.guideId);
  const { file } = exportHtmlRich(ast, out);
  const html = fs.readFileSync(file, 'utf8');

  const tocAnchors = [...html.matchAll(/<li class="d\d">\s*<a href="#([^"]+)"/g)].map((m) => m[1]);
  const sectionIds = [...html.matchAll(/<section class="step[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tocAnchors, sectionIds);
  assert.equal(sectionIds.length, 4);

  const checkboxes = [...html.matchAll(/<input type="checkbox" class="step-done" data-step="([^"]+)"/g)];
  assert.equal(checkboxes.length, 4);

  // Progress persists via localStorage only — no network APIs in the script.
  assert.ok(html.includes('localStorage'));
  for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'navigator.sendBeacon', 'http://']) {
    assert.ok(!html.includes(banned), `must not contain ${banned}`);
  }
});

test('Markdown export: links to other steps point at their heading anchors', (t) => {
  const root = makeTmpDir('expmdlinks');
  t.after(() => rmrf(root));
  const { store, guide, s1, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const step = store.getStep(guide.guideId, s2.stepId);
  step.descriptionHtml = `<p>Go back to <a href="step:${s1.stepId}">step one</a>.</p>`;
  store.saveStep(guide.guideId, step);
  const ast = buildRenderAst(store, guide.guideId);
  const md = fs.readFileSync(exportMarkdown(ast, path.join(root, 'out')).file, 'utf8');
  assert.ok(md.includes('[step one](#step-1)'));
  assert.ok(md.includes('<a id="step-1"></a>'));
});

test('Rich HTML export: no authoring status chips; screenshots open in a lightbox', (t) => {
  const root = makeTmpDir('exprichui');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const html = fs.readFileSync(exportHtmlRich(buildRenderAst(store, guide.guideId), path.join(root, 'out')).file, 'utf8');
  assert.ok(!/status-chip|>Todo<|>In progress</.test(html));
  assert.ok(html.includes('class="lightbox"'));
  assert.ok(html.includes('@media print'));
});

test('htmlToMarkdown converts the sanitizer-allowed tag set', () => {
  const md = htmlToMarkdown(
    '<p>Use <b>bold</b>, <em>italic</em> and <code>cmd --flag</code>.</p>' +
    '<ul><li>one</li><li>two</li></ul>' +
    '<ol><li>first</li><li>second</li></ol>' +
    '<table><tr><th>K</th><th>V</th></tr><tr><td>a</td><td>1</td></tr></table>' +
    '<pre><code>line1\nline2</code></pre>' +
    '<p><a href="https://x.example">link</a> &amp; entity</p>'
  );
  const lines = md.split('\n');
  assert.ok(lines.includes('Use **bold**, *italic* and `cmd --flag`.'));
  assert.ok(lines.includes('- one') && lines.includes('- two'));
  assert.ok(lines.includes('1. first') && lines.includes('2. second'));
  assert.ok(lines.includes('| K | V |') && lines.includes('| a | 1 |'));
  const fence = lines.indexOf('```');
  assert.deepEqual(lines.slice(fence, fence + 4), ['```', 'line1', 'line2', '```']);
  assert.ok(lines.includes('[link](https://x.example) & entity'));
});

test('Markdown keeps code exactly: backtick fences and blank lines inside code survive', (t) => {
  const root = makeTmpDir('expmdcode');
  t.after(() => rmrf(root));
  const { store, guide, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const code = 'Write:\n```\nnpm ci\n```\n\n\ndef b():\n    pass';
  const step = store.getStep(guide.guideId, s2.stepId);
  step.codeBlocks = [{ id: 'c', language: 'text', code }];
  step.descriptionHtml = `<pre><code>${code}</code></pre>`;
  store.saveStep(guide.guideId, step);
  const md = fs.readFileSync(exportMarkdown(buildRenderAst(store, guide.guideId), path.join(root, 'out')).file, 'utf8');
  // Both the code block and the description's code are fenced with four backticks, the inside unchanged.
  const fenced = [...md.matchAll(/^````[a-z]*\n([\s\S]*?)\n````$/gm)].map((m) => m[1]);
  assert.deepEqual(fenced, [code, code]);
});

test('Markdown keeps pipes inside table cells across export targets, rendering cells as the PDF does', (t) => {
  const root = makeTmpDir('expmdtable');
  t.after(() => rmrf(root));
  const { store, guide, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const step = store.getStep(guide.guideId, s2.stepId);
  step.tableBlocks[0].rows = [
    ['Command | filter', 'Purpose'],
    ['cat app.log | grep ERROR', 'Show errors'],
    ['A \\| B', 'C:\\Temp\\|x'],
  ];
  store.saveStep(guide.guideId, step);
  const ast = buildRenderAst(store, guide.guideId);
  const parser = new MarkdownIt().enable('table');

  for (const target of [...TARGETS, 'wikijs']) {
    const exporter = target === 'wikijs' ? exportWikiJs : exportMarkdown;
    const { file } = exporter(ast, path.join(root, target), { target, includeImages: false });
    const html = parser.render(fs.readFileSync(file, 'utf8'));
    const cells = [...html.matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map((match) => match[1]);
    assert.deepEqual(cells, [
      'Command | filter', 'Purpose',
      'cat app.log | grep ERROR', 'Show errors',
      // A cell is Markdown: `\|` there is an escaped pipe, as in the PDF.
      'A | B', 'C:\\Temp|x',
    ], target);
  }
});

test('table text: `|` separates cells, `\\|` is a pipe inside a cell, and rows round-trip', () => {
  const rows = [['Command | filter', 'Purpose'], ['cat app.log | grep ERROR', 'C:\\Temp\\'], ['', 'x']];
  assert.deepEqual(tableRowsFromText(tableRowsToText(rows)), rows);
  assert.deepEqual(tableRowsFromText('a | b\n\n c\\|d | e '), [['a', 'b'], ['c|d', 'e']]);
});

test('preview mode limits the AST to the first N steps', (t) => {
  const root = makeTmpDir('preview');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId, { maxSteps: 2 });
  assert.equal(ast.steps.length, 2);
  assert.deepEqual(ast.steps.map((s) => s.number), ['1', '1.1']);
});

test('screenshot alt text: one string in the render AST, escaped by the Markdown, HTML, Confluence and Confluence Word exporters', (t) => {
  const root = makeTmpDir('expalt');
  t.after(() => rmrf(root));
  const { store, guide, s1, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const first = store.getStep(guide.guideId, s1.stepId);
  first.title = 'Save & exit <now> "quoted" it\'s\n\tdone\u0001';
  store.saveStep(guide.guideId, first);
  const second = store.getStep(guide.guideId, s2.stepId);
  second.title = '';
  store.saveStep(guide.guideId, second);

  const ast = buildRenderAst(store, guide.guideId);
  assert.deepEqual(ast.steps.map((s) => s.altText), [
    'Screenshot for step 1: Save & exit <now> "quoted" it\'s done',
    'Screenshot for step 1.1: Verify the gear icon is visible',
    'Screenshot for step 2',
    'Screenshot for step 3: Legacy path',
  ]);
  // Placeholders are expanded before the alt text is built.
  const placeholder = store.getStep(guide.guideId, s1.stepId);
  placeholder.title = 'Open [[Product]] settings';
  store.saveStep(guide.guideId, placeholder);
  assert.equal(buildRenderAst(store, guide.guideId).steps[0].altText, 'Screenshot for step 1: Open AcmeSync settings');

  const md = fs.readFileSync(exportMarkdown(ast, path.join(root, 'md')).file, 'utf8');
  assert.ok(md.includes('![Screenshot for step 1: Save & exit &lt;now> "quoted" it\'s done]('));
  assert.ok(md.includes('![Screenshot for step 2]('));
  const html = fs.readFileSync(exportHtmlSimple(ast, path.join(root, 'html')).file, 'utf8');
  assert.ok(html.includes('alt="Screenshot for step 1: Save &amp; exit &lt;now&gt; &quot;quoted&quot; it\'s done"'));
  assert.ok(html.includes('alt="Screenshot for step 2"'));
  const rich = fs.readFileSync(exportHtmlRich(ast, path.join(root, 'rich')).file, 'utf8');
  assert.ok(rich.includes('alt="Screenshot for step 2"'));

  const { apiPage, file } = exportConfluence(ast, path.join(root, 'conf'), { apiFiles: true });
  const storage = fs.readFileSync(apiPage, 'utf8');
  assert.ok(storage.includes('ac:alt="Screenshot for step 1: Save &amp; exit &lt;now&gt; &quot;quoted&quot; it&apos;s done"'));
  assert.ok(storage.includes('ac:alt="Screenshot for step 2"'));

  const doc = unzipSync(fs.readFileSync(file)).find((e) => e.name === 'word/document.xml').data.toString('utf8');
  assert.ok(doc.includes('descr="Screenshot for step 1: Save &amp; exit &lt;now&gt; &quot;quoted&quot; it&apos;s done"'));
  assert.ok(doc.includes('descr="Screenshot for step 2"'));
});

test('placeholders are filled in every text export, table cells included, and code is left as written', (t) => {
  const root = makeTmpDir('expplaceholders');
  t.after(() => rmrf(root));
  const { store, guide, s2 } = buildFixtureGuide(path.join(root, 'data'));
  store.saveGuide({ ...store.getGuide(guide.guideId), descriptionHtml: '<p>Check the integration. [[Site]]</p>' });
  const step = store.getStep(guide.guideId, s2.stepId);
  store.saveStep(guide.guideId, { ...step,
    codeBlocks: [{ id: 'cb1', language: 'text', code: 'wiki-sync --page "[[Page]]"' }],
    tableBlocks: [{ id: 'tb1', rows: [['Server', 'App'], ['[[Site]]', '[[Product]]']] }] });

  const ast = buildRenderAst(store, guide.guideId, { globals: { Site: 'wiki.example.com', Page: 'Home' } });
  assert.deepEqual(ast.steps[2].tableBlocks[0].rows[1], ['wiki.example.com', 'AcmeSync']);
  assert.deepEqual(ast.steps[2].blocks.find((b) => b.kind === 'table').rows[1], ['wiki.example.com', 'AcmeSync']);

  const { runExport } = require('../../exporters');
  const walk = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((n) => walk(path.join(p, n))) : [p]);
  const read = (file) => (/\.docx$/.test(file)
    ? unzipSync(fs.readFileSync(file)).map((e) => e.data.toString('utf8')).join('\n')
    : fs.readFileSync(file, 'utf8'));
  for (const format of ['json', 'markdown', 'wikijs', 'html-simple', 'html-rich', 'confluence', 'docx']) {
    const out = path.join(root, format);
    runExport(format, ast, out, format === 'confluence' ? { apiFiles: true } : {});
    const text = walk(out).filter((f) => !/\.png$/.test(f)).map(read).join('\n');
    assert.ok(!/\[\[(Site|Product)\]\]/.test(text), `${format} has no unfilled placeholders`);
    assert.ok(text.includes('wiki.example.com'), `${format} has the global value`);
    // HTML colors each bracket of a pair, so compare the text without tags.
    assert.ok(text.replace(/<[^>]+>/g, '').includes('[[Page]]'), `${format} keeps the code block as written`);
  }
});

test('Wiki.js export: the page description has its placeholders filled in, for publishing', (t) => {
  const root = makeTmpDir('expwikijsdesc');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  store.saveGuide({ ...store.getGuide(guide.guideId), descriptionHtml: '<p>Open a document to check\nthe integration. [[stepforge]]</p>' });
  const ast = buildRenderAst(store, guide.guideId, { globals: { stepforge: 'StepForge Cloud' } });
  const { description } = exportWikiJs(ast, path.join(root, 'out'));
  assert.equal(description, 'Open a document to check the integration. StepForge Cloud');
});
