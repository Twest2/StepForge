'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { rememberPng, decodePng, pngBands, assemblePng } = require('./png');
const { readImageSize } = require('./image-format');
const { renderKey, sha256, readCached, writeCached, pruneCache } = require('./render-cache');

/**
 * Every step's finished image for an export, made on all cores: worker
 * threads decode each screenshot to pixels, draw its annotations and focused
 * view, then encode the PNG in bands of rows, so even one huge scrolling
 * capture or flowchart spreads over every thread. Finished PNGs are kept in
 * core/render-cache.js; an image drawn before is just read back. The
 * exporters pick the results up through exporters/common.js.
 */

const bytes = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
const shared = (data) => {
  const sab = new SharedArrayBuffer(data.length);
  new Uint8Array(sab).set(data);
  return sab;
};

if (!isMainThread && workerData?.renderPool) {
  const { drawStep } = require('./renderast');
  const { encodeBand, isOpaque } = require('./png');
  const { sniffImageFormat, getImageCodec } = require('./image-format');
  const jobs = {
    async render({ source, raster, annotations, focusedView }) {
      let base;
      if (raster) base = { width: raster.width, height: raster.height, data: bytes(raster.data) };
      else if (sniffImageFormat(bytes(source)) === 'png') base = decodePng(bytes(source));
      else base = await getImageCodec().decodeToRaster(bytes(source));
      const out = drawStep(base, { annotations, focusedView });
      return { width: out.width, height: out.height, sab: shared(out.data), opaque: isOpaque(out.data) };
    },
    band({ sab, width, opaque, y0, y1, last }) {
      return encodeBand(Buffer.from(sab), width, opaque, y0, y1, last);
    },
    decode({ png }) {
      return { sab: shared(decodePng(bytes(png)).data) };
    },
  };
  parentPort.on('message', async ({ id, type, ...job }) => {
    // A thread has its own codec (and on Linux its own helper process), which must end first.
    if (type === 'close') {
      await getImageCodec()?.close();
      parentPort.postMessage({ closed: true });
      return;
    }
    try {
      parentPort.postMessage({ id, result: await jobs[type](job) });
    } catch (error) {
      parentPort.postMessage({ id, error: error.message });
    }
  });
}

// A 4K screenshot takes about 200 MB while it is drawn.
const MEMORY_PER_THREAD = 256 * 1024 * 1024;

function threadCount(jobs) {
  // Leave one core for the rest of StepForge.
  return Math.max(1, Math.min(jobs, os.availableParallelism() - 1, Math.floor(os.freemem() / MEMORY_PER_THREAD)));
}

/** Threads taking jobs from one queue; `urgent` jobs go first. */
function createPool(size) {
  const queue = [];
  const idle = [];
  const busy = new Map(); // worker -> job
  let seq = 0;
  let failed = null;
  const fail = (error) => {
    failed = failed || error;
    for (const job of [...busy.values(), ...queue.splice(0)]) job.reject(failed);
    busy.clear();
  };
  const pump = () => {
    while (!failed && idle.length && queue.length) {
      const worker = idle.pop();
      const job = queue.shift();
      busy.set(worker, job);
      worker.postMessage(job.msg);
    }
  };
  // Threads start with the first job: an export drawn before needs none.
  let workers = null;
  // Each thread is listed as soon as it starts, so close() reaches it even if a later one fails to.
  const start = () => {
    workers = [];
    for (let i = 0; i < size; i += 1) {
      const worker = new Worker(__filename, { workerData: { renderPool: true } });
      worker.on('message', ({ closed, error, result }) => {
        if (closed) return;
        const job = busy.get(worker);
        busy.delete(worker);
        idle.push(worker);
        if (error) job?.reject(new Error(error));
        else job?.resolve(result);
        pump();
      });
      worker.once('error', fail);
      worker.once('exit', (code) => { if (code !== 0) fail(new Error(`Image worker stopped (code ${code}).`)); });
      workers.push(worker);
      idle.push(worker);
    }
  };
  return {
    get failed() { return failed; },
    run(msg, urgent = false) {
      if (failed) return Promise.reject(failed);
      if (!workers) start();
      return new Promise((resolve, reject) => {
        const job = { msg: { ...msg, id: ++seq }, resolve, reject };
        if (urgent) queue.unshift(job); else queue.push(job);
        pump();
      });
    },
    /** Idle threads don't keep a process running. */
    hold(held) {
      for (const worker of workers || []) worker[held ? 'ref' : 'unref']();
    },
    close() {
      failed = failed || new Error('Image workers closed.');
      return Promise.all((workers || []).map((worker) => new Promise((resolve) => {
        if (worker.threadId === -1) return resolve(); // already gone
        worker.ref();
        worker.on('message', ({ closed }) => { if (closed) resolve(); });
        worker.once('exit', resolve);
        worker.postMessage({ type: 'close' });
      }).then(() => worker.terminate())));
    },
  };
}

/** A finished image whose pixels, when not given, are decoded from its PNG the first time an exporter reads them. */
function finishedRaster(width, height, png, pixels) {
  const raster = { width, height };
  // Exporters read data[i] in pixel loops, so it becomes a plain property, never a getter call per pixel.
  const set = (data) => Object.defineProperty(raster, 'data', { value: data, enumerable: true, writable: true });
  if (pixels) set(pixels);
  else Object.defineProperty(raster, 'data', { enumerable: true, configurable: true, get: () => { const { data } = decodePng(png); set(data); return data; } });
  rememberPng(raster, png);
  return raster;
}

async function renderOne(pool, item, { pixels, cacheDir }) {
  const { image, annotations, focusedView } = item;
  const source = image.raster ? null : (image.png || await fs.promises.readFile(image.absPath));
  const key = renderKey(image.sourceId || sha256(source), annotations, focusedView);
  const cached = await readCached(cacheDir, key);
  if (cached) {
    const { width, height } = readImageSize(cached);
    const data = pixels ? Buffer.from((await pool.run({ type: 'decode', png: cached })).sab) : null;
    return finishedRaster(width, height, cached, data);
  }
  const { width, height, sab, opaque } = await pool.run({ type: 'render', source, raster: image.raster, annotations, focusedView });
  const bands = pngBands(height);
  const encoded = await Promise.all(bands.map(([y0, y1], i) => pool.run({ type: 'band', sab, width, opaque, y0, y1, last: i === bands.length - 1 }, true)));
  const png = assemblePng(width, height, opaque, encoded.map((band) => ({ ...band, deflated: bytes(band.deflated) })));
  await writeCached(cacheDir, key, png);
  return finishedRaster(width, height, png, pixels ? Buffer.from(sab) : null);
}

/**
 * Map stepId -> { img, chart }: each step's screenshot (or flowchart in its
 * place) and flowchart block, finished, with its PNG known to encodePng.
 * `pixels: true` decodes every image's pixels ahead too, for exports that
 * draw every one (GIF); otherwise an image's pixels are decoded when read.
 */
async function prerenderSteps(ast, { pixels = false, cacheDir = null } = {}) {
  const items = [];
  for (const step of ast.steps) {
    if (step.image) items.push({ step, slot: 'img', image: step.image, annotations: step.annotations, focusedView: step.focusedView });
    if (step.flowchartImage) items.push({ step, slot: 'chart', image: step.flowchartImage, annotations: [], focusedView: { enabled: false } });
  }
  const results = new Map();
  if (!items.length) return results;
  // Largest first: one long capture can take as long as all the others.
  const area = (item) => (item.image.width || 0) * (item.image.height || 0);
  items.sort((a, b) => area(b) - area(a));
  const pool = createPool(threadCount(items.reduce((n, item) => n + pngBands(item.image.height || 1).length, 0)));
  try {
    await Promise.all(items.map(async (item) => {
      const raster = await renderOne(pool, item, { pixels, cacheDir });
      results.set(item.step.stepId, { ...results.get(item.step.stepId), [item.slot]: raster });
    }));
  } finally {
    await pool.close();
  }
  await pruneCache(cacheDir);
  return results;
}

// Library cards share two threads, closed once no card has been drawn for a while.
const CARD_IDLE_MS = 30 * 1000;
const cards = { pool: null, running: 0, idle: null };

/**
 * One screenshot with its annotations and focused view, as RGBA pixels, drawn
 * off the calling thread. `source` is the stored PNG or WebP file's bytes.
 */
async function renderCard({ source, annotations, focusedView }) {
  clearTimeout(cards.idle);
  if (!cards.pool || cards.pool.failed) {
    void cards.pool?.close(); // one crashed thread fails the pool; end the others too
    cards.pool = createPool(Math.max(1, Math.min(2, os.availableParallelism() - 1)));
  }
  const { pool } = cards;
  cards.running += 1;
  try {
    const job = pool.run({ type: 'render', source, annotations, focusedView });
    pool.hold(true);
    const { width, height, sab } = await job;
    // A card shows the top 16:9 only, which matters for a long scrolling capture.
    const rows = Math.min(height, Math.ceil(width * 9 / 16));
    // Shared memory can't be sent to the window, so hand back a copy.
    return { width, height: rows, data: Buffer.from(new Uint8Array(sab, 0, width * rows * 4)) };
  } finally {
    cards.running -= 1;
    if (!cards.running) {
      cards.pool.hold(false);
      cards.idle = setTimeout(() => { void cards.pool.close(); cards.pool = null; }, CARD_IDLE_MS);
      cards.idle.unref?.();
    }
  }
}

module.exports = { prerenderSteps, renderCard, threadCount };
