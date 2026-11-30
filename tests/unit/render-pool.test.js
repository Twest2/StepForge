'use strict';

// Step images drawn and PNG-encoded on worker threads (core/render-pool.js)
// must match the ones exporters draw themselves, byte for byte.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { buildRenderAst, renderStepImage } = require('../../core/renderast');
const { encodePng } = require('../../core/png');
const { prerenderSteps, threadCount } = require('../../core/render-pool');
const { runExport } = require('../../exporters');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

function fixture(t) {
  const root = makeTmpDir('renderpool');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  return { root, ast: () => buildRenderAst(store, guide.guideId) };
}

test('worker threads draw the same pixels and PNG as the exporter would', async (t) => {
  const { ast } = fixture(t);
  const pooled = ast();
  const rendered = await prerenderSteps(pooled);
  const imageSteps = pooled.steps.filter((step) => step.image);
  assert.ok(imageSteps.length >= 2, 'the fixture has enough screenshots to use the pool');
  assert.equal(rendered.size, imageSteps.length);
  for (const step of imageSteps) {
    const expected = renderStepImage(step);
    const { img } = rendered.get(step.stepId);
    assert.deepEqual([img.width, img.height], [expected.width, expected.height]);
    assert.ok(Buffer.compare(img.data, expected.data) === 0, 'same pixels');
    assert.ok(Buffer.compare(encodePng(img), encodePng(expected)) === 0, 'same PNG');
  }
});

test('pixels: false keeps only the PNG; png: false leaves encoding to the exporter', async (t) => {
  const { ast } = fixture(t);
  const a = ast();
  const step = a.steps.find((s) => s.image);
  const expectedPng = encodePng(renderStepImage(step));

  const pngOnly = (await prerenderSteps(a, { pixels: false })).get(step.stepId).img;
  assert.equal(pngOnly.data, null);
  assert.ok(Buffer.compare(encodePng(pngOnly), expectedPng) === 0);

  const pixelsOnly = (await prerenderSteps(a, { png: false })).get(step.stepId).img;
  assert.ok(Buffer.compare(encodePng(pixelsOnly), expectedPng) === 0, 'encoded on demand from the pixels');
});

test('exports with pre-drawn images are byte-identical to exports without', async (t) => {
  const { root, ast } = fixture(t);
  for (const [format, options] of [['markdown', { pixels: false }], ['docx', {}], ['pdf', { png: false }]]) {
    const plain = runExport(format, ast(), path.join(root, `${format}-plain`));
    const pooled = ast();
    pooled.prerendered = await prerenderSteps(pooled, options);
    const fast = runExport(format, pooled, path.join(root, `${format}-pooled`));
    assert.ok(Buffer.compare(fs.readFileSync(plain.file), fs.readFileSync(fast.file)) === 0, `${format} matches`);
  }
});

test('the pool uses at least one thread and never more than there are images', () => {
  assert.equal(threadCount(1), 1);
  assert.ok(threadCount(1000) >= 1);
  assert.ok(threadCount(3) <= 3);
});
