'use strict';

// Tooltip text wraps onto several lines in the editor and in exports, in
// every interface language, instead of being squeezed onto one line.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const wrap = require('../../core/text-wrap');
const text = require('../../core/text-raster');
const raster = require('../../core/raster');
const { TrueTypeFont } = require('../../core/ttf');
const { FallbackFonts } = require('../../core/pdf-fonts');
const { makeFont } = require('./font-fixtures');
const { rendererI18n } = require('./helpers');

// A real tooltip in each language StepForge speaks.
const SAMPLES = {
  en: 'Click Save to keep your changes before you close the window.',
  es: 'Haz clic en Guardar para conservar los cambios antes de cerrar la ventana.',
  fr: 'Cliquez sur Enregistrer pour conserver vos modifications avant de fermer la fenêtre.',
  ru: 'Нажмите «Сохранить», чтобы сохранить изменения перед закрытием окна.',
  ja: '「保存」をクリックして、ウィンドウを閉じる前に変更を保存します。',
  'zh-CN': '在关闭窗口之前，点击“保存”以保留你的更改。',
  de: 'Klicken Sie auf Speichern, um Ihre Änderungen vor dem Schließen des Fensters zu behalten.',
  'pt-BR': 'Clique em Salvar para manter suas alterações antes de fechar a janela.',
};
const SPACELESS = new Set(['ja', 'zh-CN']);
const NO_BREAK_BEFORE = '、。，．：；！？）」』】〉》”’';
const NO_BREAK_AFTER = '（「『【〈《“‘';

// Widths at a 10 px font, like real ones: letters about 0.6 em, Chinese and Japanese 1.2 em.
const measure = (str) => Array.from(str).reduce((sum, ch) => sum + (wrap.isWide(ch) ? 12 : 6), 0);

test('wrapping: every language breaks into lines that fit, losing and squeezing nothing', () => {
  for (const [lang, sample] of Object.entries(SAMPLES)) {
    const lines = wrap.wrapLines(sample, 200, measure);
    assert.ok(lines.length >= 2, `${lang}: wraps (${lines.length} lines)`);
    for (const line of lines) assert.ok(measure(line) <= 200, `${lang}: "${line}" fits`);
    if (SPACELESS.has(lang)) {
      assert.equal(lines.join(''), sample, `${lang}: every character kept, in order`);
      for (const line of lines.slice(1)) assert.ok(!NO_BREAK_BEFORE.includes(Array.from(line)[0]), `${lang}: no line starts with "${line[0]}"`);
      for (const line of lines.slice(0, -1)) assert.ok(!NO_BREAK_AFTER.includes(Array.from(line).at(-1)), `${lang}: no line ends with an opening mark`);
    } else {
      assert.equal(lines.join(' '), sample, `${lang}: breaks only at spaces`);
    }
  }
});

test('wrapping: typed line breaks and empty lines stay; a word wider than the box is split', () => {
  assert.deepEqual(wrap.wrapLines('Step one\n\nStep two', 500, measure), ['Step one', '', 'Step two']);
  assert.deepEqual(wrap.wrapLines('a\r\nb', 500, measure), ['a', 'b']);
  const url = 'https://example.com/a/very/long/path';
  const lines = wrap.wrapLines(`Open ${url}`, 72, measure);
  assert.equal(lines.join('').replace('Open', ''), url);
  for (const line of lines) assert.ok(measure(line) <= 72);
  // Emoji and other characters outside the BMP are never cut in half.
  assert.deepEqual(wrap.wrapLines('😀😀😀', 12, measure), ['😀😀', '😀']);
});

test('layout: the font only gets smaller when the box is too short, and the same for every line', () => {
  const at = (str, size) => measure(str) * size / 10;
  const roomy = wrap.layoutBoxText({ text: SAMPLES.en, width: 150, height: 200, size: 10, measure: at });
  assert.equal(roomy.size, 10, 'fits at its own size');
  assert.ok(roomy.lines.length >= 3);
  const short = wrap.layoutBoxText({ text: SAMPLES.en, width: 150, height: 30, size: 10, minSize: 5, measure: at });
  assert.ok(short.size < 10 && short.size >= 5, `smaller (${short.size})`);
  assert.ok(short.lines.length * short.lineHeight <= 30 || short.size === 5);
  const tiny = wrap.layoutBoxText({ text: SAMPLES.en, width: 150, height: 8, size: 10, minSize: 6, measure: at });
  assert.equal(tiny.lines.length, 1);
  assert.match(tiny.lines[0], /…$/, 'what still doesn’t fit ends in …');
});

// --- exports

const YELLOW = [255, 238, 0];

/** Rows of text in the box: runs of rows with text-colored pixels. */
function textRows(img) {
  const rows = [];
  let inRow = false;
  let minX = Infinity, maxX = -1;
  for (let y = 0; y < img.height; y++) {
    let hit = false;
    for (let x = 0; x < img.width; x++) {
      const p = (y * img.width + x) * 4;
      if (img.data[p] > 200 && img.data[p + 1] > 180 && img.data[p + 2] < 90) { hit = true; minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
    }
    if (hit && !inRow) rows.push(y);
    inRow = hit;
  }
  return { rows: rows.length, minX, maxX };
}

test('exports: tooltips draw every language on several lines inside the box', (t) => {
  // An installed font for the scripts the built-in font doesn't have, as on a real computer.
  const others = [...new Set(Object.values(SAMPLES).join('').replace(/[\x00-\x7f]/g, ''))].join('');
  const font = makeFont({ chars: others, width: 600 });
  text.setFallbackFonts(() => new FallbackFonts([{ regular: { file: 'test.ttf', index: 0 }, bold: null }], { load: () => new TrueTypeFont(font, 0) }));
  t.after(() => text.setFallbackFonts());
  for (const [lang, sample] of Object.entries(SAMPLES)) {
    const box = { x: 0.1, y: 0.1, w: 0.5, h: 0.6 };
    const img = raster.renderAnnotations(raster.createImage(400, 300, [255, 255, 255, 255]), [
      { type: 'tooltip', ...box, text: sample, style: { fontSize: 0.05, textColor: '#FFEE00', tail: 'bottom' } },
    ]);
    const ink = textRows(img);
    assert.ok(ink.rows >= 2, `${lang}: ${ink.rows} lines`);
    assert.ok(ink.minX >= box.x * 400 && ink.maxX <= (box.x + box.w) * 400, `${lang}: text stays inside the tooltip`);
  }
});

test('exports: typed line breaks show as separate lines even when the text is short', () => {
  const img = raster.renderAnnotations(raster.createImage(400, 300, [255, 255, 255, 255]), [
    { type: 'tooltip', x: 0.1, y: 0.1, w: 0.6, h: 0.4, text: 'Save\nthen close', style: { fontSize: 0.05, textColor: '#FFEE00' } },
  ]);
  assert.equal(textRows(img).rows, 2);
});

// --- editor canvas

function loadCanvas({ image = [400, 300], pane = [400, 300], zoom = 1 } = {}) {
  const fills = [];
  let font = '';
  const ctx = new Proxy({
    fillText: (...args) => fills.push(args),
    measureText: (str) => ({ width: measure(str) * (parseFloat(/(\d+(\.\d+)?)px/.exec(font)?.[1]) || 10) / 10 }),
  }, {
    get: (target, key) => (key in target ? target[key] : key === 'font' ? font : () => {}),
    set: (target, key, value) => { if (key === 'font') font = value; else target[key] = value; return true; },
  });
  const element = {
    width: 0, height: 0, style: {}, parentElement: { clientWidth: pane[0], clientHeight: pane[1] },
    addEventListener() {}, setPointerCapture() {}, getContext: () => ctx,
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 300 }; },
  };
  const window = {
    devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener() {} }),
    StepForgeTextWrap: wrap, StepForgeAnnotationProperties: require('../../core/annotation-properties'),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/canvas.js'), 'utf8'),
    { ...rendererI18n(), window, document: { createElement: () => element } });
  const canvas = new window.AnnotationCanvas(element, {});
  canvas.setZoom(zoom);
  canvas.setImage({}, ...image);
  return { canvas, fills };
}

test('editor: tooltip text is drawn line by line at full width, never squeezed into one line', () => {
  for (const [lang, sample] of Object.entries(SAMPLES)) {
    const { canvas, fills } = loadCanvas();
    canvas.setAnnotations([{ id: 'a', type: 'tooltip', x: 0.1, y: 0.1, w: 0.5, h: 0.6, text: sample, style: { fontSize: 0.05 } }]);
    fills.length = 0;
    canvas.render();
    assert.ok(fills.length >= 2, `${lang}: ${fills.length} lines`);
    assert.ok(fills.every((args) => args[3] === undefined), `${lang}: no maximum width that squeezes the text`);
    assert.equal(fills.map((args) => args[0]).join(SPACELESS.has(lang) ? '' : ' '), sample, `${lang}: all the text`);
  }
});

test('editor: a tooltip grows to fit its text, and its tail keeps pointing at the same place', () => {
  const { canvas } = loadCanvas();
  for (const [tail, keep] of [['bottom', (a) => a.y + a.h], ['top', (a) => a.y], ['left', (a) => a.y + a.h / 2]]) {
    const ann = { id: 'a', type: 'tooltip', x: 0.2, y: 0.4, w: 0.4, h: 0.08, text: SAMPLES.fr, style: { fontSize: 0.05, tail } };
    const before = keep(ann);
    assert.equal(canvas.growTooltipToFit(ann), true, tail);
    assert.ok(ann.h > 0.08, `${tail}: taller (${ann.h.toFixed(3)})`);
    assert.ok(Math.abs(keep(ann) - before) < 1e-9, `${tail}: tail point unchanged`);
    assert.equal(canvas.growTooltipToFit(ann), false, `${tail}: already fits`);
  }
  const short = { id: 'b', type: 'tooltip', x: 0.2, y: 0.4, w: 0.4, h: 0.3, text: 'OK', style: { fontSize: 0.05 } };
  assert.equal(canvas.growTooltipToFit(short), false, 'never shrinks a box the user made bigger');
  assert.equal(short.h, 0.3);
});

// --- text boxes (#434): text wraps at the box's edge instead of running past it

test('exports: text box text wraps inside the box', () => {
  const box = { x: 0.1, y: 0.1, w: 0.4, h: 0.6 };
  const img = raster.renderAnnotations(raster.createImage(400, 300, [255, 255, 255, 255]), [
    { type: 'text', ...box, text: SAMPLES.en, style: { fontSize: 0.05, stroke: '#FFEE00' } },
  ]);
  const ink = textRows(img);
  assert.ok(ink.rows >= 2, `${ink.rows} lines`);
  assert.ok(ink.minX >= box.x * 400 && ink.maxX <= (box.x + box.w) * 400, 'text stays inside the box');
});

test('editor: text box text is drawn line by line inside the box, and the box never grows', () => {
  const { canvas, fills } = loadCanvas();
  const ann = { id: 'a', type: 'text', x: 0.1, y: 0.1, w: 0.4, h: 0.6, text: SAMPLES.en, style: { fontSize: 0.05 } };
  canvas.setAnnotations([ann]);
  fills.length = 0;
  canvas.render();
  assert.ok(fills.length >= 2, `${fills.length} lines`);
  assert.equal(fills.map((args) => args[0]).join(' '), SAMPLES.en, 'all the text');
  for (const [line] of fills) assert.ok(measure(line) * 15 / 10 <= 0.4 * 400, `"${line}" fits`);

  const small = { id: 'b', type: 'text', x: 0.2, y: 0.4, w: 0.4, h: 0.05, text: SAMPLES.en, style: { fontSize: 0.05 } };
  assert.equal(canvas.growTooltipToFit(small), false, 'only tooltips grow');
  assert.equal(small.h, 0.05);
});

// A text box keeps its font size: the last line that fits ends in "…" when the rest is cut off.
const CUT = { x: 0.1, y: 0.1, w: 0.4, h: 0.15, text: SAMPLES.en, style: { fontSize: 0.05 } };

test('editor: a text box too short for its text shows the lines that fit at its own font size, ending in …', () => {
  const { canvas, fills } = loadCanvas();
  canvas.setAnnotations([{ id: 'a', type: 'text', ...CUT }]);
  fills.length = 0;
  canvas.render();
  const all = wrap.wrapLines(SAMPLES.en, 0.4 * 400, (str) => measure(str) * 15 / 10);
  const fit = Math.floor((0.15 * 300) / (15 * 1.25)); // 45 px box, 18.75 px lines
  assert.ok(all.length > fit, 'the text needs more lines than fit');
  const shown = fills.map((args) => args[0]);
  assert.deepEqual(shown.slice(0, fit - 1), all.slice(0, fit - 1), 'the first lines, unchanged');
  assert.equal(shown.length, fit);
  const last = shown.at(-1);
  assert.ok(last.endsWith('…') && all[fit - 1].startsWith(last.slice(0, -1)), `the last line ends in … ("${last}")`);
  assert.ok(measure(last) * 15 / 10 <= 0.4 * 400, 'and still fits');
  canvas.setAnnotations([{ id: 'a', type: 'text', ...CUT, h: 0.6 }]);
  fills.length = 0;
  canvas.render();
  assert.ok(fills.every((args) => !args[0].endsWith('…')), 'no … when it all fits');
});

test('exports: a text box too short for its text shows the lines that fit at its own font size, ending in …', () => {
  const draw = (h) => raster.renderAnnotations(raster.createImage(400, 300, [255, 255, 255, 255]), [
    { type: 'text', ...CUT, h, style: { ...CUT.style, stroke: '#FFEE00' } },
  ]);
  const cut = draw(CUT.h);
  const tall = draw(0.6);
  assert.equal(textRows(cut).rows, 2, 'two whole lines fit in 45 px at 15 px');
  assert.ok(textRows(tall).rows > 2, 'a taller box shows more lines');
  // Each line box is 18.75 px, from y = 30. The first line is the tall box's, pixel for pixel
  // (same font size, same break); the second is cut short with "…", so it differs.
  const rows = (img, from, to) => Buffer.from(img.data.subarray(from * 400 * 4, to * 400 * 4));
  assert.ok(rows(cut, 30, 48).equals(rows(tall, 30, 48)), 'the first line is drawn exactly as in a taller box');
  assert.ok(!rows(cut, 49, 67).equals(rows(tall, 49, 67)), 'the last line that fits is cut short');
});

test('editor: resizing a text box from any handle changes the box, never the font size', () => {
  const { canvas } = loadCanvas();
  for (const [handle, dx, dy, x, y, w, h] of [
    ['se', 0.2, 0.1, 0.1, 0.1, 0.4, 0.2], ['nw', -0.05, -0.05, 0.05, 0.05, 0.25, 0.15],
    ['e', 0.2, 0, 0.1, 0.1, 0.4, 0.1], ['s', 0, 0.2, 0.1, 0.1, 0.2, 0.3],
  ]) {
    canvas.setAnnotations([{ id: 'a', type: 'text', x: 0.1, y: 0.1, w: 0.2, h: 0.1, text: SAMPLES.en, style: { fontSize: 0.04 } }]);
    const box = canvas.annotations[0];
    canvas.selectedId = box.id;
    canvas.drag = { kind: 'resize', handle, start: { x: 0.5, y: 0.5 }, orig: JSON.parse(JSON.stringify(box)) };
    canvas.onMove({ clientX: (0.5 + dx) * 400, clientY: (0.5 + dy) * 300 });
    canvas.onUp({});
    const got = [box.x, box.y, box.w, box.h].map((v) => Number(v.toFixed(9)));
    assert.deepEqual(got, [x, y, w, h], `${handle}: the box`);
    assert.equal(box.style.fontSize, 0.04, `${handle}: the same font size`);
  }
});

test('editor: a text box shows the same lines at any zoom', () => {
  // 9 px text in a 200 x 30 px box: two lines fit. Zoomed out, it is under 9 screen pixels.
  const box = { id: 'a', type: 'text', x: 0.1, y: 0.1, w: 0.5, h: 0.1, text: SAMPLES.en, style: { fontSize: 0.03 } };
  const linesAt = (zoom) => {
    const { canvas, fills } = loadCanvas();
    canvas.setZoom(zoom);
    canvas.setAnnotations([{ ...box }]);
    fills.length = 0;
    canvas.render();
    return fills.map((args) => args[0]);
  };
  const full = linesAt(1);
  assert.equal(full.length, 2);
  assert.deepEqual(linesAt(0.5), full, 'the same lines at 50%');
  assert.deepEqual(linesAt(0.25), full, 'the same lines at 25%');
});

test('editor: box text breaks the same in a preview whose width and height round differently', () => {
  // Codex's example: a 1920 x 1080 screenshot fit into a 551 x 310 preview (width rounded up from 551.1).
  // At 24 px, "Click Save to keep your changes" is 446.4 px wide, in a 446.45 x 30 px box: one line, just.
  const line = 'Click Save to keep your changes';
  const box = { id: 'a', type: 'text', x: 0.1, y: 0.1, w: 446.45 / 1920, h: 30 / 1080, text: line, style: { fontSize: 24 / 1080 } };
  const linesIn = (options) => {
    const { canvas, fills } = loadCanvas({ image: [1920, 1080], ...options });
    canvas.setAnnotations([{ ...box }]);
    fills.length = 0;
    canvas.render();
    return { lines: fills.map((args) => args[0]), view: [canvas.viewW, canvas.viewH] };
  };
  assert.deepEqual(linesIn({ pane: [4000, 2000] }).lines, [line], 'full size');
  const preview = linesIn({ pane: [2000, 350], zoom: 'fit' });
  assert.deepEqual(preview.view, [551, 310]);
  assert.deepEqual(preview.lines, [line], 'the same line in the preview, nothing cut off');
});

test('editor: zooming out never cuts off box text that exports keep', () => {
  // Fits only at a font well under 16 screenshot pixels: below 8 screen pixels at half zoom.
  const box = { x: 0.1, y: 0.1, w: 0.5, h: 0.1, text: SAMPLES.en, style: { fontSize: 0.1 } };
  for (const [type, h] of [['tooltip', 0.14]]) {
    const linesAt = (zoom) => {
      const { canvas, fills } = loadCanvas();
      canvas.setZoom(zoom);
      canvas.setAnnotations([{ id: 'a', type, ...box, h }]);
      fills.length = 0;
      canvas.render();
      return fills.map((args) => args[0]);
    };
    const full = linesAt(1);
    assert.ok(!full.at(-1).endsWith('…'), `${type}: fits at 100%`);
    assert.deepEqual(linesAt(0.5), full, `${type}: the same lines at 50%`);
  }
});
