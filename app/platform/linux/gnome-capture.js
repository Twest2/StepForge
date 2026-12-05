'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const { dialog, nativeImage } = require('electron');
const CaptureService = require('../../capture');
const { PortalBackend } = require('./portal-backend');
const { mouseButtonKey } = require('../../../core/text-intel');
const { cropGeometry, pointInBounds } = require('../../coords');
const { t } = require('../../../core/ui-text');
const run = promisify(execFile);
const UUID = 'tyler@stepforge.dev';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class GnomeCaptureService extends CaptureService {
  constructor(options) {
    super(options);
    this.backendFactory = options.backendFactory || (() => new PortalBackend({
      diagnosticDir: options.store?.root ? path.join(options.store.root, 'logs') : null, translate: options.translate,
    }));
    this.ensureCompanion = options.ensureCompanion || (() => this.ensureExtension());
    this.captureError = '';
    // How clicks are timed; the Plasma subclass reads input devices instead.
    this.armedClickSource = 'gnome-shell-sampled';
  }

  state() {
    return { ...super.state(), gnomeRequired: true, warmingUp: this.warmingUp,
      captureError: this.captureError || '', clickTiming: 'sampled-4ms' };
  }

  // Availability means the GNOME path is required. Readiness is verified on
  // each resume; a missing extension never silently switches to a timer.
  clickCaptureAvailable() { return true; }
  windowModeFallsBack() { return false; } // window frames are cropped from the stream (cropFrame)
  startClickWatcher() { this.clickSource = 'unavailable'; }
  stopClickWatcher() { this.clickSource = 'unavailable'; this.lastAcceptedClickByButton.clear(); this.lastClickMetaByButton.clear(); }
  osPointToDip(point) { return point; } // Shell already sends logical coordinates.

  async ensureExtension() {
    const probe = () => run('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell',
      '--object-path', '/org/stepforge/Capture', '--method', 'org.stepforge.Capture1.GetInfo'], { timeout: 4000 });
    try { await probe(); return; } catch { /* first-run setup */ }
    const result = await dialog.showMessageBox(this.getWindow(), {
      type: 'info', title: t('Enable StepForge Capture'),
      message: t('GNOME recording requires the bundled StepForge Capture extension.'),
      detail: t('Enable it to record mouse clicks and their positions. If GNOME has not loaded the newly installed extension yet, log out and log back in first.'),
      buttons: [t('Enable extension'), t('Cancel')], defaultId: 0, cancelId: 1,
    });
    if (result.response !== 0) throw new Error(t('Enable the StepForge Capture GNOME extension before recording.'));
    try {
      await run('gnome-extensions', ['enable', UUID], { timeout: 5000 });
      await delay(250);
      await probe();
    } catch {
      throw new Error(t('GNOME could not load StepForge Capture. Install the Ubuntu or Fedora package (GNOME 50 or 51), then log out and back in. For a source checkout, run bash scripts/linux/install-gnome-extension.sh first.'));
    }
  }

  // The Shell's own area picker: it spans every monitor and returns global
  // coordinates. A Wayland app's overlay lands on whichever monitor GNOME picks.
  async pickArea() {
    let stdout;
    this.captureError = '';
    try {
      await this.ensureCompanion();
      ({ stdout } = await run('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell',
        '--object-path', '/org/stepforge/Capture', '--method', 'org.stepforge.Capture1.SelectArea'], { timeout: 125000 }));
    } catch (error) {
      // Esc is not an error; anything else means an extension older than this app.
      if (!/Cancelled/.test(error.stderr || '')) this.captureError = error.stderr ? t('GNOME could not load StepForge Capture. Install the Ubuntu or Fedora package (GNOME 50 or 51), then log out and back in. For a source checkout, run bash scripts/linux/install-gnome-extension.sh first.') : error.message;
      return null;
    }
    const [x, y, width, height] = stdout.match(/-?\d+/g).map(Number);
    if (width < 4 || height < 4) return null;
    // Each step is cut from one monitor's frame, so the area must fit on one.
    const fits = this.screen.getAllDisplays().some(({ bounds: b }) =>
      x >= b.x && y >= b.y && x + width <= b.x + b.width && y + height <= b.y + b.height);
    if (!fits) { this.captureError = t('Select a region within one shared monitor.'); return null; }
    return { x, y, width, height };
  }

  async openBackend() {
    const backend = this.backendFactory();
    this.pendingBackend = backend;
    try {
      await backend.start({ sampleMs: this.settings.get('capture.frameSampleMs') || 50 });
      return backend;
    } catch (error) {
      backend.stop({ immediate: true });
      throw error;
    } finally {
      if (this.pendingBackend === backend) this.pendingBackend = null;
    }
  }

  armRecording() {
    const session = this.session;
    const gen = this.captureGen;
    const current = () => this.session === session && !session.paused && this.captureGen === gen;
    this.captureError = '';
    this.warmingUp = true;
    // Estimated time starts once armed: not while picking a monitor to share, nor after a cancel.
    session.recordingSince = null;
    this.notify('capture:state', this.state());
    const start = async () => {
      await this.ensureCompanion();
      if (!current()) return;
      const backend = await this.openBackend();
      if (!current()) { backend.stop(); return; }
      this.streamBackend = backend;
      backend.on('failure', (reason) => { if (current()) this.recordingFailed(reason); });
      backend.on('click', (event) => this.onGnomeClick(event));
      const win = this.getWindow();
      if (win && !win.isDestroyed()) this.hideRecordingWindow(win);
      await delay(Math.max(150, Number(this.settings.get('capture.postHideSettleMs')) || 0));
      if (!current()) return;
      await backend.arm(session.area);
      if (!current()) return;
      this.clickSource = this.armedClickSource;
      this.warmingUp = false;
      session.recordingSince = Date.now();
      this.notify('capture:state', this.state());
    };
    this.starting = start().catch((error) => { if (current()) this.recordingFailed(error.message); });
  }

  recordingFailed(reason) {
    this.captureError = reason;
    this.togglePause(true);
    const win = this.getWindow();
    if (win && !win.isDestroyed()) { win.restore(); win.show(); }
    this.notify('capture:state', this.state());
  }

  hideRecordingWindow(win) { win.minimize(); }

  stopClickFrameBackend() {
    if (this.pendingBackend) {
      this.pendingBackend.stop({ immediate: true });
      this.pendingBackend = null;
    }
    this.clickSource = 'unavailable';
    super.stopClickFrameBackend();
  }

  onGnomeClick(event) {
    if (!this.session || this.session.paused || this.warmingUp || this.userIsInApp()) return;
    if (event.windowPid === process.pid) return;
    if (![event.x, event.y, event.at].every(Number.isFinite) || ![1, 2, 3].includes(event.button)) return;
    const button = mouseButtonKey(`button-${event.button}`);
    const point = { x: event.x, y: event.y };
    // An area recording only records clicks inside its area, each cut down to it.
    const area = this.session.area;
    if (area && !pointInBounds(point, area)) return;
    if (this.isDebouncedClick(event.at, button, point)) return;
    const guideId = this.session.guideId;
    const mode = area ? 'fullscreen' : this.settings.get('capture.mode') || 'fullscreen';
    const clickMeta = {
      // `at` is the Shell's monotonic clock; receivedAt is ours (see settleClickKind).
      at: event.at, receivedAt: Date.now(), point, button, guideId, timingSource: this.armedClickSource,
      windowContext: { appName: event.appName || '', windowTitle: event.windowTitle || '' },
      ...(area ? { area } : {}),
    };
    // A later same-button press inside the debounce window flags it `double`.
    this.lastClickMetaByButton.set(button, clickMeta);
    // Select immediately, before disk I/O or another click can evict the frame.
    const framePromise = this.frameForClick(point, event.at, mode, event.window)
      .then((frame) => ({ frame }), (error) => ({ error }));
    const gate = this.clickGate(event);
    this.clickQueue = this.clickQueue.then(async () => {
      if (gate && !(await gate)) return;
      const { frame, error } = await framePromise;
      if (error) throw error;
      const prepared = await this.prepareClickFrame(frame, mode, event.window);
      const output = area ? await this.areaFrame(prepared, area) : prepared;
      const result = await this.storeFrameAsStep(guideId, output.mode, output, point, clickMeta);
      if (result.ok) {
        // Accepted clicks stay with their original guide even across pause,
        // finish, or a new recording. Do not increment a different session.
        if (this.session?.guideId === guideId) this.session.count += 1;
        this.notify('capture:added', { guideId, step: result.step, trigger: 'click' });
        this.notify('capture:state', this.state());
      }
    }).catch((error) => {
      // Stopping a session deliberately tears down the helper after it drains
      // selected frames. A late rejection must not turn a completed recording
      // into a persistent, misleading UI warning.
      if (this.session?.guideId !== guideId || this.session.paused) return;
      this.captureError = error.message;
      this.notify('capture:state', this.state());
      this.notify('capture:diagnostic', { kind: 'gnome-click-skipped', guideId, reason: error.message });
    });
  }

  // A promise resolving to whether a click may become a step, or null to
  // store it at once. GNOME's extension already ignores its own panel menu.
  clickGate() { return null; }

  prepareClickFrame(frame) { return frame; }

  cropFrame(frame, rect, mode) {
    const geometry = cropGeometry(frame.display.bounds, rect, frame.size);
    const image = nativeImage.createFromBuffer(frame.png).crop(geometry.pixels);
    return { ...frame, mode, png: image.toPNG(), size: image.getSize(),
      captureBounds: geometry.bounds,
      display: { ...frame.display, bounds: geometry.bounds } };
  }

  async frameForClick(point, at, mode = 'fullscreen', windowRect = null) {
    if (!this.streamBackend?.isActive()) throw new Error(t('Screen sharing is not ready.'));
    const pointer = this.settings.get('capture.hideCursor') ? null : point;
    const frame = await this.streamBackend.frameForClick({ clickPos: point, pointer, clickAt: at,
      strict: this.strictClickFrames(), leadMs: Number(this.settings.get('capture.clickLeadMs')) || 0 });
    if (mode === 'window') {
      if (!windowRect) throw new Error(t('GNOME did not identify the active window.'));
      return this.cropFrame(frame, windowRect, 'window');
    }
    return frame;
  }

  async withBackend(fn) {
    if (this.streamBackend?.isActive()) return fn(this.streamBackend);
    await this.ensureCompanion();
    const backend = await this.openBackend();
    try { return await fn(backend); } finally { backend.stop(); }
  }

  async grab(mode, point = null) {
    return this.withBackend(async (backend) => {
      const context = await backend.request('context');
      const candidate = point || context.pointer;
      const isShared = backend.displays.some(({ bounds: b }) => candidate
        && candidate.x >= b.x && candidate.x < b.x + b.width
        && candidate.y >= b.y && candidate.y < b.y + b.height);
      const shared = isShared ? candidate : null;
      const pointer = this.settings.get('capture.hideCursor') ? null : shared;
      const frame = await backend.frameForClick({ clickPos: shared, pointer, strict: false });
      const output = mode === 'window' && context.window ? this.cropFrame(frame, context.window, mode) : frame;
      return { image: nativeImage.createFromBuffer(output.png), display: output.display, cursor: null };
    });
  }

  async regionCapture(guideId) {
    try {
      return await this.withBackend((backend) => this.withWindowHidden(async () => {
        const { rect } = await backend.request('region');
        // Let the native selection overlay disappear from the stream.
        await delay(200);
        const frame = await backend.frameForClick({ clickPos: { x: rect.x, y: rect.y }, strict: false });
        const b = frame.display.bounds;
        if (rect.x + rect.width > b.x + b.width || rect.y + rect.height > b.y + b.height)
          throw new Error(t('Select a region within one shared monitor.'));
        return this.storeFrameAsStep(guideId, 'region', this.cropFrame(frame, rect, 'region'));
      }));
    } catch (error) { return { ok: false, reason: error.message }; }
  }
}

module.exports = GnomeCaptureService;
module.exports.cropGeometry = cropGeometry;
