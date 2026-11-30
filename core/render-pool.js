'use strict';

const os = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { rememberPng } = require('./png');

/**
 * Draw every step's annotated screenshot and flowchart, and encode each as
 * PNG, on worker threads: in pure JavaScript this is nearly all of an
 * export's time, and one core per image instead of one for the whole guide
 * makes a long guide's export several times faster. The exporters pick the
 * results up through exporters/common.js.
 */

const bytes = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);

if (!isMainThread && workerData?.renderPool) {
  const { renderStepImage, renderFlowchartImage } = require('./renderast');
  const { encodePng } = require('./png');
  // Buffers arrive here as plain Uint8Arrays.
  const withBuffer = (image) => (image?.png ? { ...image, png: bytes(image.png) } : image);
  parentPort.on('message', ({ i, step, pixels, png }) => {
    try {
      step.image = withBuffer(step.image);
      step.flowchartImage = withBuffer(step.flowchartImage);
      const out = {};
      for (const [key, render] of [['img', renderStepImage], ['chart', renderFlowchartImage]]) {
        const raster = render(step);
        if (raster) out[key] = { width: raster.width, height: raster.height, png: png ? encodePng(raster) : null, data: pixels ? raster.data : null };
      }
      parentPort.postMessage({ i, out });
    } catch (error) {
      parentPort.postMessage({ i, error: error.message });
    }
  });
}

// A 4K screenshot takes about 200 MB while it is drawn and encoded.
const MEMORY_PER_THREAD = 256 * 1024 * 1024;

function threadCount(jobs) {
  // Leave one core for the rest of StepForge.
  return Math.max(1, Math.min(jobs, os.availableParallelism() - 1, Math.floor(os.freemem() / MEMORY_PER_THREAD)));
}

/**
 * Map stepId -> { img, chart } rasters, each already PNG-encoded. With
 * `pixels: false` the rasters keep only their size and PNG, for exports that
 * only write the PNG files (Markdown, Wiki.js, JSON), so a long guide's
 * pixels aren't all held at once. `png: false` skips the PNG, for exports
 * that only draw the pixels (PDF, GIF).
 */
async function prerenderSteps(ast, { pixels = true, png = true } = {}) {
  // Largest first: one long scrolling capture can take as long as all the others together.
  const size = (step) => (step.image?.png?.length || 0) + (step.flowchartImage?.png?.length || 0);
  const steps = ast.steps.filter((step) => step.image || step.flowchartImage).sort((a, b) => size(b) - size(a));
  const results = new Map();
  if (steps.length < 2) return results;
  let next = 0;
  await Promise.all(Array.from({ length: threadCount(steps.length) }, () => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { renderPool: true } });
    const take = () => {
      if (next >= steps.length) { worker.terminate().then(resolve, resolve); return; }
      const i = next++;
      const { image, annotations, focusedView, flowchartImage } = steps[i];
      worker.postMessage({ i, step: { image, annotations, focusedView, flowchartImage }, pixels, png });
    };
    worker.on('message', ({ i, out, error }) => {
      if (error) { next = steps.length; worker.terminate(); reject(new Error(error)); return; }
      const rasters = {};
      for (const [key, r] of Object.entries(out)) {
        rasters[key] = { width: r.width, height: r.height, data: r.data && bytes(r.data) };
        if (r.png) rememberPng(rasters[key], bytes(r.png));
      }
      results.set(steps[i].stepId, rasters);
      take();
    });
    worker.once('error', (error) => { next = steps.length; worker.terminate(); reject(error); });
    take();
  })));
  return results;
}

module.exports = { prerenderSteps, threadCount };
