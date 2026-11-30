'use strict';

const { GuideStore } = require('./store');
const { buildRenderAst } = require('./renderast');
const { runExport } = require('../exporters');
const { prepareExportImages, getImageCodec } = require('./image-format');
const { qualityFindings } = require('./quality');
const { stepNumberMap } = require('./step-outline');
const { prerenderSteps } = require('./render-pool');
const { renderCacheDir } = require('./render-cache');
const { previewView } = require('./export-preview');
const os = require('node:os');

/**
 * Entry point for the export helper process (forked via
 * app/export-runner.js). Runs one export job — building the render AST and
 * invoking the exporter — off the main process so a large guide's PDF/DOCX/
 * etc. rendering never blocks the UI.
 */

// The preview worker outlives its jobs; it still ends with StepForge.
process.on('disconnect', () => process.exit(0));

process.on('message', async (job) => {
  let payload;
  try {
    const { dataDir, guideId, format, options, outDir, globals, maxSteps, onlyStepIds = null, codeStyle, reviewDays, branding, language, task = 'export', preview = null } = job;
    if (!['export', 'quality', 'title', 'warm'].includes(task)) throw new Error('Unknown render task.');
    // Drawing ahead in the background yields the CPU to everything else; its threads and helpers inherit this.
    if (task === 'warm') { try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* not allowed here */ } }
    const store = new GuideStore(dataDir);
    const cacheDir = renderCacheDir(dataDir);
    const build = (images) => buildRenderAst(store, guideId, { globals, maxSteps, onlyStepIds, codeStyle, reviewDays, branding, images, language });
    const prepare = (screenshots) => prepareExportImages(store, guideId, { maxSteps, onlyStepIds, codec: getImageCodec(), screenshots, cacheDir });
    // Flowcharts are drawn first (the guide needs their size); screenshots are decoded as they're drawn, below.
    let ast = build(task === 'export' || task === 'warm' ? await prepare(false) : null);
    let result;
    if (task === 'quality') {
      const steps = store.listSteps(guideId);
      result = qualityFindings(ast, stepNumberMap(store.getGuide(guideId).stepsOrder.map(id => steps.get(id)).filter(Boolean)));
    } else if (task === 'title') result = ast.guide.title;
    else if (task === 'warm') result = (await prerenderSteps(ast, { cacheDir })).size;
    else {
      try {
        // GIF draws every frame from the pixels, so it gets them decoded ahead, on the threads.
        ast.prerendered = await prerenderSteps(ast, { pixels: format === 'gif', cacheDir });
      } catch {
        // Without the threads, the exporter draws each image itself (and reports a real drawing error).
        ast = build(await prepare(true));
      }
      result = runExport(format, ast, outDir, options || {});
      // Confluence's folder holds the Word file its import reads; that's what the preview draws.
      if (preview) result = { ...result, view: previewView(format === 'confluence' ? result.file : (result.previewFile || result.file), preview) };
    }
    payload = { ok: true, result };
  } catch (err) {
    payload = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  // A one-off job's process ends with it; the preview worker waits for the next.
  if (job && job.keepAlive) process.send(payload);
  else process.send(payload, () => process.exit(payload.ok ? 0 : 1));
});
