'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { GuideStore } = require('../../core/store');
const { buildRenderAst } = require('../../core/renderast');
const { prepareExportImages } = require('../../core/image-format');
const { encodePng, decodePng } = require('../../core/png');
const { createImage } = require('../../core/raster');
const { decodeGif } = require('./gifdecode');
const { unzipSync } = require('../../core/zip');
const { runExport } = require('../../exporters');
const { makeTmpDir, rmrf } = require('./helpers');

/** A skipped step is exported and labeled; only a hidden one is left out. */

/** A guide with one screenshot step, saved with the flag every guide used to get. */
function makeGuide(t, title, skipped = true) {
  const dir = makeTmpDir('skipped');
  t.after(() => rmrf(dir));
  const store = new GuideStore(path.join(dir, 'data'));
  const { guideId } = store.createGuide({ title: 'G', flags: { hideSkippedStepsInExports: true } });
  store.addStep(guideId, { title, skipped }, encodePng(createImage(640, 400, [40, 60, 200, 255])), { width: 640, height: 400 });
  return { store, guideId, out: path.join(dir, 'out'), ast: buildRenderAst(store, guideId) };
}

const zipText = (file, match) => unzipSync(fs.readFileSync(file)).filter((e) => match.test(e.name)).map((e) => e.data.toString('utf8')).join('\n');

test('guides saved before this fix export their skipped steps, with the screenshot prepared', async (t) => {
  const { store, guideId, ast } = makeGuide(t, 'Old way');
  assert.deepEqual(ast.steps.map((s) => [s.title, s.skipped]), [['Old way', true]]);
  store.addStep(guideId, { title: 'Branch', skipped: true, flowchart: { nodes: [{ id: 'a', label: 'Start' }], edges: [] } });
  assert.equal((await prepareExportImages(store, guideId)).size, 1, 'a skipped step\'s flowchart is drawn too');
});

test('every document format labels a skipped step', (t) => {
  const { ast, out } = makeGuide(t, 'Old way');
  const read = {
    'html-simple': (r) => fs.readFileSync(r.file, 'utf8'),
    'html-rich': (r) => fs.readFileSync(r.file, 'utf8'),
    markdown: (r) => fs.readFileSync(r.file, 'utf8'),
    wikijs: (r) => fs.readFileSync(r.file, 'utf8'),
    docx: (r) => zipText(r.file, /^word\/document\.xml$/),
    confluence: (r) => zipText(r.file, /^word\/document\.xml$/),
    pptx: (r) => zipText(r.file, /^ppt\/slides\/slide\d+\.xml$/),
  };
  for (const [format, text] of Object.entries(read)) {
    const body = text(runExport(format, ast, path.join(out, format), {})).replace(/<style[^]*?<\/style>/g, '');
    assert.match(body, /Old way/, format);
    assert.match(body, /\(skipped\)|>Skipped</, format);
  }
  const notes = runExport('pptx', ast, path.join(out, 'notes'), { speakerNotes: true });
  assert.match(zipText(notes.file, /notesSlide\d+\.xml$/), /1\. Old way \(skipped\)/);
});

test('the label is part of the step heading, as in PDF and Word, not a line under it', (t) => {
  const { store, guideId, out } = makeGuide(t, 'Old way');
  const second = store.addStep(guideId, { title: 'New way' });
  const [first] = store.getGuide(guideId).stepsOrder;
  store.saveStep(guideId, { ...store.getStep(guideId, second.stepId), descriptionHtml: `<p>Not <a href="step:${first}">this</a>.</p>` });
  const ast = buildRenderAst(store, guideId);
  const lines = (format, options) => fs.readFileSync(runExport(format, ast, path.join(out, format + JSON.stringify(options).length), options).file, 'utf8').split('\n');
  for (const md of [lines('markdown', {}), lines('wikijs', {}), lines('markdown', { target: 'obsidian', toc: true })]) {
    // Wiki.js headings can end with their ID.
    assert.ok(md.some((line) => /^## 1\. Old way \(skipped\)( \{#step-1\})?$/.test(line)), md.join('\n'));
    assert.ok(md.includes('## 2. New way'));
    assert.ok(!md.some((line) => /^\*?\(?skipped\)?\*?$/i.test(line)), 'no label on its own line');
  }
  // Obsidian finds a heading by its whole text, label included.
  assert.ok(lines('markdown', { target: 'obsidian' }).includes('Not [[#1. Old way (skipped)|this]].'));

  const confluence = runExport('confluence', ast, path.join(out, 'confluence'), { apiFiles: true });
  const paragraphs = zipText(confluence.file, /^word\/document\.xml$/).split('</w:p>').map((p) => [/w:val="Heading2"/.test(p), p.replace(/<[^>]+>/g, '')]);
  assert.ok(paragraphs.some(([heading, text]) => heading && text === '1. Old way (skipped)'), 'the Word file that is imported');
  assert.ok(!paragraphs.some(([, text]) => text === 'Skipped'));
  const page = fs.readFileSync(confluence.apiPage, 'utf8');
  assert.match(page, /1\. Old way \(skipped\)<\/h2>/, 'the page StepForge publishes');
  assert.doesNotMatch(page, /ac:name="status"/);
});

test('captions drawn on images label a skipped step, even after a title too long to fit', (t) => {
  for (const title of ['Old way', 'A very long step title that never fits on one caption line '.repeat(4).trim()]) {
    const [skipped, normal] = [true, false].map((flag) => {
      const { ast, out } = makeGuide(t, title, flag);
      const bundle = runExport('image-bundle', ast, out, { captions: true });
      const png = fs.readdirSync(bundle.folder).find((f) => f.endsWith('.png'));
      const gif = decodeGif(fs.readFileSync(runExport('gif', ast, out, { width: 640, titleCard: false }).file));
      return { image: decodePng(fs.readFileSync(path.join(bundle.folder, png))), frame: gif.frames[0].indices };
    });
    assert.ok(!Buffer.from(skipped.image.data).equals(Buffer.from(normal.image.data)), `image bundle: ${title.slice(0, 10)}`);
    assert.ok(!Buffer.from(skipped.frame).equals(Buffer.from(normal.frame)), `GIF: ${title.slice(0, 10)}`);
  }
});
