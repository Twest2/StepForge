'use strict';

const fs = require('node:fs');
const path = require('node:path');
const openAI = require('./openai-compatible');

const {
  buildCaptureTitle,
  textAtPoint,
  isAutomaticCaptureTitle,
  clickKindOf,
  isPasswordField,
  isInputField,
  normalizeOllamaHost,
  validateOllamaHost,
  normalizeAiPatch,
  normalizeGuidePatch,
  buildAiPrompt,
  buildGuideAiPrompt,
  applyAiPatchToStep,
  applyGuidePatch,
  normalizeWhitespace,
  parseAiJson,
} = require('../core/text-intel');
const { renderScreenshotForAi } = require('../core/ai-image');
const { rasterToPng } = require('../core/image-format');
const { usablePlaceholders, substitutePlaceholders } = require('../core/ai-placeholders');
const { buildOrganizePrompt, planOrganize } = require('../core/ai-organize');
const { buildBrandCssPrompt, normalizeBrandCss } = require('../core/ai-brand-css');
const { buildFlowchartPrompt, parseFlowchart } = require('../core/ai-flowchart');
const { parentMap, stepNumberMap } = require('../core/step-outline');
const { systemPlaceholders } = require('../core/placeholders');
const { OcrPool, defaultSize: ocrPoolSize } = require('./ocr-pool');
const { CLICK_AREA } = require('./hook-shots');
const { t } = require('../core/ui-text');
const { normalizeAiTemperature } = require('../core/settings');

// Workers reading the text around clicks, and how long they stay idle.
const CLICK_READERS = Math.min(4, ocrPoolSize());
const CLICK_READERS_IDLE_MS = 10 * 60 * 1000;

// Brand CSS requests aren't for a guide; ai:cancel stops them by this id.
const BRAND_CSS_REQUEST = 'branding-css';

// The parts of the screen read for a click, in screen points: a small one
// first, read best and fastest, then a wide one when the text goes on past it.
const OCR_NEAR = { width: 200, height: 30 };
const OCR_WIDE = CLICK_AREA;
// Small interface text is misread at its own size ("v1.8.8" as "Vi.s.8").
const OCR_PIXELS_PER_POINT = 3;
// Tesseract's page modes. One block of text copes with the borders of buttons;
// text anywhere finds words that mode misses, so it's asked when the first is
// less sure than this.
const OCR_BLOCK = '6';
const OCR_SPARSE = '11';
const OCR_SURE = 90;

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function modelLooksVisionCapable(model) {
  const clean = normalizeWhitespace(model).toLowerCase();
  if (!clean) return false;
  return clean.includes('vision')
    || clean.includes('llava')
    || clean.includes('gemma4')
    || /(^|[^a-z0-9])qwen[23](?:\.[0-9]+)?-?vl([^a-z0-9]|$)/.test(clean);
}

let createWorkerImpl = null;
function loadCreateWorker() {
  if (createWorkerImpl) return createWorkerImpl;
  // OCR is optional at startup; lazy-load it so the app can still boot when
  // the dependency has not been installed yet.
  // eslint-disable-next-line global-require
  ({ createWorker: createWorkerImpl } = require('tesseract.js'));
  return createWorkerImpl;
}

class TextIntelService {
  constructor({
    store,
    settings,
    getWindow = () => null,
    dataDir,
    fetchImpl = global.fetch,
    screenApi = null,
    windowContextProvider = null,
    safeStorage = null,
    // The language StepForge's interface shows (core/i18n.js); AI writes in it.
    getInterfaceLanguage = () => 'en',
    // The interface translator (core/i18n.js): capture titles are built in
    // the interface language. Without one they are English.
    translate = null,
  }) {
    this.store = store;
    this.settings = settings;
    this.getInterfaceLanguage = getInterfaceLanguage;
    this.translate = translate || undefined;
    this.getWindow = getWindow;
    this.dataDir = dataDir;
    this.aiKeys = new openAI.AiKeyStore(store?.settingsDir || dataDir, safeStorage, settings?.managed?.key);
    this.fetch = fetchImpl;
    this.screen = screenApi;
    // OS-specific foreground-window/element detection is a platform adapter.
    // This code no longer branches on process.platform; the factory selects it.
    this.windowContext = windowContextProvider
      || require('./platform').createWindowContextProvider();
    // Workers start one at a time: the first ones unpack the language data
    // into the same cache file, and starting them together races on it.
    this.workerStarts = Promise.resolve();
    // Whole screenshots (checking for private details) are read by several
    // workers side by side.
    this.readers = new OcrPool({ start: () => this.startWorker({ tessedit_pageseg_mode: '3' }) });
    // The text around each click, for its step title. Up to four workers, so
    // quick clicks are read side by side instead of waiting for each other: a
    // busy line can take a second to read. They stay running through pauses
    // in a recording (each takes ~0.3 s to start).
    this.clickReaders = new OcrPool({ start: () => this.startWorker(), size: CLICK_READERS, idleMs: CLICK_READERS_IDLE_MS });
    this.ocrDataDir = path.join(dataDir, 'ocr', 'eng');
    this.modelCapabilityCache = new Map();
    // In-flight AI request controllers, grouped by guide, so closing a guide
    // (or quitting) can cancel outstanding requests instead of leaving them
    // to resolve against stale data.
    this.inflight = new Set();
    // Bounded concurrency for AI network calls.
    this.maxConcurrent = 2;
    this.activeCount = 0;
    this.waitQueue = [];
  }

  aiNetworkOptions() {
    const ai = this.settings.get('ai') || {};
    const timeoutMs = Number.isFinite(ai.timeoutMs) && ai.timeoutMs > 0 ? ai.timeoutMs : 60000;
    const maxImageBytes = Number.isFinite(ai.maxImageBytes) && ai.maxImageBytes > 0
      ? ai.maxImageBytes
      : 12 * 1024 * 1024;
    return {
      attachScreenshots: ai.attachScreenshots !== false,
      timeoutMs,
      maxImageBytes,
    };
  }

  // The configured Ollama endpoint, or a clear error for one that isn't a URL.
  resolveHost(host) {
    const result = validateOllamaHost(host);
    if (!result.ok) {
      const err = new Error(result.reason);
      err.code = 'STEPFORGE_AI_HOST_BLOCKED';
      throw err;
    }
    return result.host;
  }

  // fetch with a hard deadline and cooperative cancellation. Every AI network
  // call goes through here so a dead endpoint can never hang the UI.
  async fetchJson(url, { method = 'GET', body = null, guideId = null, headers = {}, parseBody = false } = {}) {
    const { timeoutMs } = this.aiNetworkOptions();
    const controller = new AbortController();
    if (guideId) controller._guideId = guideId;
    this.inflight.add(controller);
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    try {
      const res = await this.fetch(url, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        redirect: 'error',
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (parseBody) {
        // Read the whole body, error replies too, while the deadline still
        // applies: a server that stalls mid-reply then times out.
        const text = await res.text();
        return { ok: res.ok, status: res.status, text: async () => text, json: async () => JSON.parse(text) };
      }
      return res;
    } catch (err) {
      if (controller.signal.aborted) {
        // The abort reason distinguishes an explicit cancel from a timeout.
        const reasonMsg = controller.signal.reason && controller.signal.reason.message;
        const cancelled = reasonMsg === 'cancelled';
        const wrapped = new Error(cancelled ? t('AI request cancelled.') : t('AI request timed out.'));
        wrapped.code = 'STEPFORGE_AI_ABORTED';
        throw wrapped;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      this.inflight.delete(controller);
    }
  }

  // Cancel in-flight AI requests, optionally scoped to one guide.
  cancelInflight(guideId = null) {
    for (const controller of [...this.inflight]) {
      if (!guideId || controller._guideId === guideId) {
        try { controller.abort(new Error('cancelled')); } catch { /* already settled */ }
        this.inflight.delete(controller);
      }
    }
  }

  // Bounded-concurrency gate for AI network work.
  async withConcurrency(fn) {
    if (this.activeCount >= this.maxConcurrent) {
      await new Promise((resolve) => this.waitQueue.push(resolve));
    }
    this.activeCount += 1;
    try {
      return await fn();
    } finally {
      this.activeCount -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  async shutdown() {
    this.cancelInflight();
    await Promise.all([this.readers.stop(), this.clickReaders.stop()]);
  }

  ensureLangData() {
    const packageDir = path.dirname(require.resolve('@tesseract.js-data/eng/package.json'));
    const source = path.join(packageDir, '4.0.0_best_int', 'eng.traineddata.gz');
    const targetDir = this.ocrDataDir;
    const target = path.join(targetDir, 'eng.traineddata.gz');
    if (!fs.existsSync(target)) {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(source, target);
    }
    return targetDir;
  }

  startWorker(parameters = {}) {
    const started = this.workerStarts.then(async () => {
      const workerFactory = loadCreateWorker();
      const langPath = this.ensureLangData();
      const worker = await workerFactory('eng', 1, {
        langPath,
        // Keep the unpacked language cache with the language data, not in
        // whatever folder StepForge was started from.
        cachePath: langPath,
      });
      await worker.setParameters({
        preserve_interword_spaces: '1',
        ...parameters,
      });
      return worker;
    });
    this.workerStarts = started.catch(() => {});
    return started;
  }

  /**
   * Every line of text in an image (PNG or PPM), with each word's box in the
   * image's pixels: [{ words: [{ text, bbox: { x0, y0, x1, y1 } }] }]. Used
   * to find private details (app/redaction.js). The text is looked for
   * anywhere on the page; Tesseract's default reads the image as one block
   * of text and misses most of a busy screen.
   */
  async readLines(image) {
    const result = await this.readers.run((worker) => worker.recognize(image, {}, { blocks: true, text: false }));
    return this.linesOf(result);
  }

  linesOf(result) {
    return (result?.data?.blocks || [])
      .flatMap((block) => (block.paragraphs || []).flatMap((paragraph) => paragraph.lines || []))
      .map((line) => ({ words: (line.words || []).map((word) => ({ text: String(word.text || ''), confidence: word.confidence, bbox: word.bbox })) }));
  }

  cropRectForPoint(frame, clickPos, { width, height }) {
    if (!frame || !frame.size) return null;
    const bounds = frame.display?.bounds || { x: 0, y: 0, width: frame.size.width, height: frame.size.height };
    const scaleX = frame.size.width / bounds.width;
    const scaleY = frame.size.height / bounds.height;
    const point = clickPos || {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    };
    const centerX = (point.x - bounds.x) * scaleX;
    const centerY = (point.y - bounds.y) * scaleY;
    const rectW = Math.max(1, Math.round(width * scaleX));
    const rectH = Math.max(1, Math.round(height * scaleY));
    const rect = {
      x: Math.round(centerX - rectW / 2),
      y: Math.round(centerY - rectH / 2),
      width: rectW,
      height: rectH,
    };
    rect.x = clamp(rect.x, 0, Math.max(0, frame.size.width - rect.width));
    rect.y = clamp(rect.y, 0, Math.max(0, frame.size.height - rect.height));
    rect.width = clamp(rect.width, 1, frame.size.width);
    rect.height = clamp(rect.height, 1, frame.size.height);
    return rect;
  }

  /** The text that was clicked, read from the screenshot: see textAtPoint. */
  async ocrAroundClick(frame, clickPos, windowBounds = null) {
    if (!frame || !(frame.clickArea || frame.image) || !clickPos) return { text: '' };
    try {
      let near = await this.readAtClick(frame, clickPos, OCR_NEAR, OCR_BLOCK, windowBounds);
      if (near.confidence < OCR_SURE) {
        const again = await this.readAtClick(frame, clickPos, OCR_NEAR, OCR_SPARSE, windowBounds);
        if (again.confidence > near.confidence) near = again;
      }
      if (near.text && !near.cut) return { text: near.text };
      const wide = await this.readAtClick(frame, clickPos, OCR_WIDE, OCR_BLOCK, windowBounds);
      // The wide picture is read less well: it counts only if it shows more.
      return { text: wide.text.length > near.text.length ? wide.text : near.text };
    } catch {
      return { text: '' };
    }
  }

  async readAtClick(frame, clickPos, area, mode, windowBounds) {
    // The hook's picture of the click has no pointer over the text.
    const clean = frame.clickArea;
    const source = clean
      ? { size: clean.size, display: { bounds: { x: 0, y: 0, width: clean.size.width / clean.scale, height: clean.size.height / clean.scale } } }
      : frame;
    const at = clean ? { x: clean.x / clean.scale, y: clean.y / clean.scale } : clickPos;
    const bounds = source.display?.bounds || { x: 0, y: 0, width: source.size.width, height: source.size.height };
    const scale = source.size.width / bounds.width;
    const rect = this.cropRectForPoint(source, at, area);
    const zoom = Math.max(1, OCR_PIXELS_PER_POINT / scale);
    let image = (clean || frame).image.crop(rect);
    if (zoom > 1) image = image.resize({ width: Math.round(rect.width * zoom), quality: 'best' });
    const png = image.toPNG();
    const result = await this.clickReaders.run(async (worker) => {
      await worker.setParameters({ tessedit_pageseg_mode: mode });
      return worker.recognize(png, {}, { blocks: true, text: false });
    });
    const x = ((at.x - bounds.x) * scale - rect.x) * zoom;
    return textAtPoint(this.linesOf(result), {
      x,
      y: ((at.y - bounds.y) * (source.size.height / bounds.height) - rect.y) * zoom,
    }, {
      scale: scale * zoom,
      width: rect.width * zoom,
      within: windowBounds && {
        x0: x + (windowBounds.x - clickPos.x) * scale * zoom,
        x1: x + (windowBounds.x + windowBounds.width - clickPos.x) * scale * zoom,
      },
    });
  }

  async collectForegroundWindowContext(osPoint = null) {
    try {
      return await this.windowContext.collect(osPoint);
    } catch {
      // best effort only
      return { appName: '', windowTitle: '' };
    }
  }


  async buildCaptureTitle({ mode, frame, clickPos, clickMeta = null }) {
    const ctx = await this.buildCaptureContext({ mode, frame, clickPos, clickMeta });
    return ctx.title;
  }

  async buildCaptureContext({ mode, frame, clickPos, clickMeta = null }) {
    // Use window context pre-captured by the click watcher when available.
    // This avoids starting the Windows helper for every capture.
    const fastContext = clickMeta?.windowContext || null;
    const [metadata, ocr] = await Promise.all([
      fastContext
        ? Promise.resolve(fastContext)
        : this.collectForegroundWindowContext(clickMeta?.osPoint || null),
      this.ocrAroundClick(frame, clickPos, clickMeta?.windowBounds),
    ]);
    const isPassword = isPasswordField(metadata);
    // Never keep what someone typed: only the field's name.
    const safeOcr = isPassword || isInputField(metadata) || /^search/i.test(metadata.elementRole || '') ? '' : (ocr.text || '');
    const clickKind = clickKindOf(clickMeta);
    const title = buildCaptureTitle({ mode, metadata, ocrText: safeOcr, clickKind, t: this.translate });
    return {
      title,
      captureMetadata: {
        ocrText: safeOcr,
        windowTitle: metadata.windowTitle || '',
        appName: metadata.appName || '',
        elementLabel: isPassword ? 'Password' : (metadata.elementLabel || ''),
        elementRole: metadata.elementRole || '',
        elementIsPassword: Boolean(isPassword),
        parentTabTitle: metadata.parentTabTitle || '',
        inTitleBar: Boolean(metadata.inTitleBar),
        elementAutomationId: metadata.elementAutomationId || '',
        clickKind,
        mode,
      },
    };
  }

  aiEnabled() {
    return Boolean(this.settings.get('ai.enabled'));
  }

  aiConfig(override = null) {
    const stored = this.settings.get('ai') || {};
    const merged = override ? {
      ...stored,
      ...override,
      ollama: {
        ...(stored.ollama || {}),
        ...(override.ollama || {}),
      },
      openai: { ...(stored.openai || {}), ...(override.openai || {}) },
    } : stored;
    return {
      ...merged,
      enabled: override && Object.prototype.hasOwnProperty.call(override, 'enabled')
        ? Boolean(override.enabled)
        : Boolean(stored.enabled),
      ollama: {
        host: normalizeOllamaHost(merged.ollama?.host || ''),
        model: normalizeWhitespace(merged.ollama?.model || ''),
      },
      // An unsaved choice in Settings (override) is tested before it's saved.
      temperature: normalizeAiTemperature(override && override.temperature !== undefined ? override.temperature : stored.temperature),
    };
  }

  /**
   * Test connection for an OpenAI-compatible server: a real (tiny) chat
   * request, since many servers have no model list to check against. The
   * server's model list, when it has one, fills the Model suggestions and
   * explains a model name it doesn't know. A failure comes with `diagnosis`:
   * the AiServerError fields, plus `suggestion` (a listed model that the
   * name probably means) and `models`.
   */
  async testOpenAiConnection(config) {
    let host;
    let model;
    let apiKey = '';
    try {
      host = openAI.baseUrl(config.openai?.baseUrl);
      model = normalizeWhitespace(config.openai?.model);
      if (!model) throw new Error(t('Enter the model name your server expects.'));
      // A key typed in Settings but not saved yet is tried as is; otherwise the saved one.
      apiKey = config.openai.apiKey || this.aiKeys.get(host);
    } catch (err) {
      return { ok: false, reason: err.message };
    }
    const { temperature } = config;
    try {
      await openAI.chat(this, { host, model, prompt: 'Reply with OK.', systemPrompt: 'This is a connection test.', apiKey, temperature });
    } catch (err) {
      if (!(err instanceof openAI.AiServerError)) return { ok: false, reason: err.message };
      const diagnosis = { kind: err.kind, status: err.status, serverMessage: err.serverMessage, detail: err.detail, url: err.url, temperature };
      let reason = err.message;
      // The key and the address work but the request was refused: the model
      // name is the likeliest cause when the server doesn't list that model.
      if (['forbidden', 'endpoint', 'model', 'server'].includes(err.kind)) {
        const models = await openAI.listModels(this, { host, apiKey });
        if (models?.length) {
          diagnosis.models = models;
          if (!models.includes(model)) {
            diagnosis.kind = 'model';
            diagnosis.suggestion = openAI.suggestModel(model, models);
            reason = diagnosis.suggestion
              ? t('The server has no model named “{model}”. Did you mean “{suggestion}”?', { model, suggestion: diagnosis.suggestion })
              : t('The server has no model named “{model}”. Choose one of the models it lists.', { model });
          }
        }
      }
      return { ok: false, reason, diagnosis };
    }
    const models = await openAI.listModels(this, { host, apiKey });
    return { ok: true, provider: 'openai', installed: true, host, model, models: models?.length ? models : [model], vision: Boolean(config.openai.vision), temperature };
  }

  async testAiConnection(override = null) {
    const config = this.aiConfig(override);
    if (config.provider === 'openai') {
      return this.testOpenAiConnection(config);
    }
    if (!config.ollama.host) {
      return { ok: false, reason: t('Set an Ollama host first.') };
    }
    let host;
    try {
      host = this.resolveHost(config.ollama.host);
    } catch (err) {
      return { ok: false, reason: err.message };
    }
    const tagsUrl = new URL('/api/tags', `${host.replace(/\/+$/, '')}/`);
    let res;
    try {
      res = await this.fetchJson(tagsUrl, { method: 'GET' });
    } catch (err) {
      return { ok: false, reason: err.message };
    }
    if (!res.ok) {
      return { ok: false, reason: t('Ollama check failed ({status})', { status: res.status }) };
    }
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models.map((model) => model.name).filter(Boolean) : [];
    const installed = config.ollama.model ? models.includes(config.ollama.model) : false;
    const vision = installed ? await this.modelSupportsVision({
      host,
      model: config.ollama.model,
    }) : false;
    return {
      ok: true,
      installed,
      vision,
      models,
      host,
      model: config.ollama.model,
    };
  }

  async modelCapabilities({ host, model }) {
    const normalizedHost = normalizeOllamaHost(host);
    const normalizedModel = normalizeWhitespace(model);
    if (!normalizedHost || !normalizedModel) return [];
    const cacheKey = `${normalizedHost}::${normalizedModel}`;
    if (this.modelCapabilityCache.has(cacheKey)) {
      return this.modelCapabilityCache.get(cacheKey);
    }
    const url = new URL('/api/show', `${normalizedHost.replace(/\/+$/, '')}/`);
    let capabilities = [];
    try {
      const response = await this.fetchJson(url, {
        method: 'POST',
        body: { model: normalizedModel },
      });
      if (response.ok) {
        const payload = await response.json();
        capabilities = Array.isArray(payload?.capabilities)
          ? payload.capabilities.map((cap) => normalizeWhitespace(cap).toLowerCase()).filter(Boolean)
          : [];
      }
    } catch {
      capabilities = [];
    }
    if (!capabilities.includes('vision') && modelLooksVisionCapable(normalizedModel)) {
      capabilities = [...capabilities, 'vision'];
    }
    this.modelCapabilityCache.set(cacheKey, capabilities);
    return capabilities;
  }

  async modelSupportsVision({ host, model }) {
    if (this.aiConfig().provider === 'openai') return Boolean(this.aiConfig().openai?.vision);
    const capabilities = await this.modelCapabilities({ host, model });
    return capabilities.includes('vision');
  }

  /**
   * The step's screenshot as the model should see it (blurs filled, marks
   * drawn, downscaled), base64-encoded, or '' when there is none or it is
   * over the size budget.
   */
  async screenshotForAi(guideId, step) {
    if (!step.image) return '';
    const imagePath = this.store.stepImagePath(guideId, step.stepId, 'working')
      || this.store.stepImagePath(guideId, step.stepId, 'original');
    let png = null;
    try {
      png = await renderScreenshotForAi(imagePath, step.annotations);
    } catch {
      return ''; // unreadable image: fall back to a text-only request
    }
    if (!png || png.length > this.aiNetworkOptions().maxImageBytes) return '';
    return png.toString('base64');
  }

  globalPlaceholders() {
    return typeof this.settings.getGlobalPlaceholders === 'function' ? this.settings.getGlobalPlaceholders() || {} : {};
  }

  /** Placeholders AI may write into this guide's text (see core/ai-placeholders.js). */
  placeholdersFor(guide) {
    return usablePlaceholders({ globals: this.globalPlaceholders(), guidePlaceholders: guide?.placeholders || {} });
  }

  /** Enabled AI settings with a resolved host, or { ok: false, reason }. */
  readyAiConfig() {
    const config = this.aiConfig();
    if (!config.enabled) return { ok: false, reason: t('Turn on AI in Settings first.') };
    if (config.provider === 'openai') {
      try {
        const host = openAI.baseUrl(config.openai?.baseUrl);
        const model = normalizeWhitespace(config.openai?.model);
        if (!model) throw new Error(t('Choose an OpenAI-compatible server and model in Settings → AI.'));
        return { ok: true, host, model, provider: 'openai' };
      } catch (err) {
        return { ok: false, reason: err.message };
      }
    }
    if (!config.ollama.host || !config.ollama.model) {
      return { ok: false, reason: t('Choose an Ollama host and model in Settings → AI.') };
    }
    try {
      return { ok: true, host: this.resolveHost(config.ollama.host), model: config.ollama.model, provider: 'ollama' };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  // Sends one prompt to the chosen provider: Ollama's /api/chat, or an
  // OpenAI-compatible server's /chat/completions (app/openai-compatible.js).
  // `temperature` null sends none, so the model uses its own default.
  async callOllama({ host, model, prompt, systemPrompt, images = [], guideId = null, provider = this.aiConfig().provider, temperature = this.aiConfig().temperature }) {
    if (provider === 'openai') return openAI.chat(this, { host, model, prompt, systemPrompt, images, guideId, apiKey: this.aiKeys.get(host), temperature });
    const url = new URL('/api/chat', `${host.replace(/\/+$/, '')}/`);
    const userMessage = { role: 'user', content: prompt };
    if (Array.isArray(images) && images.length) {
      userMessage.images = images;
    }
    const response = await this.withConcurrency(() => this.fetchJson(url, {
      method: 'POST',
      guideId,
      body: {
        model,
        stream: false,
        format: 'json',
        messages: [
          { role: 'system', content: systemPrompt },
          userMessage,
        ],
        ...(temperature === null ? {} : { options: { temperature } }),
      },
    }));
    if (!response.ok) {
      throw new Error(t('Ollama request failed ({status})', { status: response.status }));
    }
    const payload = await response.json();
    const content = payload?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error(t('Ollama returned an empty response'));
    }
    return content;
  }

  async generateStepPatch({
    guideId,
    stepId,
    target = 'all',
  }) {
    try {
      const ready = this.readyAiConfig();
      if (!ready.ok) return ready;
      const { host, model } = ready;
      const netOptions = this.aiNetworkOptions();

      const guide = this.store.getGuide(guideId);
      const step = this.store.getStep(guideId, stepId);
      if (!guide || !step) {
        return { ok: false, reason: t('Guide or step not found.') };
      }
      // Snapshot the revision now: AI generation is slow, and the user may
      // edit the step meanwhile. We save with this expectedRevision so a
      // response built from stale data cannot overwrite a newer user edit.
      const baseRevision = Number.isInteger(step.revision) ? step.revision : 0;

      // Only attach a screenshot when the user allows it and the model can
      // use it. It is rendered with blurs filled, so a model never sees what
      // the user hid.
      const visionModel = netOptions.attachScreenshots && step.image
        ? await this.modelSupportsVision({ host, model })
        : false;
      const screenshotBase64 = visionModel ? await this.screenshotForAi(guideId, step) : '';
      const screenshotAttached = Boolean(screenshotBase64);

      let captureContext = null;
      // Use stored capture metadata when available (best context, from capture time).
      // Fall back to re-running OCR on the stored image only when metadata is absent.
      if (step.captureMetadata) {
        const rawCandidate = buildCaptureTitle({
          mode: step.captureMetadata.mode || 'fullscreen',
          metadata: {
            windowTitle: step.captureMetadata.windowTitle,
            appName: step.captureMetadata.appName,
            elementLabel: step.captureMetadata.elementLabel,
            elementRole: step.captureMetadata.elementRole,
          },
          ocrText: step.captureMetadata.ocrText,
          t: this.translate,
        });
        captureContext = {
          ...step.captureMetadata,
          // Don't suggest a generic fallback title — leave it blank so AI generates from context.
          titleCandidate: isAutomaticCaptureTitle(rawCandidate) ? '' : rawCandidate,
        };
      } else if (step.image) {
        const imagePath = this.store.stepImagePath(guideId, stepId, 'working') || this.store.stepImagePath(guideId, stepId, 'original');
        if (imagePath && fs.existsSync(imagePath)) {
          const { nativeImage } = require('electron');
          // WebP screenshots go through the app's codec; nativeImage can't read them.
          let image = null;
          try {
            image = nativeImage.createFromBuffer(await rasterToPng(fs.readFileSync(imagePath)));
          } catch {
            image = null; // unreadable: the request goes out without window context
          }
          if (image && !image.isEmpty()) {
            const clickPoint = this.clickPointFromStep(step, image);
            const [metadata, ocr] = await Promise.all([
              this.collectForegroundWindowContext(),
              this.ocrAroundClick({ image, size: image.getSize(), display: { bounds: { x: 0, y: 0, width: image.getSize().width, height: image.getSize().height } } }, clickPoint),
            ]);
            const rawCandidate2 = buildCaptureTitle({
              mode: step.kind === 'image' ? 'fullscreen' : 'window',
              metadata,
              ocrText: ocr.text,
              t: this.translate,
            });
            captureContext = {
              ...metadata,
              ocrText: ocr.text,
              titleCandidate: isAutomaticCaptureTitle(rawCandidate2) ? '' : rawCandidate2,
              mode: step.kind === 'image' ? 'fullscreen' : 'content',
            };
          }
        }
      }

      const placeholders = this.placeholdersFor(guide);
      const { systemPrompt, prompt } = buildAiPrompt({
        target,
        guide,
        step,
        captureContext,
        screenshotAttached,
        placeholders,
        language: this.getInterfaceLanguage(),
      });

      const raw = await this.callOllama({
        provider: ready.provider,
        host,
        model,
        prompt,
        systemPrompt,
        images: screenshotAttached ? [screenshotBase64] : [],
        guideId,
      });
      const patch = normalizeAiPatch(raw);
      // Re-read the step: while generation ran, a capture auto-doc or another
      // background write may have advanced it. Apply the patch to the current
      // step and save with the original expected revision so a user edit made
      // during generation causes a conflict instead of a silent overwrite.
      let currentStep = step;
      try {
        currentStep = this.store.getStep(guideId, stepId) || step;
      } catch {
        currentStep = step;
      }
      const updated = applyAiPatchToStep(currentStep, patch, { target, guideTitle: guide.title, placeholders });
      let saved;
      try {
        saved = this.store.saveStep(guideId, updated, { expectedRevision: baseRevision });
      } catch (err) {
        if (err && err.code === 'STEPFORGE_REVISION_CONFLICT') {
          return { ok: false, reason: t('The step changed while AI was generating; nothing was overwritten.') };
        }
        throw err;
      }
      return { ok: true, step: saved, patch };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : 'AI generation failed.' };
    }
  }

  /**
   * Write the guide's own title and introduction from its steps. Run it after
   * the steps are written, so it summarizes their final text.
   */
  async generateGuidePatch({ guideId }) {
    try {
      const ready = this.readyAiConfig();
      if (!ready.ok) return ready;
      const guide = this.store.getGuide(guideId);
      if (!guide) return { ok: false, reason: t('Guide not found.') };
      const baseRevision = Number.isInteger(guide.revision) ? guide.revision : 0;
      const stepsMap = this.store.listSteps(guideId);
      const steps = [];
      const numbers = new Map();
      let top = 0;
      const childCounts = new Map();
      for (const id of guide.stepsOrder || []) {
        const step = stepsMap.get(id);
        if (!step || step.hidden) continue;
        let number;
        if (step.parentStepId && numbers.has(step.parentStepId)) {
          const n = (childCounts.get(step.parentStepId) || 0) + 1;
          childCounts.set(step.parentStepId, n);
          number = `${numbers.get(step.parentStepId)}.${n}`;
        } else {
          top += 1;
          number = String(top);
        }
        numbers.set(step.stepId, number);
        steps.push({ number, title: step.title, descriptionHtml: step.descriptionHtml });
      }
      const placeholders = this.placeholdersFor(guide);
      const { systemPrompt, prompt } = buildGuideAiPrompt({ guide, steps, placeholders, language: this.getInterfaceLanguage() });
      const raw = await this.callOllama({
        provider: ready.provider,
        host: ready.host,
        model: ready.model,
        prompt,
        systemPrompt,
        guideId,
      });
      const patch = normalizeGuidePatch(raw);
      const current = this.store.getGuide(guideId) || guide;
      let saved;
      try {
        saved = this.store.saveGuide(applyGuidePatch(current, patch, { placeholders }), { expectedRevision: baseRevision });
      } catch (err) {
        if (err && err.code === 'STEPFORGE_REVISION_CONFLICT') {
          return { ok: false, reason: t('The guide changed while AI was writing; nothing was overwritten.') };
        }
        throw err;
      }
      return { ok: true, guide: saved, patch };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : 'AI generation failed.' };
    }
  }

  /**
   * Write the whole guide's organizing pass: make steps substeps of earlier
   * ones and add placeholders for values that repeat, then put the
   * placeholders' tokens into every step's description and text blocks.
   * Order never changes, existing placeholders are never overwritten, and
   * only top-level steps are nested.
   */
  async organizeGuide({ guideId }) {
    try {
      const ready = this.readyAiConfig();
      if (!ready.ok) return ready;
      const guide = this.store.getGuide(guideId);
      if (!guide) return { ok: false, reason: t('Guide not found.') };
      const stepsMap = this.store.listSteps(guideId);
      const steps = (guide.stepsOrder || []).map((id) => stepsMap.get(id)).filter(Boolean);
      const parentOf = parentMap(steps);
      const globals = this.globalPlaceholders();
      const { systemPrompt, prompt } = buildOrganizePrompt({ steps, parentOf, placeholders: this.placeholdersFor(guide) });
      const raw = await this.callOllama({ provider: ready.provider, host: ready.host, model: ready.model, prompt, systemPrompt, guideId });
      const existingNames = [
        ...Object.keys(guide.placeholders || {}), ...Object.keys(globals), ...Object.keys(systemPlaceholders(guide)),
      ];
      const existingValues = this.placeholdersFor(guide).map((p) => p.value);
      const plan = planOrganize(raw, { steps, parentOf, existing: { names: existingNames, values: existingValues } });

      // Global placeholders live in settings; guide ones on the guide, and
      // every one goes there while an imported file locks the global list.
      const globalsLocked = this.settings.isLocked('placeholders');
      const newGlobal = plan.placeholders.filter((p) => p.scope === 'global' && !globalsLocked);
      const newGuide = plan.placeholders.filter((p) => !newGlobal.includes(p));
      if (newGlobal.length) {
        const fresh = this.globalPlaceholders();
        for (const p of newGlobal) if (!(p.name in fresh)) fresh[p.name] = { format: 'markdown', text: p.value };
        this.settings.setGlobalPlaceholders(fresh);
      }
      const latestGuide = this.store.getGuide(guideId);
      const nextGuide = {
        ...latestGuide,
        placeholders: { ...(latestGuide.placeholders || {}), ...Object.fromEntries(newGuide.map((p) => [p.name, p.value])) },
      };
      const placeholders = this.placeholdersFor(nextGuide);
      nextGuide.descriptionHtml = substitutePlaceholders(latestGuide.descriptionHtml, placeholders);
      try {
        this.store.saveGuide(nextGuide, { expectedRevision: latestGuide.revision });
      } catch (err) {
        if (err && err.code === 'STEPFORGE_REVISION_CONFLICT') {
          return { ok: false, reason: t('The guide changed while AI was organizing it; nothing was overwritten.') };
        }
        throw err;
      }

      // One save per step: its new parent and its text with placeholder tokens.
      let nested = 0;
      for (const step of steps) {
        const latest = this.store.getStep(guideId, step.stepId);
        const next = {
          ...latest,
          descriptionHtml: substitutePlaceholders(latest.descriptionHtml, placeholders),
          textBlocks: (latest.textBlocks || []).map((b) => ({ ...b, descriptionHtml: substitutePlaceholders(b.descriptionHtml, placeholders) })),
        };
        if (plan.parents.has(step.stepId) && !latest.parentStepId) {
          next.parentStepId = plan.parents.get(step.stepId);
          nested += 1;
        }
        if (JSON.stringify(next) === JSON.stringify(latest)) continue;
        try {
          this.store.saveStep(guideId, next, { expectedRevision: latest.revision });
        } catch (err) {
          if (!(err && err.code === 'STEPFORGE_REVISION_CONFLICT')) throw err;
          // The user edited this step just now: leave it as they have it.
        }
      }
      return { ok: true, substeps: nested, placeholders: plan.placeholders };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : t('AI could not organize the guide.') };
    }
  }

  /**
   * Whether AI features can be offered: AI is on, and the selected provider
   * accepts the chosen model. No request is made while AI is off.
   */
  async aiStatus() {
    const config = this.aiConfig();
    if (!config.enabled) return { ready: false };
    const result = await this.testAiConnection().catch(() => ({ ok: false }));
    return result.ok && result.installed ? { ready: true, model: result.model } : { ready: false };
  }

  /** CSS for a brand profile's HTML exports, written from `request` (core/ai-brand-css.js). */
  async generateBrandCss({ request, css = '', profile = {} }) {
    try {
      const ready = this.readyAiConfig();
      if (!ready.ok) return ready;
      const { systemPrompt, prompt } = buildBrandCssPrompt({ request, css, profile });
      const raw = await this.callOllama({ provider: ready.provider, host: ready.host, model: ready.model, prompt, systemPrompt, guideId: BRAND_CSS_REQUEST });
      return { ok: true, css: normalizeBrandCss(parseAiJson(raw)) };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : 'AI couldn’t write the CSS.' };
    }
  }

  /** AI ▾ → Create a flowchart: a flowchart of the guide's steps (not saved). */
  async generateFlowchart({ guideId, request = '' }) {
    try {
      const ready = this.readyAiConfig();
      if (!ready.ok) return ready;
      const guide = this.store.getGuide(guideId);
      const map = this.store.listSteps(guideId);
      const included = guide.stepsOrder.map((id) => map.get(id)).filter((s) => s && !s.hidden);
      const numbers = stepNumberMap(included);
      const steps = included.map((s) => ({ ...s, number: numbers.get(s.stepId) }));
      const { systemPrompt, prompt } = buildFlowchartPrompt({ steps, request });
      const raw = await this.callOllama({ provider: ready.provider, host: ready.host, model: ready.model, prompt, systemPrompt, guideId });
      return { ok: true, flowchart: parseFlowchart(parseAiJson(raw), steps) };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : 'AI couldn’t create a flowchart.' };
    }
  }

  clickPointFromStep(step, image = null) {
    const marker = (step.annotations || []).find((ann) => ann.type === 'oval' && Number.isFinite(ann.x) && Number.isFinite(ann.y) && Number.isFinite(ann.w) && Number.isFinite(ann.h));
    if (!marker) return null;
    const size = image ? image.getSize() : step.image?.size || { width: 0, height: 0 };
    if (!size.width || !size.height) return null;
    return {
      x: Math.round((marker.x + marker.w / 2) * size.width),
      y: Math.round((marker.y + marker.h / 2) * size.height),
    };
  }
}

module.exports = { TextIntelService, BRAND_CSS_REQUEST };
