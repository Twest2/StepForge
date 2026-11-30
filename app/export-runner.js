'use strict';

const path = require('node:path');
const { fork } = require('node:child_process');
const { t } = require('../core/ui-text');

const WORKER_PATH = path.join(__dirname, '..', 'core', 'export-worker.js');

/**
 * Run an export, quality check or title job in a forked helper process, so building the render AST
 * and rendering the output (e.g. a multi-step PDF) never blocks the main
 * process — and therefore never freezes the editor window — no matter how
 * large the guide is. `language` is the interface language the text
 * StepForge adds to the export is written in (core/export-text.js).
 */
function runExportInWorker({ dataDir, guideId, format, options, outDir, globals, maxSteps, onlyStepIds = null, codeStyle, reviewDays, branding = null, language = 'en', task = 'export' }) {
  // The export draws what's left at full speed.
  if (task === 'export') stopWarming(guideId);
  return new Promise((resolve, reject) => {
    const worker = fork(WORKER_PATH, [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });

    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      worker.removeAllListeners();
      worker.kill();
      fn(value);
    };

    worker.once('message', (msg) => {
      if (msg && msg.ok) finish(resolve, msg.result);
      else finish(reject, new Error((msg && msg.error) || t('Export worker failed.')));
    });
    worker.once('error', (err) => finish(reject, err));
    worker.once('exit', (code) => {
      finish(reject, new Error(t('Export worker exited unexpectedly (code {code}).', { code })));
    });

    worker.send({ dataDir, guideId, format, options, outDir, globals, maxSteps, onlyStepIds, codeStyle, reviewDays, branding, language, task });
  });
}

/**
 * Export previews in one helper process that stays running between them
 * (core/export-worker.js keeps the decoded screenshots), one job at a time.
 * It ends after a minute without work.
 */
let previewWorker = null;
let previewQueue = Promise.resolve();
const PREVIEW_IDLE_MS = 60 * 1000;

function runPreviewInWorker(job) {
  stopWarming(job.guideId);
  const run = () => new Promise((resolve, reject) => {
    if (!previewWorker) {
      const worker = fork(WORKER_PATH, [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      worker.on('exit', () => { if (previewWorker?.worker === worker) previewWorker = null; });
      worker.on('error', () => { if (previewWorker?.worker === worker) previewWorker = null; });
      previewWorker = { worker, idle: null };
    }
    const current = previewWorker;
    clearTimeout(current.idle);
    const done = (fn, value) => {
      current.worker.removeListener('message', onMessage);
      current.worker.removeListener('exit', onExit);
      // Waiting for work never keeps StepForge (or a test run) from ending.
      current.worker.unref();
      current.worker.channel?.unref?.();
      current.idle = setTimeout(() => current.worker.kill(), PREVIEW_IDLE_MS);
      current.idle.unref?.();
      fn(value);
    };
    const onMessage = (msg) => {
      if (msg && msg.ok) done(resolve, msg.result);
      else done(reject, new Error((msg && msg.error) || t('Export worker failed.')));
    };
    const onExit = (code) => done(reject, new Error(t('Export worker exited unexpectedly (code {code}).', { code })));
    current.worker.ref();
    current.worker.channel?.ref?.();
    current.worker.on('message', onMessage);
    current.worker.once('exit', onExit);
    current.worker.send({ ...job, task: 'export', keepAlive: true });
  });
  const result = previewQueue.then(run, run);
  previewQueue = result.catch(() => {});
  return result;
}

/**
 * Draw a guide's step images into the cache (core/render-cache.js) in the
 * background shortly after it's opened or edited, so the Export dialog's
 * preview and the export find them ready. One guide at a time, at the lowest
 * CPU priority; a newer edit, another guide, or an export of the guide stops
 * it (finished images stay cached). Resolves true when it finished.
 */
let warming = null; // { guideId, timer, worker, done }
const WARM_DELAY_MS = 1500;

function warmInBackground(job, { delay = WARM_DELAY_MS } = {}) {
  stopWarming();
  const state = { guideId: job.guideId, timer: null, worker: null, done: null };
  const finished = new Promise((resolve) => { state.done = resolve; });
  state.timer = setTimeout(() => {
    const worker = fork(WORKER_PATH, [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    state.worker = worker;
    worker.once('message', (msg) => state.done(Boolean(msg && msg.ok)));
    worker.on('error', () => state.done(false));
    worker.once('exit', () => {
      if (warming === state) warming = null;
      state.done(false);
    });
    worker.send({ ...job, task: 'warm' });
  }, delay);
  warming = state;
  return finished;
}

/** Stop drawing ahead (only for `guideId`, when given). */
function stopWarming(guideId = null) {
  if (!warming || (guideId && warming.guideId !== guideId)) return;
  clearTimeout(warming.timer);
  warming.worker?.kill();
  warming.done(false);
  warming = null;
}

module.exports = { runExportInWorker, runPreviewInWorker, warmInBackground, stopWarming };
