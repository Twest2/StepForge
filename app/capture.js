'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { desktopCapturer, screen, BrowserWindow, nativeImage, Tray, Menu, systemPreferences } = require('electron');
const { macHookPath } = require('./platform/macos/hook');
const { RecordingControls, recordingControlsMode } = require('./recording-controls');
const raster = require('../core/raster');
const { smartCrop } = require('../core/smart-crop');
const { encodePng } = require('../core/png');
const { optimizeScreenshot, getImageCodec, sniffImageFormat, readImageSize, clampWebpQuality } = require('../core/image-format');
const {
  selectFrameForClick,
  frameUsableForClick,
  pointInBounds,
  DEFAULT_MAX_AGE_MS,
  DEFAULT_START_SLACK_MS,
} = require('./click-frames');
const { HookShots, clearStaleShotDirs } = require('./hook-shots');
const { physicalToDip, physicalRectToDip, displayForDipPoint, cropGeometry } = require('./coords');
const { WINDOW_BOUNDS_CS, parseWindowBounds, readActiveWindow } = require('./platform/windows/window-bounds');
const { defaultCaptureTitle, mouseButtonKey } = require('../core/text-intel');
const { t, tn, uiLanguage } = require('../core/ui-text');

/** True when two presses (DIP points) are close enough to be one double-click. */
function withinDoubleClickRadius(a, b) {
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return false;
  return Math.hypot(a.x - b.x, a.y - b.y) <= DOUBLE_CLICK_RADIUS;
}

/**
 * Capture service: full-screen, active-window, and region capture, plus a
 * click-marker annotation at the click position and a capture session
 * (start/pause/resume/finish).
 *
 * A session captures continuously, with three triggers layered by what the
 * platform supports:
 *  - click-capture via an OS adapter (xinput on X11, a low-level mouse hook
 *    on Windows),
 *  - a global hotkey (unreliable on some Wayland compositors),
 *  - interval auto-capture as the always-works fallback.
 *
 * Click captures are served from one of two frame recorders:
 *  - the stream backend (app/stream-backend.js): a hidden worker window
 *    samples a desktop media stream per display into a timestamped ring
 *    buffer, entirely off the main process. This is the preferred path —
 *    the main-process event loop stays free, so OS click events arrive on
 *    time, and the tight sampling cadence keeps a genuinely fresh pre-click
 *    frame available for every click;
 *  - the legacy in-process frame loop below, kept as the fallback when
 *    streams can't start (portal-less Wayland, exotic drivers).
 *
 * Either way the pairing rule is the same (click-frames.js): in strict mode
 * a click only ever gets a frame captured at or before the click — never one
 * whose grab started after it.
 *
 * Note: under Wayland/WSLg, screen capture may require portal support; all
 * failures surface as { ok: false, reason } instead of crashing.
 */

// Leading-edge click debounce: the first click of a button is captured, and
// further clicks of that button within this window of the last *accepted*
// click are ignored. This collapses accidental fast / double clicks into one
// step, while any two deliberate clicks spaced more than the window apart
// each register. Tunable via capture.clickDebounceMs; this is only the
// default when the setting is absent.
const DEFAULT_CLICK_DEBOUNCE_MS = 200;
// Clicks whose steps are prepared (text read, image encoded) at the same
// time. Each holds a full screenshot or two while it works; more side by
// side would mostly add memory, since the encoder's threads are shared.
const CLICK_PREPARE_SLOTS = 4;
// A same-button press this soon after an accepted click is one press seen twice,
// not a double-click (people cannot click twice in under ~20 ms).
const MIN_DOUBLE_CLICK_GAP_MS = 20;
// The second press of a double-click lands where the first did. Desktops allow
// a few pixels (Windows 4, GTK 5); a press further away is a click on
// something else that the debounce happened to drop.
const DOUBLE_CLICK_RADIUS = 8;
// Shown before and during a recording whose Window setting can't be honoured.
const windowFallbackNote = () => t('Window capture is not available on this desktop, so StepForge records the full screen.');
// Window mode on Windows, when a capture has no window to show (a click on
// the desktop or taskbar, or the active window could not be read).
const windowNotFoundNote = () => t('StepForge couldn’t tell which window to capture, so it captured the full screen.');
// How long a Linux raw button event waits for its regular twin (the
// representation that carries root coordinates) before firing without them.
const LINUX_CLICK_TWIN_MS = 25;
// Longest the window stays visible warming up the recorder at recording
// start. A slow capture-stream start (Windows can take several seconds,
// especially on battery) must not keep the window up and recording un-armed
// indefinitely — but the window is still visible during warmup, so the user
// hasn't begun their workflow yet, and the common case still proceeds the
// instant the stream is ready. The cap only bites when startup is slow, where
// a little more headroom buys a pre-click frame for the very first click
// instead of a post-click fresh shot.
const WARMUP_MAX_MS = 3000;
// Idle gap between legacy frame-loop grabs. Must stay well above zero:
// grabbing back-to-back starves the main-process event loop, which delays
// delivery of click events from the OS watcher by whole seconds. (The
// stream backend exists precisely because of this constraint.)
const FRAME_LOOP_IDLE_MS = 200;
// A buffered frame older than this is too stale to pass off as "the screen
// at the instant of the click". Shared with click-frames.js.
const CLICK_FRAME_MAX_AGE_MS = DEFAULT_MAX_AGE_MS;
// How long a click waits for the in-flight grab before falling back to a
// one-off fresh shot.
const CLICK_FRAME_WAIT_MS = 2000;
// How long a Windows click waits for the hook's own screenshot (usually under
// 100 ms) before it takes the stream frame instead.
const HOOK_SHOT_WAIT_MS = 1500;
// Balanced (non-strict) mode only: a loop grab that started at most this
// long after the click is still accepted. Strict mode never does this.
const CLICK_FRAME_START_SLACK_MS = DEFAULT_START_SLACK_MS;
const CLICK_CAPTURE_HIDE_DELAY_MS = 25;
// Frames hold raw images (~20MB each at 2880x1800), so keep the history
// window wide enough to outlast any processing hiccup but the count low.
const RECENT_FRAME_RETENTION_MS = 4000;
const RECENT_FRAME_LIMIT = 4;
// The click that stops/pauses a session via the tray reaches the OS hook at
// almost the same instant the tray handler fires. We discard at most that
// one click — and only when it matches the recorded gesture in *both* time
// and position, so a fast workflow click that merely happens to land near
// the stop is never mistaken for the stop itself.
const SESSION_STOP_CLICK_WINDOW_MS = 700;
const SESSION_STOP_CLICK_RADIUS_PX = 8;

// Per-click diagnostics, enabled with STEPFORGE_CAPTURE_LOG=1. Cheap enough
// to leave in: one line per click/frame decision, nothing per frame-loop tick.
const CAPTURE_LOG = Boolean(process.env.STEPFORGE_CAPTURE_LOG);
// Width (DIP) of the blue line around an area recording's area.
const AREA_OUTLINE_PX = 3;
// How often the outline is raised back above other always-on-top windows.
const AREA_OUTLINE_RAISE_MS = 500;

function clog(...args) {
  if (CAPTURE_LOG) console.log('[capture]', ...args);
}

function hasBinary(name) {
  try {
    execFileSync('which', [name], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

// On Wayland, xinput only sees XWayland (X11-bridge) events — native Wayland
// app clicks are delivered via the Wayland protocol and never reach xinput.
// Treating it as "available" would leave the session with no click capture AND
// no interval fallback, so zero steps get captured.
function isWayland() {
  if (process.platform !== 'linux') return false;
  // XDG_SESSION_TYPE is the authoritative session hint when present. Some
  // desktops still export WAYLAND_DISPLAY even when the active session is X11,
  // so only fall back to it when XDG_SESSION_TYPE is unavailable.
  const sessionType = String(process.env.XDG_SESSION_TYPE || '').toLowerCase();
  if (sessionType) return sessionType === 'wayland';
  return Boolean(process.env.WAYLAND_DISPLAY);
}

// ---- evdev (Linux kernel input) click reader --------------------------------
// Reading /dev/input/event* directly sees mouse-button presses on BOTH X11 and
// Wayland, because it taps the kernel input layer below the display server —
// the one global-click source that survives Wayland's security model. It needs
// read access to the device nodes (the user must be in the `input` group).
//
// Each event is a fixed-size `struct input_event`: a timeval, then u16 type,
// u16 code, s32 value. The timeval is two `long`s, so the record is 24 bytes on
// 64-bit and 16 on 32-bit; type/code/value always sit in the last 8 bytes.
const EV_KEY = 0x01;
const EVDEV_PRESS = 1;
// BTN_LEFT/RIGHT/MIDDLE -> the same button-N naming the xinput path emits
// (1=left, 2=middle, 3=right) so downstream debounce/marker logic is identical.
const EVDEV_BUTTONS = { 272: 'button-1', 273: 'button-3', 274: 'button-2' };
const EVDEV_RECORD_SIZE = (process.arch === 'x64' || process.arch === 'arm64'
  || process.arch === 'ppc64' || process.arch === 's390x' || process.arch === 'loong64'
  || process.arch === 'riscv64') ? 24 : 16;

/**
 * Decode a buffer of packed input_event records, returning the button presses
 * found and any trailing partial record (a device read can split mid-record).
 * Pure and size-parameterised so it is unit-testable without real devices.
 */
function decodeEvdevButtonPresses(buffer, recordSize = EVDEV_RECORD_SIZE) {
  const presses = [];
  let offset = 0;
  while (buffer.length - offset >= recordSize) {
    const type = buffer.readUInt16LE(offset + recordSize - 8);
    const code = buffer.readUInt16LE(offset + recordSize - 6);
    const value = buffer.readInt32LE(offset + recordSize - 4);
    offset += recordSize;
    if (type === EV_KEY && value === EVDEV_PRESS && EVDEV_BUTTONS[code]) {
      presses.push(EVDEV_BUTTONS[code]);
    }
  }
  return { presses, rest: buffer.subarray(offset) };
}

/**
 * The /dev/input/event* nodes for pointing devices that are readable by this
 * process. /proc/bus/input/devices lists every device with its Handlers line;
 * a pointing device exposes a `mouseN` handler, and the matching `eventN` is
 * the node to read. Unreadable nodes (no `input` group membership) are skipped.
 */
function readableEvdevMouseNodes() {
  const nodes = [];
  let table;
  try {
    table = fs.readFileSync('/proc/bus/input/devices', 'utf8');
  } catch {
    return nodes;
  }
  for (const block of table.split('\n\n')) {
    const handlers = /H:\s*Handlers=([^\n]*)/.exec(block);
    if (!handlers || !/\bmouse\d+\b/.test(handlers[1])) continue;
    const event = /\bevent(\d+)\b/.exec(handlers[1]);
    if (!event) continue;
    const node = `/dev/input/event${event[1]}`;
    try {
      fs.accessSync(node, fs.constants.R_OK);
      nodes.push(node);
    } catch {
      // Not readable — user is not in the `input` group for this node.
    }
  }
  return nodes;
}

class CaptureService {
  constructor({
    store,
    settings,
    getWindow,
    notify,
    screenApi = screen,
    textIntel = null,
    powerPolicy = null,
    // The active brand profile's shape color, for click markers; null for none.
    markerColor = () => null,
    // (guideId, stepIds) once a recording is over: its steps saved as PNG
    // while recording, to convert to WebP (see prepareStep).
    onRecordingSaved = null,
    // () as a recording starts, so background work gives the CPU back to capturing.
    onSessionStart = null,
  }) {
    this.store = store;
    this.onRecordingSaved = onRecordingSaved;
    this.onSessionStart = onSessionStart;
    this.pngSteps = new Map(); // guideId -> step ids saved as PNG to convert after the recording
    this.handOvers = new Map(); // guideId -> hand-over still waiting to collect its steps
    this.recordingSaved = Promise.resolve(); // the latest hand-over, for tests
    this.settings = settings;
    this.markerColor = markerColor;
    this.getWindow = getWindow;
    this.notify = notify;
    // Single owner of OS power/throttling state for the capture lifecycle.
    // setRecording(true) is called exactly while a session is actively
    // recording (session present and not paused); setRecording(false) whenever
    // it pauses or ends. No-op by default so tests and non-Electron hosts work.
    this.powerPolicy = powerPolicy || { setRecording() {} };
    this._recordingPower = false;
    // Injectable for tests; the click/coordinate paths must never reach for
    // the global `screen` directly so coordinate handling stays testable.
    this.screen = screenApi;
    this.textIntel = textIntel;
    // Cached display-server detection. A method (onWayland) reads this so tests
    // can flip platform behavior without touching process.env.
    this._wayland = isWayland();
    this.session = null; // { guideId, paused, count, intervalSec }
    this.intervalTimer = null;
    this.clickWatcher = null;
    // Explicit trigger source rather than a bare boolean, so the UI can tell
    // the truth about how clicks are being captured (or that they are not):
    //   windows-hook | x11 | evdev-x11 | evdev-wayland | unavailable
    this.clickSource = 'unavailable';
    this.frameLoopTimer = null;
    this.frameLoopRunning = false;
    this.windowFallbackNoted = false; // one window-mode-unavailable diagnostic per session
    this.windowMissNoted = false; // one window-not-found diagnostic per session
    // Windows cuts Window-mode shots out of full-screen frames (windowFrame):
    // desktopCapturer's window list puts always-on-top windows, such as an
    // input method's toolbar, first (#203). Overridable in tests.
    this._cropsWindows = process.platform === 'win32';
    // macOS hook events are already in display points, Electron's DIP.
    // Overridable in tests.
    this._eventPointsAreDip = process.platform === 'darwin';
    this.frameWaiters = [];
    this.latestFrame = null;
    this.clickWatcherBuf = '';
    this.clickWatcherErrTail = '';
    this.linuxEvent = null; // event block currently being parsed
    this.pendingRawClick = null; // raw press waiting for its coordinate twin
    this.pendingClickOsPoint = null;
    this._keyBuffer = '';     // printable chars typed since last capture
    this._lastShortcut = '';  // last Ctrl+X / Alt+X combination
    this._keyLastAt = 0;      // timestamp of last key event
    this._pendingWindowContext = null; // buffered CTX+ELEM from click watcher, consumed on CLICK
    this._pendingClickWindow = undefined; // WIN line from the Windows hook, consumed by its CLICK
    this.pendingClickWindow = undefined; // that window's DIP bounds (null: none), for enqueueClickCapture
    this.clickQueue = Promise.resolve();
    this.preparing = 0;       // clicks being prepared now (CLICK_PREPARE_SLOTS)
    this.prepareWaiting = []; // clicks waiting for a slot, oldest first
    this.frameLoopInFlight = false;
    this.frameLoopGrabStartedAt = null;
    this.recentFrames = [];
    this.shooting = false;
    this.lastAcceptedClickByButton = new Map();
    this.lastClickMetaByButton = new Map();
    this.streamBackend = null;
    this.streamBackendStarting = false;
    this.captureGen = 0; // bumped on stop to invalidate in-flight backend starts
    // True only while a resume is warming up (window still visible, buffer
    // not yet primed). Clicks are ignored until it clears — see armRecording.
    this.warmingUp = false;
  }

  /**
   * Reconcile OS power state with the actual recording state. Called after
   * every session transition so there is exactly one owner: the blocker is
   * held iff a session exists and is not paused. Idempotent.
   */
  syncPower() {
    this.armHookShots();
    const recording = Boolean(this.session && !this.session.paused);
    if (recording === this._recordingPower) return;
    this._recordingPower = recording;
    try {
      this.powerPolicy.setRecording(recording);
    } catch {
      // power management is best-effort; never break capture over it
    }
  }

  /** The Windows hook takes screenshots only while the `armed` file exists: while recording runs, not paused. */
  armHookShots() {
    if (!this.hookShotDir) return;
    const flag = path.join(this.hookShotDir, 'armed');
    try {
      if (this.session && !this.session.paused) fs.writeFileSync(flag, '');
      else fs.rmSync(flag, { force: true });
    } catch {
      // Without it clicks keep using the stream frame.
    }
  }

  /**
   * True when Settings says Window but click captures will hold the whole
   * screen: on Wayland outside GNOME there is no per-window grab (see
   * frameForClick). GNOME's capture service crops to the window itself.
   */
  windowModeFallsBack() {
    return (this.settings.get('capture.mode') || 'fullscreen') === 'window' && this.onWayland();
  }

  /** Whether Window shots are cut out of full-screen frames (Windows). */
  cropsWindowsFromScreen() {
    return this._cropsWindows;
  }

  /** Settings says Window, and this platform cuts the window out of the screen. */
  windowModeCrops() {
    return (this.settings.get('capture.mode') || 'fullscreen') === 'window' && this.cropsWindowsFromScreen();
  }

  /**
   * The mode the frame recorders grab in. Region recordings and, on
   * Windows, Window recordings take the full screen; the window is cut out
   * when each step is stored.
   */
  recorderMode() {
    const mode = this.settings.get('capture.mode') || 'fullscreen';
    if (mode === 'region' || (this.session && this.session.area)) return 'fullscreen';
    return mode === 'window' && this.cropsWindowsFromScreen() ? 'fullscreen' : mode;
  }

  state() {
    // Said up front, so the recording bar shows it before anything is captured.
    const modeNote = this.windowModeFallsBack() ? windowFallbackNote() : '';
    return this.session
      ? {
        active: true,
        modeNote,
        paused: this.session.paused,
        guideId: this.session.guideId,
        count: this.session.count,
        // Clicks accepted but still being turned into steps (frame, title,
        // image encode, save). The bar and tray count them straight away.
        pending: this.session.pending || 0,
        intervalSec: this.session.intervalSec || 0,
        area: Boolean(this.session.area),
        // clickCapture reflects any live global click source (xinput/evdev/
        // Windows hook), not just the spawned-process watcher — evdev has no
        // child process, so the old Boolean(this.clickWatcher) reported false
        // while clicks were in fact being captured.
        clickCapture: this.clickSource !== 'unavailable',
        clickSource: this.clickSource,
        clickCaptureAvailable: this.clickCaptureAvailable(),
        clickFrameSource: this.streamBackend ? 'stream' : (this.frameLoopRunning ? 'loop' : 'idle'),
        strictClickFrames: this.strictClickFrames(),
      }
      : {
        active: false,
        clickSource: this.clickSource,
        clickCaptureAvailable: this.clickCaptureAvailable(),
      };
  }

  /**
   * Strict is the default: a stored step must never show the screen *after*
   * its click (a frame whose grab started post-click can already contain the
   * click's effects). The setting exists as an explicit escape hatch for
   * machines where capture is too slow to keep pre-click frames buffered —
   * there, the legacy slack heuristics trade accuracy for fewer fresh-shot
   * fallbacks.
   */
  strictClickFrames() {
    return this.settings.get('capture.strictClickFrames') !== false;
  }

  fallbackCaptureTrigger() {
    const raw = String(this.settings.get('capture.fallbackTrigger') || 'hotkey').toLowerCase();
    return raw === 'interval' ? 'interval' : 'hotkey';
  }

  fallbackIntervalSec() {
    const raw = Number(this.settings.get('capture.autoIntervalSec'));
    return Number.isFinite(raw) && raw > 0 ? raw : 5;
  }

  clickCaptureAvailable() {
    if (this._clickAvail === undefined) {
      // Three click sources, in order of fidelity:
      //  - Windows: the low-level mouse hook (position + timing);
      //  - X11: xinput test-xi2 (position + timing) — but it can't see native
      //    Wayland clicks, only XWayland ones, so it's gated to non-Wayland;
      //  - Linux evdev (/dev/input): button presses on X11 AND Wayland, but no
      //    cursor position on Wayland — used for per-click capture there (no
      //    marker). Requires the user to be in the `input` group.
      //  - macOS: the event-tap helper (position + timing), like Windows.
      this._clickAvail = process.platform === 'win32'
        || (process.platform === 'darwin' && Boolean(macHookPath()))
        || (process.platform === 'linux' && !this.onWayland() && hasBinary('xinput'))
        || (process.platform === 'linux' && readableEvdevMouseNodes().length > 0);
    }
    return this._clickAvail;
  }

  /** Whether this is a Wayland session (cached; overridable in tests). */
  onWayland() {
    return this._wayland;
  }

  /**
   * Whether the in-process frame loop is a usable fallback recorder. It grabs
   * via desktopCapturer.getSources(), which on Wayland is broken (throws) and
   * pops the portal — so the loop is viable only off Wayland. On Wayland the
   * portal-backed stream backend is the sole capture path.
   */
  canUseFrameLoop() {
    return !this.onWayland();
  }

  startSession(guideId, { intervalSec = null } = {}) {
    this.finishSession();
    this.onSessionStart?.();
    this.windowFallbackNoted = false;
    this.windowMissNoted = false;
    // Default trigger: clicks when the platform supports it, otherwise the
    // user-selected fallback (timer or hotkey-only). That keeps Linux from
    // silently dropping into an unwanted 5-second timer when click capture
    // is unavailable.
    let interval = intervalSec;
    if (interval == null) {
      if (this.clickCaptureAvailable()) {
        interval = 0;
      } else if (this.fallbackCaptureTrigger() === 'hotkey') {
        interval = 0;
      } else {
        interval = this.fallbackIntervalSec();
      }
    }
    // Sessions start paused: nothing hides and no capturing happens until
    // the user explicitly presses "Start recording" in the capture bar, so
    // New Capture never makes the window vanish out from under them.
    this.session = { guideId, paused: true, count: 0, intervalSec: interval };
    if (this.settings.get('capture.captureOutsideClicks') !== false) this.startClickWatcher();
    this.applyInterval();
    // A new session starts paused, so it must NOT hold the power blocker yet
    // (it did before, leaking the blocker while idle). syncPower reconciles.
    this.syncPower();
    this.notify('capture:state', this.state());

    // (Skipped for the dev screenshot hook, which needs a visible page.)
    if (!process.env.STEPFORGE_SCREENSHOT) {
      this.createSessionControls();
      const win = this.getWindow();
      // Remember whether the window was visible when the session was set
      // up — that's what `togglePause` uses to decide whether to tuck the
      // app away once the user actually starts recording.
      this.hiddenForSession = Boolean(win && !win.isDestroyed() && win.isVisible());
    }
  }

  createSessionControls() {
    if (recordingControlsMode(process.platform, this.settings.get('capture.recordingControls')) === 'tray') {
      this.createSessionTray();
      return;
    }
    const controls = this.recordingControls = new RecordingControls({
      settings: this.settings,
      getState: () => this.state(),
      onPause: () => this.toggleRecording(),
      onFinish: () => this.finishSession({ bringToFront: true }),
      onGesture: () => this.noteUiStopGesture(),
      onUnavailable: () => {
        if (this.recordingControls !== controls) return;
        this.recordingControls = null;
        if (this.session) this.createSessionTray();
      },
    });
  }

  /**
   * Close the floating bar without falling back to the tray. Quitting closes
   * every window, which the bar would otherwise treat as a failure.
   */
  closeRecordingControls() {
    if (this.recordingControls) this.recordingControls.destroy();
    this.recordingControls = null;
  }

  /** Red-dot tray icon with session controls, shown while recording. */
  createSessionTray() {
    this.destroySessionTray();
    try {
      const img = raster.createImage(16, 16, [0, 0, 0, 0]);
      raster.fillOval(img, 2, 2, 12, 12, [229, 72, 77, 255]);
      this.tray = new Tray(nativeImage.createFromBuffer(encodePng(img)));
      this.tray.setToolTip(t('StepForge — capture session running'));
      const rebuild = () => {
        if (!this.tray || this.tray.isDestroyed()) return;
        this.tray.setContextMenu(Menu.buildFromTemplate([
          { label: tn(this.session ? this.session.count + (this.session.pending || 0) : 0, 'Captured {count} step', 'Captured {count} steps'), enabled: false },
          { type: 'separator' },
          { label: t('Capture now'), click: () => this.sessionCapture('manual').then(rebuild).catch(() => {}) },
          {
            label: this.session && this.session.paused ? t('Resume capturing') : t('Pause capturing'),
            click: () => { this.noteUiStopGesture(); this.toggleRecording(); rebuild(); },
          },
          {
            label: t('Open StepForge (pauses capture)'),
            click: () => {
              this.noteUiStopGesture();
              this.togglePause(true);
              this.showWindow();
              rebuild();
            },
          },
          { type: 'separator' },
          { label: t('Finish session'), click: () => { this.noteUiStopGesture(); this.finishSession(); } },
        ]));
      };
      rebuild();
      this.rebuildTrayMenu = rebuild;
      this.tray.on('click', () => {
        this.noteUiStopGesture();
        this.togglePause(true);
        this.showWindow();
        rebuild();
      });
    } catch {
      this.tray = null; // no tray on this desktop; cursor-over skip still protects clicks
    }
  }

  destroySessionTray() {
    if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    this.tray = null;
    this.rebuildTrayMenu = null;
  }

  /**
   * Record that the user just stopped/paused capture from StepForge's own UI
   * (tray icon or its menu). The physical click that did so is also seen by
   * the OS hook and would otherwise queue as a workflow step; isStopGesture
   * uses this to discard exactly that one click — matched by position, not
   * just time, so a real fast click elsewhere is never lost.
   */
  noteUiStopGesture() {
    let pos = null;
    try { pos = this.screen.getCursorScreenPoint(); } catch { pos = null; }
    this.uiStopGesture = { at: Date.now(), pos };
  }

  /** True when a queued click is the tray gesture that stopped the session. */
  isStopGesture(clickPos, clickAt) {
    const g = this.uiStopGesture;
    if (!g) return false;
    if (Math.abs((clickAt || Date.now()) - g.at) > SESSION_STOP_CLICK_WINDOW_MS) return false;
    // No position to compare (e.g. cursor read failed): fall back to the
    // time window alone, but only consume the gesture once.
    if (!g.pos || !clickPos) {
      this.uiStopGesture = null;
      return true;
    }
    const near = Math.abs(clickPos.x - g.pos.x) <= SESSION_STOP_CLICK_RADIUS_PX
      && Math.abs(clickPos.y - g.pos.y) <= SESSION_STOP_CLICK_RADIUS_PX;
    if (near) this.uiStopGesture = null; // one stop click per gesture
    return near;
  }

  showWindow() {
    const win = this.getWindow();
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  }

  setInterval(intervalSec) {
    if (!this.session) return this.state();
    this.session.intervalSec = Math.max(0, Number(intervalSec) || 0);
    this.applyInterval();
    this.notify('capture:state', this.state());
    return this.state();
  }

  applyInterval() {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    const sec = this.session && this.session.intervalSec;
    if (sec > 0) {
      this.intervalTimer = setInterval(() => {
        // Don't let a slow capture (e.g. a multi-second software PNG encode on
        // a GPU-less host) overlap with the next tick — overlapping requests
        // would pile up and could trip the backend's failure counter.
        if (this.intervalCapturing) return;
        this.intervalCapturing = true;
        this.sessionCapture('interval')
          .catch(() => {})
          .finally(() => { this.intervalCapturing = false; });
      }, sec * 1000);
    }
  }

  togglePause(force) {
    if (!this.session) return;
    const wasPaused = this.session.paused;
    this.session.paused = typeof force === 'boolean' ? force : !this.session.paused;
    if (this.recordingControls) this.recordingControls.update();
    // Starting/resuming tucks the window away again for clean shots (after
    // a brief delay so the user sees it happen) and starts the frame
    // recorder that serves click captures. Pausing stops it and discards
    // buffered frames, so a resume can never serve a pre-pause screen.
    if (wasPaused && !this.session.paused) {
      this.session.recordingSince = Date.now();
      if (this.recordingControls) void this.recordingControls.start();
      this.armRecording();
    } else if (!wasPaused && this.session.paused) {
      this.saveRecordedTime();
      this.warmingUp = false; // cancel any in-flight warmup
      this.stopFrameLoop();
      this.stopClickFrameBackend();
    }
    if (this.session.area && !this.session.paused) this.showAreaOutline(this.session.area);
    else this.hideAreaOutline();
    // Recording only while unpaused: this is the one place tray/second-instance
    // pauses previously bypassed, leaking the power blocker. syncPower owns it.
    this.syncPower();
    if (this.rebuildTrayMenu) this.rebuildTrayMenu();
    this.notify('capture:state', this.state());
  }

  /** Pause or resume. Resuming in Region mode with no area yet asks for one first. */
  async toggleRecording(force) {
    const resuming = Boolean(this.session && this.session.paused) && force !== true;
    if (resuming && !this.session.area && this.settings.get('capture.mode') === 'region') return this.recordArea();
    this.togglePause(force);
    return true;
  }

  /**
   * A click-through blue outline drawn just outside the recorded area, so
   * people can see it; being outside, it never shows in the cropped steps.
   * Not on Wayland, where an app can't place its own windows (the StepForge
   * GNOME extension or, on Plasma, KWin draws it instead).
   */
  showAreaOutline(area) {
    if (this.areaOutline || this.onWayland()) return;
    const x = Math.floor(area.x) - AREA_OUTLINE_PX;
    const y = Math.floor(area.y) - AREA_OUTLINE_PX;
    const win = this.areaOutline = new BrowserWindow({
      x, y,
      width: Math.ceil(area.x + area.width) + AREA_OUTLINE_PX - x,
      height: Math.ceil(area.y + area.height) + AREA_OUTLINE_PX - y,
      show: false, frame: false, transparent: true, hasShadow: false, roundedCorners: false,
      resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Other always-on-top windows (menus, the taskbar, other apps) can rise above it; keep raising it back.
    this.areaOutlineTimer = setInterval(() => {
      if (!win.isDestroyed()) win.moveTop();
    }, AREA_OUTLINE_RAISE_MS);
    require('./security').installWindowSecurity(win, 'areaOutline');
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
    win.loadFile(path.join(__dirname, 'renderer', 'area-outline.html')).catch(() => {});
  }

  hideAreaOutline() {
    clearInterval(this.areaOutlineTimer);
    this.areaOutlineTimer = null;
    if (this.areaOutline && !this.areaOutline.isDestroyed()) this.areaOutline.destroy();
    this.areaOutline = null;
  }

  /**
   * Start a paused session as an area recording (#383): the user drags a
   * rectangle over the live screen, then only clicks inside it are recorded
   * and each step is cut down to it. Resolves false when nothing was picked.
   */
  async recordArea() {
    if (!this.session || !this.session.paused) return false;
    const win = this.getWindow();
    const shown = Boolean(win && !win.isDestroyed() && win.isVisible());
    if (shown) {
      this.hideRecordingWindow(win);
      await new Promise((r) => setTimeout(r, 350)); // let the compositor repaint
    }
    const area = await this.pickArea();
    if (!area || !this.session || !this.session.paused) {
      if (shown) this.showWindow();
      return false;
    }
    this.session.area = area;
    this.togglePause(false);
    return true;
  }

  // GNOME minimizes instead: on Wayland, minimizing an already hidden window shows it again.
  hideRecordingWindow(win) { win.hide(); }

  /** The area to record, in global DIP, or null when cancelled. */
  async pickArea() {
    const display = this.screen.getDisplayNearestPoint(this.screen.getCursorScreenPoint());
    // Picked against the display's own DIP size, so the rect comes back in DIP.
    const rect = await this.pickRegion(display, { width: display.bounds.width, height: display.bounds.height });
    return rect && { x: display.bounds.x + rect.x, y: display.bounds.y + rect.y, width: rect.width, height: rect.height };
  }

  /**
   * Bring a session from paused to recording. The order matters for the
   * first click: the frame recorder is warmed up *while the window is still
   * visible*, then the window is hidden. Warming after the hide (the old
   * order) left a ~1s gap where the worker had no buffered frame yet, so the
   * first click fell back to a post-click fresh shot — "the first screenshot
   * is late". By the time the window tucks away here, frames are already
   * being buffered, so the first click is served a pre-click frame like
   * every other.
   */
  armRecording() {
    const win = this.getWindow();
    const wantHide = Boolean(this.hiddenForSession && win && !win.isDestroyed());
    // Always start the frame recorder when stream capture is enabled — it
    // buffers frames for click captures AND is used for interval/hotkey
    // captures to avoid calling desktopCapturer.getSources() on every capture.
    // On Linux/Wayland, each getSources() call goes through the XDG portal and
    // shows a permission dialog; the stream backend eliminates that by keeping
    // a live video stream open for the duration of the recording session.
    const recorderWanted = this.settings.get('capture.streamCapture') !== false;
    // Recording is not "live" until the window is hidden and the buffer is
    // primed. While warming up, the window is still visible and over the
    // user's work, so clicks in this period are ignored (onOsClick checks
    // warmingUp) instead of being skipped erratically or shot post-click —
    // the bug that made a restarted recording "stop after one click".
    this.warmingUp = Boolean(wantHide || recorderWanted);
    const settleMs = Number(this.settings.get('capture.postHideSettleMs'));
    const run = async () => {
      if (!this.session || this.session.paused) { this.warmingUp = false; return; }
      if (recorderWanted) {
        // Warm the recorder, but never let a slow backend start (it waits up
        // to several seconds for the capture stream) keep the window visible
        // and recording un-armed. Cap the wait; if it isn't ready by then,
        // hide anyway and let the first click or two take the fresh-shot
        // fallback while the stream finishes coming up in the background.
        const warm = this.startClickFrameBackend().catch(() => {});
        let capTimer = null;
        const cap = new Promise((r) => { capTimer = setTimeout(r, WARMUP_MAX_MS); });
        await Promise.race([warm, cap]);
        if (capTimer) clearTimeout(capTimer);
        if (!this.session || this.session.paused) { this.warmingUp = false; return; }
      }
      if (wantHide && win && !win.isDestroyed() && win.isVisible()) {
        // On Linux, always minimize rather than hide. GNOME's system tray
        // (StatusNotifier) is unreliable — it can fail or half-export over
        // dbus — so a hidden window can be impossible to bring back, leaving
        // the user unable to stop the recording. A minimized window is always
        // restorable from the taskbar, and minimized windows aren't rendered
        // so they still stay out of the fullscreen capture.
        if (process.platform === 'linux') {
          win.minimize();
        } else {
          win.hide();
        }
        // Let a couple of frames of the now-unobscured screen land before
        // the user's first click, so that frame shows their work, not the
        // app window that was just dismissed.
        await new Promise((r) => setTimeout(r, Number.isFinite(settleMs) ? settleMs : 150));
      }
      this.warmingUp = false;
    };
    run().catch(() => { this.warmingUp = false; });
  }

  finishSession({ bringToFront = false } = {}) {
    this.hideAreaOutline();
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    this.warmingUp = false;
    this.stopClickWatcher();
    this.stopFrameLoop();
    this.stopClickFrameBackend();
    this.destroySessionTray();
    this.closeRecordingControls();
    this.saveRecordedTime();
    const guideId = this.session && this.session.guideId;
    this.session = null;
    if (guideId) this.handOverRecording(guideId);
    // A finished session never records: release the power blocker here so it
    // can't outlive the recording (finish from any path — bar, tray, quit).
    this.syncPower();
    if (this.hiddenForSession || bringToFront) {
      this.hiddenForSession = false;
      this.showWindow();
    }
    this.notify('capture:state', this.state());
  }

  /**
   * Add the time since recording last started to the guide, for its
   * Estimated time. Paused time doesn't count; a session that was set up but
   * never started adds nothing, since sessions start paused.
   */
  saveRecordedTime() {
    const session = this.session;
    if (!session?.recordingSince) return;
    const seconds = Math.round((Date.now() - session.recordingSince) / 1000);
    session.recordingSince = null;
    if (!seconds) return;
    try {
      this.store.addRecordedTime(session.guideId, seconds);
      // The open editor reloads on this, so the new time shows.
      this.notify('capture:added', { guideId: session.guideId });
    } catch (error) {
      clog('saving the recording time failed:', error.message);
    }
  }

  /**
   * Once the clicks still in the queue are stored, pass the recording's PNG
   * steps on to be converted (onRecordingSaved).
   */
  handOverRecording(guideId) {
    // One waiting hand-over per guide: steps added before it collects join it.
    if (this.handOvers.has(guideId)) return this.handOvers.get(guideId);
    const handOver = this.clickQueue.catch(() => {}).then(async () => {
      this.handOvers.delete(guideId);
      const stepIds = [...(this.pngSteps.get(guideId) || [])];
      this.pngSteps.delete(guideId);
      if (stepIds.length && this.onRecordingSaved) await this.onRecordingSaved(guideId, stepIds);
    }).catch((error) => clog('converting the recording screenshots failed:', error.message));
    this.handOvers.set(guideId, handOver);
    this.recordingSaved = handOver;
    return handOver;
  }

  /**
   * Best-effort drain of clicks still encoding in the queue, for application
   * shutdown. Resolves when the queue settles or the deadline passes so quit
   * is never blocked indefinitely. Clicks captured mid-session are pinned to
   * their guide id and stored even after the session ends (see onOsClick).
   */
  async drainPendingClicks(timeoutMs = 2000) {
    try {
      await Promise.race([
        this.clickQueue.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, Math.max(0, timeoutMs))),
      ]);
    } catch {
      // best effort
    }
  }

  /**
   * True when the user is interacting with StepForge itself. Deliberately
   * based on cursor position over the visible window, not isFocused():
   * some compositors (WSLg) report focus as stuck-true, which would block
   * every automatic capture forever.
   */
  userIsInApp() {
    if (this.recordingControls && this.recordingControls.contains(this.screen.getCursorScreenPoint())) return true;
    const win = this.getWindow();
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return false;
    const cur = this.screen.getCursorScreenPoint();
    const b = win.getBounds();
    return cur.x >= b.x && cur.x <= b.x + b.width && cur.y >= b.y && cur.y <= b.y + b.height;
  }

  /** One capture inside the active session (hotkey/click/interval/manual). */
  async sessionCapture(trigger = 'hotkey', clickPos = null, clickMeta = null) {
    // A click that was registered while recording carries its guide id
    // (see enqueueClickCapture) and must become a step even if the session
    // was paused or finished while it sat behind slower clicks in the
    // queue. Dropping queued clicks at stop time is how "I clicked five
    // times and only got two steps" happens on hosts with slow encodes.
    const queuedClickGuide = trigger === 'click' && clickMeta && clickMeta.guideId
      ? clickMeta.guideId
      : null;
    if (!this.session || this.session.paused) {
      if (!queuedClickGuide) return { ok: false, reason: 'no active capture session' };
    } else if (trigger !== 'manual' && this.userIsInApp()) {
      // Automatic triggers stand down while the user is in StepForge, so the
      // app stays clickable mid-session and never screenshots itself.
      return { ok: false, reason: 'skipped — StepForge is focused' };
    }

    // Clicks are served from the frame recorder: the chosen frame was
    // captured at (or moments before) the click instant, so the background
    // matches what the user clicked on. A click that lands while a grab is
    // in flight waits for that frame instead of being dropped, so fast
    // clicking still yields one step per click.
    if (trigger === 'click') {
      const clickAt = clickMeta && Number.isFinite(clickMeta.at) ? clickMeta.at : Date.now();
      // Prefer the frame the click was paired with at event time (see
      // enqueueClickCapture); ask now only when no eager pairing happened.
      const frame = clickMeta && clickMeta.framePromise
        ? await clickMeta.framePromise
        : await this.frameForClick(clickPos, clickAt);
      const sessionLive = this.session && !this.session.paused;
      const guideId = sessionLive ? this.session.guideId : queuedClickGuide;
      if (!guideId) return { ok: false, reason: 'no active capture session' };
      // The tray gesture that stopped the session is itself a hook click in
      // the queue — storing it would append a junk step of the menu. Discard
      // only that one click, matched by position so a fast workflow click is
      // never collateral damage.
      if (!sessionLive && this.isStopGesture(clickPos, clickAt)) {
        clog('click@', clickAt, 'discarded — it triggered the session stop');
        return { ok: false, reason: 'click stopped the session' };
      }
      if (frame) {
        clog('click@', clickAt, 'frame', frame.source || 'loop',
          'started', frame.startedAt - clickAt, 'ms, captured', frame.capturedAt - clickAt, 'ms rel. click');
        const ready = clickMeta && clickMeta.preparedPromise ? await clickMeta.preparedPromise : null;
        const shot = ready ? ready.shot : await this.clickShot(frame, clickMeta);
        const result = await this.storeFrameAsStep(guideId, shot.mode, shot, clickPos, clickMeta, ready && ready.prepared);
        // Pending -> stored in one update, so the count never jumps by two.
        if (result.ok) {
          this.settlePendingClick(clickMeta, false);
          this.noteStepAdded(result.step, trigger, guideId);
        }
        return result;
      }
      if (!sessionLive) return { ok: false, reason: 'session ended before the fallback shot' };
      // No usable pre-click frame. In strict mode a fresh shot now would be a
      // POST-click frame — exactly what strict mode promises never to store.
      // Skip with a visible diagnostic instead of silently labeling a
      // post-click fallback as strict. Non-strict mode keeps the legacy
      // fresh-shot fallback below.
      if (this.strictClickFrames()) {
        clog('click@', clickAt, 'strict mode — no pre-click frame; skipping rather than storing a post-click shot');
        this.notify('capture:diagnostic', {
          kind: 'strict-click-skipped',
          guideId,
          reason: t('No pre-click frame was ready for this click. In strict timing mode StepForge skips the shot rather than capturing the screen after the click.'),
        });
        return { ok: false, reason: 'strict mode: no pre-click frame available for this click' };
      }
      clog('click@', clickAt, 'no frame qualified — falling back to a fresh (post-click) shot');
    }

    // For non-click triggers (interval, hotkey, manual) pull the latest frame
    // from the stream backend's ring buffer when available. This avoids a
    // desktopCapturer.getSources() call per capture — on Linux/Wayland that
    // call goes through the XDG portal and shows a dialog every time.
    //
    // No clickPos: a timed capture has no click position, and passing a cursor
    // point here is actively harmful on Wayland — getCursorScreenPoint() can
    // return a stale/out-of-bounds point, which makes the backend reject the
    // frame (wrong display / out of bounds) and fall through to a getSources()
    // shot, i.e. a portal dialog on every interval tick.
    if (trigger !== 'click' && this.streamBackend && this.streamBackend.isActive()) {
      const guideId = this.session.guideId;
      // Window mode on Windows: find the active window first, so the frame
      // comes from the monitor it is on.
      const area = this.session.area;
      const windowMode = !area && this.windowModeCrops();
      const windowBounds = windowMode ? await this.activeWindowBounds() : null;
      const frame = await this.streamBackend.frameForClick({
        clickPos: area || windowBounds ? this.windowAnchor(area || windowBounds) : null,
        clickAt: Date.now(),
        strict: false, // no pre/post-click constraint for timed captures
        leadMs: 0,
        failable: false, // a slow timed-capture encode must not kill the stream
      }).catch(() => null);
      if (frame) {
        const shot = area ? await this.areaFrame(frame, area) : windowMode ? await this.windowFrame(frame, windowBounds) : frame;
        const result = await this.storeFrameAsStep(guideId, shot.mode, shot);
        if (result.ok) this.noteStepAdded(result.step, trigger);
        clog(trigger, 'capture stored from stream; total', this.session && this.session.count);
        return result;
      }
      clog(trigger, 'capture: no frame from stream this tick — will retry next tick');
    } else if (trigger !== 'click' && this.onWayland()) {
      clog(trigger, 'capture: stream backend not active (active=',
        Boolean(this.streamBackend && this.streamBackend.isActive()), ')');
    }

    // On Wayland the only screen-grab fallback below is desktopCapturer
    // .getSources(), which pops the XDG portal dialog every call. For the
    // automatic timed triggers that would mean a dialog on every tick, so skip
    // the fallback and wait for the open stream to deliver a frame on a later
    // tick. Explicit captures (manual, and click on X11) still fall through —
    // one dialog for one deliberate action.
    if (this.onWayland() && (trigger === 'interval' || trigger === 'hotkey')) {
      return { ok: false, reason: 'waiting for the screen-share stream' };
    }

    if (this.shooting) return { ok: false, reason: t('capture already in progress') };
    this.shooting = true;
    try {
      const mode = this.settings.get('capture.mode') || 'fullscreen';
      const area = this.session.area;
      const grabMode = mode === 'region' || area ? 'fullscreen' : mode;
      const finalResult = await this.shoot({
        guideId: this.session.guideId,
        mode: grabMode,
        delayMs: 0,
        hideWindowDelayMs: trigger === 'click' ? CLICK_CAPTURE_HIDE_DELAY_MS : null,
        refocus: false, // don't steal focus from the app the user is documenting
        clickPos,
        // The clicked window, not whichever is active by the time this runs.
        ...(trigger === 'click' && !area && this.windowModeCrops() ? { windowBounds: clickMeta ? clickMeta.windowBounds : null } : {}),
        ...(area ? { area } : {}),
      });
      if (finalResult.ok) {
        this.settlePendingClick(clickMeta, false);
        this.noteStepAdded(finalResult.step, trigger);
      }
      return finalResult;
    } finally {
      this.shooting = false;
    }
  }

  /** The frame a click stores: its recording's area, or in Window mode on Windows, the clicked window cut from the screen. */
  async clickShot(frame, clickMeta) {
    if (clickMeta && clickMeta.area) return await this.areaFrame(frame, clickMeta.area);
    return this.windowModeCrops() ? this.windowFrame(frame, clickMeta ? clickMeta.windowBounds : null) : frame;
  }

  /** A click's frame and prepared step, once one of the CLICK_PREPARE_SLOTS is free. */
  async prepareClickStep(frame, clickPos, clickMeta) {
    // A finished click hands its slot straight to the oldest waiting one.
    if (this.preparing >= CLICK_PREPARE_SLOTS) await new Promise((resolve) => this.prepareWaiting.push(resolve));
    else this.preparing += 1;
    try {
      const shot = await this.clickShot(frame, clickMeta);
      return { shot, prepared: await this.prepareStep(shot.mode, shot, clickPos, clickMeta) };
    } finally {
      const next = this.prepareWaiting.shift();
      if (next) next();
      else this.preparing -= 1;
    }
  }

  noteStepAdded(step, trigger, guideId = null) {
    // Steps from queued clicks can land after the session object is gone.
    if (this.session) this.session.count += 1;
    if (this.recordingControls) this.recordingControls.update();
    this.notify('capture:added', {
      guideId: guideId || (this.session && this.session.guideId),
      step,
      trigger,
    });
    this.notify('capture:state', this.state());
    if (this.rebuildTrayMenu) this.rebuildTrayMenu(); // refresh step counter
  }

  hotkeyCapture() {
    return this.sessionCapture('hotkey');
  }

  // ---- click-triggered capture --------------------------------------------

  /**
   * Fallback frame recorder: a continuous screen-grab loop in the main
   * process, used only when the stream backend can't run. It keeps the most
   * recent frames buffered so a click can be served from a frame grabbed at
   * (or moments before) the instant of the click — a fresh grab started
   * after the click would land hundreds of ms late and show the click's
   * effects instead of what the user clicked on. Its cadence is capped at
   * FRAME_LOOP_IDLE_MS because tighter grabbing here starves the event loop
   * and delays the very click events it serves.
   */
  startFrameLoop() {
    if (this.frameLoopRunning) return;
    this.frameLoopRunning = true;
    const tick = async () => {
      if (!this.frameLoopRunning) return;
      if (!this.session || this.session.paused) {
        this.frameLoopRunning = false;
        this.frameLoopInFlight = false;
        return;
      }
      try {
        if (!this.shooting) {
          this.frameLoopInFlight = true;
          this.frameLoopGrabStartedAt = Date.now();
          const frame = await this.captureCurrentFrame(this.recorderMode(), null, this.frameLoopGrabStartedAt);
          if (this.frameLoopRunning) this.acceptFrame(frame);
        }
      } catch {
        // Grab failures are fine — clicks fall back to a one-off fresh shot.
      } finally {
        this.frameLoopInFlight = false;
        this.frameLoopGrabStartedAt = null;
        if (this.frameLoopRunning && this.session && !this.session.paused) {
          this.frameLoopTimer = setTimeout(tick, FRAME_LOOP_IDLE_MS);
        }
      }
    };
    this.frameLoopTimer = setTimeout(tick, 0);
  }

  /** Store a grabbed frame and hand it to any clicks waiting on it. */
  acceptFrame(frame) {
    this.latestFrame = frame;
    this.recentFrames.push(frame);
    const cutoff = Date.now() - RECENT_FRAME_RETENTION_MS;
    this.recentFrames = this.recentFrames
      .filter((f) => f && f.capturedAt >= cutoff)
      .slice(-RECENT_FRAME_LIMIT);
    const waiters = this.frameWaiters;
    this.frameWaiters = [];
    for (const resolve of waiters) resolve(frame);
  }

  /** Resolves with the next frame the loop grabs (null on timeout/stop). */
  nextFrame(timeoutMs) {
    return new Promise((resolve) => {
      const entry = (frame) => {
        clearTimeout(timer);
        resolve(frame);
      };
      const timer = setTimeout(() => {
        this.frameWaiters = this.frameWaiters.filter((w) => w !== entry);
        resolve(null);
      }, timeoutMs);
      this.frameWaiters.push(entry);
    });
  }

  stopFrameLoop() {
    if (this.frameLoopTimer) {
      clearTimeout(this.frameLoopTimer);
      this.frameLoopTimer = null;
    }
    this.frameLoopRunning = false;
    this.frameLoopGrabStartedAt = null;
    this.latestFrame = null;
    this.recentFrames = [];
    const waiters = this.frameWaiters;
    this.frameWaiters = [];
    for (const resolve of waiters) resolve(null);
  }

  /**
   * The frame for a click. On Windows that is the hook's own screenshot,
   * taken at the button-down with the real pointer drawn on the click point;
   * a stream frame's pointer is wherever the mouse was when it was sampled.
   * Without one (another OS, or the hook could not take it) the stream frame.
   */
  async clickFrame(clickPos, clickAt) {
    const shot = this.hookShots && clickPos ? await this.hookShots.take(clickAt, HOOK_SHOT_WAIT_MS) : null;
    if (shot) {
      try {
        const frame = await this.hookShotFrame(shot, clickPos, clickAt);
        if (frame) return frame;
        clog('click@', clickAt, 'hook screenshot is not of the clicked display; using the stream');
      } catch (error) {
        clog('click@', clickAt, 'hook screenshot unreadable; using the stream:', error.message);
      }
    }
    return this.frameForClick(clickPos, clickAt);
  }

  /** A hook screenshot (one monitor, raw BGRA in physical pixels) as a frame, or null if it is not the clicked display. */
  async hookShotFrame(shot, clickPos, clickAt) {
    let bitmap;
    try {
      bitmap = await fs.promises.readFile(shot.file);
    } finally {
      await fs.promises.unlink(shot.file).catch(() => {});
    }
    const display = this.screen.getDisplayNearestPoint(clickPos);
    const scale = display.scaleFactor || 1;
    if (bitmap.length !== shot.width * shot.height * 4
      || Math.abs(display.bounds.width * scale - shot.width) > 2
      || Math.abs(display.bounds.height * scale - shot.height) > 2) return null;
    for (let i = 3; i < bitmap.length; i += 4) bitmap[i] = 255; // GDI leaves alpha at 0
    const size = { width: shot.width, height: shot.height };
    return {
      mode: 'fullscreen',
      image: this.imageFromBitmap(bitmap, size),
      size,
      display,
      cursor: clickPos,
      startedAt: clickAt,
      capturedAt: clickAt,
      source: 'hook',
    };
  }

  /**
   * Frame representing the screen at the instant of one click.
   *
   * Order of preference:
   *  1. the stream backend's ring buffer (off-main-process, tight cadence);
   *  2. the legacy loop's buffered frames;
   *  3. waiting for the loop grab that was already in flight when the user
   *     clicked.
   * Selection semantics live in click-frames.js. In strict mode every path
   * obeys the same rule — never a frame whose grab started after the click —
   * and when nothing qualifies this returns null so the caller takes the
   * *explicit* fresh-shot fallback rather than silently passing a post-click
   * frame off as the click-time screen.
   */
  async frameForClick(clickPos = null, clickAt = Date.now()) {
    // On Windows a Window recording pairs clicks with full-screen frames too;
    // sessionCapture cuts the clicked window out of the one it gets.
    let grabMode = this.recorderMode();
    // Window grabs need the frame loop's desktopCapturer filtering, which does
    // not run on Wayland. Without this fallback every click would find no
    // frame and be skipped, so window mode would record nothing. Use the
    // full-screen stream frame instead and say so.
    if (grabMode === 'window' && this.windowModeFallsBack()) {
      clog('window mode is unavailable on this Wayland session; using the full-screen stream frame');
      if (!this.windowFallbackNoted && this.session) {
        this.windowFallbackNoted = true;
        this.notify('capture:diagnostic', {
          kind: 'window-mode-unavailable',
          guideId: this.session.guideId,
          reason: windowFallbackNote(),
        });
      }
      grabMode = 'fullscreen';
    }
    const clickTime = Number.isFinite(clickAt) ? clickAt : Date.now();
    // Click lead: prefer a frame captured a little *before* the hook
    // timestamp. The hook fires on button-down, but the visible UI often
    // starts reacting within a frame or two (hover→press states, the cursor
    // settling) and capture-stream pixels lag the real screen slightly, so a
    // frame timestamped right at the click can still show the click's onset.
    // The lead is a *preference*: selection falls back to any pre-click
    // frame when none is old enough, so it never forces a post-click fresh
    // shot. Tunable via capture.clickLeadMs.
    const leadMs = Math.max(0, Number(this.settings.get('capture.clickLeadMs')) || 0);
    const strict = this.strictClickFrames();
    const opts = {
      clickAt: clickTime,
      leadMs,
      clickPos,
      mode: grabMode,
      strict,
      maxAgeMs: CLICK_FRAME_MAX_AGE_MS,
      startSlackMs: CLICK_FRAME_START_SLACK_MS,
    };

    if (this.streamBackend && this.streamBackend.isActive() && grabMode === 'fullscreen') {
      // On Wayland the stream is the only capture path (no frame-loop fallback),
      // so a slow PNG encode must not let the 2-strikes rule tear it down.
      const frame = await this.streamBackend.frameForClick({
        clickPos, clickAt: clickTime, strict, leadMs, failable: !this.onWayland(),
      });
      if (frame) return frame;
      // No qualifying frame (or the backend just went unhealthy): fall
      // through to the loop buffer / fresh-shot fallbacks below.
    }

    const buffered = selectFrameForClick(
      [...this.recentFrames, this.latestFrame].filter((f, i, arr) => f && arr.indexOf(f) === i),
      opts,
    );
    if (buffered) return buffered;
    if (!this.frameLoopRunning) return null;

    if (strict) {
      // Only a grab already in flight when the user clicked can still
      // qualify: its pixels predate the click even though it completes
      // after. Any grab starting later is post-click by definition, so
      // don't wait around for one — return immediately and let the caller
      // take the fresh-shot fallback.
      const inFlightStartedBeforeClick = this.frameLoopInFlight
        && Number.isFinite(this.frameLoopGrabStartedAt)
        && this.frameLoopGrabStartedAt <= clickTime;
      if (!inFlightStartedBeforeClick) return null;
      const next = await this.nextFrame(CLICK_FRAME_WAIT_MS);
      return frameUsableForClick(next, { ...opts, allowInFlight: true }) ? next : null;
    }

    // Balanced (legacy) mode: wait for the next loop frame and accept it if
    // its grab started within the slack window after the click.
    const deadline = Date.now() + CLICK_FRAME_WAIT_MS;
    while (this.frameLoopRunning && Date.now() < deadline) {
      const next = await this.nextFrame(Math.max(1, deadline - Date.now()));
      if (frameUsableForClick(next, { ...opts, allowInFlight: true })) return next;
      if (next && Number.isFinite(next.startedAt)
        && next.startedAt > clickTime + CLICK_FRAME_START_SLACK_MS) {
        // Grabs only get later from here; let the fresh-shot path handle it.
        return null;
      }
    }
    return null;
  }

  // ---- click-frame backends -------------------------------------------------

  /**
   * Bring up the frame recorder for a recording run. The stream backend is
   * the architecture path (capture entirely off the main process); the
   * in-process frame loop is the fallback when streams can't start — and the
   * automatic degradation target if the worker stops answering mid-session.
   */
  async startClickFrameBackend() {
    // The worker streams screens; X11 window-mode grabs need the loop's
    // source-filtering logic (Windows cuts windows out of the screen stream
    // instead, see recorderMode). But the loop isn't viable on Wayland
    // (getSources is broken/portal), so there we always take the stream
    // backend regardless of the streamCapture/window settings. Chromium's
    // desktop stream always draws the cursor and the loop's grabs never do,
    // so Hide cursor takes the loop too.
    if (this.canUseFrameLoop()
      && (this.settings.get('capture.streamCapture') === false || this.recorderMode() === 'window'
        || this.settings.get('capture.hideCursor'))) {
      this.startFrameLoop();
      return;
    }
    if (this.streamBackend || this.streamBackendStarting) return;
    // Generation token: a stop/finish/pause bumps it. If it changes while
    // this async start is in flight (e.g. the user finishes and restarts
    // before a slow start resolves), the backend we built belongs to a dead
    // session — discard it instead of installing it, and never leave
    // streamBackendStarting stuck so the new session can start its own.
    const gen = this.captureGen;
    this.streamBackendStarting = true;
    try {
      // eslint-disable-next-line global-require
      const { StreamCaptureBackend, createElectronHost } = require('./stream-backend');
      const backend = new StreamCaptureBackend({
        createHost: createElectronHost,
        onUnhealthy: () => this.degradeToFrameLoop(),
      });
      const displays = this.screen.getAllDisplays();
      // On Wayland, desktopCapturer.getSources() both fails to yield usable
      // source ids AND pops the portal dialog. Skip it entirely and drive the
      // worker through getDisplayMedia (the portal picker chooses the screen).
      const useDisplayMedia = this.onWayland();
      const sources = useDisplayMedia ? [] : await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 }, // ids only — do not capture thumbnails
      });
      const ok = await backend.start({
        displays,
        sources: sources.map((s) => ({ id: s.id, display_id: s.display_id })),
        sampleMs: this.settings.get('capture.frameSampleMs') || 100,
        useDisplayMedia,
      });
      const stale = gen !== this.captureGen;
      if (!ok || stale || !this.session || this.session.paused) {
        backend.stop();
        if (!stale && this.session && !this.session.paused) {
          if (this.canUseFrameLoop()) {
            console.error('[stepforge] stream capture backend failed to start — using in-process frame loop');
            this.startFrameLoop();
          } else {
            // On Wayland the frame loop would spam getSources() (portal) with
            // nothing usable, so there's no fallback — the recording needs the
            // portal stream. Tell the user how to recover.
            console.error('[stepforge] screen-share stream did not start — pick a screen in the share dialog, or stop and start recording again');
          }
        }
        return;
      }
      this.streamBackend = backend;
      // Visible in normal output (one line per recording): confirms the screen
      // stream came up, so a "nothing records" report can be told apart from a
      // stream that never started (which logs the failure paths above).
      console.log(`[stepforge] screen-capture stream active (${useDisplayMedia ? 'getDisplayMedia/portal' : 'desktopCapturer'})`);
      this.notify('capture:state', this.state());
    } catch (err) {
      if (gen === this.captureGen && this.session && !this.session.paused) {
        if (this.canUseFrameLoop()) {
          console.error(`[stepforge] stream capture backend error (${err && err.message}) — using in-process frame loop`);
          this.startFrameLoop();
        } else {
          console.error(`[stepforge] screen-share stream error (${err && err.message}) — stop and start recording again`);
        }
      }
    } finally {
      if (gen === this.captureGen) this.streamBackendStarting = false;
    }
  }

  stopClickFrameBackend() {
    // Invalidate any in-flight start (see captureGen above) and free the
    // guard so the next session can start a fresh backend immediately.
    this.captureGen += 1;
    this.streamBackendStarting = false;
    if (!this.streamBackend) return;
    const backend = this.streamBackend;
    this.streamBackend = null;
    backend.stop();
  }

  /**
   * The worker stopped answering frame requests. Capture must not silently
   * stop mid-session: drop the backend and run the in-process loop for the
   * rest of the recording.
   */
  degradeToFrameLoop() {
    this.streamBackend = null;
    if (this.canUseFrameLoop()) {
      console.error('[stepforge] stream capture backend unhealthy — falling back to in-process frame loop');
      if (this.session && !this.session.paused) this.startFrameLoop();
    } else {
      // On Wayland the frame loop isn't viable (getSources is broken/portal),
      // so there's nothing to fall back to — the stream is the only path.
      console.error('[stepforge] screen-share stream stopped — stop and start recording again to re-share');
    }
    this.notify('capture:state', this.state());
  }

  startClickWatcher() {
    this.stopClickWatcher();
    try {
      this.clickWatcherBuf = '';
      this.linuxEvent = null;
      if (process.platform === 'linux' && !this.onWayland() && hasBinary('xinput')) {
        // Stream raw button events from the X server; one capture per press.
        // xinput block-buffers stdout when piped, so a press event can sit
        // in its buffer until later motion events flush it — by then the
        // cursor read in onOsClick lands where the mouse moved *after* the
        // click. stdbuf -oL forces line-buffering so events (and the cursor
        // read) line up with the actual click instant.
        // (Skipped on Wayland: xinput only sees XWayland events — see isWayland.)
        const argv = hasBinary('stdbuf')
          ? ['stdbuf', '-oL', 'xinput', 'test-xi2', '--root']
          : ['xinput', 'test-xi2', '--root'];
        this.clickWatcher = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'ignore'] });
        this.clickSource = 'x11';
        this.clickWatcher.stdout.on('data', (chunk) => {
          this.ingestClickWatcherChunk(chunk.toString(), 'linux');
        });
      } else if (process.platform === 'linux' && readableEvdevMouseNodes().length > 0) {
        // Wayland (or X11 without xinput): read mouse buttons from the kernel
        // input layer. This is the only global click source on Wayland, but it
        // carries no cursor position — onOsClick gets a null point, so steps are
        // captured per click without a marker. (X11 prefers the xinput branch
        // above, which does carry root coordinates for the marker.)
        this.startEvdevWatcher();
      } else if (process.platform === 'win32') {
        // Use a low-level Windows mouse hook instead of polling
        // GetAsyncKeyState. The low bit from GetAsyncKeyState can be consumed
        // by other processes and a polling loop can miss short clicks under
        // load; WH_MOUSE_LL gives us one event for each button-down, with the
        // hook-time cursor position and timestamp.
        //
        // Raw typed-text capture is a keylogging surface, so the hook only
        // emits printable CHAR events when the user explicitly opted in; by
        // default the characters never even cross the process boundary.
        const captureTypedText = this.settings.get('capture.captureTypedText') ? 'true' : 'false';
        const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
$refs = @('System.dll', 'System.Core.dll', [System.Windows.Automation.AutomationElement].Assembly.Location, [System.Windows.Automation.ControlType].Assembly.Location, [System.Windows.Point].Assembly.Location)
Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

public static class SFHook {
  private const int WH_MOUSE_LL = 14;
  private const int WH_KEYBOARD_LL = 13;
  private const int WM_LBUTTONDOWN = 0x0201;
  private const int WM_RBUTTONDOWN = 0x0204;
  private const int WM_MBUTTONDOWN = 0x0207;
  private const int WM_XBUTTONDOWN = 0x020B;
  private const int WM_KEYDOWN = 0x0100;
  private const int WM_SYSKEYDOWN = 0x0104;
  private const long UnixEpochMilliseconds = 62135596800000L;
  // Opting this process out of Windows Power Throttling (EcoQoS). In a
  // power-saving plan the OS CPU-starves background processes; a starved
  // low-level mouse hook whose callback exceeds LowLevelHooksTimeout is
  // silently skipped by Windows (events stop arriving) while the process
  // stays alive, so clicks are missed with no error — the "only the first
  // couple of clicks were captured" symptom.
  private const int ProcessPowerThrottling = 4;
  private const uint PROCESS_POWER_THROTTLING_CURRENT_VERSION = 1;
  private const uint PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1;
  private const uint HIGH_PRIORITY_CLASS = 0x00000080;

  private static readonly uint AppProcessId = ${process.pid};
  private static readonly bool CaptureTypedText = ${captureTypedText};
  private static IntPtr hook = IntPtr.Zero;
  private static IntPtr keyHook = IntPtr.Zero;
  private static LowLevelMouseProc proc = MouseHookCallback;
  private static LowLevelKeyboardProc keyProc = KeyboardHookCallback;
  private static readonly ConcurrentQueue<string> queue = new ConcurrentQueue<string>();
  private static readonly AutoResetEvent signal = new AutoResetEvent(false);
  private static readonly string ShotDir = Environment.GetEnvironmentVariable("STEPFORGE_SHOT_DIR");
  private static readonly ConcurrentQueue<long[]> shotQueue = new ConcurrentQueue<long[]>();
  private static readonly AutoResetEvent shotSignal = new AutoResetEvent(false);
  private static int shotCount;

  [StructLayout(LayoutKind.Sequential)]
  private struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)]
  private struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
  [StructLayout(LayoutKind.Sequential)]
  private struct BITMAPINFOHEADER {
    public int biSize, biWidth, biHeight; public short biPlanes, biBitCount;
    public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct CURSORINFO { public int cbSize, flags; public IntPtr hCursor; public POINT pt; }
  [StructLayout(LayoutKind.Sequential)]
  private struct ICONINFO { public bool fIcon; public int xHotspot, yHotspot; public IntPtr hbmMask, hbmColor; }

  [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
  [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
  [DllImport("user32.dll")] private static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] private static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
  [DllImport("user32.dll")] private static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, uint step, IntPtr brush, uint flags);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER info, uint usage, out IntPtr bits, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
  [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
  [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT {
    public int x;
    public int y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSLLHOOKSTRUCT {
    public POINT pt;
    public uint mouseData;
    public uint flags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSG {
    public IntPtr hwnd;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public POINT pt;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct PROCESS_POWER_THROTTLING_STATE {
    public uint Version;
    public uint ControlMask;
    public uint StateMask;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct KBDLLHOOKSTRUCT {
    public uint vkCode;
    public uint scanCode;
    public uint flags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
  private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll")]
  private static extern short GetKeyState(int nVirtKey);

  [DllImport("user32.dll")]
  private static extern bool GetKeyboardState([Out] byte[] lpKeyState);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int ToUnicode(uint wVirtKey, uint wScanCode, byte[] lpKeyState,
      System.Text.StringBuilder pwszBuff, int cchBuff, uint wFlags);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);

  [DllImport("user32.dll")]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);

  [DllImport("user32.dll")]
  private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetProcessInformation(IntPtr hProcess, int ProcessInformationClass, ref PROCESS_POWER_THROTTLING_STATE ProcessInformation, uint ProcessInformationSize);

  [DllImport("kernel32.dll")]
  private static extern IntPtr GetCurrentProcess();

  [DllImport("kernel32.dll")]
  private static extern bool SetPriorityClass(IntPtr hProcess, uint dwPriorityClass);

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern IntPtr WindowFromPoint(POINT point);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint processAccess, bool bInheritHandle, uint processId);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr hObject);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, System.Text.StringBuilder lpExeName, ref uint lpdwSize);

  private static string GetFwTitle(IntPtr hwnd) {
    try {
      if (hwnd == IntPtr.Zero) return "";
      var sb = new System.Text.StringBuilder(512);
      GetWindowText(hwnd, sb, sb.Capacity);
      return sb.ToString();
    } catch { return ""; }
  }

  private static string GetFwApp(IntPtr hwnd) {
    try {
      if (hwnd == IntPtr.Zero) return "";
      uint pid = 0;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid == 0) return "";
      IntPtr hProc = OpenProcess(0x1000u, false, pid);
      if (hProc == IntPtr.Zero) return "";
      var sb = new System.Text.StringBuilder(260);
      uint sz = (uint)sb.Capacity;
      QueryFullProcessImageName(hProc, 0u, sb, ref sz);
      CloseHandle(hProc);
      string path = sb.ToString();
      return string.IsNullOrEmpty(path) ? "" : System.IO.Path.GetFileNameWithoutExtension(path);
    } catch { return ""; }
  }

  // Base64-encodes a string for safe line-protocol transmission; "-" for empty.
  private static string B64(string s) {
    if (string.IsNullOrEmpty(s)) return "-";
    try { return Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(s)); } catch { return "-"; }
  }

  private sealed class ElementSnapshot {
    public int X, Y, Generation;
    public long At;
    public IntPtr Window;
    public string Line;
  }
  private static volatile ElementSnapshot hoveredElement;
  private static int elementGeneration;
  [DllImport("user32.dll")]
  private static extern bool GetCursorPos(out POINT point);

  // UIA can block on another application's process. Keep it off the hook
  // thread and use only a fresh snapshot at the exact click position.
  private static void ElementLoop() {
    while (true) {
      try {
        POINT point;
        if (GetCursorPos(out point)) {
          int generation = elementGeneration;
          long started = DateTime.UtcNow.Ticks;
          IntPtr window = GetForegroundWindow();
          var element = AutomationElement.FromPoint(new System.Windows.Point(point.x, point.y));
          var current = element.Current;
          string tab = "";
          bool titleBar = false;
          var parent = element;
          for (int depth = 0; depth < 6; depth++) {
            parent = TreeWalker.ControlViewWalker.GetParent(parent);
            if (parent == null) break;
            var info = parent.Current;
            if (info.ControlType == ControlType.TabItem) { tab = info.Name; break; }
            if (info.ControlType == ControlType.TitleBar) { titleBar = true; break; }
            if (info.ControlType == ControlType.Window) break;
          }
          string app = "";
          try {
            using (var process = System.Diagnostics.Process.GetProcessById(current.ProcessId)) { app = process.ProcessName; }
          } catch { }
          POINT after;
          if (GetCursorPos(out after) && after.x == point.x && after.y == point.y && window == GetForegroundWindow()) {
            string role = System.Text.RegularExpressions.Regex.Replace(current.ControlType.ProgrammaticName.Replace("ControlType.", ""), "([a-z])([A-Z])", "$1 $2").ToLowerInvariant();
            hoveredElement = new ElementSnapshot {
              X = point.x, Y = point.y, At = started, Window = window, Generation = generation,
              Line = "ELEM " + B64(current.IsPassword ? "Password" : current.Name) + " " + B64(role) + " " +
                B64(current.AutomationId) + " " + B64(tab) + " " + (titleBar ? "1" : "0") + " " + (current.IsPassword ? "1" : "0") + " " + B64(app)
            };
          } else { hoveredElement = null; }
        }
      } catch { hoveredElement = null; }
      Thread.Sleep(75);
    }
  }

  // Force this process to run at full CPU speed regardless of the power plan,
  // so the mouse-hook callback never trips LowLevelHooksTimeout and clicks
  // keep being delivered while the laptop is in eco / power-saving mode.
  private static void KeepProcessResponsive() {
    try {
      PROCESS_POWER_THROTTLING_STATE state = new PROCESS_POWER_THROTTLING_STATE();
      state.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
      // Control EXECUTION_SPEED and set its state bit to 0 => throttling off
      // (the documented way to opt a process out of EcoQoS).
      state.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
      state.StateMask = 0;
      SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, ref state, (uint)Marshal.SizeOf(state));
    } catch { }
    try { SetPriorityClass(GetCurrentProcess(), HIGH_PRIORITY_CLASS); } catch { }
  }

  public static void Run() {
    KeepProcessResponsive();
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }

    Thread writer = new Thread(WriterLoop);
    writer.IsBackground = true;
    writer.Start();
    Thread elements = new Thread(ElementLoop);
    elements.IsBackground = true;
    elements.SetApartmentState(ApartmentState.MTA);
    elements.Start();
    if (ShotDir != null) {
      Thread shooter = new Thread(ShotLoop);
      shooter.IsBackground = true;
      shooter.Priority = ThreadPriority.Highest;
      shooter.Start();
    }

    hook = SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(null), 0);
    if (hook == IntPtr.Zero) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
    // Keyboard hook is optional — if it fails we still get click titles.
    try { keyHook = SetWindowsHookEx(WH_KEYBOARD_LL, keyProc, GetModuleHandle(null), 0); } catch { }

    Console.Out.WriteLine("READY");
    Console.Out.Flush();

    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref msg);
      DispatchMessage(ref msg);
    }

    UnhookWindowsHookEx(hook);
    if (keyHook != IntPtr.Zero) UnhookWindowsHookEx(keyHook);
  }

  private static void WriterLoop() {
    while (true) {
      signal.WaitOne();
      string line;
      while (queue.TryDequeue(out line)) {
        Console.Out.WriteLine(line);
      }
      Console.Out.Flush();
    }
  }

  // Off the hook thread: Windows drops a hook whose callback is slow.
  private static void ShotLoop() {
    while (true) {
      shotSignal.WaitOne();
      long[] r;
      while (shotQueue.TryDequeue(out r)) {
        if (!System.IO.File.Exists(System.IO.Path.Combine(ShotDir, "armed"))) continue;
        string result = "-";
        try { result = Shot((int)r[0], (int)r[1], r[2]); } catch { }
        queue.Enqueue("SHOT " + r[2] + " " + result);
        signal.Set();
      }
    }
  }

  // The clicked monitor as raw top-down BGRA in ShotDir. A GDI copy of the
  // screen never has the pointer in it, so the one showing now is drawn with
  // its hotspot exactly on the click. Returns "left top width height file".
  public static string Shot(int x, int y, long at) {
    POINT pt; pt.x = x; pt.y = y;
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromPoint(pt, 2), ref mi)) return "-";
    RECT m = mi.rcMonitor;
    int w = m.right - m.left, h = m.bottom - m.top;
    var bi = new BITMAPINFOHEADER(); bi.biSize = 40; bi.biWidth = w; bi.biHeight = -h; bi.biPlanes = 1; bi.biBitCount = 32;
    IntPtr screen = GetDC(IntPtr.Zero), mem = CreateCompatibleDC(screen), bits;
    IntPtr dib = CreateDIBSection(screen, ref bi, 0, out bits, IntPtr.Zero, 0);
    IntPtr old = SelectObject(mem, dib);
    try {
      if (dib == IntPtr.Zero || !BitBlt(mem, 0, 0, w, h, screen, m.left, m.top, 0x40CC0020)) return "-";
      var ci = new CURSORINFO(); ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
      ICONINFO ii;
      if (Environment.GetEnvironmentVariable("STEPFORGE_HIDE_CURSOR") == null
          && GetCursorInfo(ref ci) && (ci.flags & 1) != 0 && GetIconInfo(ci.hCursor, out ii)) {
        DrawIconEx(mem, x - m.left - ii.xHotspot, y - m.top - ii.yHotspot, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
        DeleteObject(ii.hbmMask);
        DeleteObject(ii.hbmColor);
      }
      string name = at + "-" + Interlocked.Increment(ref shotCount) + ".bgra";
      int rowBytes = w * 4;
      var buffer = new byte[rowBytes * 64];
      using (var file = new System.IO.FileStream(System.IO.Path.Combine(ShotDir, name), System.IO.FileMode.CreateNew)) {
        for (int row = 0; row < h; row += 64) {
          int n = Math.Min(64, h - row) * rowBytes;
          Marshal.Copy(new IntPtr(bits.ToInt64() + (long)row * rowBytes), buffer, 0, n);
          file.Write(buffer, 0, n);
        }
      }
      return m.left + " " + m.top + " " + w + " " + h + " " + name;
    } finally {
      SelectObject(mem, old);
      DeleteObject(dib);
      DeleteDC(mem);
      ReleaseDC(IntPtr.Zero, screen);
    }
  }

  private static IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int message = wParam.ToInt32();
      string button = ButtonName(message, lParam);
      if (button != null) {
        MSLLHOOKSTRUCT data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        // Reject our windows at hook time, before a drag can move the bar
        // away from the press or the renderer can finish the session.
        uint targetPid;
        GetWindowThreadProcessId(WindowFromPoint(data.pt), out targetPid);
        if (targetPid == AppProcessId) return CallNextHookEx(hook, nCode, wParam, lParam);
        long unixMs = DateTime.UtcNow.Ticks / TimeSpan.TicksPerMillisecond - UnixEpochMilliseconds;
        // First, so the shot runs while the work below still holds the click.
        if (ShotDir != null) {
          shotQueue.Enqueue(new long[] { data.pt.x, data.pt.y, unixMs });
          shotSignal.Set();
        }
        // The window under the click, not the foreground one: this hook runs
        // before Windows activates the clicked window, so on the first click
        // into another app the foreground window is still the previous app.
        // All synchronous Win32 reads (no messages to other processes).
        IntPtr clicked = IntPtr.Zero;
        string area = "-";
        try { area = SFWindows.ForClick(data.pt.x, data.pt.y, out clicked); } catch { }
        try {
          IntPtr titled = clicked != IntPtr.Zero ? clicked : GetForegroundWindow();
          string t = GetFwTitle(titled), a = GetFwApp(titled);
          queue.Enqueue("CTX " + B64(t) + " " + B64(a) + " " + unixMs);
        } catch { }
        queue.Enqueue("WIN " + area);
        var target = hoveredElement;
        if (target != null && target.Generation == elementGeneration && target.X == data.pt.x && target.Y == data.pt.y &&
            target.Window == GetForegroundWindow() && DateTime.UtcNow.Ticks - target.At < TimeSpan.TicksPerMillisecond * 300) {
          queue.Enqueue(target.Line);
        }
        Interlocked.Increment(ref elementGeneration);
        hoveredElement = null;
        queue.Enqueue("CLICK " + data.pt.x + " " + data.pt.y + " " + button + " " + unixMs);
        signal.Set();
      }
    }
    return CallNextHookEx(hook, nCode, wParam, lParam);
  }

  private static IntPtr KeyboardHookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0 && (wParam.ToInt32() == WM_KEYDOWN || wParam.ToInt32() == WM_SYSKEYDOWN)) {
      try {
        KBDLLHOOKSTRUCT kb = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
        int vk = (int)kb.vkCode;
        bool ctrl = (GetKeyState(0x11) & 0x8000) != 0;
        bool alt  = (GetKeyState(0x12) & 0x8000) != 0;
        bool shift = (GetKeyState(0x10) & 0x8000) != 0;
        // Skip standalone modifier keys.
        bool isMod = vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x5B || vk == 0x5C;
        if (!isMod) {
          long unixMs = DateTime.UtcNow.Ticks / TimeSpan.TicksPerMillisecond - UnixEpochMilliseconds;
          if (ctrl || alt) {
            // Emit shortcut: "KEY Ctrl+T 123456"
            string name = VkName(vk);
            if (name != null) {
              string mods = (ctrl ? "Ctrl" : "") + (ctrl && (alt || shift) ? "+" : "") +
                            (alt ? "Alt" : "") + ((alt || ctrl) && shift ? "+" : "") +
                            (shift ? "Shift" : "");
              queue.Enqueue("KEY " + mods + "+" + name + " " + unixMs);
              signal.Set();
            }
          } else if (vk == 0x08) {
            queue.Enqueue("KEY Backspace " + unixMs); signal.Set();
          } else if (vk == 0x1B) {
            queue.Enqueue("KEY Escape " + unixMs); signal.Set();
          } else if (vk == 0x0D) {
            queue.Enqueue("KEY Enter " + unixMs); signal.Set();
          } else if (CaptureTypedText) {
            // Map to Unicode character using current keyboard layout + shift
            // state. Only reached when the user opted into typed-text capture;
            // otherwise raw characters are never read or emitted.
            byte[] ks = new byte[256];
            GetKeyboardState(ks);
            var sb = new System.Text.StringBuilder(4);
            int res = ToUnicode(kb.vkCode, kb.scanCode, ks, sb, 4, 0);
            if (res > 0) {
              char ch = sb[0];
              if (ch >= 0x20 && ch < 0x7F) {
                queue.Enqueue("CHAR " + (int)ch + " " + unixMs);
                signal.Set();
              }
            }
          }
        }
      } catch { }
    }
    return CallNextHookEx(keyHook, nCode, wParam, lParam);
  }

  private static string VkName(int vk) {
    if (vk >= 0x41 && vk <= 0x5A) return ((char)vk).ToString(); // A-Z
    if (vk >= 0x30 && vk <= 0x39) return ((char)vk).ToString(); // 0-9
    if (vk >= 0x70 && vk <= 0x87) return "F" + (vk - 0x6F);    // F1-F24
    switch (vk) {
      case 0x09: return "Tab";
      case 0x0D: return "Enter";
      case 0x1B: return "Escape";
      case 0x20: return "Space";
      case 0x21: return "PageUp";    case 0x22: return "PageDown";
      case 0x23: return "End";       case 0x24: return "Home";
      case 0x25: return "Left";      case 0x26: return "Up";
      case 0x27: return "Right";     case 0x28: return "Down";
      case 0x2E: return "Delete";
      case 0x6B: case 0xBB: return "Plus";
      case 0x6D: case 0xBD: return "Minus";
      case 0xBE: return "Period";    case 0xBF: return "Slash";
      default: return null;
    }
  }

  private static string ButtonName(int message, IntPtr lParam) {
    if (message == WM_LBUTTONDOWN) return "left";
    if (message == WM_RBUTTONDOWN) return "right";
    if (message == WM_MBUTTONDOWN) return "middle";
    if (message == WM_XBUTTONDOWN) {
      MSLLHOOKSTRUCT data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
      uint xButton = (data.mouseData >> 16) & 0xffff;
      return xButton == 1 ? "x1" : "x2";
    }
    return null;
  }
}
${WINDOW_BOUNDS_CS}
'@
[SFHook]::Run()
`;
        // The hook screenshots each click into this folder while recording
        // runs (see armHookShots); without it clicks use the stream frame.
        const shotDir = path.join(os.tmpdir(), `stepforge-shots-${process.pid}`);
        clearStaleShotDirs(os.tmpdir());
        try {
          fs.rmSync(shotDir, { recursive: true, force: true });
          fs.mkdirSync(shotDir, { recursive: true });
          this.hookShotDir = shotDir;
          this.hookShots = new HookShots({ discard: (shot) => fs.promises.unlink(shot.file).catch(() => {}) });
        } catch {
          this.hookShotDir = null;
        }
        this.clickWatcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            ...(this.hookShotDir ? { STEPFORGE_SHOT_DIR: this.hookShotDir } : {}),
            ...(this.settings.get('capture.hideCursor') ? { STEPFORGE_HIDE_CURSOR: '1' } : {}),
          },
        });
        this.armHookShots();
        this.clickSource = 'windows-hook';
        this.clickWatcher.stdout.on('data', (chunk) => {
          this.ingestClickWatcherChunk(chunk.toString(), 'win32');
        });
      } else if (process.platform === 'darwin' && macHookPath()) {
        // The event-tap helper prints the Windows hook's lines. Element names
        // need Accessibility: ask once, macOS shows its own prompt.
        try { systemPreferences.isTrustedAccessibilityClient(true); } catch { /* clicks still work */ }
        const args = this.settings.get('capture.captureTypedText') ? ['--typed-text'] : [];
        this.clickWatcher = spawn(macHookPath(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
        this.clickSource = 'macos-tap';
        this.clickWatcher.stdout.on('data', (chunk) => {
          this.ingestClickWatcherChunk(chunk.toString(), 'darwin');
        });
      }
      if (this.clickWatcher) {
        const child = this.clickWatcher;
        this.clickWatcherErrTail = '';
        if (child.stderr) {
          child.stderr.on('data', (chunk) => {
            this.clickWatcherErrTail = String(chunk).slice(-400);
          });
        }
        const lost = (reason) => {
          if (this.clickWatcher !== child) return; // stopped deliberately
          this.clickWatcher = null;
          this.handleClickWatcherLoss(reason);
        };
        child.on('error', (err) => lost(err && err.message));
        child.on('exit', (code) => lost(`exited with code ${code}`));
      }
    } catch {
      this.clickWatcher = null;
    }
  }

  /**
   * The watcher process died mid-session (crashed X server, PowerShell
   * blocked by policy, …). Captures must not silently stop: log why, switch
   * the session to interval captures, and tell the UI.
   */
  handleClickWatcherLoss(reason) {
    this.linuxEvent = null;
    this.discardPendingRawClick();
    const detail = [reason, this.clickWatcherErrTail].filter(Boolean).join(' — ');
    console.error(`[stepforge] click watcher stopped${detail ? `: ${detail}` : ''}`);
    if (!this.session) return;
    if (!this.session.intervalSec) {
      this.session.intervalSec = this.fallbackCaptureTrigger() === 'hotkey'
        ? 0
        : this.fallbackIntervalSec();
      this.applyInterval();
    }
    this.notify('capture:state', this.state());
  }

  stopClickWatcher() {
    if (this.clickWatcher) {
      try { this.clickWatcher.kill(); } catch { /* already gone */ }
      this.clickWatcher = null;
    }
    if (this.hookShots) this.hookShots.clear();
    this.hookShots = null;
    if (this.hookShotDir) {
      // A file still open in the dying hook stays until the next recording's cleanup.
      try { fs.rmSync(this.hookShotDir, { recursive: true, force: true }); } catch { /* removed next time */ }
      this.hookShotDir = null;
    }
    this.stopEvdevWatcher();
    this.clickSource = 'unavailable';
    this.clickWatcherBuf = '';
    this.linuxEvent = null;
    this.discardPendingRawClick();
    this.lastAcceptedClickByButton.clear();
    this.lastClickMetaByButton.clear();
  }

  /**
   * Open every readable mouse device node and turn button-down events into
   * onOsClick calls. One physical mouse is normally one node; the leading-edge
   * debounce in onOsClick collapses any cross-node duplicates. Frames are still
   * served by the stream backend; this only supplies the click *trigger*.
   */
  startEvdevWatcher() {
    const nodes = readableEvdevMouseNodes();
    this.evdevStreams = [];
    for (const node of nodes) {
      try {
        const stream = fs.createReadStream(node);
        let buf = Buffer.alloc(0);
        stream.on('data', (chunk) => {
          buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
          const { presses, rest } = decodeEvdevButtonPresses(buf);
          buf = rest;
          for (const button of presses) this.onOsClick(Date.now(), null, button);
        });
        // A device can disappear (unplugged): drop that stream, and if it was
        // the last live click source, fall back like any other watcher loss
        // instead of silently going dark.
        stream.on('error', () => this.handleEvdevStreamLoss(stream, 'device read error'));
        stream.on('close', () => this.handleEvdevStreamLoss(stream, 'device closed'));
        this.evdevStreams.push(stream);
      } catch {
        // Node became unreadable between enumeration and open — skip it.
      }
    }
    if (!this.evdevStreams.length) {
      this.clickSource = 'unavailable';
      console.error('[stepforge] no readable mouse input devices for per-click capture (see docs/linux for the least-privilege device-access setup)');
    } else {
      // evdev carries no cursor position on Wayland (no marker); on X11 without
      // xinput it is the click source but likewise has no root coordinates.
      this.clickSource = this.onWayland() ? 'evdev-wayland' : 'evdev-x11';
      console.log(`[stepforge] per-click capture via evdev on ${this.evdevStreams.length} device(s)${this.onWayland() ? ' (Wayland: no click marker)' : ''}`);
    }
  }

  /** One evdev device stream ended; drop it and fall back if none remain. */
  handleEvdevStreamLoss(stream, reason) {
    if (!this.evdevStreams) return; // already stopped deliberately
    const idx = this.evdevStreams.indexOf(stream);
    if (idx === -1) return;
    this.evdevStreams.splice(idx, 1);
    try { stream.destroy(); } catch { /* already gone */ }
    if (this.evdevStreams.length === 0) {
      this.evdevStreams = null;
      this.clickSource = 'unavailable';
      this.handleClickWatcherLoss(`evdev ${reason}`);
    }
  }

  stopEvdevWatcher() {
    if (!this.evdevStreams) return;
    const streams = this.evdevStreams;
    this.evdevStreams = null; // clear first so close handlers no-op
    for (const stream of streams) {
      try { stream.destroy(); } catch { /* already closed */ }
    }
  }

  /**
   * Buffer stdout chunks and only parse complete lines: a chunk boundary
   * can split an event line in half, which used to corrupt press/release
   * parsing and swallow clicks.
   */
  ingestClickWatcherChunk(chunk, platform = process.platform) {
    this.clickWatcherBuf += String(chunk);
    const cut = this.clickWatcherBuf.lastIndexOf('\n');
    if (cut === -1) return;
    const complete = this.clickWatcherBuf.slice(0, cut);
    this.clickWatcherBuf = this.clickWatcherBuf.slice(cut + 1);
    this.processClickWatcherData(complete, platform);
  }

  processClickWatcherData(text, platform = process.platform) {
    const lines = String(text).split(/\r?\n/);
    if (platform === 'linux') {
      // xinput test-xi2 --root prints each event as a multi-line block:
      //
      //   EVENT type 4 (ButtonPress)        EVENT type 15 (RawButtonPress)
      //       device: 11 (10)                   device: 11 (11)
      //       detail: 1                         detail: 1
      //       root: 644.52/343.55               valuators: …
      //
      // Regular (non-raw) blocks carry the event-time root coordinates —
      // exactly what the click marker needs, because a cursor read at parse
      // time drifts whenever delivery is delayed or the pointer keeps
      // moving after the click. Raw blocks have no coordinates, but on many
      // servers they are the only representation delivered for the root
      // window, so both kinds must fire. One physical press can produce
      // *both* representations; that duplication is resolved structurally
      // in fireLinuxClick (raw press briefly waits for its regular twin and
      // they merge into one click), never by a time-only debounce that
      // could swallow legitimate fast clicks.
      for (const line of lines) {
        if (!line) continue;
        const header = /EVENT type \d+ \(([A-Za-z]+)\)/.exec(line);
        if (header) {
          this.finishLinuxEvent();
          const name = header[1];
          this.linuxEvent = /ButtonPress$/.test(name)
            ? { name, raw: /^Raw/.test(name), button: null, at: Date.now(), fired: false }
            : null;
          continue;
        }
        const ev = this.linuxEvent;
        if (!ev || ev.fired) continue;
        const detail = /detail:\s*(\d+)/.exec(line);
        if (detail) {
          ev.button = Number(detail[1]);
          if (ev.button >= 4 && ev.button <= 7) {
            // Scroll-wheel ticks (X11 buttons 4-7) are not clicks.
            this.linuxEvent = null;
          } else if (ev.raw) {
            // Raw blocks never carry coordinates; this one is complete.
            ev.fired = true;
            this.linuxEvent = null;
            this.fireLinuxClick(ev.at, null, ev.button, { raw: true });
          }
          continue;
        }
        const root = /root:\s*(-?[\d.]+)\/(-?[\d.]+)/.exec(line);
        if (root && !ev.raw && ev.button != null) {
          ev.fired = true;
          this.linuxEvent = null;
          this.fireLinuxClick(ev.at, {
            x: Math.round(parseFloat(root[1])),
            y: Math.round(parseFloat(root[2])),
          }, ev.button, { raw: false });
        }
      }
      return;
    }
    // The macOS helper prints the same lines, without WIN and SHOT.
    if (platform === 'win32' || platform === 'darwin') {
      for (const line of lines) {
        const trimmed = line.trim();
        const clickM = /^CLICK(?:\s+(-?\d+)\s+(-?\d+)(?:\s+([A-Za-z0-9_-]+))?(?:\s+(\d+))?)?\s*$/.exec(trimmed);
        if (clickM) {
          const osPoint = clickM[1] === undefined ? null : { x: Number(clickM[1]), y: Number(clickM[2]) };
          const eventAt = clickM[4] === undefined ? Date.now() : Number(clickM[4]);
          const clickWindow = this._pendingClickWindow;
          this._pendingClickWindow = undefined;
          this.onOsClick(Number.isFinite(eventAt) ? eventAt : Date.now(), osPoint, clickM[3] || 'mouse', clickWindow);
          continue;
        }
        // WIN comes just before its CLICK: the clicked window's area in
        // physical pixels, or "-" when there is no window to show.
        // SHOT follows its CLICK: the hook's screenshot of that click (see
        // SFHook.Shot), or "-" when it could not take one.
        const shotM = /^SHOT\s+(\d+)\s+(?:-?\d+\s+-?\d+\s+(\d+)\s+(\d+)\s+(\d+-\d+\.bgra)|-)$/.exec(trimmed);
        if (shotM) {
          if (this.hookShots) {
            this.hookShots.deliver(Number(shotM[1]), shotM[4]
              ? { file: path.join(this.hookShotDir, shotM[4]), width: Number(shotM[2]), height: Number(shotM[3]) }
              : null);
          }
          continue;
        }
        const winM = /^WIN\s+(.+)$/.exec(trimmed);
        if (winM) {
          this._pendingClickWindow = parseWindowBounds(winM[1]);
          continue;
        }
        const keyM = /^KEY\s+(\S+)\s+(\d+)\s*$/.exec(trimmed);
        if (keyM) {
          this.onKeyboardEvent('KEY', keyM[1], Number(keyM[2]));
          continue;
        }
        const charM = /^CHAR\s+(\d+)\s+(\d+)\s*$/.exec(trimmed);
        if (charM) {
          this.onKeyboardEvent('CHAR', Number(charM[1]), Number(charM[2]));
          continue;
        }
        const elementMatch = /^ELEM\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+([01])\s+([01])\s+(\S+)$/.exec(trimmed);
        if (elementMatch && this._pendingWindowContext) {
          const decode = value => value === '-' ? '' : Buffer.from(value, 'base64').toString('utf8');
          Object.assign(this._pendingWindowContext, {
            elementLabel: decode(elementMatch[1]),
            elementRole: decode(elementMatch[2]),
            elementAutomationId: decode(elementMatch[3]),
            parentTabTitle: decode(elementMatch[4]),
            inTitleBar: elementMatch[5] === '1',
            elementIsPassword: elementMatch[6] === '1',
            appName: decode(elementMatch[7]) || this._pendingWindowContext.appName,
          });
          continue;
        }
        // CTX is emitted just before its paired CLICK from MouseHookCallback.
        const ctxM = /^CTX\s+(\S+)\s+(\S+)\s+\d+$/.exec(trimmed);
        if (ctxM) {
          const decode = s => s === '-' ? '' : Buffer.from(s, 'base64').toString('utf8');
          this._pendingWindowContext = {
            windowTitle: decode(ctxM[1]),
            appName: decode(ctxM[2]),
          };
          continue;
        }
      }
    }
  }

  /**
   * A new event header arrived while a press block was still open: the block
   * ended without the line we fire on. Old xinput builds sometimes omit
   * detail lines entirely — treat such a press as a plain click rather than
   * dropping it.
   */
  finishLinuxEvent() {
    const ev = this.linuxEvent;
    this.linuxEvent = null;
    if (!ev || ev.fired) return;
    if (ev.button == null) {
      this.onOsClick(ev.at, null, 'mouse');
    } else if (!ev.raw) {
      // Regular press whose root line never showed up — fire without
      // coordinates; onOsClick falls back to a cursor read.
      this.fireLinuxClick(ev.at, null, ev.button, { raw: false });
    }
  }

  /**
   * Funnel for parsed Linux button presses. Raw and regular blocks for the
   * same physical press are merged here: a raw press (no coordinates) is
   * held for LINUX_CLICK_TWIN_MS; if the regular twin (with root
   * coordinates) arrives inside that window the pair fires once, with the
   * raw block's earlier timestamp and the regular block's coordinates.
   * Distinct presses always fire — there is no time-based dropping.
   */
  fireLinuxClick(at, osPoint, button, { raw = false } = {}) {
    const pending = this.pendingRawClick;
    if (raw) {
      // Two raw presses can't be one click — release the held one first.
      this.flushPendingRawClick();
      const entry = { button, at, timer: null };
      entry.timer = setTimeout(() => {
        if (this.pendingRawClick !== entry) return;
        this.pendingRawClick = null;
        this.onOsClick(entry.at, null, `button-${entry.button}`);
      }, LINUX_CLICK_TWIN_MS);
      if (entry.timer.unref) entry.timer.unref();
      this.pendingRawClick = entry;
      return;
    }
    if (pending && pending.button === button) {
      // The regular twin of the held raw press: one physical click.
      this.pendingRawClick = null;
      clearTimeout(pending.timer);
      this.onOsClick(Math.min(pending.at, at), osPoint, `button-${button}`);
      return;
    }
    this.onOsClick(at, osPoint, `button-${button}`);
  }

  /** Fire the held raw press immediately (its twin is not coming). */
  flushPendingRawClick() {
    const pending = this.pendingRawClick;
    if (!pending) return;
    this.pendingRawClick = null;
    clearTimeout(pending.timer);
    this.onOsClick(pending.at, null, `button-${pending.button}`);
  }

  discardPendingRawClick() {
    if (!this.pendingRawClick) return;
    clearTimeout(this.pendingRawClick.timer);
    this.pendingRawClick = null;
  }

  /** Debounce window in ms (capture.clickDebounceMs, default 200). */
  clickDebounceMs() {
    const raw = this.settings.get('capture.clickDebounceMs');
    const v = Number(raw);
    return raw != null && Number.isFinite(v) && v >= 0 ? v : DEFAULT_CLICK_DEBOUNCE_MS;
  }

  onOsClick(at = Date.now(), osPoint = null, rawButton = 'mouse', clickWindow = undefined) {
    // Windows says 'right', Linux says 'button-3'; everything downstream uses
    // one vocabulary (left / right / middle, other buttons by their own name).
    const button = mouseButtonKey(rawButton);
    if (!this.session || this.session.paused) return;
    // Recording isn't live until the window is hidden and the buffer primed
    // (see armRecording). Clicks during warmup land on the still-visible app
    // window, not the user's work, so ignore them rather than capturing junk.
    if (this.warmingUp) {
      clog('click@', Number.isFinite(at) ? at : Date.now(), button, 'ignored — still warming up');
      return;
    }
    const clickAt = Number.isFinite(at) ? at : Date.now();
    // Prefer the position the watcher sampled with the button-down event
    // (physical px -> DIP); otherwise read the cursor synchronously, right
    // now, so the marker lands where the user clicked even if the shot
    // itself takes a moment to grab. (Clicks on StepForge itself are
    // filtered by the cursor-position check in sessionCapture, not by
    // window focus — WSLg reports focus unreliably.)
    let clickPos = osPoint ? this.osPointToDip(osPoint) : null;
    // Read the live cursor as a fallback only off Wayland: Wayland refuses to
    // report the global pointer position (getCursorScreenPoint returns 0,0), so
    // a fallback there would stamp every click marker in the top-left corner.
    // Leaving clickPos null means the step is captured with no (wrong) marker.
    if (!clickPos && !this.onWayland()) clickPos = this.screen.getCursorScreenPoint();
    // Use the hook-time position before queueing: the cursor may have moved
    // away by the time a slow capture finishes (including a drag of the bar).
    if (this.recordingControls && this.recordingControls.contains(clickPos)) {
      this._pendingWindowContext = null;
      return;
    }
    // An area recording only records clicks inside its area (a click with no
    // known position can't be placed, so it is left out too).
    if (this.session.area && !(clickPos && pointInBounds(clickPos, this.session.area))) {
      clog('click@', clickAt, button, 'ignored — outside the recorded area');
      this._pendingWindowContext = null;
      return;
    }
    // Leading-edge debounce: ignore a click that lands within the debounce
    // window of the last accepted click of the same button. This makes fast
    // / accidental repeat clicks register once, while two deliberate clicks
    // spaced more than the window apart each register (one step per click).
    if (this.isDebouncedClick(clickAt, button, clickPos)) {
      clog('click@', clickAt, button, 'debounced (within', this.clickDebounceMs(), 'ms of last accepted)');
      return;
    }
    clog('click@', clickAt, button, 'os', osPoint, '-> dip', clickPos);
    this.pendingClickOsPoint = osPoint && Number.isFinite(osPoint.x) && Number.isFinite(osPoint.y)
      ? { x: osPoint.x, y: osPoint.y }
      : null;
    // Windows reports the clicked window with each click (null: none to show).
    this.pendingClickWindow = clickWindow === undefined ? undefined
      : this.windowBoundsToDip(clickWindow, this.pendingClickOsPoint && clickPos
        ? { physical: this.pendingClickOsPoint, dip: clickPos } : null);
    this.enqueueClickCapture(clickPos, clickAt, button);
  }

  /**
   * Whether this click should be dropped by the debounce. A click is dropped
   * only when it follows the last *accepted* click of the same button by
   * less than the debounce window — so the window is measured from accepted
   * clicks, never from dropped ones, and a run of fast clicks can't push the
   * next deliberate click out indefinitely. Accepting a click records it as
   * the new reference point. Different buttons debounce independently.
   *
   * The dropped press is not lost information: it is the second half of a
   * double-click, so the accepted click's metadata is flagged `double` (see
   * settleClickKind, which holds titling until the flag can no longer change).
   */
  isDebouncedClick(at, button, point = null) {
    const key = mouseButtonKey(button);
    const windowMs = this.clickDebounceMs();
    const last = this.lastAcceptedClickByButton.get(key);
    if (last != null && at >= last && at - last < windowMs) {
      // A repeat a few ms later is a duplicate delivery of one press (several
      // mouse device nodes, hook echoes), not a second click. A press away
      // from the first is a click on something else, not its second half;
      // without both positions it can't be told apart, so it isn't counted.
      if (at - last >= MIN_DOUBLE_CLICK_GAP_MS) {
        const meta = this.lastClickMetaByButton.get(key);
        if (meta && meta.at === last && withinDoubleClickRadius(meta.point, point)) meta.double = true;
      }
      return true;
    }
    this.lastAcceptedClickByButton.set(key, at);
    this.lastClickMetaByButton.delete(key);
    return false;
  }

  /**
   * Wait out the rest of the debounce window of a left click before it is
   * titled: the second press of a double-click arrives up to one window after
   * the first and sets clickMeta.double, which the title needs. Other buttons
   * keep their name however often they are pressed, so they never wait.
   */
  async settleClickKind(clickMeta) {
    if (!clickMeta || mouseButtonKey(clickMeta.button) !== 'left') return;
    // Measured from when StepForge got the press: GNOME's timestamps are the
    // Shell's monotonic clock, not Date.now().
    const from = Number.isFinite(clickMeta.receivedAt) ? clickMeta.receivedAt : clickMeta.at;
    if (!Number.isFinite(from)) return;
    const windowMs = this.clickDebounceMs();
    const remaining = Math.min(windowMs, from + windowMs - Date.now());
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }

  /**
   * Physical (OS event) pixels -> DIP. Windows exposes the canonical
   * conversion; on Linux/X11 it is reconstructed from display geometry (see
   * app/coords.js). Without this, the click marker drifts on any display
   * scaled away from 100% and on secondary monitors.
   */
  osPointToDip(osPoint) {
    if (this._eventPointsAreDip) return osPoint;
    let geometryDip = null;
    try {
      const displays = this.screen && typeof this.screen.getAllDisplays === 'function'
        ? this.screen.getAllDisplays()
        : [];
      geometryDip = physicalToDip(osPoint, this.withPhysicalBounds(displays));
    } catch {
      geometryDip = null;
    }
    if (this.screen && typeof this.screen.screenToDipPoint === 'function') {
      try {
        const dip = this.screen.screenToDipPoint(osPoint);
        if (dip && Number.isFinite(dip.x) && Number.isFinite(dip.y)) {
          if (!geometryDip) return dip;
          const offByX = Math.abs(dip.x - geometryDip.x);
          const offByY = Math.abs(dip.y - geometryDip.y);
          // Some Windows/Electron combinations have been observed to return a
          // raw physical point here. That keeps the click marker off-screen on
          // scaled displays, so trust the geometry path when the two disagree
          // by more than a tiny rounding margin.
          if (offByX <= 1 && offByY <= 1) return dip;
          return geometryDip;
        }
      } catch { /* fall through to manual conversion */ }
    }
    return geometryDip || osPoint;
  }

  /**
   * Displays with their real physical rectangles where Electron can say
   * (Windows). Reconstructing them from DIP bounds put a click on a scaled
   * monitor to the right of the primary onto the primary instead.
   */
  withPhysicalBounds(displays) {
    if (!this.screen || typeof this.screen.dipToScreenRect !== 'function') return displays;
    return displays.map((display) => {
      try {
        return { ...display, physicalBounds: this.screen.dipToScreenRect(null, display.bounds) };
      } catch {
        return display;
      }
    });
  }

  /**
   * Serialize click captures: a click that lands while an earlier capture is
   * still being stored queues behind it instead of being dropped by the
   * "capture already in progress" guard. The marker position was already
   * read at click time, so a queued step still circles the right spot.
   *
   * Crucially, only the *storing* is serialized. The click is paired with
   * its frame right here, at event time: behind a slow store or PNG encode
   * the queue can run seconds late, and a frame request issued that late
   * could find the click-time frame already evicted from the ring buffer.
   * Eager pairing keeps one-click-one-frame semantics intact no matter how
   * fast the user clicks or how slow the encoder is.
   */
  enqueueClickCapture(clickPos, clickAt = Date.now(), button = 'mouse') {
    const osPoint = this.pendingClickOsPoint && Number.isFinite(this.pendingClickOsPoint.x) && Number.isFinite(this.pendingClickOsPoint.y)
      ? this.pendingClickOsPoint
      : null;
    this.pendingClickOsPoint = null;
    const clickMeta = {
      at: Number.isFinite(clickAt) ? clickAt : Date.now(),
      receivedAt: Date.now(),
      button: mouseButtonKey(button),
      // Where it was pressed (DIP), for telling a double-click from a click elsewhere.
      point: clickPos && Number.isFinite(clickPos.x) && Number.isFinite(clickPos.y) ? { x: clickPos.x, y: clickPos.y } : null,
    };
    this.lastClickMetaByButton.set(clickMeta.button, clickMeta);
    if (osPoint) {
      clickMeta.osPoint = { x: osPoint.x, y: osPoint.y };
    }
    // The area pins to the click, like the guide id, for queued clicks.
    if (this.session && this.session.area) clickMeta.area = this.session.area;
    // DIP bounds of the clicked window, for Window mode on Windows.
    if (this.pendingClickWindow !== undefined) clickMeta.windowBounds = this.pendingClickWindow;
    this.pendingClickWindow = undefined;
    // Snapshot keyboard context accumulated since the last capture.
    clickMeta.keyContext = this.snapshotKeyContext();
    // Attach the window + element context emitted by the click watcher.
    if (this._pendingWindowContext) {
      clickMeta.windowContext = this._pendingWindowContext;
      this._pendingWindowContext = null;
    }
    if (this.session && !this.session.paused && !this.userIsInApp()) {
      // The guide id pins the click to its recording so it can still be
      // stored if the session stops while this click waits in the queue.
      clickMeta.guideId = this.session.guideId;
      clickMeta.framePromise = this.clickFrame(clickPos, clickMeta.at)
        .catch(() => null);
      // Prepare the step as soon as its frame is here, alongside earlier
      // clicks still preparing; the queue below only adds it in order.
      clickMeta.preparedPromise = clickMeta.framePromise
        .then((frame) => (frame ? this.prepareClickStep(frame, clickPos, clickMeta) : null))
        .catch((error) => { clog('click@', clickMeta.at, 'preparing the step failed; retrying in order:', error.message); return null; });
      // Count it now: storing waits behind earlier clicks (image encode and
      // save, about a second each on a large screen), and a bar that only
      // counted stored steps fell further behind with every quick click.
      clickMeta.pendingFor = this.session;
      this.session.pending = (this.session.pending || 0) + 1;
      this.refreshStepCount();
    }
    this.clickQueue = this.clickQueue
      .then(() => this.sessionCapture('click', clickPos, clickMeta))
      .catch(() => {})
      .then(() => this.settlePendingClick(clickMeta));
    return this.clickQueue;
  }

  /**
   * A counted click is no longer pending: it became a step (noteStepAdded
   * counts it from here) or was dropped. Runs once per click; `refresh`
   * false leaves updating the bar to the caller.
   */
  settlePendingClick(clickMeta, refresh = true) {
    const session = clickMeta && clickMeta.pendingFor;
    if (!session) return;
    clickMeta.pendingFor = null;
    session.pending = Math.max(0, (session.pending || 0) - 1);
    if (refresh && session === this.session) this.refreshStepCount();
  }

  /** Show the current step count on the bar, the tray and the editor. */
  refreshStepCount() {
    if (this.recordingControls) this.recordingControls.update();
    this.notify('capture:state', this.state());
    if (this.rebuildTrayMenu) this.rebuildTrayMenu();
  }

  // --- Keyboard context tracking -------------------------------------------

  onKeyboardEvent(type, data, eventAt) {
    const now = Number.isFinite(eventAt) ? eventAt : Date.now();
    // Discard stale typing that happened more than 8 seconds ago (user moved on).
    if (now - this._keyLastAt > 8000) {
      this._keyBuffer = '';
    }
    this._keyLastAt = now;

    if (type === 'CHAR') {
      // Raw typed-text capture is off by default: it can record passwords or
      // other secrets. Only buffer printable characters when the user has
      // explicitly opted in via capture.captureTypedText. Shortcut/navigation
      // keys below are unaffected.
      if (!this.settings.get('capture.captureTypedText')) return;
      const ch = typeof data === 'number' ? String.fromCharCode(data) : String(data);
      this._keyBuffer = (this._keyBuffer + ch).slice(-200);
    } else if (type === 'KEY') {
      const key = String(data);
      if (key === 'Backspace') {
        this._keyBuffer = this._keyBuffer.slice(0, -1);
      } else if (key === 'Escape') {
        this._keyBuffer = '';
      } else if (key === 'Enter') {
        // Keep typed text — Enter often submits what was typed.
      } else {
        // It's a modifier+key shortcut (Ctrl+T etc.).
        this._lastShortcut = key;
        this._keyBuffer = ''; // a shortcut resets the typed-text buffer
      }
    }
  }

  snapshotKeyContext() {
    const ctx = {
      recentTyped: this._keyBuffer.trim(),
      recentShortcut: this._lastShortcut,
    };
    // Reset after snapshot so each step gets its own context.
    this._keyBuffer = '';
    this._lastShortcut = '';
    return ctx;
  }

  async captureCurrentFrame(mode, capturePoint = null, startedAt = Date.now()) {
    const grabbed = await this.grab(mode, capturePoint);
    return {
      mode,
      // Keep the raw image and defer PNG encoding to storeFrameAsStep:
      // toPNG() on a full-resolution frame blocks the main thread for
      // hundreds of ms, and doing it every frame-loop tick starved the
      // event loop so badly that click events arrived seconds late.
      // Encoding once per *stored* step is cheap; encoding per grab is not.
      image: grabbed.image,
      size: grabbed.image.getSize(),
      display: grabbed.display,
      cursor: capturePoint || grabbed.cursor,
      startedAt,
      capturedAt: Date.now(),
    };
  }

  // ---- Window mode on Windows ------------------------------------------------
  //
  // A Window shot is the full-screen frame cut down to the window (#203), the
  // way the GNOME backend does it. The window comes from the click hook (WIN
  // line, see app/platform/windows/window-bounds.js) or, without a click,
  // from the active window. Cutting it from the screen keeps the frame from
  // just before the click, shows menus and dropdowns over the window, and
  // gives the step a click marker and automatic focus.

  /**
   * One frame in `mode`. A Window shot on Windows is the screen cut down to
   * `windowBounds` (DIP, from a click) or, when that is undefined, to the
   * active window looked up now. Elsewhere desktopCapturer grabs the window.
   */
  async grabFrame(mode, point = null, windowBounds = undefined) {
    if (mode !== 'window' || !this.cropsWindowsFromScreen()) return this.captureCurrentFrame(mode, point);
    const bounds = windowBounds !== undefined ? windowBounds : await this.activeWindowBounds();
    let cursor = point;
    if (!cursor) {
      try { cursor = this.screen.getCursorScreenPoint(); } catch { cursor = null; }
    }
    // Grab the monitor the window is on; the marker still goes where the cursor is.
    const frame = await this.captureCurrentFrame('fullscreen', bounds ? this.windowAnchor(bounds, cursor) : point);
    return this.windowFrame({ ...frame, cursor }, bounds);
  }

  /**
   * The full-screen `frame` cut down to `bounds` (DIP). Without a window on
   * the frame's monitor the step keeps the full screen, and the user is told.
   */
  async windowFrame(frame, bounds) {
    const cropped = bounds ? await this.cropFrameToBounds(frame, bounds) : null;
    if (cropped) return cropped;
    this.noteWindowNotFound();
    return frame;
  }

  /** A full-screen frame cut down to an area recording's area. */
  async areaFrame(frame, area) {
    const cropped = await this.cropFrameToBounds(frame, area);
    return cropped ? { ...cropped, mode: 'region' } : frame;
  }

  async cropFrameToBounds(frame, bounds) {
    let geometry;
    try {
      geometry = cropGeometry(frame.display.bounds, bounds, frame.size);
    } catch {
      return null; // the window is not on this monitor
    }
    if (geometry.pixels.width <= 0 || geometry.pixels.height <= 0) return null;
    const cropped = {
      ...frame,
      mode: 'window',
      captureBounds: geometry.bounds,
      display: { ...frame.display, bounds: geometry.bounds },
    };
    if (frame.image) {
      // A frame-loop frame is already decoded: cutting it is a cheap copy,
      // and the image stays available for OCR.
      const image = frame.image.crop(geometry.pixels);
      return { ...cropped, image, size: image.getSize(), png: null };
    }
    // Stream frames carry PNG bytes only; keep it that way for them.
    const { width, height } = geometry.pixels;
    return { ...cropped, png: await this.cropPng(frame.png, geometry.pixels), size: { width, height } };
  }

  /**
   * `rect` (pixels) of a PNG, as a PNG. The image codec does it off the main
   * process: decoding, cutting and re-encoding a full-screen PNG here blocked
   * it for hundreds of ms per click. Without a codec, or if it fails, the
   * slower in-process way still keeps the step.
   */
  async cropPng(png, rect) {
    const codec = getImageCodec();
    if (codec && typeof codec.cropPng === 'function') {
      try {
        return await codec.cropPng(png, rect);
      } catch (error) {
        clog('window crop: image codec failed, cutting in-process:', error.message);
      }
    }
    return this.imageFromPng(png).crop(rect).toPNG();
  }

  /**
   * A frame's PNG bytes. Frame-loop frames hold a decoded image; its raw
   * pixels are copied in a few ms and encoded by the image codec off the
   * main process, instead of toPNG() blocking it for hundreds of ms.
   */
  async framePng(frame) {
    if (frame.png) return frame.png;
    const image = frame.image;
    const codec = getImageCodec();
    if (codec && typeof codec.bitmapToPng === 'function' && typeof image.toBitmap === 'function') {
      try {
        const { width, height } = image.getSize();
        return await codec.bitmapToPng(image.toBitmap(), width, height);
      } catch (error) {
        clog('frame encode: image codec failed, encoding in-process:', error.message);
      }
    }
    return image.toPNG();
  }

  imageFromPng(png) {
    return nativeImage.createFromBuffer(png);
  }

  imageFromBitmap(bitmap, size) {
    return nativeImage.createFromBitmap(bitmap, size);
  }

  noteWindowNotFound() {
    clog('window mode: no window to cut out; keeping the full screen');
    if (this.session) {
      if (this.windowMissNoted) return;
      this.windowMissNoted = true;
    }
    this.notify('capture:diagnostic', {
      kind: 'window-not-found',
      guideId: this.session ? this.session.guideId : null,
      reason: windowNotFoundNote(),
    });
  }

  /**
   * Physical window bounds from the Windows helpers -> DIP. A click passes
   * its own point in both spaces as the anchor, so the window and the click
   * marker go through the same conversion; otherwise the window's center is
   * converted. StepForge's own windows are never the one to show.
   */
  windowBoundsToDip(found, anchor = null) {
    if (!found || found.pid === process.pid) return null;
    const physical = anchor ? anchor.physical
      : { x: Math.round((found.left + found.right) / 2), y: Math.round((found.top + found.bottom) / 2) };
    const dip = anchor ? anchor.dip : this.osPointToDip(physical);
    let displays = [];
    try { displays = this.screen.getAllDisplays(); } catch { displays = []; }
    const display = displayForDipPoint(dip, displays);
    return physicalRectToDip(found, physical, dip, display ? display.scaleFactor : 1);
  }

  /** DIP bounds of the active window, or null. Read while StepForge is hidden. */
  async activeWindowBounds() {
    let found = null;
    try { found = await this.readActiveWindow(); } catch { found = null; }
    return this.windowBoundsToDip(found);
  }

  readActiveWindow() {
    return readActiveWindow();
  }

  /**
   * A point that picks the monitor to grab for `bounds`: the cursor when it
   * is on the window, else the window's center, kept on a monitor so the
   * stream backend accepts it.
   */
  windowAnchor(bounds, cursor = null) {
    if (cursor && pointInBounds(cursor, bounds)) return cursor;
    const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    let displays = [];
    try { displays = this.screen.getAllDisplays(); } catch { displays = []; }
    const display = displayForDipPoint(center, displays);
    if (!display) return center;
    const b = display.bounds;
    return {
      x: Math.min(Math.max(center.x, b.x), b.x + b.width - 1),
      y: Math.min(Math.max(center.y, b.y), b.y + b.height - 1),
    };
  }

  async buildStepMeta(mode, frame, clickPos = null, clickMeta = null) {
    try {
      if (this.textIntel && typeof this.textIntel.buildCaptureContext === 'function') {
        return await this.textIntel.buildCaptureContext({ mode, frame, clickPos, clickMeta });
      }
    } catch {
      // fall back
    }
    return { title: this.autoTitle(mode), captureMetadata: null };
  }

  /**
   * Add `frame` to the guide as a step. `prepared` is the frame's
   * prepareStep result when it was worked out ahead (see
   * enqueueClickCapture); otherwise it is worked out here.
   */
  async storeFrameAsStep(guideId, mode, frame, clickPos = null, clickMeta = null, prepared = null) {
    if (!frame) return { ok: false, reason: 'no capture frame available' };
    const { fields, stored, deferred } = prepared || await this.prepareStep(mode, frame, clickPos, clickMeta);
    const step = this.store.addStep(guideId, fields, stored, frame.size);
    if (deferred && step && step.stepId) {
      if (!this.pngSteps.has(guideId)) this.pngSteps.set(guideId, new Set());
      this.pngSteps.get(guideId).add(step.stepId);
      // Its recording already ended: a timed, hotkey or manual capture still
      // saving when it stopped isn't in the click queue the hand-over waits
      // for, so it hands itself over (or joins the one still waiting).
      if (!this.session || this.session.guideId !== guideId) this.handOverRecording(guideId);
    }
    return { ok: true, step };
  }

  /**
   * Everything about a new step except adding it: its title (which reads
   * the text around the click), marker, focus and the encoded screenshot.
   * Nothing here depends on other steps, so quick clicks prepare side by
   * side; only adding them to the guide goes in click order.
   */
  async prepareStep(mode, frame, clickPos = null, clickMeta = null) {
    const annotations = [];
    // The marker shows where the user clicked (DIP, read at event time). A
    // capture without a click (Capture full screen, the hotkey, timed
    // captures) gets no marker, wherever the mouse happens to be.
    const cursor = clickPos || null;
    // Window frames have a reliable origin only when the backend reports the
    // captured bounds (GNOME crops to the focused window and sets them).
    const markable = mode !== 'window' || Boolean(frame.captureBounds);
    if (cursor && markable && this.settings.get('capture.clickMarker')) {
      const bounds = frame.captureBounds || frame.display.bounds;
      const fx = (cursor.x - bounds.x) / bounds.width;
      const fy = (cursor.y - bounds.y) / bounds.height;
      if (fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1) {
        const d = 0.035;
        annotations.push({
          type: 'oval',
          x: fx - d / 2, y: fy - (d * frame.size.width / frame.size.height) / 2,
          w: d, h: d * frame.size.width / frame.size.height,
          style: {
            stroke: this.markerColor() || this.settings.get('capture.clickMarkerColor') || '#E5484D',
            strokeWidth: 4, fill: 'transparent',
          },
        });
      }
    }

    // Desktop window thumbnails lack a reliable screen origin. Only use window
    // coordinates when a backend supplies the actual captured bounds.
    const cropBounds = frame.captureBounds || (mode === 'fullscreen' ? frame.display?.bounds : null);
    const automaticView = this.settings.get('capture.smartCropping') !== false
      ? smartCrop(frame.size, cropBounds, clickPos, this.settings.get('capture.focusAmount') ?? 1.25) : null;
    // During a recording a screenshot is saved as PNG, ~20x faster to
    // encode than lossless WebP, so quick clicks keep up; the recording's
    // PNGs become WebP once it is over (handOverRecording). A click queued
    // from a recording counts even if the recording has ended since.
    const deferred = this.settings.get('images.format') === 'webp'
      && Boolean((clickMeta && clickMeta.guideId) || this.session);
    // The title waits out the double-click window and reads text; the image
    // encodes meanwhile.
    const [{ title, captureMetadata }, stored] = await Promise.all([
      this.settleClickKind(clickMeta).then(() => this.buildStepMeta(mode, frame, clickPos, clickMeta)),
      deferred ? this.framePng(frame) : this.storedImage(frame),
    ]);
    return {
      fields: {
        title,
        captureMetadata,
        annotations,
        focusedView: automaticView || {
          enabled: Boolean(this.settings.get('editor.focusedViewDefaultForNewSteps')),
          zoom: 1, panX: 0.5, panY: 0.5,
        },
      },
      stored,
      deferred,
    };
  }

  /**
   * The frame as it is saved: WebP when the setting asks and it's smaller,
   * otherwise PNG. A raw frame in lossless WebP is encoded to both formats
   * at once from its pixels, rather than to PNG and then from that PNG to
   * WebP; the result is the same image.
   */
  async storedImage(frame) {
    const codec = getImageCodec();
    const direct = !frame.png && frame.image && typeof frame.image.toBitmap === 'function'
      && codec && typeof codec.bitmapToWebp === 'function'
      && this.settings.get('images.format') === 'webp' && this.settings.get('images.lossless') !== false;
    if (!direct) return this.storeScreenshot(await this.framePng(frame));
    const { width, height } = frame.image.getSize();
    const bitmap = frame.image.toBitmap();
    const [png, webp] = await Promise.all([
      this.framePng(frame),
      codec.bitmapToWebp(bitmap, width, height, { quality: clampWebpQuality(this.settings.get('images.webpQuality')) })
        .catch((error) => { clog('frame encode: direct WebP failed, keeping PNG:', error.message); return null; }),
    ]);
    const size = webp && sniffImageFormat(webp) === 'webp' ? readImageSize(webp) : null;
    return size && size.width === width && size.height === height && webp.length < png.length ? webp : png;
  }

  /** A new capture in the stored form (WebP when the setting asks and it's smaller). */
  async storeScreenshot(png) {
    if (this.settings.get('images.format') !== 'webp') return png;
    return (await optimizeScreenshot(png, {
      format: 'webp', lossless: this.settings.get('images.lossless') !== false, webpQuality: this.settings.get('images.webpQuality'), codec: getImageCodec(),
    })).buffer;
  }

  autoTitle(mode) {
    return defaultCaptureTitle(mode, this.textIntel?.translate);
  }

  /** Grab the screen/window image as { image, display } or throw. */
  async grab(mode, cursorPoint = null) {
    const cursor = cursorPoint || this.screen.getCursorScreenPoint();
    const display = this.screen.getDisplayNearestPoint(cursor);
    const { width, height } = display.size;
    const scale = display.scaleFactor || 1;
    // Ask for both kinds: some compositors (WSLg/Wayland portals) expose no
    // individual window sources, so window mode falls back to the screen.
    const sources = await desktopCapturer.getSources({
      types: mode === 'window' ? ['window', 'screen'] : ['screen'],
      thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
    });
    if (!sources.length) throw new Error('no capture sources available (portal/permissions?)');

    let source = null;
    if (mode === 'window') {
      const win = this.getWindow();
      const ownTitle = win ? win.getTitle() : '';
      const windows = sources.filter((s) => s.id.startsWith('window:'));
      source = windows.find((s) => s.name && s.name !== ownTitle && !/stepforge/i.test(s.name))
        || windows[0]
        || sources.find((s) => s.id.startsWith('screen:'));
    } else {
      const screens = sources.filter((s) => s.id.startsWith('screen:'));
      source = screens.find((s) => String(s.display_id) === String(display.id)) || screens[0] || sources[0];
    }
    if (!source) throw new Error('no capture source matched');
    const image = source.thumbnail;
    if (!image || image.isEmpty()) throw new Error('capture returned an empty image');
    return { image, display, cursor };
  }

  /**
   * Hide the app window while `fn` runs so screenshots show the user's work,
   * not StepForge itself. Restores visibility afterwards.
   */
  async withWindowHidden(fn, { refocus = true, pauseMs = 350 } = {}) {
    const win = this.getWindow();
    const wasVisible = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
    if (wasVisible) {
      win.hide();
      if (pauseMs > 0) {
        await new Promise((r) => setTimeout(r, pauseMs)); // let the compositor repaint
      }
    }
    try {
      return await fn();
    } finally {
      if (wasVisible && win && !win.isDestroyed()) {
        if (refocus) {
          win.show();
          win.focus();
        } else {
          win.showInactive();
        }
      }
    }
  }

  /**
   * Take a screenshot and append it to the guide as a new image step.
   * Adds a click-marker annotation at the cursor position when enabled.
   */
  async shoot({
    guideId,
    mode = 'fullscreen',
    delayMs = null,
    hideWindow = true,
    refocus = true,
    hideWindowDelayMs = null,
    clickPos = null,
    // Window mode on Windows: the clicked window's DIP bounds (null: none).
    // Left undefined, the active window is shown.
    windowBounds = undefined,
    // An area recording's area (DIP): the step keeps only that part.
    area = null,
  }) {
    const delay = delayMs == null ? this.settings.get('capture.delayMs') || 0 : delayMs;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    let frame;
    try {
      frame = hideWindow
        ? await this.withWindowHidden(() => this.grabFrame(mode, clickPos, windowBounds), {
          refocus,
          pauseMs: hideWindowDelayMs == null ? 350 : hideWindowDelayMs,
        })
        : await this.grabFrame(mode, clickPos, windowBounds);
    } catch (err) {
      return { ok: false, reason: err.message };
    }
    if (area) frame = await this.areaFrame(frame, area);
    return this.storeFrameAsStep(guideId, frame.mode || mode, frame, clickPos);
  }

  /**
   * Region capture: shoot the full screen, then let the user drag a
   * rectangle in a fullscreen overlay; the crop becomes the step image.
   */
  async regionCapture(guideId) {
    const picked = await this.pickRegionFrame();
    if (!picked.ok) return picked;
    // storeFrameAsStep already returns { ok, step }; return it directly so
    // callers see result.step.stepId — not result.step.step.stepId, which is
    // what wrapping it in another { ok, step } produced (region selection and
    // region auto-documentation both read result.step.stepId).
    return this.storeFrameAsStep(guideId, 'region', picked.frame, null, null);
  }

  /**
   * Shoot the full screen and let the user drag a rectangle over it.
   * Resolves { ok, frame } with the cropped frame, or { ok: false, reason }.
   * `delayMs` waits (with the app window hidden) before the screen is grabbed.
   */
  async pickRegionFrame({ delayMs = 0 } = {}) {
    let grabbed;
    try {
      grabbed = await this.withWindowHidden(async () => {
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        return this.grab('fullscreen');
      });
    } catch (err) {
      return { ok: false, reason: err.message };
    }
    const { image, display } = grabbed;
    const rect = await this.pickRegion(display, image.getSize());
    if (!rect) return { ok: false, reason: t('selection cancelled') };

    const cropped = image.crop(rect);
    const size = cropped.getSize();
    if (!size.width || !size.height) return { ok: false, reason: t('empty selection') };
    return { ok: true, frame: { image: cropped, size, display, cursor: null } };
  }

  /**
   * Retake a step's screenshot: hide the app, wait out the countdown, grab
   * a frame in `mode` and hand back its PNG. Nothing is stored here; the
   * caller swaps the image into the step. Refused while a capture session
   * is running, since it owns the window, the hotkey and the click capture.
   */
  async retakeFrame({ mode = 'fullscreen', delayMs = 3000 } = {}) {
    if (this.session) return { ok: false, reason: t('Stop the recording session before retaking a screenshot.') };
    if (this.shooting) return { ok: false, reason: t('capture already in progress') };
    this.shooting = true;
    try {
      let frame;
      if (mode === 'region') {
        const picked = await this.pickRegionFrame({ delayMs });
        if (!picked.ok) return picked;
        frame = picked.frame;
      } else {
        try {
          frame = await this.withWindowHidden(async () => {
            if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
            return this.grabFrame(mode);
          });
        } catch (err) {
          return { ok: false, reason: err.message };
        }
      }
      return { ok: true, png: await this.framePng(frame), size: frame.size };
    } finally {
      this.shooting = false;
    }
  }

  /**
   * Convert an overlay selection (display px) into an image-space crop rect,
   * clamped to the image bounds. Returns null for an empty/invalid rect.
   */
  overlayRectToImageRect(rect, display, imgSize) {
    if (!rect || !imgSize) return null;
    const { width: iw, height: ih } = imgSize;
    if (!iw || !ih) return null;
    const sx = iw / display.bounds.width;
    const sy = ih / display.bounds.height;
    const toNum = (v) => (Number.isFinite(v) ? v : 0);
    let x = Math.round(toNum(rect.x) * sx);
    let y = Math.round(toNum(rect.y) * sy);
    let w = Math.round(toNum(rect.w) * sx);
    let h = Math.round(toNum(rect.h) * sy);
    // Normalize negative-size drags (drawn up/left).
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    // Clamp to the image so image.crop can never read out of bounds.
    x = Math.min(Math.max(0, x), iw);
    y = Math.min(Math.max(0, y), ih);
    w = Math.min(w, iw - x);
    h = Math.min(h, ih - y);
    if (w <= 0 || h <= 0) return null;
    return { x, y, width: w, height: h };
  }

  /** Fullscreen overlay window that resolves with a crop rect (px of an image `imgSize` big). */
  async pickRegion(display, imgSize) {
    const restoreControls = this.recordingControls ? this.recordingControls.suspend() : () => {};
    try {
      return await this.pickRegionOverlay(display, imgSize);
    } finally {
      restoreControls();
    }
  }

  pickRegionOverlay(display, imgSize) {
    return new Promise((resolve) => {
      const overlay = new BrowserWindow({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        frame: false,
        transparent: true,
        // Electron 43+ rounds frameless windows on Linux too; this one covers the screen.
        roundedCorners: false,
        alwaysOnTop: true,
        fullscreen: true,
        skipTaskbar: true,
        webPreferences: {
          preload: path.join(__dirname, 'region-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      // The overlay may only display region.html; deny navigation/popups.
      require('./security').installWindowSecurity(overlay, 'region');
      const { ipcMain } = require('electron');
      let settled = false;
      // Idempotent cleanup: remove the IPC listener and close the overlay
      // exactly once, whether the user picked, cancelled, closed, or the page
      // failed to load. Previously the listener was only removed on a pick, so
      // cancelling/closing leaked it (and the captured overlay/image refs).
      const finish = (rect) => {
        if (settled) return;
        settled = true;
        ipcMain.removeListener('region:picked', onPick);
        if (!overlay.isDestroyed()) overlay.close();
        resolve(rect);
      };
      const onPick = (event, rect) => {
        if (event.sender !== overlay.webContents) return;
        if (!rect) return finish(null);
        finish(this.overlayRectToImageRect(rect, display, imgSize));
      };
      ipcMain.on('region:picked', onPick);
      overlay.on('closed', () => finish(null));
      overlay.webContents.on('did-fail-load', () => finish(null));
      overlay.loadFile(path.join(__dirname, 'renderer', 'region.html'), {
        query: { hint: t('Drag to select a region — Esc to cancel'), title: t('Select region'), lang: uiLanguage() },
      }).catch(() => finish(null));
    });
  }
}

module.exports = CaptureService;
// Exposed for unit tests (pure, no device access).
module.exports.decodeEvdevButtonPresses = decodeEvdevButtonPresses;
