'use strict';

// Cropping a screenshot keeps its annotations the same size on the pixels under them (#484).

const test = require('node:test');
const assert = require('node:assert/strict');
const raster = require('../../core/raster');
const { cropAnnotation } = require('../../core/annotation-properties');

const W = 1000, H = 800;
// Crop to the middle half: x 250–750, y 200–600 px.
const CROP = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
const ANNOTATIONS = [
  { type: 'rect', x: 0.3, y: 0.3, w: 0.2, h: 0.1, style: { stroke: '#E5484D', fill: 'transparent', strokeWidth: 6 } },
  { type: 'arrow', x: 0.55, y: 0.6, w: 0.1, h: 0.05, style: { stroke: '#1F6FEB', strokeWidth: 4 } },
  { type: 'text', x: 0.3, y: 0.45, w: 0.3, h: 0.1, text: 'Click Save', style: { textColor: '#111827', fill: 'transparent', fontSize: 0.03 } },
  { type: 'spotlight', x: 0.35, y: 0.5, w: 0.15, h: 0.1, style: { shape: 'rect', darkness: 0.5, cornerRadius: 20 } },
];

/** How many pixels of two same-size images differ by more than a little antialiasing. */
function changedPixels(a, b) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.max(...[0, 1, 2].map((c) => Math.abs(a.data[i + c] - b.data[i + c]))) > 40) changed++;
  }
  return changed;
}

test('annotations on a cropped image look the same as the same area of the uncropped image', () => {
  const base = raster.createImage(W, H, [240, 240, 240, 255]);
  const cropPx = [CROP.x * W, CROP.y * H, CROP.w * W, CROP.h * H];
  const expected = raster.crop(raster.renderAnnotations(base, ANNOTATIONS), ...cropPx);

  const cropped = raster.crop(base, ...cropPx);
  const actual = raster.renderAnnotations(cropped, ANNOTATIONS.map((ann) => cropAnnotation(ann, CROP)));
  const changed = changedPixels(expected, actual);
  assert.ok(changed < 50, `${changed} pixels differ`);

  // Moving the boxes alone (the old crop) changes line widths, text size and corners.
  const boxesOnly = ANNOTATIONS.map((ann) => ({ ...cropAnnotation(ann, CROP), style: ann.style }));
  assert.ok(changedPixels(expected, raster.renderAnnotations(cropped, boxesOnly)) > 1000);
});

test('a crop leaves the stored annotation alone and fills in missing style values', () => {
  const ann = { type: 'spotlight', x: 0.5, y: 0.5, w: 0.1, h: 0.1 };
  const next = cropAnnotation(ann, { x: 0.5, y: 0.5, w: 0.5, h: 0.25 });
  assert.deepEqual(ann, { type: 'spotlight', x: 0.5, y: 0.5, w: 0.1, h: 0.1 });
  assert.deepEqual({ x: next.x, y: next.y, w: next.w, h: next.h }, { x: 0, y: 0, w: 0.2, h: 0.4 });
  assert.equal(next.style.strokeWidth, 6);
  assert.equal(next.style.fontSize, 0.088);
  assert.equal(next.style.cornerRadius, 16);
});
