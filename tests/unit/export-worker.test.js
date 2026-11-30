'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { runExportInWorker, runPreviewInWorker, warmInBackground, stopWarming } = require('../../app/export-runner');
const { renderCacheDir } = require('../../core/render-cache');
const { buildRenderAst } = require('../../core/renderast');
const { runExport } = require('../../exporters');
const { buildFixtureGuide } = require('./fixture-guide');
const { qualityFindings } = require('../../core/quality');
const { stepNumberMap } = require('../../core/step-outline');
const { normalizeProfile } = require('../../core/branding');
const { makeTmpDir, rmrf } = require('./helpers');

test('export helper process produces the same result as an in-process export', async (t) => {
  const root = makeTmpDir('exportworker');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));

  const expected = runExport('json', buildRenderAst(store, guide.guideId), path.join(root, 'inproc'));

  const result = await runExportInWorker({
    dataDir: store.root,
    guideId: guide.guideId,
    format: 'json',
    options: {},
    outDir: path.join(root, 'worker'),
    globals: {},
  });

  assert.equal(result.imageCount, expected.imageCount);
  assert.ok(fs.existsSync(result.file));
  const fromWorker = JSON.parse(fs.readFileSync(result.file, 'utf8'));
  const fromInProcess = JSON.parse(fs.readFileSync(expected.file, 'utf8'));
  // Each build stamps its own generatedAt; everything else must match exactly.
  delete fromWorker.generatedAt;
  delete fromInProcess.generatedAt;
  assert.deepEqual(fromWorker, fromInProcess);
});

test('export helper process rejects on an unknown format', async (t) => {
  const root = makeTmpDir('exportworkerbadfmt');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));

  await assert.rejects(
    runExportInWorker({
      dataDir: store.root,
      guideId: guide.guideId,
      format: 'exe',
      options: {},
      outDir: path.join(root, 'out'),
      globals: {},
    }),
    /unknown export format/,
  );
});

test('export helper process rejects on an unknown guide id', async (t) => {
  const root = makeTmpDir('exportworkerbadguide');
  t.after(() => rmrf(root));
  const { store } = buildFixtureGuide(path.join(root, 'data'));

  await assert.rejects(
    runExportInWorker({
      dataDir: store.root,
      guideId: 'guide_does_not_exist',
      format: 'json',
      options: {},
      outDir: path.join(root, 'out'),
      globals: {},
    }),
  );
});

test('background quality checks and title expansion match the synchronous AST', async (t) => {
  const root = makeTmpDir('renderworker'); t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const globals = { Author: 'Morgan' }, reviewDays = 90;
  const ast = buildRenderAst(store, guide.guideId, { globals, reviewDays });
  const steps = store.listSteps(guide.guideId);
  const expected = qualityFindings(ast, stepNumberMap(store.getGuide(guide.guideId).stepsOrder.map(id => steps.get(id))));
  const args = { dataDir: store.root, guideId: guide.guideId, globals, reviewDays };
  assert.deepEqual(await runExportInWorker({ ...args, task: 'quality' }), expected);
  assert.equal(await runExportInWorker({ ...args, task: 'title' }), ast.guide.title);
});

test('background previews preserve step limits and full-guide placeholder counts', async (t) => {
  const root = makeTmpDir('previewworker'); t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const expected = runExport('json', buildRenderAst(store, guide.guideId, { maxSteps: 2 }), path.join(root, 'expected'));
  const result = await runExportInWorker({ dataDir: store.root, guideId: guide.guideId,
    format: 'json', maxSteps: 2, outDir: path.join(root, 'actual') });
  const actualJson = JSON.parse(fs.readFileSync(result.file));
  const expectedJson = JSON.parse(fs.readFileSync(expected.file));
  delete actualJson.generatedAt; delete expectedJson.generatedAt;
  assert.deepEqual(actualJson, expectedJson);
  assert.equal(actualJson.steps.length, 2);
});

test('background HTML previews apply the chosen brand with expanded header text', async t => {
  const root = makeTmpDir('previewbrand'); t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const branding = { profile: normalizeProfile({ name: 'Preview brand', header: { text: 'Company [[Product]]' }, colors: { primary: '#123456' } }) };
  const result = await runExportInWorker({ dataDir: store.root, guideId: guide.guideId,
    format: 'html-simple', maxSteps: 2, branding, outDir: path.join(root, 'out') });
  const html = fs.readFileSync(result.file, 'utf8');
  assert.match(html, /Company AcmeSync/);
  assert.match(html, /#123456/i);
});

test('previews share one helper process, one job at a time, and a failed job does not stop the next', async (t) => {
  const root = makeTmpDir('previewworker');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const job = (format, outDir) => runPreviewInWorker({ dataDir: store.root, guideId: guide.guideId, format, options: {}, outDir: path.join(root, outDir), globals: {}, maxSteps: 2 });
  const [pdf, md, bad] = await Promise.allSettled([job('pdf', 'a'), job('markdown', 'b'), job('nope', 'c')]);
  assert.ok(fs.existsSync(pdf.value.file));
  assert.ok(fs.existsSync(md.value.file));
  assert.equal(bad.status, 'rejected');
  assert.ok(fs.existsSync((await job('html-simple', 'd')).file), 'still running after a failed job');
});

test('previews come back with their preview page, built in the helper process', async (t) => {
  const root = makeTmpDir('previewview');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const result = await runPreviewInWorker({ dataDir: store.root, guideId: guide.guideId, format: 'markdown', options: {},
    outDir: path.join(root, 'out'), globals: {}, preview: { format: 'markdown', site: 'standard' } });
  assert.equal(result.view.kind, 'html');
  assert.match(fs.readFileSync(new URL(result.view.url.split('?')[0]), 'utf8'), /<img src="data:image\/png;base64,/);
});

test('drawing ahead fills the image cache, and the export after it draws nothing new', async (t) => {
  const root = makeTmpDir('warmcache');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const cacheDir = renderCacheDir(store.root);
  assert.equal(await warmInBackground({ dataDir: store.root, guideId: guide.guideId, globals: {} }, { delay: 0 }), true);
  const drawn = fs.readdirSync(cacheDir).sort();
  assert.ok(drawn.length >= 2, 'every screenshot drawn');
  await runExportInWorker({ dataDir: store.root, guideId: guide.guideId, format: 'markdown', options: {}, outDir: path.join(root, 'out'), globals: {} });
  assert.deepEqual(fs.readdirSync(cacheDir).sort(), drawn);
});

test('drawing ahead stops for a newer request, or an export of its guide, but not for another guide', async (t) => {
  const root = makeTmpDir('warmstop');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const job = { dataDir: store.root, guideId: guide.guideId, globals: {} };
  const first = warmInBackground(job, { delay: 60000 });
  const second = warmInBackground(job, { delay: 60000 });
  assert.equal(await first, false, 'replaced by the newer edit');
  stopWarming('guide_other');
  stopWarming(guide.guideId);
  assert.equal(await second, false);
  assert.equal(fs.existsSync(renderCacheDir(store.root)), false, 'nothing drawn');
});
