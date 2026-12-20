'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const { GuideStore } = require('../../core/store');
const { buildRenderAst } = require('../../core/renderast');
const { exportPdf } = require('../../exporters/pdf');
const { PdfBuilder } = require('../../core/pdf');
const { exportGifGuide } = require('../../exporters/gif');
const { exportImageBundle } = require('../../exporters/image-bundle');
const { exportDocx } = require('../../exporters/docx');
const { exportPptx } = require('../../exporters/pptx');
const { TemplateManager } = require('../../core/templates');
const { runExport, EXPORTERS } = require('../../exporters');
const { unzipSync } = require('../../core/zip');
const { pdfObjects, extractText } = require('./pdf-read');
const { decodePng, encodePng } = require('../../core/png');
const { standardTextWidth } = require('../../core/pdf-metrics');
const raster = require('../../core/raster');
const { decodeGif } = require('./gifdecode');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

function hasTool(cmd) {
  try { execFileSync('which', [cmd], { stdio: 'pipe' }); return true; } catch { return false; }
}

/** Inflate each page's content stream, in page order, for op-level assertions. */
function pageContents(buf) {
  const text = buf.toString('latin1');
  const out = [];
  const re = /\d+ 0 obj\n<< \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const len = Number(m[1]);
    const start = m.index + m[0].length;
    out.push(zlib.inflateSync(buf.subarray(start, start + len)).toString('latin1'));
  }
  return out;
}

/** Map each step bookmark's title to the 0-based page index it lands on. */
function bookmarkPages(buf) {
  const text = buf.toString('latin1');
  const kids = [...text.match(/\/Type \/Pages \/Kids \[([^\]]+)\]/)[1].matchAll(/(\d+) 0 R/g)]
    .map((m) => Number(m[1]));
  const pageIndexOf = new Map(kids.map((id, i) => [id, i]));
  const out = [];
  for (const m of text.matchAll(/\/Title \(([^)]*)\)([^>]*)/g)) {
    const dest = /\/Dest \[(\d+) 0 R/.exec(m[2]);
    if (dest) out.push({ title: m[1], pageIndex: pageIndexOf.get(Number(dest[1])) });
  }
  return out;
}

/** Resolve each Link annotation's `/Dest` on the page at `pageIndex` to a 0-based page index. */
function tocLinkTargets(buf, pageIndex) {
  const text = buf.toString('latin1');
  const kids = [...text.match(/\/Type \/Pages \/Kids \[([^\]]+)\]/)[1].matchAll(/(\d+) 0 R/g)]
    .map((m) => Number(m[1]));
  const pageIndexOf = new Map(kids.map((id, i) => [id, i]));
  const objBody = (id) => new RegExp(`(?:^|\\n)${id} 0 obj\\n([\\s\\S]*?)\\nendobj`).exec(text)[1];

  const annots = /\/Annots \[([^\]]+)\]/.exec(objBody(kids[pageIndex]));
  if (!annots) return [];
  return [...annots[1].matchAll(/(\d+) 0 R/g)].map((m) => {
    const body = objBody(Number(m[1]));
    assert.match(body, /\/Subtype \/Link/);
    const dest = /\/Dest \[(\d+) 0 R/.exec(body);
    return pageIndexOf.get(Number(dest[1]));
  });
}

/** Tiny XML well-formedness check: balanced tags, single root. */
function assertWellFormedXml(xml, label) {
  const body = xml.replace(/<\?xml[^?]*\?>/, '').trim();
  const stack = [];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  let m;
  let roots = 0;
  while ((m = re.exec(body)) !== null) {
    const [, closing, tag, , selfClose] = m;
    if (closing) {
      const open = stack.pop();
      assert.equal(open, tag, `${label}: </${tag}> closes <${open}>`);
      if (!stack.length) roots++;
    } else if (!selfClose) {
      stack.push(tag);
    } else if (!stack.length) roots++;
  }
  assert.equal(stack.length, 0, `${label}: unclosed tags ${stack.join(',')}`);
  assert.ok(roots >= 1, `${label}: no root element`);
}

function fixtureAst(t, label) {
  const root = makeTmpDir(label);
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  return { ast: buildRenderAst(store, guide.guideId), root, store, guide };
}

test('PDF export: valid document, bookmarks per step, images embedded', (t) => {
  const { ast, root } = fixtureAst(t, 'pdfx');
  const out = path.join(root, 'out');
  const { file, pageCount, imageCount } = exportPdf(ast, out);

  assert.equal(imageCount, 2);
  assert.ok(pageCount >= 3, 'cover + toc + content');
  const text = fs.readFileSync(file).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  // One outline item per step.
  const outlineTitles = [...text.matchAll(/\/Title \(([^)]*)\)/g)].map((m) => m[1])
    .filter((title) => title !== 'Configure AcmeSync backups'); // the /Info title, checked below
  assert.deepEqual(outlineTitles, [
    '1. Open AcmeSync settings',
    '1.1. Verify the gear icon is visible',
    '2. Enable nightly backups',
    '3. Legacy path',
  ]);
  // Two image XObjects.
  assert.equal((text.match(/\/Subtype \/Image/g) || []).length, 2);
});

test('PDF export: every page size in the Export dialog sizes every page', (t) => {
  const { ast, root } = fixtureAst(t, 'pdfsize');
  const { PAGE_SIZES, OPTION_INFO } = require('../../exporters/pdf');
  assert.deepEqual(OPTION_INFO.pageSize.choices.map((choice) => choice.value), ['a3', 'a4', 'a5', 'letter', 'legal', 'tabloid']);
  const mm = (value) => Math.round((value / 72) * 25.4);
  const inches = (value) => value / 72;
  assert.deepEqual([mm(PAGE_SIZES.a3.width), mm(PAGE_SIZES.a3.height)], [297, 420]);
  assert.deepEqual([mm(PAGE_SIZES.a5.width), mm(PAGE_SIZES.a5.height)], [148, 210]);
  assert.deepEqual([inches(PAGE_SIZES.legal.width), inches(PAGE_SIZES.legal.height)], [8.5, 14]);
  assert.deepEqual([inches(PAGE_SIZES.tabloid.width), inches(PAGE_SIZES.tabloid.height)], [11, 17]);
  for (const [name, size] of Object.entries(PAGE_SIZES)) {
    const { file, pageCount } = exportPdf(ast, path.join(root, name), { pageSize: name });
    const boxes = fs.readFileSync(file).toString('latin1').match(/\/MediaBox \[[^\]]*\]/g);
    assert.equal(boxes.length, pageCount, name);
    assert.ok(boxes.every((box) => box === `/MediaBox [0 0 ${size.width} ${size.height}]`), name);
  }
});

test('PDF export: landscape turns every page on its side', (t) => {
  const { ast, root } = fixtureAst(t, 'pdflandscape');
  const { OPTION_INFO } = require('../../exporters/pdf');
  assert.deepEqual(OPTION_INFO.orientation.choices.map((choice) => choice.value), ['portrait', 'landscape']);
  const { file, pageCount } = exportPdf(ast, root, { pageSize: 'letter', orientation: 'landscape' });
  const boxes = fs.readFileSync(file).toString('latin1').match(/\/MediaBox \[[^\]]*\]/g);
  assert.equal(boxes.length, pageCount);
  assert.ok(boxes.every((box) => box === '/MediaBox [0 0 792 612]'));
});

test('DOCX export: landscape turns the page and widens the contents tab', (t) => {
  const { ast, root } = fixtureAst(t, 'docxlandscape');
  const read = (options) => {
    const { file } = exportDocx(ast, path.join(root, options.orientation), options);
    const entries = new Map(unzipSync(fs.readFileSync(file)).map((e) => [e.name, e.data.toString('utf8')]));
    return { doc: entries.get('word/document.xml'), styles: entries.get('word/styles.xml') };
  };
  const portrait = read({ orientation: 'portrait' });
  assert.match(portrait.doc, /<w:pgSz w:w="11906" w:h="16838"\/>/);
  assert.match(portrait.styles, /w:pos="9638"/);
  const landscape = read({ orientation: 'landscape' });
  assertWellFormedXml(landscape.doc, 'document.xml');
  assert.match(landscape.doc, /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/);
  // The contents page numbers sit at the right margin of the wider page.
  assert.match(landscape.doc, /w:leader="dot" w:pos="14570"/);
  assert.match(landscape.styles, /w:pos="14570"/);
});

test('DOCX export: a description table gets real column widths', (t) => {
  const { ast, root } = fixtureAst(t, 'docxdesctable');
  ast.steps[0].descriptionHtml = '<table><tr><th>Field</th><th>Value</th></tr><tr><td>Name</td><td>Ada</td></tr></table>';
  for (const orientation of ['portrait', 'landscape']) {
    const { file } = exportDocx(ast, path.join(root, orientation), { orientation });
    const doc = unzipSync(fs.readFileSync(file)).find((e) => e.name === 'word/document.xml').data.toString('utf8');
    const widths = [...doc.matchAll(/<w:gridCol w:w="([^"]*)"\/>/g)].map((m) => m[1]);
    assert.ok(widths.length >= 2, orientation);
    assert.ok(widths.every((w) => /^\d+$/.test(w)), `${orientation}: ${widths}`);
  }
});

test('PDF export: contents entries lead with dots to their page numbers', (t) => {
  const { ast, root } = fixtureAst(t, 'pdftocdots');
  const { file } = exportPdf(ast, root);
  const cover = extractText(fs.readFileSync(file)).split('\n')[0];
  assert.match(cover, /Contents/);
  assert.equal((cover.match(/\.{10,}\d+/g) || []).length, ast.steps.length);
});

test('DOCX export: the table of contents shares the cover page', (t) => {
  const { ast, root } = fixtureAst(t, 'docxtoccover');
  const documentXml = (options) => {
    const { file } = exportDocx(ast, path.join(root, String(options.includeToc)), options);
    return unzipSync(fs.readFileSync(file)).find((e) => e.name === 'word/document.xml').data.toString('utf8');
  };
  const withToc = documentXml({ includeToc: true });
  assert.ok(withToc.indexOf(' TOC \\o') < withToc.indexOf('<w:br w:type="page"/>'), 'contents before the first page break');
  assert.match(withToc, /w:leader="dot"/);
  // Without contents, the steps still start on a fresh page after the cover.
  const withoutToc = documentXml({ includeToc: false });
  assert.ok(withoutToc.indexOf('<w:br w:type="page"/>') < withoutToc.indexOf('<w:bookmarkStart'));
});

/** Parse the trailer's /Info reference and return that object's dictionary text. */
function pdfInfoDict(buf) {
  const text = buf.toString('latin1');
  const trailer = /trailer\n<<([^>]*)>>/.exec(text)[1];
  const ref = /\/Info (\d+) 0 R/.exec(trailer);
  assert.ok(ref, 'trailer references an /Info dictionary');
  const objects = text.slice(0, text.indexOf('xref\n0 '));
  const obj = new RegExp(`(?:^|\\n)${ref[1]} 0 obj\\n(<<[^\\n]*>>)\\nendobj`).exec(objects);
  assert.ok(obj, '/Info object exists');
  return obj[1];
}

test('PDF export: /Info has the guide title and author, referenced from the trailer', (t) => {
  const root = makeTmpDir('pdfinfo');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));

  // No author set: just a title, and the viewer is asked to show it.
  const noAuthor = fs.readFileSync(exportPdf(buildRenderAst(store, guide.guideId), path.join(root, 'o1')).file);
  assert.equal(pdfInfoDict(noAuthor), '<< /Title (Configure AcmeSync backups) >>');
  assert.ok(noAuthor.toString('latin1').includes('/ViewerPreferences << /DisplayDocTitle true >>'));
  // The xref still lists every object, including the new one.
  const size = Number(/\/Size (\d+)/.exec(noAuthor.toString('latin1'))[1]);
  assert.equal((noAuthor.toString('latin1').match(/ 00000 n \n/g) || []).length, size - 1);

  // Author comes from guide metadata; ASCII special characters are escaped.
  const g = store.getGuide(guide.guideId);
  g.metadata = { author: 'Casey (QA) \\ Co' };
  store.saveGuide(g);
  const withAuthor = fs.readFileSync(exportPdf(buildRenderAst(store, guide.guideId), path.join(root, 'o2')).file);
  assert.equal(pdfInfoDict(withAuthor), '<< /Title (Configure AcmeSync backups) /Author (Casey \\(QA\\) \\\\ Co) >>');

  // Non-ASCII text is UTF-16BE hex with a BOM, including characters outside Latin-1 and surrogate pairs.
  g.title = 'Caf\u00e9 \u2713 \u65e5\u672c \ud83d\ude80';
  g.metadata = { author: 'Zo\u00eb' };
  store.saveGuide(g);
  const unicode = fs.readFileSync(exportPdf(buildRenderAst(store, guide.guideId), path.join(root, 'o3')).file);
  const hex = (str) => Buffer.from(str, 'utf16le').swap16().toString('hex').toUpperCase();
  assert.equal(pdfInfoDict(unicode),
    `<< /Title <FEFF${hex('Caf\u00e9 \u2713 \u65e5\u672c \ud83d\ude80')}> /Author <FEFF${hex('Zo\u00eb')}> >>`);
});

test('PDF builder: bookmark titles outside Latin-1 are written as UTF-16BE, not "?"', () => {
  const pdf = new PdfBuilder();
  pdf.addPage();
  pdf.bookmark('1. Click Save');
  pdf.addPage();
  pdf.bookmark('2. \u4fdd\u5b58\u3092\u30af\u30ea\u30c3\u30af \u201cOK\u201d');
  const text = pdf.build().toString('latin1');
  const hex = (str) => Buffer.from(str, 'utf16le').swap16().toString('hex').toUpperCase();
  assert.ok(text.includes('/Title (1. Click Save)'), 'ASCII stays a plain literal');
  assert.ok(text.includes(`/Title <FEFF${hex('2. \u4fdd\u5b58\u3092\u30af\u30ea\u30c3\u30af \u201cOK\u201d')}>`));
  assert.ok(!text.includes('/Title (2. ?'), 'no Latin-1 fallback question marks');
});

test('PDF builder: no title or author means no /Info dictionary', () => {
  const pdf = new PdfBuilder();
  pdf.addPage();
  const text = pdf.build().toString('latin1');
  assert.ok(!text.includes('/Info'));
  assert.ok(!text.includes('DisplayDocTitle'));
});

test('PDF Contents: each entry is a clickable link to its step\'s page', (t) => {
  const { ast, root } = fixtureAst(t, 'pdftoc');
  const buf = fs.readFileSync(exportPdf(ast, path.join(root, 'out')).file);

  const bookmarks = bookmarkPages(buf); // one per step, in document order
  const tocTargets = tocLinkTargets(buf, 0); // a short Contents fits on the cover page
  const tocPage = pageContents(buf)[0];
  const blueTocLines = [...tocPage.matchAll(/BT \/F1 10\.5 Tf 0\.145 0\.388 0\.922 rg 1 0 0 1 [\d.]+ [\d.]+ Tm \(([^)]*)\) Tj ET/g)]
    .map((m) => m[1]);

  assert.deepEqual(tocTargets, bookmarks.map((b) => b.pageIndex));
  assert.deepEqual(blueTocLines, ast.steps.map((step) => `${step.number}. ${step.title || 'Untitled step'}`));
});

test('PDF renders under Ghostscript end-to-end', { skip: !hasTool('gs') }, (t) => {
  const { ast, root } = fixtureAst(t, 'pdfgs');
  const { file, pageCount } = exportPdf(ast, path.join(root, 'out'));
  const out = execFileSync('gs', ['-dBATCH', '-dNOPAUSE', '-sDEVICE=nullpage', file], { stdio: 'pipe' }).toString();
  assert.match(out, new RegExp(`Processing pages 1 through ${pageCount}`));
});

test('PDF cover: title in big text above the accent rule, guide metadata below it', (t) => {
  const root = makeTmpDir('pdfcover');
  t.after(() => rmrf(root));
  const { store, guide: bare } = buildFixtureGuide(path.join(root, 'data'));

  // No metadata set: cover has no Author/Co-authors/Organization lines.
  const astNoMeta = buildRenderAst(store, bare.guideId);
  const { file: fileNoMeta } = exportPdf(astNoMeta, path.join(root, 'out1'));
  const coverNoMeta = pageContents(fs.readFileSync(fileNoMeta))[0];
  assert.ok(!coverNoMeta.includes('Author:'));
  assert.ok(!coverNoMeta.includes('Co-authors:'));
  assert.ok(!coverNoMeta.includes('Organization:'));

  // Set guide metadata, then re-export.
  const guide = store.getGuide(bare.guideId);
  guide.metadata = { author: 'Jane Doe', coAuthors: 'Alex Lee', organization: 'Acme Corp' };
  store.saveGuide(guide);
  const ast = buildRenderAst(store, guide.guideId);
  const { file } = exportPdf(ast, path.join(root, 'out2'));
  const cover = pageContents(fs.readFileSync(file))[0];

  assert.ok(cover.includes('Author: Jane Doe'));
  assert.ok(cover.includes('Co-authors: Alex Lee'));
  assert.ok(cover.includes('Organization: Acme Corp'));

  // Title (28pt, F2) sits above the accent rule (a 3pt-tall filled rect),
  // which sits above the metadata lines (11pt, F1). PDF y increases
  // upward, so items higher on the page have larger y values.
  const titleY = Number(/\/F2 28 Tf [\d.]+ [\d.]+ [\d.]+ rg 1 0 0 1 [\d.]+ ([\d.]+) Tm \(Configure AcmeSync backups\) Tj/.exec(cover)[1]);
  const ruleY = Number(/[\d.]+ [\d.]+ [\d.]+ rg ([\d.]+) ([\d.]+) [\d.]+ 3\.00 re f/.exec(cover)[2]);
  const authorY = Number(/\/F1 11 Tf [\d.]+ [\d.]+ [\d.]+ rg 1 0 0 1 [\d.]+ ([\d.]+) Tm \(Author: Jane Doe\) Tj/.exec(cover)[1]);
  assert.ok(titleY > 740, 'title starts near the top edge');
  assert.ok(titleY > ruleY, 'title sits above the accent rule');
  assert.ok(ruleY > authorY, 'metadata sits below the accent rule');
});

test('PDF pagination: short steps pack onto a page; a step that does not fit moves to a fresh page', (t) => {
  const root = makeTmpDir('pdfpage');
  t.after(() => rmrf(root));
  const store = new GuideStore(path.join(root, 'data'));
  const guide = store.createGuide({ title: 'Pagination test' });
  const filler = (n) => `<p>${'Lorem ipsum dolor sit amet consectetur. '.repeat(n)}</p>`;
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step A', descriptionHtml: '<p>Short content A.</p>' });
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step B', descriptionHtml: '<p>Short content B.</p>' });
  // Doesn't fit in what's left of page 1, but fits comfortably on its own
  // page — with enough room left for step D to pack onto that same page.
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step C', descriptionHtml: filler(100) });
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step D', descriptionHtml: '<p>Short content D.</p>' });
  const ast = buildRenderAst(store, guide.guideId);
  const { file, pageCount } = exportPdf(ast, path.join(root, 'out'), { includeCover: false, includeToc: false });
  const pages = bookmarkPages(fs.readFileSync(file));

  assert.deepEqual(pages.map((p) => p.pageIndex), [0, 0, 1, 1]);
  assert.equal(pageCount, 2);
});

test('PDF pagination: a step longer than one page starts fresh and overflows; the next step starts on a new page', (t) => {
  const root = makeTmpDir('pdfpage2');
  t.after(() => rmrf(root));
  const store = new GuideStore(path.join(root, 'data'));
  const guide = store.createGuide({ title: 'Pagination overflow test' });
  const filler = (n) => `<p>${'Lorem ipsum dolor sit amet consectetur. '.repeat(n)}</p>`;
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step A', descriptionHtml: '<p>Short content A.</p>' });
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step B', descriptionHtml: '<p>Short content B.</p>' });
  // Longer than a full page: starts on its own page and overflows onto the next.
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step C', descriptionHtml: filler(140) });
  store.addStep(guide.guideId, { kind: 'empty', title: 'Step D', descriptionHtml: '<p>Short content D.</p>' });
  const ast = buildRenderAst(store, guide.guideId);
  const { file, pageCount } = exportPdf(ast, path.join(root, 'out'), { includeCover: false, includeToc: false });
  const pages = bookmarkPages(fs.readFileSync(file));

  // A and B pack onto page 0; C starts fresh on page 1 and overflows onto
  // page 2; D is forced onto a fresh page 3 rather than sharing C's spillover.
  assert.deepEqual(pages.map((p) => p.pageIndex), [0, 0, 1, 3]);
  assert.equal(pageCount, 4);
});

test('GIF export: title card + one frame per image step, valid animation', (t) => {
  const { ast, root } = fixtureAst(t, 'gifx');
  const { file, frameCount } = exportGifGuide(ast, path.join(root, 'out'), { width: 320 });

  const gif = decodeGif(fs.readFileSync(file));
  assert.equal(frameCount, 3, 'title card + 2 image steps');
  assert.equal(gif.frames.length, 3);
  assert.equal(gif.width, 320);
  assert.equal(gif.loops, 0);
  for (const frame of gif.frames) {
    assert.equal(frame.indices.length, gif.width * gif.height, 'frame fully decodes');
  }
});

test('GIF export honors template options (no title card/overlay/progress)', (t) => {
  const { ast, root } = fixtureAst(t, 'gifopt');
  const { file, frameCount, height } = exportGifGuide(ast, path.join(root, 'out'), {
    width: 320, titleCard: false, titleOverlay: false, progressBar: false,
  });
  assert.equal(frameCount, 2);
  // Without header/footer the frame height equals the scaled screenshot height.
  assert.equal(height, Math.round(320 * (200 / 320)));
  assert.equal(decodeGif(fs.readFileSync(file)).frames.length, 2);
});

test('image bundle: numbered PNGs in one folder + index.json that references them', (t) => {
  const { ast, root } = fixtureAst(t, 'bundle');
  const out = path.join(root, 'out');
  const { file, folder, imageCount, zipFile } = exportImageBundle(ast, out);

  assert.equal(imageCount, 2);
  assert.equal(zipFile, null, 'no zip unless asked for');
  assert.equal(path.dirname(file), folder);
  assert.equal(path.basename(folder), 'configure-acmesync-backups-images');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(meta.steps.map((s) => s.skipped), [false, false, false, true]);
  assert.deepEqual(meta.steps.map((s) => s.image), [
    'step-01-open-acmesync-settings.png', null, 'step-02-enable-nightly-backups.png', null,
  ]);
  assert.equal(meta.steps[0].description, 'Click the gear icon, then choose Settings.');
  for (const step of meta.steps.filter((s) => s.image)) {
    const img = decodePng(fs.readFileSync(path.join(folder, step.image)));
    assert.equal(img.width, 320);
    assert.equal(img.height, step.height);
  }
});

test('image bundle: nothing under a blur can be recovered from the exported image', (t) => {
  const root = makeTmpDir('blur-export');
  t.after(() => rmrf(root));

  // The same screen showing different card numbers. One blur hides the
  // number; a second overlaps it from below, so its top edge runs through
  // the first blur's area.
  function exportScreen(card, note) {
    const store = new GuideStore(path.join(root, card));
    const guide = store.createGuide({ title: 'Billing' });
    const shot = raster.createImage(320, 120, [245, 246, 248, 255]);
    raster.fillRect(shot, 0, 0, 320, 20, [40, 60, 200, 255]);
    raster.drawText(shot, 20, 30, 'Card', 16, [30, 30, 30, 255]);
    raster.drawText(shot, 80, 30, card, 16, [30, 30, 30, 255]);
    raster.drawText(shot, 80, 70, note, 16, [30, 30, 30, 255]);
    store.addStep(guide.guideId, {
      title: 'Check the card',
      annotations: [
        { type: 'blur', x: 70 / 320, y: 24 / 120, w: 180 / 320, h: 34 / 120, radius: 17 },
        { type: 'blur', x: 70 / 320, y: 50 / 120, w: 180 / 320, h: 40 / 120, radius: 8 },
      ],
    }, encodePng(shot), { width: 320, height: 120 });
    const { folder } = exportImageBundle(buildRenderAst(store, guide.guideId), path.join(root, card, 'out'));
    const [file] = fs.readdirSync(folder).filter((name) => name.endsWith('.png'));
    return { shot, exported: decodePng(fs.readFileSync(path.join(folder, file))) };
  }

  const a = exportScreen('4111 1111 1111 1111', 'Expires 01/29');
  const b = exportScreen('5500 0000 0000 0004', 'Expires 12/31');
  assert.notDeepEqual(a.shot.data, b.shot.data, 'the screenshots differ under the blurs');
  assert.deepEqual(a.exported.data, b.exported.data, 'the exported images are identical');
  // The label beside the blur is still there.
  assert.deepEqual(a.exported.data.subarray(0, 4 * 320 * 20), a.shot.data.subarray(0, 4 * 320 * 20));
});

test('image bundle: captions add a bar under each image; zip packages the folder', (t) => {
  const { ast, root } = fixtureAst(t, 'bundlecap');
  const out = path.join(root, 'out');
  const { folder, zipFile } = exportImageBundle(ast, out, { captions: true, zip: true });
  const img = decodePng(fs.readFileSync(path.join(folder, 'step-01-open-acmesync-settings.png')));
  assert.equal(img.width, 320);
  assert.ok(img.height > 200, 'caption bar extends the image');
  const names = unzipSync(fs.readFileSync(zipFile)).map((e) => e.name).sort();
  assert.deepEqual(names, [
    'configure-acmesync-backups-images/index.json',
    'configure-acmesync-backups-images/step-01-open-acmesync-settings.png',
    'configure-acmesync-backups-images/step-02-enable-nightly-backups.png',
  ]);
});

test('image bundle watermark is composited into the output pixels', (t) => {
  const { ast, root } = fixtureAst(t, 'wm');
  const out = path.join(root, 'out');
  // Solid magenta watermark; bottom-right corner must turn magenta-ish.
  const mark = raster.createImage(24, 24, [255, 0, 255, 255]);
  const markFile = path.join(root, 'mark.png');
  fs.writeFileSync(markFile, encodePng(mark));

  const { file, folder } = exportImageBundle(ast, out, { watermarkPath: markFile, watermarkOpacity: 1 });
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  const imgPath = meta.steps.find((s) => s.image).image;
  const img = decodePng(fs.readFileSync(path.join(folder, imgPath)));
  const p = ((img.height - 18) * img.width + (img.width - 18)) * 4;
  assert.ok(img.data[p] > 200 && img.data[p + 2] > 200 && img.data[p + 1] < 60,
    'watermark pixels present in bottom-right corner');
});

test('DOCX export: valid OPC package, well-formed XML, resolvable image rels', (t) => {
  const { ast, root } = fixtureAst(t, 'docx');
  const { file, imageCount } = exportDocx(ast, path.join(root, 'out'));

  assert.equal(imageCount, 2);
  const entries = new Map(unzipSync(fs.readFileSync(file)).map((e) => [e.name, e.data]));
  for (const required of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/settings.xml', 'word/styles.xml']) {
    assert.ok(entries.has(required), `missing ${required}`);
  }
  assertWellFormedXml(entries.get('word/document.xml').toString('utf8'), 'document.xml');
  assertWellFormedXml(entries.get('[Content_Types].xml').toString('utf8'), 'content types');
  assertWellFormedXml(entries.get('word/settings.xml').toString('utf8'), 'settings.xml');
  assertWellFormedXml(entries.get('word/styles.xml').toString('utf8'), 'styles.xml');

  // Every relationship target exists in the package, every embed has a rel.
  const relsXml = entries.get('word/_rels/document.xml.rels').toString('utf8');
  const relTargets = [...relsXml.matchAll(/Target="([^"]+)"(?! TargetMode="External")/g)].map((m) => m[1]);
  assert.equal(relTargets.length, 4);
  // The description's web link is a hyperlink relationship, outside the package.
  assert.match(relsXml, /Type="[^"]+\/hyperlink" Target="https:\/\/docs\.example\.com" TargetMode="External"/);
  assert.ok(relTargets.includes('settings.xml'));
  assert.ok(relTargets.includes('styles.xml'));

  const mediaTargets = relTargets.filter((target) => target.startsWith('media/'));
  assert.equal(mediaTargets.length, 2);
  const iconTargets = mediaTargets.filter((target) => target.includes('callout-'));
  const imageTargets = mediaTargets.filter((target) => target.includes('image'));
  assert.equal(iconTargets.length, 0);
  assert.equal(imageTargets.length, 2);

  for (const target of iconTargets) {
    assert.ok(entries.has(`word/${target}`), `relationship target ${target} present`);
    const img = decodePng(entries.get(`word/${target}`));
    assert.equal(img.width, 24);
  }
  for (const target of imageTargets) {
    assert.ok(entries.has(`word/${target}`), `relationship target ${target} present`);
    const img = decodePng(entries.get(`word/${target}`));
    assert.equal(img.width, 320);
  }
  const docXml = entries.get('word/document.xml').toString('utf8');
  const embeds = [...docXml.matchAll(/r:embed="(rId\d+)"/g)].map((m) => m[1]);
  const relIds = [...relsXml.matchAll(/Id="(rId\d+)"/g)].map((m) => m[1]).filter((id) => id !== 'rId1');
  for (const id of embeds) {
    assert.ok(relIds.includes(id), `missing relationship for ${id}`);
  }
  // Every screenshot carries real alt text built from its step title.
  const descrs = [...docXml.matchAll(/<wp:docPr [^>]*descr="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(descrs, [
    'Screenshot for step 1: Open AcmeSync settings',
    'Screenshot for step 2: Enable nightly backups',
  ]);
  assert.equal((docXml.match(/<pic:cNvPr [^>]*descr="[^"]+"/g) || []).length, 2);
  assert.ok(docXml.includes('w:fldChar w:fldCharType="begin" w:dirty="true"'));
  assert.ok(docXml.includes('TOC \\o "1-3" \\h \\z \\u'));
  assert.ok(docXml.includes('w:pStyle w:val="Heading1"'));
  assert.ok(docXml.includes('w:pStyle w:val="Heading2"'));
  assert.ok(docXml.includes('w:outlineLvl w:val="0"'));
  assert.ok(docXml.includes('w:outlineLvl w:val="1"'));

  const stylesXml = entries.get('word/styles.xml').toString('utf8');
  assert.ok(stylesXml.includes('w:style w:type="paragraph" w:styleId="Heading1"'));
  assert.ok(stylesXml.includes('w:style w:type="paragraph" w:styleId="Heading2"'));
  assert.ok(stylesXml.includes('w:style w:type="paragraph" w:styleId="Heading3"'));

  // unzip CLI also accepts the package (it is a plain zip).
  assert.ok(entries.size >= 6);
});

test('DOCX export: TOC contains a real, navigable entry per step', (t) => {
  const { ast, root } = fixtureAst(t, 'docxtoc');
  const { file } = exportDocx(ast, path.join(root, 'out'));
  const entries = new Map(unzipSync(fs.readFileSync(file)).map((e) => [e.name, e.data]));
  const docXml = entries.get('word/document.xml').toString('utf8');
  const stylesXml = entries.get('word/styles.xml').toString('utf8');

  // One TOC entry per step, in document order, hyperlinked by step number.
  const tocLinks = [...docXml.matchAll(/<w:hyperlink w:anchor="([^"]+)">(.*?)<\/w:hyperlink>/g)]
    .map((m) => ({ anchor: m[1], text: /<w:t[^>]*>([^<]*)<\/w:t>/.exec(m[2])[1] }));
  assert.deepEqual(tocLinks.map((e) => e.text), ast.steps.map((step) => `${step.number}. ${step.title || 'Untitled step'}`));

  // Each TOC entry's anchor matches a bookmark wrapping that step's heading.
  for (const { anchor } of tocLinks) {
    assert.match(docXml, new RegExp(`<w:bookmarkStart w:id="\\d+" w:name="${anchor}"/>`), `bookmark for ${anchor}`);
  }
  // Bookmark ids are unique.
  const bookmarkIds = [...docXml.matchAll(/<w:bookmarkStart w:id="(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(bookmarkIds).size, bookmarkIds.length);

  // Page numbers are real PAGEREF fields (one per entry), not static text.
  const pageRefs = [...docXml.matchAll(/PAGEREF (\S+) \\h/g)].map((m) => m[1]);
  assert.deepEqual(pageRefs, tocLinks.map((e) => e.anchor));

  // The outer TOC field still wraps the whole table (so Word can refresh it).
  assert.ok(docXml.includes('w:fldChar w:fldCharType="begin" w:dirty="true"'));
  assert.ok(docXml.includes('TOC \\o "1-3" \\h \\z \\u'));
  assert.ok(docXml.includes('w:pStyle w:val="Heading1"'));
  assert.ok(docXml.includes('w:pStyle w:val="Heading2"'));
  assert.ok(docXml.includes('w:outlineLvl w:val="0"'));
  assert.ok(docXml.includes('w:outlineLvl w:val="1"'));

  // TOC entry styles are defined and indent deeper levels further.
  assert.ok(stylesXml.includes('w:style w:type="paragraph" w:styleId="TOC1"'));
  assert.ok(stylesXml.includes('w:style w:type="paragraph" w:styleId="TOC2"'));
  assert.ok(stylesXml.includes('w:style w:type="paragraph" w:styleId="TOC3"'));

  assertWellFormedXml(docXml, 'document.xml');
});

test('PPTX export: slides per step, master/layout/theme present, rels resolve', (t) => {
  const { ast, root } = fixtureAst(t, 'pptx');
  const { file, slideCount, imageCount } = exportPptx(ast, path.join(root, 'out'));

  assert.equal(slideCount, 6, 'title slide + contents slide + 4 steps');
  assert.equal(imageCount, 2);
  const entries = new Map(unzipSync(fs.readFileSync(file)).map((e) => [e.name, e.data]));
  for (const required of [
    '[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml',
    'ppt/_rels/presentation.xml.rels', 'ppt/slideMasters/slideMaster1.xml',
    'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml',
  ]) {
    assert.ok(entries.has(required), `missing ${required}`);
  }
  for (let i = 1; i <= slideCount; i++) {
    const xml = entries.get(`ppt/slides/slide${i}.xml`);
    assert.ok(xml, `slide${i}.xml present`);
    assertWellFormedXml(xml.toString('utf8'), `slide${i}`);
  }
  // presentation.xml references each slide and the count matches.
  const pres = entries.get('ppt/presentation.xml').toString('utf8');
  assert.equal((pres.match(/<p:sldId /g) || []).length, slideCount);
  assert.ok(entries.get('ppt/slides/slide2.xml').toString('utf8').includes('Contents'));
  const slide4 = entries.get('ppt/slides/slide4.xml').toString('utf8');
  assert.ok(slide4.includes('Warning: Access'));
  assert.ok(slide4.includes('Admins only.'));
  // image rels on slides resolve to media files.
  for (let i = 1; i <= slideCount; i++) {
    const rels = entries.get(`ppt/slides/_rels/slide${i}.xml.rels`).toString('utf8');
    for (const m of rels.matchAll(/Target="\.\.\/media\/([^"]+)"/g)) {
      assert.ok(entries.has(`ppt/media/${m[1]}`), `media ${m[1]} present`);
    }
  }
  const mediaTargets = [...entries.keys()].filter((name) => name.startsWith('ppt/media/'));
  assert.equal(mediaTargets.length, 2);
  assert.ok(!mediaTargets.some((name) => name.includes('callout-')));
  // Screenshots carry alt text built from the step title.
  const descrs = [];
  for (let i = 1; i <= slideCount; i++) {
    for (const m of entries.get(`ppt/slides/slide${i}.xml`).toString('utf8').matchAll(/<p:cNvPr [^>]*name="Screenshot" descr="([^"]*)"/g)) descrs.push(m[1]);
  }
  assert.deepEqual(descrs, [
    'Screenshot for step 1: Open AcmeSync settings',
    'Screenshot for step 2: Enable nightly backups',
  ]);
});

test('DOCX and PPTX alt text: escaped for XML attributes, and falls back when a step has no title', (t) => {
  const root = makeTmpDir('altxml');
  t.after(() => rmrf(root));
  const { store, guide, s1, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const nasty = store.getStep(guide.guideId, s1.stepId);
  nasty.title = 'Save & exit <now> "quoted" it\'s\n\tdone\u0001';
  store.saveStep(guide.guideId, nasty);
  const untitled = store.getStep(guide.guideId, s2.stepId);
  untitled.title = '';
  store.saveStep(guide.guideId, untitled);
  const ast = buildRenderAst(store, guide.guideId);
  assert.equal(ast.steps[0].altText, 'Screenshot for step 1: Save & exit <now> "quoted" it\'s done');
  assert.equal(ast.steps[2].altText, 'Screenshot for step 2');

  const escaped = 'Screenshot for step 1: Save &amp; exit &lt;now&gt; &quot;quoted&quot; it&apos;s done';
  const docx = new Map(unzipSync(fs.readFileSync(exportDocx(ast, path.join(root, 'd')).file)).map((e) => [e.name, e.data]));
  const docXml = docx.get('word/document.xml').toString('utf8');
  assertWellFormedXml(docXml, 'document.xml');
  assert.equal((docXml.match(new RegExp(`descr="${escaped}"`, 'g')) || []).length, 2, 'docPr and cNvPr');
  assert.ok(docXml.includes('descr="Screenshot for step 2"'));

  const pptx = new Map(unzipSync(fs.readFileSync(exportPptx(ast, path.join(root, 'p')).file)).map((e) => [e.name, e.data]));
  const slides = [...pptx.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map((n) => pptx.get(n).toString('utf8')).join('\n');
  for (const [name, data] of pptx) if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) assertWellFormedXml(data.toString('utf8'), name);
  assert.ok(slides.includes(`descr="${escaped}"`));
  assert.ok(slides.includes('descr="Screenshot for step 2"'));
});

test('PPTX export: TOC paginates onto additional slides before it would overflow', (t) => {
  const root = makeTmpDir('pptxtoc');
  t.after(() => rmrf(root));
  const store = new GuideStore(path.join(root, 'data'));
  const guide = store.createGuide({ title: 'Large TOC test' });

  for (let i = 1; i <= 40; i++) {
    store.addStep(guide.guideId, { kind: 'empty', title: `Step ${i}` });
  }

  const ast = buildRenderAst(store, guide.guideId);
  const { file, slideCount } = exportPptx(ast, path.join(root, 'out'));
  const entries = new Map(unzipSync(fs.readFileSync(file)).map((e) => [e.name, e.data]));
  const slideXmls = Array.from({ length: slideCount }, (_, i) => entries.get(`ppt/slides/slide${i + 1}.xml`).toString('utf8'));
  const tocSlides = slideXmls.filter((xml) => xml.includes('Contents'));
  // Each entry is the step number, then its title.
  const entriesOn = (xml) => [...xml.matchAll(/<a:t>(\d+)<\/a:t><\/a:r><a:r>.*?<a:t> ([^<]*)<\/a:t>/g)].map((m) => `${m[1]}. ${m[2]}`);

  assert.ok(tocSlides.length >= 2, 'large TOC should span multiple slides');
  assert.ok(entriesOn(tocSlides[0]).includes('1. Step 1'));
  assert.ok(!entriesOn(tocSlides[0]).includes('40. Step 40'));
  assert.ok(entriesOn(tocSlides.at(-1)).includes('40. Step 40'));
  assert.deepEqual(tocSlides.flatMap(entriesOn), Array.from({ length: 40 }, (_, i) => `${i + 1}. Step ${i + 1}`), 'every step once, in order');
});

test('template manager: save/load/rename/duplicate/delete and .sfglt round-trip', (t) => {
  const root = makeTmpDir('tpl');
  t.after(() => rmrf(root));
  const tm = new TemplateManager(path.join(root, 'templates'));

  tm.save('pdf', 'compact', { includeCover: false, margin: 24 });
  assert.deepEqual(tm.list('pdf'), ['compact']);
  assert.deepEqual(tm.load('pdf', 'compact'), { includeCover: false, margin: 24 });

  tm.duplicate('pdf', 'compact');
  tm.rename('pdf', 'compact copy', 'tight');
  assert.deepEqual(tm.list('pdf'), ['compact', 'tight']);

  // Share as .sfglt and import into a fresh manager.
  const shared = path.join(root, 'tight.sfglt');
  tm.exportTemplate('pdf', 'tight', shared);
  const tm2 = new TemplateManager(path.join(root, 'templates2'));
  const imported = tm2.importTemplate(shared);
  assert.equal(imported.format, 'pdf');
  assert.deepEqual(tm2.load('pdf', imported.name), { includeCover: false, margin: 24 });

  tm.remove('pdf', 'compact');
  assert.deepEqual(tm.list('pdf'), ['tight']);
  assert.throws(() => tm.save('pdf', '../evil', {}));
  assert.throws(() => tm.list('exe'));
});

test('template names never collide: rename refuses a taken name, a case change keeps the template, imports get a free name', (t) => {
  const root = makeTmpDir('tplnames');
  t.after(() => rmrf(root));
  const tm = new TemplateManager(path.join(root, 'templates'));
  tm.save('pdf', 'A', { margin: 1 });
  tm.save('pdf', 'B', { margin: 2 });

  assert.throws(() => tm.rename('pdf', 'A', 'b'), /already exists/);
  assert.deepEqual(tm.load('pdf', 'B'), { margin: 2 });
  assert.deepEqual(tm.load('pdf', 'A'), { margin: 1 });

  tm.rename('pdf', 'A', 'a');
  assert.deepEqual(tm.list('pdf'), ['B', 'a']);
  assert.deepEqual(tm.load('pdf', 'a'), { margin: 1 });

  const shared = path.join(root, 'b.sfglt');
  tm.exportTemplate('pdf', 'B', shared);
  assert.equal(tm.importTemplate(shared).name, 'B imported');
  assert.equal(tm.importTemplate(shared).name, 'B imported 2');
  assert.deepEqual(tm.load('pdf', 'B imported 2'), { margin: 2 });
});

test('a saved template changes exporter behavior through runExport', (t) => {
  const { ast, root } = fixtureAst(t, 'tplrun');
  const tm = new TemplateManager(path.join(root, 'templates'));
  tm.save('pdf', 'no-cover', { includeCover: false, includeToc: false });

  const withDefaults = runExport('pdf', ast, path.join(root, 'out1'));
  const withTemplate = runExport('pdf', ast, path.join(root, 'out2'), tm.load('pdf', 'no-cover'));
  assert.ok(withTemplate.pageCount < withDefaults.pageCount, 'dropping cover+toc reduces pages');

  assert.equal(Object.keys(EXPORTERS).length, 13, 'all eleven file formats, the clipboard and Notion wired');
  assert.throws(() => runExport('exe', ast, path.join(root, 'out3')));
});

/** A guide whose first step's description is a table: a header row, then `count` body rows. */
function tableAst(t, label, count) {
  const { ast, root } = fixtureAst(t, label);
  const rows = Array.from({ length: count }, (_, i) => `<tr><td>Row ${i + 1}</td><td>Value ${i + 1}</td></tr>`).join('');
  ast.steps[0].descriptionHtml = `<table><tr><th>Setting</th><th>Value</th></tr>${rows}</table>`;
  return { ast, root };
}

test('PDF export: tables have a gray header row and white and light gray body rows', (t) => {
  const { ast, root } = tableAst(t, 'pdftablebands', 4);
  const { file } = exportPdf(ast, root, { includeCover: false, includeToc: false, includeImages: false });
  const content = [...pdfObjects(fs.readFileSync(file)).values()].map((o) => o.stream?.toString('latin1') || '').join('\n');
  const [head, white, gray] = ['0.647 0.647 0.647', '1.000 1.000 1.000', '0.847 0.847 0.847'];
  const fills = [...content.matchAll(/([\d.]+ [\d.]+ [\d.]+) rg [-\d. ]+ re f/g)].map((m) => m[1])
    .filter((c) => [head, white, gray].includes(c));
  // The description's table, then the fixture's own table block (a header and two rows).
  assert.deepEqual(fills, [head, white, gray, white, gray, head, white, gray]);
});

test('DOCX export: tables have a bold gray header row and white and light gray body rows', (t) => {
  const { ast, root } = tableAst(t, 'docxtablebands', 4);
  const { file } = exportDocx(ast, root);
  const doc = unzipSync(fs.readFileSync(file)).find((e) => e.name === 'word/document.xml').data.toString('utf8');
  const table = doc.slice(doc.indexOf('<w:tbl>'), doc.indexOf('</w:tbl>'));
  const rows = table.split('<w:tr>').slice(1);
  assert.deepEqual(rows.map((row) => /w:fill="(\w+)"/.exec(row)[1]), ['A5A5A5', 'FFFFFF', 'D8D8D8', 'FFFFFF', 'D8D8D8']);
  assert.match(rows[0], /<w:b\/>/);
  assert.doesNotMatch(rows[1], /<w:b\/>/);
});

test('PDF and Word tables fit their text, and a table too wide for the page fits the text width', (t) => {
  const { ast, root } = fixtureAst(t, 'tablefit');
  const long = 'A long cell that keeps going well past the width of one column so it must wrap onto more lines';
  const tableHtml = (cell) => `<table><tr><th>Setting</th><th>Value</th></tr><tr><td>Name</td><td>${cell}</td></tr></table>`;
  const pdfTableWidth = (cell) => {
    ast.steps[0].descriptionHtml = tableHtml(cell);
    const { file } = exportPdf(ast, path.join(root, `pdf-${cell.length}`), { includeCover: false, includeToc: false, includeImages: false });
    const content = [...pdfObjects(fs.readFileSync(file)).values()].map((o) => o.stream?.toString('latin1') || '').join('\n');
    return Number(/0\.647 0\.647 0\.647 rg [-\d.]+ [-\d.]+ ([\d.]+) [\d.]+ re f/.exec(content)[1]);
  };
  const usableW = 595.28 - 2 * 48; // A4 inside the default margins
  assert.ok(pdfTableWidth('Ada') < usableW / 2, 'a short table is narrower than the page');
  assert.ok(Math.abs(pdfTableWidth(`${long} ${long}`) - usableW) < 0.5, 'a long table fills the text width');
  const wordTableWidth = (cell) => {
    ast.steps[0].descriptionHtml = tableHtml(cell);
    const { file } = exportDocx(ast, path.join(root, `docx-${cell.length}`));
    const doc = unzipSync(fs.readFileSync(file)).find((e) => e.name === 'word/document.xml').data.toString('utf8');
    // The table whose header says "Setting": the last table start before it.
    return Number([...doc.slice(0, doc.indexOf('Setting')).matchAll(/<w:tblW w:w="(\d+)" w:type="dxa"\/>/g)].pop()[1]);
  };
  assert.ok(wordTableWidth('Ada') < 9638 / 2, 'a short Word table is narrower than the page');
  assert.ok(wordTableWidth(`${long} ${long}`) <= 9638, 'a long Word table stays inside the text width');
  assert.ok(wordTableWidth(`${long} ${long}`) > 9000);
});

test('PDF export: a long URL wraps inside table cells and text, and table blocks wrap instead of cutting text off', (t) => {
  const { ast: built, root, store, guide } = fixtureAst(t, 'pdflongwords');
  const url = `https://example.com/${'very-long-path-segment-'.repeat(8)}end`;
  const sentence = `${'Normal words in a table block wrap. '.repeat(5)}Last words`;
  const step = store.getStep(guide.guideId, built.steps.find((s) => (s.blocks || []).some((b) => b.kind === 'table')).stepId);
  step.tableBlocks = step.tableBlocks.map((tb) => ({ ...tb, rows: [['Day', 'Notes'], ['Weekdays', sentence], ['Weekends', url]] }));
  store.saveStep(guide.guideId, step);
  const ast = buildRenderAst(store, guide.guideId);
  ast.steps[0].descriptionHtml = `<table><tr><th>Setting</th><th>Value</th></tr><tr><td>Callback</td><td>${url}</td></tr></table><p>Link: ${url}</p>`;
  const { file } = exportPdf(ast, root, { includeCover: false, includeToc: false, includeImages: false });
  const buf = fs.readFileSync(file);
  // Nothing is cut off: the URL (twice in the description, once in the block) and the sentence are all there.
  const text = extractText(buf);
  assert.equal(text.split(url).length - 1, 3);
  assert.ok(text.replace(/\s/g, '').includes(sentence.replace(/\s/g, '')), 'the whole sentence, across its lines');
  // And no line runs past the right margin (A4, 48pt margins).
  const right = 595.28 - 48 + 1;
  const content = [...pdfObjects(buf).values()].map((o) => o.stream?.toString('latin1') || '').join('\n');
  for (const [op] of content.matchAll(/BT [^\n]*?ET/g)) {
    const x = Number(/1 0 0 1 ([\d.]+) [\d.]+ Tm/.exec(op)?.[1]);
    let font = null;
    let size = 0;
    let end = x;
    for (const [, f, s, str] of op.matchAll(/\/(\w+) ([\d.]+) Tf|\(((?:\\.|[^\\)])*)\) Tj/g)) {
      if (f) { font = f; size = Number(s); continue; }
      end += standardTextWidth(str.replace(/\\(.)/g, '$1'), size, font) ?? 0;
    }
    assert.ok(end <= right, `text ends at ${end.toFixed(1)}: ${op.slice(0, 120)}`);
  }
});

test('table block cells are Markdown in every export, like a description table', (t) => {
  const { ast: built, root, store, guide } = fixtureAst(t, 'tablemd');
  const step = store.getStep(guide.guideId, built.steps.find((s) => (s.blocks || []).some((b) => b.kind === 'table')).stepId);
  step.tableBlocks = step.tableBlocks.map((tb) => ({ ...tb, rows: [['Setting', 'Value'], ['Docs', '[Admin guide](https://example.com/admin)'], ['Mode', '**Strict** & `safe`']] }));
  store.saveStep(guide.guideId, step);
  const ast = buildRenderAst(store, guide.guideId);
  const out = (name) => path.join(root, name);

  const pdf = extractText(fs.readFileSync(exportPdf(ast, out('pdf')).file));
  assert.match(pdf, /Admin guide/);
  assert.doesNotMatch(pdf, /\[Admin guide\]|\*\*Strict/, 'PDF shows the formatted text, not the Markdown');

  const docx = unzipSync(fs.readFileSync(exportDocx(ast, out('docx')).file));
  const doc = docx.find((e) => e.name === 'word/document.xml').data.toString();
  const rels = docx.find((e) => e.name === 'word/_rels/document.xml.rels').data.toString();
  const link = doc.match(/<w:hyperlink r:id="([^"]+)">(?:(?!<\/w:hyperlink>).)*Admin guide/);
  assert.ok(link, 'Word table cell has a hyperlink');
  assert.match(rels, new RegExp(`Id="${link[1]}"[^>]*Target="https://example.com/admin"`));
  assert.match(doc, /<w:b\/>(?:(?!<\/w:r>).)*Strict/, 'Strict is bold in Word');
  assert.doesNotMatch(doc, /\*\*Strict/);

  const html = fs.readFileSync(runExport('html-simple', ast, out('html')).file, 'utf8');
  assert.match(html, /<td><a href="https:\/\/example.com\/admin">Admin guide<\/a><\/td>/);
  assert.match(html, /<td><strong>Strict<\/strong> &amp; <code>safe<\/code><\/td>/);

  const md = fs.readFileSync(runExport('markdown', ast, out('md')).file, 'utf8');
  assert.match(md, /\| Docs \| \[Admin guide\]\(https:\/\/example.com\/admin\) \|/, 'Markdown keeps the cell Markdown as is');
});

test('PDF export: a table cell of wide letters stays inside its column', (t) => {
  const { ast, root } = fixtureAst(t, 'pdfwideglyphs');
  const wide = 'W'.repeat(20);
  ast.steps[0].descriptionHtml = `<table><tr><th>${wide}</th><th>Next</th></tr><tr><td>a</td><td>b</td></tr></table>`;
  const { file } = exportPdf(ast, path.join(root, 'out'), { includeCover: false, includeToc: false });
  const page = pageContents(fs.readFileSync(file))[0];
  const shown = [...page.matchAll(/1 0 0 1 ([\d.]+) [\d.]+ Tm \/(F\d) ([\d.]+) Tf [^(]*\(([^)]*)\) Tj/g)]
    .map(([, x, font, size, text]) => ({ font, size: Number(size), x: Number(x), text }));
  const header = shown.filter((s) => /^W+$/.test(s.text));
  const next = shown.find((s) => s.text === 'Next');
  assert.ok(header.length && next, 'both header cells are drawn');
  assert.equal(header.map((s) => s.text).join(''), wide);
  for (const s of header) {
    const end = s.x + standardTextWidth(s.text, s.size, s.font);
    assert.ok(end < next.x, `"${s.text}" ends at ${end.toFixed(1)}, past the next column at ${next.x}`);
  }
});
