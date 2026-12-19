'use strict';

// Step images drawn and PNG-encoded on worker threads (core/render-pool.js),
// and kept in core/render-cache.js, must match the ones exporters draw
// themselves.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { buildRenderAst, renderStepImage } = require('../../core/renderast');
const { encodePng, decodePng, knownPng } = require('../../core/png');
const { prerenderSteps, renderCard, threadCount } = require('../../core/render-pool');
const { pruneCache } = require('../../core/render-cache');
const { runExport } = require('../../exporters');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

function fixture(t) {
  const root = makeTmpDir('renderpool');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  return { root, store, guide, ast: () => buildRenderAst(store, guide.guideId), cacheDir: path.join(root, 'cache') };
}

test('worker threads draw the same pixels and PNG as the exporter would', async (t) => {
  const { ast } = fixture(t);
  const pooled = ast();
  const rendered = await prerenderSteps(pooled);
  const imageSteps = pooled.steps.filter((step) => step.image);
  assert.ok(imageSteps.length >= 2, 'the fixture has several screenshots');
  assert.equal(rendered.size, imageSteps.length);
  for (const step of imageSteps) {
    const expected = renderStepImage(step);
    const { img } = rendered.get(step.stepId);
    assert.deepEqual([img.width, img.height], [expected.width, expected.height]);
    assert.ok(Buffer.compare(encodePng(img), encodePng(expected)) === 0, 'same PNG');
    assert.ok(Buffer.compare(img.data, expected.data) === 0, 'same pixels, decoded when read');
  }
});

test('a second run reads every image back from the cache; changed annotations draw it again', async (t) => {
  const { ast, cacheDir } = fixture(t);
  const first = await prerenderSteps(ast(), { cacheDir });
  const files = fs.readdirSync(cacheDir).filter((name) => name.endsWith('.png'));
  assert.equal(files.length, first.size);

  const again = ast();
  const second = await prerenderSteps(again, { cacheDir, pixels: true });
  for (const [stepId, { img }] of first) {
    assert.ok(Buffer.compare(knownPng(second.get(stepId).img), knownPng(img)) === 0);
    assert.ok(Buffer.compare(second.get(stepId).img.data, img.data) === 0, 'pixels decoded ahead from the cached PNG');
  }
  assert.equal(fs.readdirSync(cacheDir).filter((name) => name.endsWith('.png')).length, files.length, 'nothing new drawn');

  const edited = ast();
  const step = edited.steps.find((s) => s.image);
  step.annotations = [...step.annotations, { type: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }];
  await prerenderSteps(edited, { cacheDir });
  assert.equal(fs.readdirSync(cacheDir).filter((name) => name.endsWith('.png')).length, files.length + 1);
});

test('the cache drops the least recently used images past its limit', async (t) => {
  const { ast, cacheDir } = fixture(t);
  await prerenderSteps(ast(), { cacheDir });
  const files = fs.readdirSync(cacheDir).map((name) => path.join(cacheDir, name));
  files.forEach((file, i) => fs.utimesSync(file, new Date(1000 * (i + 1)), new Date(1000 * (i + 1))));
  const newest = fs.statSync(files.at(-1)).size;
  await pruneCache(cacheDir, newest);
  assert.deepEqual(fs.readdirSync(cacheDir), [path.basename(files.at(-1))]);
});

test('exports with pre-drawn images match exports without', async (t) => {
  const { root, ast } = fixture(t);
  for (const format of ['markdown', 'docx']) {
    const plain = runExport(format, ast(), path.join(root, `${format}-plain`));
    const pooled = ast();
    pooled.prerendered = await prerenderSteps(pooled);
    const fast = runExport(format, pooled, path.join(root, `${format}-pooled`));
    assert.ok(Buffer.compare(fs.readFileSync(plain.file), fs.readFileSync(fast.file)) === 0, `${format} matches`);
  }
});

test('PDF puts a known RGB PNG in as it is, which reads back as the same pixels', async (t) => {
  const { root, ast } = fixture(t);
  const pooled = ast();
  pooled.prerendered = await prerenderSteps(pooled);
  const pdf = fs.readFileSync(runExport('pdf', pooled, path.join(root, 'pdf')).file).toString('latin1');
  assert.match(pdf, /\/DecodeParms << \/Predictor 15 \/Colors 3 \/BitsPerComponent 8 \/Columns \d+ >>/);
  // The stream is the PNG's own IDAT: decoding it as a PNG gives the drawn screenshot.
  const step = pooled.steps.find((s) => s.image);
  const png = knownPng(pooled.prerendered.get(step.stepId).img);
  assert.ok(Buffer.compare(decodePng(png).data, renderStepImage(step).data) === 0);
});

test('the pool uses at least one thread and never more than there are jobs', () => {
  assert.equal(threadCount(1), 1);
  assert.ok(threadCount(1000) >= 1);
  assert.ok(threadCount(3) <= 3);
});

test('a library card is drawn on a thread with the same pixels as an export', async (t) => {
  const { ast } = fixture(t);
  const steps = ast().steps.filter((step) => step.image);
  assert.ok(steps.some((step) => step.annotations.length), 'the fixture has annotations to draw');
  const drawn = await Promise.all(steps.map((step) => renderCard({
    source: fs.readFileSync(step.image.absPath), annotations: step.annotations, focusedView: step.focusedView,
  })));
  steps.forEach((step, i) => {
    const expected = renderStepImage(step);
    const rows = Math.min(expected.height, Math.ceil(expected.width * 9 / 16));
    assert.deepEqual([drawn[i].width, drawn[i].height], [expected.width, rows]);
    assert.ok(drawn[i].data.equals(expected.data.subarray(0, expected.width * rows * 4)), `step ${i} pixels`);
  });
  await assert.rejects(renderCard({ source: Buffer.from('not an image'), annotations: [], focusedView: null }));
  const again = await renderCard({ source: fs.readFileSync(steps[0].image.absPath), annotations: [], focusedView: null });
  assert.ok(again.data.length, 'a bad screenshot does not stop later cards');
});

test('a tall screenshot sends a card only the part it shows', async () => {
  const source = encodePng({ width: 160, height: 2000, data: Buffer.alloc(160 * 2000 * 4, 200) });
  const card = await renderCard({ source, annotations: [], focusedView: null });
  assert.deepEqual([card.width, card.height, card.data.length], [160, 90, 160 * 90 * 4]);
});
