'use strict';

const { GuideStore } = require('./store');
const { buildRenderAst } = require('./renderast');
const { runExport } = require('../exporters');
const crypto = require('node:crypto');
const { prepareExportImages, getImageCodec } = require('./image-format');
const { qualityFindings } = require('./quality');
const { stepNumberMap } = require('./step-outline');

/**
 * Entry point for the export helper process (forked via
 * app/export-runner.js). Runs one export job — building the render AST and
 * invoking the exporter — off the main process so a large guide's PDF/DOCX/
 * etc. rendering never blocks the UI.
 */

/**
 * The preview worker stays running while the Export dialog is open, so it
 * keeps decoded screenshots (most of a preview's time) by their bytes' hash:
 * an edited screenshot has new bytes, so nothing goes stale.
 */
const decoded = new Map(); // sha1 of the input -> decoded PNG, oldest first
const DECODED_LIMIT = 64;
function cachingCodec(codec) {
  if (!codec) return codec;
  return {
    ...codec,
    decodeToPng: async (input) => {
      const key = crypto.createHash('sha1').update(input).digest('hex');
      if (decoded.has(key)) return decoded.get(key);
      const png = await codec.decodeToPng(input);
      decoded.set(key, png);
      if (decoded.size > DECODED_LIMIT) decoded.delete(decoded.keys().next().value);
      return png;
    },
  };
}

// The preview worker outlives its jobs; it still ends with StepForge.
process.on('disconnect', () => process.exit(0));

process.on('message', async (job) => {
  let payload;
  try {
    const { dataDir, guideId, format, options, outDir, globals, maxSteps, onlyStepIds = null, codeStyle, reviewDays, branding, language, task = 'export', keepAlive = false } = job;
    if (!['export', 'quality', 'title'].includes(task)) throw new Error('Unknown render task.');
    const store = new GuideStore(dataDir);
    // Decode stored screenshots in the worker through the shared codec.
    const codec = keepAlive ? cachingCodec(getImageCodec()) : getImageCodec();
    const images = task === 'export' ? await prepareExportImages(store, guideId, { maxSteps, onlyStepIds, codec }) : null;
    const ast = buildRenderAst(store, guideId, { globals, maxSteps, onlyStepIds, codeStyle, reviewDays, branding, images, language });
    let result;
    if (task === 'quality') {
      const steps = store.listSteps(guideId);
      result = qualityFindings(ast, stepNumberMap(store.getGuide(guideId).stepsOrder.map(id => steps.get(id)).filter(Boolean)));
    } else if (task === 'title') result = ast.guide.title;
    else result = runExport(format, ast, outDir, options || {});
    payload = { ok: true, result };
  } catch (err) {
    payload = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  // A one-off job's process ends with it; the preview worker waits for the next.
  if (job && job.keepAlive) process.send(payload);
  else process.send(payload, () => process.exit(payload.ok ? 0 : 1));
});
