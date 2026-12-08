'use strict';

// Every export format keeps annotation text inside its box (#434) and keeps
// every callout block, read back from the files each format really writes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { GuideStore } = require('../../core/store');
const raster = require('../../core/raster');
const { encodePng, decodePng } = require('../../core/png');
const { unzipSync } = require('../../core/zip');
const { buildRenderAst } = require('../../core/renderast');
const { TEXTBLOCK_LEVELS } = require('../../core/schema');
const { runExport, EXPORTERS } = require('../../exporters');
const { decodeGif } = require('./gifdecode');
const { pdfObjects, extractText } = require('./pdf-read');
const { makeTmpDir, rmrf } = require('./helpers');

const W = 800;
const H = 500;
const LONG = 'This note is long enough that it has to wrap onto several lines to stay inside its box';
// Both boxes are narrow and tall, with yellow text on a white screenshot.
const TEXT_BOX = { x: 0.05, y: 0.1, w: 0.3, h: 0.6 };
const TOOLTIP = { x: 0.55, y: 0.1, w: 0.35, h: 0.6 };
const calloutBody = (level) => `The ${level} callout body is long enough to wrap across the page in every format`;

function buildGuide(root) {
  const store = new GuideStore(root);
  const guide = store.createGuide({ title: 'Annotation text' });
  store.addStep(guide.guideId, {
    title: 'Check the boxes',
    descriptionHtml: '<p>Both notes stay in their boxes.</p>',
    textBlocks: TEXTBLOCK_LEVELS.map((level) => ({
      position: 'after-description', level, title: `Callout ${level}`, descriptionHtml: `<p>${calloutBody(level)}</p>`,
    })),
    annotations: [
      { type: 'text', ...TEXT_BOX, text: LONG, style: { stroke: '#FFEE00', fontSize: 0.05 } },
      { type: 'tooltip', ...TOOLTIP, text: LONG, style: { fill: '#FFFFFF', textColor: '#FFEE00', fontSize: 0.05 } },
    ],
  }, encodePng(raster.createImage(W, H, [255, 255, 255, 255])), { width: W, height: H });
  return { store, guide };
}

// --- reading images back: { width, height, rgb(x, y) }

const fromRgba = ({ width, height, data }, channels = 4) => ({
  width, height, rgb: (x, y) => { const p = (y * width + x) * channels; return [data[p], data[p + 1], data[p + 2]]; },
});
const fromDataUrls = (text) => [...String(text).matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)]
  .map((m) => fromRgba(decodePng(Buffer.from(m[1], 'base64'))));

function imagesIn(file) {
  const buf = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return [fromRgba(decodePng(buf))];
  if (ext === '.docx' || ext === '.pptx' || ext === '.zip') {
    return unzipSync(buf).filter((e) => e.name.endsWith('.png')).map((e) => fromRgba(decodePng(e.data)));
  }
  if (ext === '.html' || ext === '.md') return fromDataUrls(buf.toString('utf8'));
  if (ext === '.gif') {
    return decodeGif(buf).frames.map((f) => ({
      width: f.width, height: f.height,
      rgb: (x, y) => { const i = f.indices[y * f.width + x] * 3; return [f.palette[i], f.palette[i + 1], f.palette[i + 2]]; },
    }));
  }
  if (ext === '.pdf') {
    return [...pdfObjects(buf).values()]
      .filter(({ body }) => /\/Subtype \/Image/.test(body) && /\/DeviceRGB/.test(body))
      .map(({ body, stream }) => fromRgba({ width: Number(/\/Width (\d+)/.exec(body)[1]), height: Number(/\/Height (\d+)/.exec(body)[1]), data: stream }, 3));
  }
  return [];
}

const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : [])
  .map((name) => path.join(dir, name)).filter((f) => fs.statSync(f).isFile());

function exportedImages(result, dir) {
  return [
    ...filesIn(dir).flatMap(imagesIn),
    ...fromDataUrls(result.html || ''),
    ...(result.images || []).map((b64) => fromRgba(decodePng(Buffer.from(b64, 'base64')))),
  ];
}

/** Rows of yellow text and the yellow ink's bounds, as fractions of the image, in [x0, x1). */
function ink(img, x0, x1) {
  let rows = 0, inRow = false;
  const box = { minX: 1, maxX: 0, minY: 1, maxY: 0, pixels: 0 };
  for (let y = 0; y < img.height; y++) {
    let hit = false;
    for (let x = Math.floor(x0 * img.width); x < Math.ceil(x1 * img.width); x++) {
      const [r, g, b] = img.rgb(x, y);
      if (r > 200 && g > 180 && b < 90) {
        hit = true; box.pixels++;
        box.minX = Math.min(box.minX, x / img.width); box.maxX = Math.max(box.maxX, (x + 1) / img.width);
        box.minY = Math.min(box.minY, y / img.height); box.maxY = Math.max(box.maxY, (y + 1) / img.height);
      }
    }
    if (hit && !inRow) rows++;
    inRow = hit;
  }
  return { rows, ...box };
}

/** The step screenshot among a format's images: the one with the most yellow text. */
const stepImage = (images) => images
  .map((img) => ({ img, pixels: ink(img, 0, 1).pixels }))
  .sort((a, b) => b.pixels - a.pixels)[0];

// --- reading text back

const stripXml = (xml) => xml.replace(/<[^>]+>/g, ' ');
function exportedText(result, dir) {
  const parts = [result.html || '', result.text || '', JSON.stringify(result.blocks || [])];
  for (const file of filesIn(dir)) {
    const buf = fs.readFileSync(file);
    const ext = path.extname(file).toLowerCase();
    if (['.html', '.md', '.json', '.txt'].includes(ext)) parts.push(buf.toString('utf8'));
    if (ext === '.pdf') parts.push(extractText(buf));
    if (ext === '.docx' || ext === '.pptx') {
      for (const e of unzipSync(buf)) if (e.name.endsWith('.xml')) parts.push(stripXml(e.data.toString('utf8')));
    }
  }
  // Wrapped lines and markup split the text differently in each format.
  return parts.join(' ').replace(/\s+/g, '');
}

// Formats with no text of their own: the screenshots are the whole export.
const IMAGE_ONLY = new Set(['gif', 'image-bundle']);

test('every export format keeps text box and tooltip text wrapped inside the box', (t) => {
  const root = makeTmpDir('annotation-text');
  t.after(() => rmrf(root));
  const { store, guide } = buildGuide(root);
  const ast = buildRenderAst(store, guide.guideId);
  for (const format of Object.keys(EXPORTERS)) {
    const dir = path.join(root, format);
    const found = stepImage(exportedImages(runExport(format, ast, dir), dir));
    assert.ok(found && found.pixels > 0, `${format}: the step screenshot is in the export`);
    // The GIF adds a caption bar under the full-width screenshot; measure heights against the screenshot.
    const yScale = (found.img.height / found.img.width) * (W / H);
    for (const [name, box] of [['text box', TEXT_BOX], ['tooltip', TOOLTIP]]) {
      const area = ink(found.img, box.x - 0.04, box.x + box.w + 0.04);
      const tol = 2 / found.img.width;
      assert.ok(area.rows >= 3, `${format} ${name}: wraps onto several lines (${area.rows})`);
      assert.ok(area.minX >= box.x - tol && area.maxX <= box.x + box.w + tol,
        `${format} ${name}: text stays inside the box sideways (${area.minX.toFixed(3)}..${area.maxX.toFixed(3)})`);
      assert.ok(area.minY * yScale >= box.y - tol && area.maxY * yScale <= box.y + box.h + tol,
        `${format} ${name}: text stays inside the box top to bottom`);
    }
  }
});

test('json export also keeps the annotation text and boxes as data', (t) => {
  const root = makeTmpDir('annotation-json');
  t.after(() => rmrf(root));
  const { store, guide } = buildGuide(root);
  const dir = path.join(root, 'json');
  const { file } = runExport('json', buildRenderAst(store, guide.guideId), dir, { includeAnnotations: true });
  const [step] = JSON.parse(fs.readFileSync(file, 'utf8')).steps;
  assert.deepEqual(step.annotations.map((a) => [a.type, a.text, a.w, a.h]),
    [['text', LONG, TEXT_BOX.w, TEXT_BOX.h], ['tooltip', LONG, TOOLTIP.w, TOOLTIP.h]]);
});

test('every export format with text keeps every callout level, title and body', (t) => {
  const root = makeTmpDir('callouts');
  t.after(() => rmrf(root));
  const { store, guide } = buildGuide(root);
  const ast = buildRenderAst(store, guide.guideId);
  for (const format of Object.keys(EXPORTERS)) {
    if (IMAGE_ONLY.has(format)) continue;
    const dir = path.join(root, format);
    const text = exportedText(runExport(format, ast, dir), dir);
    for (const level of TEXTBLOCK_LEVELS) {
      assert.ok(text.includes(`Callout${level}`), `${format}: "${level}" callout title`);
      assert.ok(text.includes(calloutBody(level).replace(/\s+/g, '')), `${format}: "${level}" callout body`);
    }
  }
});
