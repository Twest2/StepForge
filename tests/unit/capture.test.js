'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const CaptureService = require('../../app/capture');
const { GuideStore } = require('../../core/store');
const { createAgentTools } = require('../../core/agent-tools');
const { makeTmpDir, rmrf, TINY_PNG } = require('./helpers');

function makeService({ settings: settingsOverrides, screenApi } = {}) {
  const store = {
    addStep() {
      throw new Error('not used in this test');
    },
  };
  const settingsData = {
    'capture.mode': 'fullscreen',
    'capture.delayMs': 0,
    ...settingsOverrides,
  };
  const settings = {
    get(key) {
      return key in settingsData ? settingsData[key] : null;
    },
  };
  const service = new CaptureService({
    store,
    settings,
    getWindow: () => null,
    notify: () => {},
    screenApi: screenApi || {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getAllDisplays: () => [],
    },
  });
  service._eventPointsAreDip = false; // Windows and Linux hooks, also when the suite runs on a Mac
  return service;
}

test('XDG_SESSION_TYPE=x11 wins over a stray WAYLAND_DISPLAY value', () => {
  const prevSessionType = process.env.XDG_SESSION_TYPE;
  const prevWaylandDisplay = process.env.WAYLAND_DISPLAY;
  try {
    process.env.XDG_SESSION_TYPE = 'x11';
    process.env.WAYLAND_DISPLAY = 'wayland-0';
    const service = makeService();
    assert.equal(service.onWayland(), false);
  } finally {
    if (prevSessionType === undefined) delete process.env.XDG_SESSION_TYPE;
    else process.env.XDG_SESSION_TYPE = prevSessionType;
    if (prevWaylandDisplay === undefined) delete process.env.WAYLAND_DISPLAY;
    else process.env.WAYLAND_DISPLAY = prevWaylandDisplay;
  }
});

// The raw/regular twin window plus margin: how long a test must wait for a
// held Linux raw press to fire when no coordinate twin arrives.
const TWIN_FLUSH_MS = 60;
const settle = (ms = TWIN_FLUSH_MS) => new Promise((r) => setTimeout(r, ms));

function makeFrame(name, ageMs = 0, overrides = {}) {
  return {
    mode: overrides.mode || 'fullscreen',
    png: Buffer.from(name),
    size: overrides.size || { width: 100, height: 100 },
    display: overrides.display || { bounds: { x: 0, y: 0, width: 100, height: 100 } },
    cursor: overrides.cursor || { x: 50, y: 50 },
    capturedAt: Date.now() - ageMs,
  };
}

// ---- fresh-shot fallback path ----------------------------------------------

test('click-triggered session capture uses the low-latency hide pause', async () => {
  // The fresh-shot fallback only runs in non-strict (balanced) mode; strict
  // mode skips rather than storing a post-click shot.
  const service = makeService({ settings: { 'capture.strictClickFrames': false } });
  service.session = { guideId: 'guide-1', paused: false, count: 0, intervalSec: 0 };

  let seenOptions = null;
  service.shoot = async (options) => {
    seenOptions = options;
    return { ok: true, step: { stepId: 'step-1' } };
  };

  const result = await service.sessionCapture('click');

  assert.equal(result.ok, true);
  assert.equal(service.session.count, 1);
  assert.deepEqual(seenOptions, {
    guideId: 'guide-1',
    mode: 'fullscreen',
    delayMs: 0,
    hideWindowDelayMs: 25,
    refocus: false,
    clickPos: null,
  });
});

// ---- Linux watcher parsing ---------------------------------------------------

test('rapid click watcher bursts are parsed one click at a time', () => {
  const service = makeService();
  let clicks = 0;
  service.onOsClick = () => {
    clicks += 1;
  };

  service.processClickWatcherData([
    'EVENT type 17 (RawButtonPress)',
    'EVENT type 18 (RawButtonRelease)',
    'EVENT type 17 (RawButtonPress)',
    'EVENT type 18 (RawButtonRelease)',
  ].join('\n'), 'linux');

  assert.equal(clicks, 2);
});

test('raw button presses fire; scroll-wheel ticks (buttons 4-7) are ignored', async () => {
  const service = makeService();
  let clicks = 0;
  service.onOsClick = () => {
    clicks += 1;
  };

  service.processClickWatcherData([
    'EVENT type 15 (RawButtonPress)',
    '    device: 11 (11)',
    '    detail: 1',
    '    valuators:',
    'EVENT type 15 (RawButtonPress)', // scroll-wheel tick
    '    device: 11 (11)',
    '    detail: 4',
    'EVENT type 15 (RawButtonPress)', // horizontal scroll
    '    device: 11 (11)',
    '    detail: 7',
    'EVENT type 15 (RawButtonPress)',
    '    device: 11 (11)',
    '    detail: 3',
  ].join('\n'), 'linux');

  await settle(); // raw presses hold briefly for a coordinate twin
  assert.equal(clicks, 2, 'buttons 4-7 are scroll ticks, not clicks');
});

test('regular ButtonPress blocks carry their root coordinates into onOsClick', () => {
  // The event-time root position is what keeps the marker on the real click
  // even when the pointer keeps moving after the press — a live cursor read
  // at parse time would drift.
  const service = makeService();
  const seen = [];
  service.onOsClick = (at, osPoint, button) => {
    seen.push({ osPoint, button });
  };

  service.processClickWatcherData([
    'EVENT type 4 (ButtonPress)',
    '    device: 11 (10)',
    '    detail: 1',
    '    flags:',
    '    root: 644.52/343.55',
    '    event: 644.52/343.55',
  ].join('\n'), 'linux');

  assert.deepEqual(seen, [{ osPoint: { x: 645, y: 344 }, button: 'button-1' }]);
});

test('a raw press and its regular twin merge into a single click with coordinates', async () => {
  // One physical press can be delivered as both a RawButtonPress and a
  // ButtonPress block. That duplication is resolved structurally — never by
  // a time debounce that could swallow real fast clicks.
  const service = makeService();
  const seen = [];
  service.onOsClick = (at, osPoint, button) => {
    seen.push({ osPoint, button });
  };

  service.processClickWatcherData([
    'EVENT type 15 (RawButtonPress)',
    '    device: 11 (11)',
    '    detail: 1',
    '    valuators:',
    'EVENT type 4 (ButtonPress)',
    '    device: 11 (10)',
    '    detail: 1',
    '    root: 100.00/200.00',
  ].join('\n'), 'linux');

  await settle();
  assert.deepEqual(seen, [{ osPoint: { x: 100, y: 200 }, button: 'button-1' }],
    'exactly one click, carrying the regular twin\'s coordinates');
});

test('two genuine fast presses of the same button both fire', async () => {
  const service = makeService();
  const seen = [];
  service.onOsClick = (at, osPoint, button) => {
    seen.push({ osPoint, button });
  };

  service.processClickWatcherData([
    'EVENT type 4 (ButtonPress)',
    '    detail: 1',
    '    root: 10.00/10.00',
    'EVENT type 4 (ButtonPress)',
    '    detail: 1',
    '    root: 12.00/11.00',
  ].join('\n'), 'linux');

  await settle();
  assert.equal(seen.length, 2, 'fast clicking must never be dropped by the parser');
});

test('motion events with detail lines do not fire clicks', () => {
  const service = makeService();
  let clicks = 0;
  service.onOsClick = () => {
    clicks += 1;
  };

  service.processClickWatcherData([
    'EVENT type 17 (RawMotion)',
    '    device: 11 (11)',
    '    detail: 0',
    '    valuators:',
  ].join('\n'), 'linux');

  assert.equal(clicks, 0);
});

test('event lines split across stdout chunks are reassembled before parsing', async () => {
  const service = makeService();
  let clicks = 0;
  service.onOsClick = () => {
    clicks += 1;
  };

  service.ingestClickWatcherChunk('EVENT type 15 (RawButt', 'linux');
  assert.equal(clicks, 0, 'a partial line must not be parsed yet');
  service.ingestClickWatcherChunk('onPress)\n    detail: 1\n', 'linux');

  await settle();
  assert.equal(clicks, 1);
});

// ---- click queue --------------------------------------------------------------

test('clicks queue behind an in-progress capture instead of being dropped', async () => {
  const service = makeService();
  const order = [];
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  service.sessionCapture = async (trigger, clickPos) => {
    order.push(`start-${clickPos.x}`);
    if (clickPos.x === 1) await firstGate;
    order.push(`done-${clickPos.x}`);
    return { ok: true };
  };

  service.enqueueClickCapture({ x: 1, y: 1 });
  const second = service.enqueueClickCapture({ x: 2, y: 2 });
  releaseFirst();
  await second;

  assert.deepEqual(order, ['start-1', 'done-1', 'start-2', 'done-2'],
    'the second click must run after the first, not be dropped');
});

test('fast clicks are paired with their frames at event time, not behind the store queue', async () => {
  // With a slow PNG encode or store, the click queue can run seconds late.
  // The frame request must go out at click time anyway, or the second
  // click's frame would be selected (and possibly evicted) far too late.
  const service = makeService();
  service.session = { guideId: 'guide-eager', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  const requested = [];
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  service.frameForClick = (clickPos, clickAt) => {
    requested.push(clickAt);
    const frame = makeFrame(`frame-${clickAt}`);
    return clickAt === 1000 ? firstGate.then(() => frame) : Promise.resolve(frame);
  };
  let stored = 0;
  service.storeFrameAsStep = () => {
    stored += 1;
    return { ok: true, step: { stepId: `step-${stored}` } };
  };

  service.enqueueClickCapture({ x: 1, y: 1 }, 1000, 'left');
  const queue = service.enqueueClickCapture({ x: 2, y: 2 }, 1040, 'left');

  assert.deepEqual(requested, [1000, 1040],
    'both frames must be requested immediately, while the first store is still pending');
  releaseFirst();
  await queue;
  assert.equal(stored, 2);
  assert.equal(service.session.count, 2);
});

test('quick clicks prepare their steps side by side and are added in click order', async () => {
  // Reading text and encoding took ~0.5 s per click one after another, so
  // quick clicking left steps arriving long after the recording stopped.
  const service = makeService();
  service.session = { guideId: 'guide-burst', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async (clickPos, clickAt) => makeFrame(`frame-${clickAt}`);
  const started = [];
  const release = new Map();
  service.prepareStep = (mode, frame) => {
    const name = frame.png.toString();
    started.push(name);
    return new Promise((resolve) => release.set(name, () => resolve({ fields: { title: name }, stored: frame.png })));
  };
  const added = [];
  service.store.addStep = (guideId, fields) => { added.push(fields.title); return { stepId: fields.title }; };

  service.enqueueClickCapture({ x: 1, y: 1 }, 1000, 'left');
  service.enqueueClickCapture({ x: 2, y: 2 }, 1300, 'left');
  const queue = service.enqueueClickCapture({ x: 3, y: 3 }, 1600, 'left');
  await settle(10);
  assert.deepEqual(started, ['frame-1000', 'frame-1300', 'frame-1600'], 'all three are prepared at once');

  // The later clicks finish first; they still wait for the first one.
  release.get('frame-1600')();
  release.get('frame-1300')();
  await settle(10);
  assert.deepEqual(added, []);
  release.get('frame-1000')();
  await queue;
  assert.deepEqual(added, ['frame-1000', 'frame-1300', 'frame-1600']);
  assert.equal(service.session.count, 3);
  assert.equal(service.session.pending, 0);
});

test('at most four clicks prepare at once, and the rest start as slots free up', async () => {
  const service = makeService();
  service.session = { guideId: 'guide-slots', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async (clickPos, clickAt) => makeFrame(`frame-${clickAt}`);
  let running = 0;
  let most = 0;
  const finishers = [];
  service.prepareStep = (mode, frame) => {
    running += 1;
    most = Math.max(most, running);
    return new Promise((resolve) => finishers.push(() => { running -= 1; resolve({ fields: {}, stored: frame.png }); }));
  };
  const added = [];
  service.store.addStep = (guideId, fields, stored) => { added.push(stored.toString()); return { stepId: 's' }; };

  let queue;
  for (let i = 0; i < 7; i++) queue = service.enqueueClickCapture({ x: i, y: i }, 1000 + i, 'left');
  await settle(10);
  assert.equal(running, 4, 'four prepare at once; three wait');
  while (added.length < 7) {
    const finish = finishers.shift();
    if (finish) finish();
    await settle(5);
    assert.ok(running <= 4, `${running} preparing at once`);
  }
  await queue;
  assert.equal(most, 4);
  assert.deepEqual(added, [1000, 1001, 1002, 1003, 1004, 1005, 1006].map((at) => `frame-${at}`));
  assert.equal(service.preparing, 0, 'every slot is given back');
});

test('a click whose early preparation fails is prepared again in order and still stored', async () => {
  const service = makeService();
  service.session = { guideId: 'guide-retry', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async () => makeFrame('retry-frame');
  let calls = 0;
  service.prepareStep = async (mode, frame) => {
    calls += 1;
    if (calls === 1) throw new Error('encoder busy');
    return { fields: { title: 'second try' }, stored: frame.png };
  };
  const added = [];
  service.store.addStep = (guideId, fields) => { added.push(fields.title); return { stepId: 's' }; };

  await service.enqueueClickCapture({ x: 5, y: 5 }, Date.now(), 'left');
  assert.equal(calls, 2);
  assert.deepEqual(added, ['second try']);
});

test('a raw frame saved as lossless WebP is encoded straight from its pixels to the same image', async () => {
  const sharp = require('sharp');
  const { createImageCodec } = require('../../core/image-codec');
  const { setImageCodec, getImageCodec, sniffImageFormat } = require('../../core/image-format');
  const before = getImageCodec();
  // A screen-like BGRA bitmap: flat areas, text-ish stripes and a gradient.
  const width = 320;
  const height = 200;
  const bgra = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      bgra[i] = y < 40 ? 200 : (x * 3) & 255;
      bgra[i + 1] = (y % 7 === 0 && x % 5) ? 20 : 240;
      bgra[i + 2] = x < 160 ? 30 : y;
      bgra[i + 3] = 255;
    }
  }
  const image = { getSize: () => ({ width, height }), toBitmap: () => Buffer.from(bgra) };
  const frame = { mode: 'fullscreen', image, size: { width, height } };
  const codec = createImageCodec({ electron: undefined });
  const calls = [];
  setImageCodec({ ...codec, encodeWebp: async (...args) => { calls.push('from-png'); return codec.encodeWebp(...args); } });
  try {
    const service = makeService({ settings: { 'images.format': 'webp', 'images.lossless': true } });
    const stored = await service.storedImage(frame);
    assert.equal(sniffImageFormat(stored), 'webp');
    assert.deepEqual(calls, [], 'no PNG is decoded again to make the WebP');

    const png = await service.framePng(frame);
    const [a, b] = await Promise.all([stored, png].map((buf) => sharp(buf).ensureAlpha().raw().toBuffer()));
    assert.ok(a.equals(b), 'the WebP holds exactly the PNG’s pixels');

    const pngOnly = makeService({ settings: { 'images.format': 'png' } });
    assert.equal(sniffImageFormat(await pngOnly.storedImage(frame)), 'png');
    const lossy = makeService({ settings: { 'images.format': 'webp', 'images.lossless': false } });
    await lossy.storedImage(frame);
    assert.deepEqual(calls, ['from-png'], 'lossy WebP keeps its checked path');
  } finally {
    setImageCodec(before);
  }
});

test('a recording saves PNG, and hands its steps over for WebP once it and its queued clicks are done', async () => {
  const service = makeService({ settings: { 'images.format': 'webp' } });
  const handed = [];
  service.onRecordingSaved = async (guideId, stepIds) => { handed.push({ guideId, stepIds }); };
  service.session = { guideId: 'guide-rec', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  let releaseFrame;
  const gate = new Promise((r) => { releaseFrame = r; });
  service.frameForClick = (pos, at) => (at === 2 ? gate.then(() => makeFrame('late-frame')) : Promise.resolve(makeFrame(`frame-${at}`)));
  service.storedImage = () => assert.fail('a recording does not encode WebP while it records');
  const added = [];
  service.store.addStep = (guideId, fields, stored) => { added.push(stored.toString()); return { stepId: `step-${added.length}` }; };

  service.enqueueClickCapture({ x: 1, y: 1 }, 1, 'left');
  const queue = service.enqueueClickCapture({ x: 2, y: 2 }, 2, 'left');
  service.finishSession();
  await settle(250);
  assert.deepEqual(handed, [], 'the hand-over waits for the click still in the queue');

  releaseFrame();
  await queue;
  await service.recordingSaved;
  assert.deepEqual(added, ['frame-1', 'late-frame'], 'both clicks were saved as their PNG frames');
  assert.deepEqual(handed, [{ guideId: 'guide-rec', stepIds: ['step-1', 'step-2'] }]);
  assert.equal(service.pngSteps.size, 0);
});

test('a timed capture still saving when the recording stops is converted too, not left as PNG', async () => {
  // Timed, hotkey and manual captures don't go through the click queue, so
  // the hand-over can collect its list before such a capture adds its step.
  const service = makeService({ settings: { 'images.format': 'webp' } });
  const handed = [];
  service.onRecordingSaved = async (guideId, stepIds) => { handed.push(...stepIds); };
  service.session = { guideId: 'guide-timed', paused: false, count: 0, intervalSec: 5 };
  service.userIsInApp = () => false;
  let releaseFrame;
  const gate = new Promise((r) => { releaseFrame = r; });
  service.streamBackend = { isActive: () => true, stop() {}, frameForClick: async () => makeFrame('timed-frame') };
  // The recording stops while the capture's screenshot is still encoding.
  const framePng = service.framePng.bind(service);
  service.framePng = (frame) => gate.then(() => framePng(frame));
  const stored = [];
  let n = 0;
  service.store.addStep = (guideId, fields, png) => { stored.push(png.toString()); return { stepId: `step-${++n}` }; };

  const timed = service.sessionCapture('interval');
  await settle(5);
  service.finishSession();
  await service.recordingSaved;
  assert.deepEqual(handed, [], 'nothing was saved yet when the recording stopped');

  releaseFrame();
  assert.equal((await timed).ok, true);
  await service.recordingSaved;
  assert.deepEqual(stored, ['timed-frame'], 'it was saved as PNG');
  assert.deepEqual(handed, ['step-1'], 'the late step gets its own hand-over');
  assert.equal(service.pngSteps.size, 0);
});

test('steps added while a hand-over still waits for queued clicks join it, not a second one', async () => {
  const service = makeService({ settings: { 'images.format': 'webp' } });
  const handovers = [];
  service.onRecordingSaved = async (guideId, stepIds) => { handovers.push(stepIds); };
  service.session = { guideId: 'guide-join', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  let releaseFrame;
  const gate = new Promise((r) => { releaseFrame = r; });
  service.frameForClick = () => gate.then(() => makeFrame('queued-frame'));
  let n = 0;
  service.store.addStep = () => ({ stepId: `step-${++n}` });

  const queue = service.enqueueClickCapture({ x: 1, y: 1 }, Date.now() - 1000, 'left');
  service.finishSession();
  // A manual capture of the same guide lands while the click still waits.
  await service.storeFrameAsStep('guide-join', 'fullscreen', makeFrame('manual'), null, { guideId: 'guide-join' });
  releaseFrame();
  await queue;
  await service.recordingSaved;
  assert.deepEqual(handovers, [['step-1', 'step-2']]);
});

test('only recordings save PNG for later: single captures, and the PNG setting, store their final format', async () => {
  const webp = makeService({ settings: { 'images.format': 'webp' } });
  assert.equal((await webp.prepareStep('fullscreen', makeFrame('single'))).deferred, false, 'a capture outside a recording');
  webp.session = { guideId: 'g', paused: false, count: 0 };
  assert.equal((await webp.prepareStep('fullscreen', makeFrame('timed'))).deferred, true, 'a timed or hotkey capture in a recording');

  const png = makeService({ settings: { 'images.format': 'png' } });
  png.session = { guideId: 'g', paused: false, count: 0 };
  png.onRecordingSaved = async () => assert.fail('nothing to convert when screenshots are kept as PNG');
  png.store.addStep = () => ({ stepId: 's' });
  assert.equal((await png.prepareStep('fullscreen', makeFrame('png'))).deferred, false);
  await png.storeFrameAsStep('g', 'fullscreen', makeFrame('png'));
  png.finishSession();
  await png.recordingSaved;
});

test('clicks still queued when the session finishes are stored, not dropped', async () => {
  // Reported as "I clicked N times but only got two screenshots": with slow
  // encodes the queue lags, and finishing the session used to discard every
  // click still waiting in it.
  const service = makeService();
  service.session = { guideId: 'guide-finish', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  let releaseFrame;
  const frameGate = new Promise((r) => { releaseFrame = r; });
  service.frameForClick = () => frameGate.then(() => makeFrame('late-stored-frame'));
  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push({ guideId, png: png.toString() });
    return { stepId: 'step-late' };
  };
  const events = [];
  service.notify = (channel, payload) => events.push({ channel, payload });

  // Click happened comfortably before the user reached for the stop button.
  const queue = service.enqueueClickCapture({ x: 5, y: 5 }, Date.now() - 2000, 'left');
  service.finishSession();
  releaseFrame();
  await queue;

  assert.deepEqual(added, [{ guideId: 'guide-finish', png: 'late-stored-frame' }],
    'the click was recorded while the session was live — it must become a step');
  const addedEvent = events.find((e) => e.channel === 'capture:added');
  assert.equal(addedEvent.payload.guideId, 'guide-finish');
});

test('the tray click that stops the session does not become a junk step', async () => {
  // The tray gesture that stops capture is also seen by the OS hook; storing
  // it would append a step of the tray/menu to every recording. It is
  // matched by position so only that exact click is dropped.
  const service = makeService({
    screenApi: {
      getCursorScreenPoint: () => ({ x: 1900, y: 12 }), // over the tray
      getAllDisplays: () => [],
    },
  });
  service.session = { guideId: 'guide-stop', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async () => makeFrame('stop-click-frame');
  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: 'step-stop' };
  };

  // The hook reports the tray click at the tray position.
  const queue = service.enqueueClickCapture({ x: 1900, y: 12 }, Date.now(), 'left');
  service.noteUiStopGesture(); // tray handler records where it was clicked
  service.finishSession();
  await queue;

  assert.deepEqual(added, [], 'the stop click must be discarded');
});

test('a fast workflow click near the stop time but elsewhere is NOT dropped', async () => {
  // Position matching is what makes this safe: the user clicks their
  // workflow, then reaches up to the tray. The last workflow click lands
  // far from the tray and must survive even though it is close in time.
  const service = makeService({
    screenApi: {
      getCursorScreenPoint: () => ({ x: 1900, y: 12 }), // tray location
      getAllDisplays: () => [],
    },
  });
  service.session = { guideId: 'guide-near', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async () => makeFrame('workflow-frame');
  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: 'step-near' };
  };

  // Workflow click in the middle of the screen, then the tray stop.
  const queue = service.enqueueClickCapture({ x: 600, y: 500 }, Date.now(), 'left');
  service.noteUiStopGesture();
  service.finishSession();
  await queue;

  assert.deepEqual(added, ['workflow-frame'], 'a click away from the tray must be kept');
});

test('queued click captures preserve the original event time and button', async () => {
  const service = makeService();
  const seen = [];
  service.sessionCapture = async (trigger, clickPos, clickMeta) => {
    seen.push({ trigger, clickPos, clickMeta });
    return { ok: true };
  };

  await service.enqueueClickCapture({ x: 7, y: 8 }, 1770000000456, 'left');

  assert.ok(Number.isFinite(seen[0].clickMeta.receivedAt));
  delete seen[0].clickMeta.receivedAt;
  assert.deepEqual(seen, [{
    trigger: 'click',
    clickPos: { x: 7, y: 8 },
    clickMeta: { at: 1770000000456, button: 'left', point: { x: 7, y: 8 } },
  }]);
});

// ---- Windows watcher parsing ---------------------------------------------------

test('windows click watcher output is counted line by line', () => {
  const service = makeService();
  let clicks = 0;
  service.onOsClick = () => {
    clicks += 1;
  };

  service.processClickWatcherData('CLICK\r\nCLICK\r\n', 'win32');

  assert.equal(clicks, 2);
});

test('windows click lines carry the click-time cursor position', () => {
  const service = makeService();
  const seen = [];
  service.onOsClick = (at, osPoint) => {
    seen.push(osPoint);
  };

  service.processClickWatcherData('READY\r\nCLICK 1280 -64\r\nCLICK\r\n', 'win32');

  assert.deepEqual(seen, [{ x: 1280, y: -64 }, null],
    'coordinates ride along with the event; bare CLICK still works');
});

test('windows hook click lines carry button and event timestamp', () => {
  const service = makeService();
  const seen = [];
  service.onOsClick = (at, osPoint, button) => {
    seen.push({ at, osPoint, button });
  };

  service.processClickWatcherData('READY\r\nCLICK 321 -9 left 1770000000123\r\n', 'win32');

  assert.deepEqual(seen, [{
    at: 1770000000123,
    osPoint: { x: 321, y: -9 },
    button: 'left',
  }]);
});

// ---- click debounce (~200ms) ---------------------------------------------------
//
// These tests drive real onOsClick calls with controlled timestamps and
// record which clicks survive to enqueueClickCapture, so they exercise the
// actual debounce arithmetic rather than asserting on comments or constants.
// The behavior they lock in: clicks of one button closer together than the
// debounce window collapse to one; clicks spaced further apart all register.

/** Run a timestamp sequence through onOsClick; return the accepted times. */
function runClickSequence(service, times, { button = 'left', point = { x: 10, y: 20 } } = {}) {
  service.session = service.session || { guideId: 'g', paused: false, count: 0, intervalSec: 0 };
  const accepted = [];
  service.enqueueClickCapture = (clickPos, at) => { accepted.push(at); };
  for (const t of times) service.onOsClick(t, point, button);
  return accepted;
}

test('default debounce is 200ms when the setting is absent', () => {
  const service = makeService(); // settings stub has no clickDebounceMs
  assert.equal(service.clickDebounceMs(), 200);
});

test('two deliberate clicks 400ms apart both register (the reported case)', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  const accepted = runClickSequence(service, [0, 400]);
  assert.deepEqual(accepted, [0, 400], 'clicks well outside the window must not be dropped');
});

test('clicks 400–500ms apart all register across a longer sequence', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  const times = [0, 450, 950, 1400, 1900]; // 450/500/450/500 ms gaps
  assert.deepEqual(runClickSequence(service, times), times,
    'every click spaced beyond the window is captured');
});

test('a click just past the window (250ms) registers; just inside (150ms) does not', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  assert.deepEqual(runClickSequence(makeService({ settings: { 'capture.clickDebounceMs': 200 } }), [0, 250]), [0, 250]);
  assert.deepEqual(runClickSequence(service, [0, 150]), [0], '150ms < 200ms window is debounced away');
});

test('exactly 200ms apart registers (window is exclusive at the boundary)', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  assert.deepEqual(runClickSequence(service, [0, 200]), [0, 200]);
});

test('a fast burst collapses to a single step', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  // 5 clicks 30ms apart — accidental fast clicking.
  assert.deepEqual(runClickSequence(service, [0, 30, 60, 90, 120]), [0],
    'rapid repeats within the window are one click');
});

test('the window is measured from the last ACCEPTED click, not the last dropped one', () => {
  // A run of fast clicks must not push the next real click out forever: once
  // a click is accepted, only later clicks reset the reference, and dropped
  // clicks never do. 0 accepted; 100/150 dropped; 250 is 250ms after 0 so
  // accepted; 300 dropped; 500 is 250ms after 250 so accepted.
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  assert.deepEqual(runClickSequence(service, [0, 100, 150, 250, 300, 500]), [0, 250, 500]);
});

test('different mouse buttons debounce independently', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  service.session = { guideId: 'g', paused: false, count: 0, intervalSec: 0 };
  const accepted = [];
  service.enqueueClickCapture = (clickPos, at, button) => { accepted.push(`${button}@${at}`); };
  // Left then right 50ms apart: different buttons, both register. A second
  // left 50ms after the first left is debounced.
  service.onOsClick(0, { x: 1, y: 1 }, 'left');
  service.onOsClick(50, { x: 1, y: 1 }, 'right');
  service.onOsClick(50, { x: 1, y: 1 }, 'left');
  assert.deepEqual(accepted, ['left@0', 'right@50']);
});

test('the debounce window is configurable', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 500 } });
  // With a 500ms window, the 400ms-apart clicks now collapse.
  assert.deepEqual(runClickSequence(service, [0, 400]), [0]);
  // 600ms apart clears the larger window.
  const service2 = makeService({ settings: { 'capture.clickDebounceMs': 500 } });
  assert.deepEqual(runClickSequence(service2, [0, 600]), [0, 600]);
});

test('a debounce of 0 captures every click', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 0 } });
  assert.deepEqual(runClickSequence(service, [0, 1, 2, 3]), [0, 1, 2, 3]);
});

test('duplicate hook deliveries of one press collapse under the debounce', () => {
  // The same physical press delivered twice a few ms apart is well inside
  // any reasonable window, so it still yields exactly one step.
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  assert.deepEqual(runClickSequence(service, [1770000000000, 1770000000003]), [1770000000000]);
});

test('debounce state resets between sessions so the first click always registers', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  runClickSequence(service, [0]);
  service.stopClickWatcher(); // clears per-button accepted times
  const accepted = [];
  service.session = { guideId: 'g2', paused: false, count: 0, intervalSec: 0 };
  service.enqueueClickCapture = (clickPos, at) => { accepted.push(at); };
  // A click 50ms later but in a fresh session must not be debounced away.
  service.onOsClick(50, { x: 10, y: 20 }, 'left');
  assert.deepEqual(accepted, [50]);
});

test('debounced clicks never reach the capture queue (end to end through onOsClick)', async () => {
  // Integration: drive the real onOsClick → enqueueClickCapture → clickQueue
  // → sessionCapture → store path with a stubbed frame source, and confirm
  // the stored step count matches the number of accepted clicks.
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200, 'capture.clickMarker': false } });
  service.session = { guideId: 'g-e2e', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async () => makeFrame('frame');
  const stored = [];
  service.store.addStep = (guideId, fields, png) => {
    stored.push(png.toString());
    return { stepId: `s${stored.length}` };
  };
  // Two deliberate clicks 450ms apart, with an accidental fast repeat 40ms
  // after the first. Expect two stored steps, not three or one.
  service.onOsClick(0, { x: 10, y: 20 }, 'left');
  service.onOsClick(40, { x: 10, y: 20 }, 'left'); // debounced
  service.onOsClick(450, { x: 30, y: 40 }, 'left');
  await service.clickQueue;

  assert.equal(stored.length, 2, 'one step per accepted click — burst repeat dropped, real clicks kept');
  assert.equal(service.session.count, 2);
});

// ---- click kind (button + double-click) ------------------------------------

/** Click through the real onOsClick/enqueueClickCapture, keeping each clickMeta. */
function recordClickMetas(service, clicks) {
  service.session = { guideId: 'g-kind', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async () => makeFrame('frame');
  service.sessionCapture = async (trigger, clickPos, clickMeta) => { metas.push(clickMeta); };
  const metas = [];
  for (const [at, button] of clicks) service.onOsClick(at, { x: 10, y: 20 }, button);
  return service.clickQueue.then(() => metas);
}

test('Windows and Linux button names normalise to one vocabulary', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 0 } });
  const metas = await recordClickMetas(service, [
    [1, 'left'], [2, 'right'], [3, 'middle'], [4, 'x1'],
    [5, 'button-1'], [6, 'button-3'], [7, 'button-2'], [8, 'mouse'],
  ]);
  assert.deepEqual(metas.map((m) => m.button),
    ['left', 'right', 'middle', 'x1', 'left', 'right', 'middle', 'left']);
});

test('buttons are normalised before the debounce, so spellings share one window', () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  assert.equal(service.isDebouncedClick(0, 'left'), false);
  assert.equal(service.isDebouncedClick(80, 'button-1'), true);
  assert.equal(service.isDebouncedClick(90, 'right'), false);
  assert.equal(service.isDebouncedClick(120, 'button-3'), true);
});

test('a dropped same-button press marks the accepted click as a double-click', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  const metas = await recordClickMetas(service, [[1000, 'left'], [1090, 'left'], [1600, 'left']]);
  assert.equal(metas.length, 2);
  assert.equal(metas[0].double, true, 'the second press of a double-click is not lost');
  assert.notEqual(metas[1].double, true, 'a later click is a fresh single click');
});

test('the double flag follows the Linux button-N spelling too', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  const metas = await recordClickMetas(service, [[1000, 'button-3'], [1100, 'button-3']]);
  assert.equal(metas.length, 1);
  assert.equal(metas[0].button, 'right');
  assert.equal(metas[0].double, true);
});

test('a press on another button, or a duplicate delivery, is not a double-click', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  const metas = await recordClickMetas(service, [
    [1000, 'left'], [1100, 'right'], // different button: its own click
    [3000, 'left'], [3004, 'left'],  // 4 ms later: one press seen twice
  ]);
  assert.equal(metas.length, 3);
  assert.ok(metas.every((m) => m.double !== true));
});

test('a double flag cannot leak onto a click after the session restarts', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  await recordClickMetas(service, [[1000, 'left']]);
  service.stopClickWatcher();
  assert.equal(service.isDebouncedClick(1100, 'left'), false, 'fresh session accepts it');
  assert.equal(service.lastClickMetaByButton.size, 0);
});

test('a double-clicked step is titled "Double-click" because titling waits for the second press', async (t) => {
  const { buildCaptureTitle, clickKindOf } = require('../../core/text-intel');
  const service = makeService({ settings: { 'capture.clickDebounceMs': 60, 'capture.clickMarker': false } });
  service.session = { guideId: 'g-dbl', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async () => makeFrame('frame');
  service.textIntel = {
    // Stands in for TextIntelService: reads the flag when titling starts.
    buildCaptureContext: async ({ clickMeta }) => ({
      title: buildCaptureTitle({ ocrText: 'Report.xlsx', clickKind: clickKindOf(clickMeta) }),
      captureMetadata: { clickKind: clickKindOf(clickMeta) },
    }),
  };
  const stored = [];
  service.store.addStep = (guideId, fields) => { stored.push(fields); return { stepId: `s${stored.length}` }; };
  // Signal when the frame is ready and the real titling delay is scheduled.
  const delayStarted = Promise.withResolvers();
  const settleClickKind = service.settleClickKind.bind(service);
  service.settleClickKind = (clickMeta) => {
    const settled = settleClickKind(clickMeta);
    delayStarted.resolve();
    return settled;
  };
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  service.onOsClick(Date.now(), { x: 10, y: 20 }, 'left');
  await delayStarted.promise;
  t.mock.timers.tick(30);
  await new Promise(setImmediate);
  assert.equal(stored.length, 0, 'titling is held until the window closes');
  service.onOsClick(Date.now(), { x: 10, y: 20 }, 'left');
  t.mock.timers.tick(30);
  await service.clickQueue;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].title, 'Double-click Report.xlsx');
  assert.equal(stored[0].captureMetadata.clickKind, 'double');
});

test('right-clicks are titled at once, without waiting out the debounce window', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 5000 } });
  const t0 = Date.now();
  await service.settleClickKind({ at: t0, button: 'right' });
  assert.ok(Date.now() - t0 < 200);
});

test('different extra buttons (Back, Forward) are debounced apart', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  const windows = await recordClickMetas(service, [[1000, 'x1'], [1100, 'x2']]);
  assert.deepEqual(windows.map((m) => m.button), ['x1', 'x2'], 'Windows: both presses are steps');
  const linux = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  const metas = await recordClickMetas(linux, [[1000, 'button-8'], [1100, 'button-9'], [1150, 'button-9']]);
  assert.deepEqual(metas.map((m) => m.button), ['button-8', 'button-9'], 'X11: two buttons, and the repeat is still debounced');
});

test('a press elsewhere inside the window is not a double-click', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 200 } });
  service.session = { guideId: 'g-far', paused: false, count: 0, intervalSec: 0 };
  service.userIsInApp = () => false;
  service.frameForClick = async () => makeFrame('frame');
  service.osPointToDip = (p) => p;
  const metas = [];
  service.sessionCapture = async (trigger, clickPos, clickMeta) => { metas.push(clickMeta); };
  // Report.xlsx at (20, 20), then Save at (800, 500) 90 ms later.
  service.onOsClick(1000, { x: 20, y: 20 }, 'left');
  service.onOsClick(1090, { x: 800, y: 500 }, 'left');
  // A real double-click a few pixels apart still counts.
  service.onOsClick(3000, { x: 300, y: 300 }, 'left');
  service.onOsClick(3100, { x: 303, y: 302 }, 'left');
  await service.clickQueue;
  assert.deepEqual(metas.map((m) => m.double === true), [false, true]);
  // Without a position for one press it can't be told apart, so it isn't a double-click.
  assert.equal(service.isDebouncedClick(5000, 'left'), false);
  assert.equal(service.isDebouncedClick(5100, 'left', { x: 1, y: 1 }), true);
});

test('titling waits from when StepForge got the press, whatever clock the event time uses', async () => {
  const service = makeService({ settings: { 'capture.clickDebounceMs': 60 } });
  // GNOME stamps presses with the Shell's monotonic clock (milliseconds since boot).
  const t0 = Date.now();
  await service.settleClickKind({ at: 12345, receivedAt: t0, button: 'left' });
  assert.ok(Date.now() - t0 >= 50, 'it waited out the window');
});

// ---- warmup gating (recording goes live only after the window hides) -----------

test('clicks during warmup are ignored, not captured as junk', () => {
  const service = makeService();
  service.session = { guideId: 'g-warm', paused: false, count: 0, intervalSec: 0 };
  service.warmingUp = true;
  const seen = [];
  service.enqueueClickCapture = (clickPos, at) => { seen.push(at); };

  service.onOsClick(1000, { x: 10, y: 20 }, 'left');
  assert.deepEqual(seen, [], 'a click while warming up must not be captured');

  // Once armed, clicks are captured again.
  service.warmingUp = false;
  service.onOsClick(2000, { x: 10, y: 20 }, 'left');
  assert.deepEqual(seen, [2000]);
});

test('pausing and finishing clear the warmup flag', () => {
  const service = makeService();
  service.session = { guideId: 'g-warm2', paused: false, count: 0, intervalSec: 0 };
  service.warmingUp = true;
  service.togglePause(true);
  assert.equal(service.warmingUp, false, 'pause cancels an in-flight warmup');

  service.session = { guideId: 'g-warm3', paused: false, count: 0, intervalSec: 0 };
  service.warmingUp = true;
  service.finishSession();
  assert.equal(service.warmingUp, false, 'finish cancels an in-flight warmup');
});

test('armRecording warms while visible, then hides and arms the session', async () => {
  // Reproduces the restart path: recording must not be "live" until the
  // window is hidden. A click injected during warmup is ignored; a click
  // after arming is captured.
  const service = makeService();
  const win = {
    destroyed: false, visible: true,
    isDestroyed() { return this.destroyed; },
    isVisible() { return this.visible; },
    isMinimized() { return false; },
    hide() { this.visible = false; },
    minimize() { this.visible = false; },
    show() { this.visible = true; },
    focus() {}, getTitle() { return 'StepForge'; },
    getBounds() { return { x: 0, y: 0, width: 800, height: 600 }; },
  };
  service.getWindow = () => win;
  service.clickCaptureAvailable = () => false;
  // Stub the recorder so warmup resolves fast without real Electron.
  service.startClickFrameBackend = async () => {};
  service.session = { guideId: 'g-arm', paused: false, count: 0, intervalSec: 0 };
  service.hiddenForSession = true;
  const captured = [];
  service.enqueueClickCapture = (clickPos, at) => { captured.push(at); };

  service.armRecording();
  assert.equal(service.warmingUp, true, 'warming up begins immediately');
  service.onOsClick(1, { x: 10, y: 10 }, 'left');
  assert.deepEqual(captured, [], 'a click during warmup is ignored');

  // Wait out the warmup (min-visible 400ms + settle 150ms here).
  for (let i = 0; i < 40 && service.warmingUp; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(service.warmingUp, false, 'warmup clears');
  assert.equal(win.visible, false, 'the window is hidden once armed');

  service.onOsClick(2, { x: 10, y: 10 }, 'left');
  assert.deepEqual(captured, [2], 'a click after arming is captured');
  service.finishSession();
});

test('a slow recorder start still arms within the warmup cap', async () => {
  // If the backend start hangs (Windows can take seconds), the window must
  // still hide and recording must still arm — the restart bug was the
  // window staying up for many seconds, dropping every click over it.
  const service = makeService();
  const win = {
    destroyed: false, visible: true,
    isDestroyed() { return this.destroyed; },
    isVisible() { return this.visible; },
    isMinimized() { return false; },
    hide() { this.visible = false; },
    minimize() { this.visible = false; },
    show() { this.visible = true; },
    focus() {}, getTitle() { return 'StepForge'; },
    getBounds() { return { x: 0, y: 0, width: 800, height: 600 }; },
  };
  service.getWindow = () => win;
  service.clickCaptureAvailable = () => true;
  // Backend start that never resolves within the test.
  service.startClickFrameBackend = () => new Promise(() => {});
  service.session = { guideId: 'g-slow', paused: false, count: 0, intervalSec: 0 };
  service.hiddenForSession = true;

  service.armRecording();
  // The cap is 1500ms; wait a bit beyond it.
  for (let i = 0; i < 60 && service.warmingUp; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(service.warmingUp, false, 'a hung backend start must not keep recording un-armed');
  assert.equal(win.visible, false, 'the window hides even when the recorder is slow to start');
  service.finishSession();
});

test('a slow backend start from a finished session does not install itself or block a restart', async () => {
  // Rapid restart: session A starts a backend that resolves slowly; the user
  // finishes A and starts B before it resolves. A's late backend must not
  // install into B, and the starting-guard must not block B from starting
  // its own.
  const service = makeService();
  service.session = { guideId: 'A', paused: false, count: 0, intervalSec: 0 };

  let releaseA;
  const aReady = new Promise((r) => { releaseA = r; });
  const built = [];
  // Model the generation guard at the seam: a slow start that checks
  // captureGen before installing the backend it built.
  service.startClickFrameBackend = async function patched() {
    const gen = this.captureGen;
    this.streamBackendStarting = true;
    try {
      await aReady; // slow start
      const backend = { isActive: () => true, stop: () => built.push('stopped') };
      if (gen !== this.captureGen || !this.session || this.session.paused) {
        backend.stop();
        return;
      }
      this.streamBackend = backend;
      built.push('installed');
    } finally {
      if (gen === this.captureGen) this.streamBackendStarting = false;
    }
  };

  const startA = service.startClickFrameBackend();
  service.finishSession(); // bumps captureGen, A is now stale
  releaseA();
  await startA;

  assert.deepEqual(built, ['stopped'], 'the stale backend is stopped, never installed');
  assert.equal(service.streamBackend, null);
  assert.equal(service.streamBackendStarting, false, 'the guard is freed for the next session');
});

// ---- coordinate conversion ------------------------------------------------------

test('hook coordinates are converted physical → DIP via screenToDipPoint when available', () => {
  const service = makeService({
    screenApi: {
      screenToDipPoint: (p) => ({ x: p.x / 2, y: p.y / 2 }),
      getCursorScreenPoint: () => { throw new Error('must not fall back to a cursor read'); },
    },
  });
  service.session = { guideId: 'guide-dip', paused: false, count: 0, intervalSec: 0 };
  const seen = [];
  service.enqueueClickCapture = (clickPos) => {
    seen.push(clickPos);
  };

  service.onOsClick(1770000000000, { x: 1280, y: 640 }, 'left');

  assert.deepEqual(seen, [{ x: 640, y: 320 }]);
});

test('bogus Windows screenToDipPoint results fall back to display geometry', () => {
  const service = makeService({
    screenApi: {
      screenToDipPoint: (p) => ({ x: p.x, y: p.y }), // raw physical point: wrong on scaled displays
      getAllDisplays: () => [
        { id: 1, scaleFactor: 2, bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ],
      getCursorScreenPoint: () => { throw new Error('must not fall back to a cursor read'); },
    },
  });
  service.session = { guideId: 'guide-dip-fallback', paused: false, count: 0, intervalSec: 0 };
  const seen = [];
  service.enqueueClickCapture = (clickPos) => {
    seen.push(clickPos);
  };

  service.onOsClick(1770000000000, { x: 1500, y: 900 }, 'left');

  assert.deepEqual(seen, [{ x: 750, y: 450 }]);
});

test('without screenToDipPoint, coordinates convert via display geometry (Linux/X11)', () => {
  const service = makeService({
    screenApi: {
      getAllDisplays: () => [
        { id: 1, scaleFactor: 2, bounds: { x: 0, y: 0, width: 1440, height: 900 } },
      ],
      getCursorScreenPoint: () => { throw new Error('must not fall back to a cursor read'); },
    },
  });
  service.session = { guideId: 'guide-x11', paused: false, count: 0, intervalSec: 0 };
  const seen = [];
  service.enqueueClickCapture = (clickPos) => {
    seen.push(clickPos);
  };

  service.onOsClick(1770000000000, { x: 1500, y: 900 }, 'button-1');

  assert.deepEqual(seen, [{ x: 750, y: 450 }],
    'a physical click on a 2x display must land at the halved DIP point');
});

test('clicks without event coordinates fall back to a live cursor read', () => {
  const service = makeService({
    screenApi: {
      getCursorScreenPoint: () => ({ x: 11, y: 22 }),
      getAllDisplays: () => [],
    },
  });
  service._wayland = false; // X11/Windows: the live-cursor fallback applies
  service.session = { guideId: 'guide-cursor', paused: false, count: 0, intervalSec: 0 };
  const seen = [];
  service.enqueueClickCapture = (clickPos) => {
    seen.push(clickPos);
  };

  service.onOsClick(1770000000000, null, 'mouse');

  assert.deepEqual(seen, [{ x: 11, y: 22 }]);
});

test('on Wayland an evdev click does not stamp a bogus top-left cursor position', () => {
  // Wayland's getCursorScreenPoint returns {0,0}; a fallback read would mark
  // every click in the corner. The click must capture with a null position
  // (no marker) instead.
  const service = makeService({
    screenApi: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getAllDisplays: () => [],
    },
  });
  service._wayland = true;
  service.session = { guideId: 'guide-wl-click', paused: false, count: 0, intervalSec: 0 };
  const seen = [];
  service.enqueueClickCapture = (clickPos) => { seen.push(clickPos); };

  service.onOsClick(1770000000000, null, 'button-1');

  assert.deepEqual(seen, [null], 'no position is passed, so no marker is drawn');
});

// ---- evdev decoding ---------------------------------------------------------------

const { decodeEvdevButtonPresses } = CaptureService;

// Pack a 64-bit struct input_event (24 bytes): 16-byte timeval, u16 type,
// u16 code, s32 value.
function evdevRecord(type, code, value) {
  const b = Buffer.alloc(24);
  b.writeUInt16LE(type, 16);
  b.writeUInt16LE(code, 18);
  b.writeInt32LE(value, 20);
  return b;
}

test('evdev decoder extracts left/right/middle button presses, ignores the rest', () => {
  const EV_KEY = 0x01;
  const EV_REL = 0x02;
  const buf = Buffer.concat([
    evdevRecord(EV_KEY, 272, 1), // BTN_LEFT down  -> button-1
    evdevRecord(EV_KEY, 272, 0), // BTN_LEFT up    -> ignored (release)
    evdevRecord(EV_REL, 0, 5), // motion          -> ignored (not a key)
    evdevRecord(EV_KEY, 273, 1), // BTN_RIGHT down -> button-3
    evdevRecord(EV_KEY, 274, 1), // BTN_MIDDLE down-> button-2
    evdevRecord(EV_KEY, 0x110 + 8, 1), // a non-mouse key -> ignored
  ]);
  const { presses, rest } = decodeEvdevButtonPresses(buf, 24);
  assert.deepEqual(presses, ['button-1', 'button-3', 'button-2']);
  assert.equal(rest.length, 0);
});

test('evdev decoder keeps a trailing partial record for the next chunk', () => {
  const full = evdevRecord(0x01, 272, 1);
  const buf = Buffer.concat([full, full.subarray(0, 10)]); // 1.4 records
  const { presses, rest } = decodeEvdevButtonPresses(buf, 24);
  assert.deepEqual(presses, ['button-1']);
  assert.equal(rest.length, 10, 'the half record is returned to be completed later');
});

// ---- watcher loss -----------------------------------------------------------------

test('losing the click watcher mid-session falls back to interval capture', () => {
  const service = makeService();
  service.settings.get = (key) => ({ 'capture.autoIntervalSec': 3, 'capture.fallbackTrigger': 'interval' })[key] ?? null;
  service.session = { guideId: 'guide-loss', paused: false, count: 0, intervalSec: 0 };
  const states = [];
  service.notify = (channel, payload) => {
    states.push({ channel, payload });
  };

  try {
    service.handleClickWatcherLoss('exited with code 1');

    assert.equal(service.session.intervalSec, 3,
      'captures must not silently stop when the watcher dies');
    assert.ok(states.some((s) => s.channel === 'capture:state'));
  } finally {
    service.finishSession();
  }
});

test('an unset fallback preference uses the hotkey instead of a timer', () => {
  const service = makeService();
  service.settings.get = () => null;
  assert.equal(service.fallbackCaptureTrigger(), 'hotkey');
});

test('losing the click watcher mid-session can fall back to hotkey-only', () => {
  const service = makeService();
  service.settings.get = (key) => {
    if (key === 'capture.fallbackTrigger') return 'hotkey';
    if (key === 'capture.autoIntervalSec') return 3;
    return null;
  };
  service.session = { guideId: 'guide-loss-hotkey', paused: false, count: 0, intervalSec: 0 };
  const states = [];
  service.notify = (channel, payload) => {
    states.push({ channel, payload });
  };

  try {
    service.handleClickWatcherLoss('exited with code 1');

    assert.equal(service.session.intervalSec, 0,
      'hotkey fallback must not silently start the 5-second timer');
    assert.equal(service.intervalTimer, null);
    assert.ok(states.some((s) => s.channel === 'capture:state'));
  } finally {
    service.finishSession();
  }
});

test('starting a session with hotkey fallback keeps the timer off when clicks are unavailable', () => {
  const service = makeService();
  service.clickCaptureAvailable = () => false;
  service.settings.get = (key) => {
    if (key === 'capture.fallbackTrigger') return 'hotkey';
    if (key === 'capture.autoIntervalSec') return 7;
    if (key === 'capture.captureOutsideClicks') return false;
    return null;
  };

  service.startSession('guide-hotkey-fallback');

  assert.equal(service.session.intervalSec, 0);
  assert.equal(service.state().clickCaptureAvailable, false);
  assert.equal(service.state().clickCapture, false);
  service.finishSession();
});

// ---- strict frame selection -----------------------------------------------------

test('a click is served instantly from the freshly buffered frame', async () => {
  const service = makeService();
  service.session = { guideId: 'guide-2', paused: false, count: 0, intervalSec: 0 };
  service.latestFrame = makeFrame('buffered-png');
  service.shoot = async () => {
    throw new Error('must not take a fresh shot when a buffered frame is ready');
  };
  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: 'step-1' };
  };

  const result = await service.sessionCapture('click', { x: 10, y: 10 });

  assert.equal(result.ok, true);
  assert.deepEqual(added, ['buffered-png']);
  assert.equal(service.session.count, 1);
});

test('click capture uses the newest frame completed before the click time', async () => {
  const service = makeService();
  const clickAt = Date.now();
  service.session = { guideId: 'guide-history', paused: false, count: 0, intervalSec: 0 };
  const before = makeFrame('before-click');
  before.startedAt = clickAt - 40;
  before.capturedAt = clickAt - 30;
  const after = makeFrame('after-click');
  after.startedAt = clickAt + 5;
  after.capturedAt = clickAt + 15;
  service.recentFrames = [before, after];
  service.latestFrame = after;
  service.shoot = async () => {
    throw new Error('a matching pre-click frame should be used');
  };
  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: 'step-history' };
  };

  const result = await service.sessionCapture('click', { x: 10, y: 10 }, { at: clickAt });

  assert.equal(result.ok, true);
  assert.deepEqual(added, ['before-click']);
});

test('a buffered frame from a different display is ignored for click capture', async () => {
  const service = makeService();
  const clickAt = Date.now();
  service.session = { guideId: 'guide-display', paused: false, count: 0, intervalSec: 0 };
  service.frameLoopRunning = true;
  service.frameLoopInFlight = true;
  service.frameLoopGrabStartedAt = clickAt - 10; // the in-flight grab predates the click
  service.latestFrame = makeFrame('wrong-display', 0, {
    display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
  });

  service.nextFrame = async () => {
    const f = makeFrame('right-display', 0, {
      display: { bounds: { x: 100, y: 0, width: 100, height: 100 } },
      cursor: { x: 150, y: 10 },
    });
    f.startedAt = clickAt - 10;
    return f;
  };
  service.shoot = async () => {
    throw new Error('click capture should not fall back when a matching frame arrives');
  };

  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: 'step-display' };
  };

  const result = await service.sessionCapture('click', { x: 150, y: 10 }, { at: clickAt });

  assert.equal(result.ok, true);
  assert.deepEqual(added, ['right-display']);
  assert.equal(service.session.count, 1);
});

test('a stale buffered frame is not reused — the click falls back to a fresh shot', async () => {
  // Balanced (non-strict) mode: a stale frame is rejected and the click takes
  // the fresh-shot fallback. (Strict mode skips instead — see below.)
  const service = makeService({ settings: { 'capture.strictClickFrames': false } });
  service.session = { guideId: 'guide-stale', paused: false, count: 0, intervalSec: 0 };
  service.latestFrame = makeFrame('stale-png', 10_000);

  let shootCalled = false;
  service.shoot = async () => {
    shootCalled = true;
    return { ok: true, step: { stepId: 'fresh-step' } };
  };

  const result = await service.sessionCapture('click', { x: 1, y: 1 });

  assert.equal(result.ok, true);
  assert.equal(shootCalled, true, 'a stale buffered frame must not be reused');
});

test('strict mode: no pre-click frame is skipped, never stored as a post-click shot', async () => {
  // A grab that begins after the click can already show the click's effects.
  // Strict mode's promise is that a stored step never shows the post-click
  // screen, so when no pre-click frame qualifies it SKIPS with a diagnostic
  // rather than taking a fresh (post-click) shot.
  const service = makeService(); // strict is the default
  service.session = { guideId: 'guide-strict', paused: false, count: 0, intervalSec: 0 };
  service.frameLoopRunning = true;
  service.frameLoopInFlight = false; // nothing in flight at click time

  const clickAt = Date.now();
  service.nextFrame = async () => {
    throw new Error('strict idle clicks must not wait for a post-click frame');
  };
  let shootCalled = false;
  service.shoot = async () => {
    shootCalled = true;
    return { ok: true, step: { stepId: 'fresh-step' } };
  };
  const diagnostics = [];
  service.notify = (channel, payload) => {
    if (channel === 'capture:diagnostic') diagnostics.push(payload);
  };

  const result = await service.sessionCapture('click', { x: 1, y: 1 }, { at: clickAt });

  assert.equal(result.ok, false);
  assert.match(result.reason, /strict/i);
  assert.equal(shootCalled, false, 'strict mode must not store a post-click shot');
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].kind, 'strict-click-skipped');
});

test('balanced mode keeps the legacy slack: an imminent post-click frame is accepted', async () => {
  const service = makeService({ settings: { 'capture.strictClickFrames': false } });
  service.session = { guideId: 'guide-balanced', paused: false, count: 0, intervalSec: 0 };
  service.frameLoopRunning = true;
  service.frameLoopInFlight = false;

  const clickAt = Date.now();
  service.nextFrame = async () => {
    const f = makeFrame('next-loop-frame');
    f.startedAt = clickAt + 100; // grab began one idle gap after the click
    f.capturedAt = clickAt + 350;
    return f;
  };
  service.shoot = async () => {
    throw new Error('balanced idle clicks wait for the loop frame');
  };
  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: 'balanced-step' };
  };

  const result = await service.sessionCapture('click', { x: 1, y: 1 }, { at: clickAt });

  assert.equal(result.ok, true);
  assert.deepEqual(added, ['next-loop-frame']);
});

test('balanced mode: a loop frame started too long after the click still falls back', async () => {
  const service = makeService({ settings: { 'capture.strictClickFrames': false } });
  service.session = { guideId: 'guide-late', paused: false, count: 0, intervalSec: 0 };
  service.frameLoopRunning = true;
  service.frameLoopInFlight = false;

  const clickAt = Date.now();
  service.nextFrame = async () => {
    const f = makeFrame('too-late-frame');
    f.startedAt = clickAt + 5000; // way past the slack window
    f.capturedAt = clickAt + 6000;
    return f;
  };
  let shootCalled = false;
  service.shoot = async () => {
    shootCalled = true;
    return { ok: true, step: { stepId: 'fresh-step' } };
  };

  const result = await service.sessionCapture('click', { x: 1, y: 1 }, { at: clickAt });

  assert.equal(result.ok, true);
  assert.equal(shootCalled, true, 'late frames must not be passed off as the click-time screen');
});

test('clicks during an in-flight pre-click grab wait for the frame instead of being dropped', async () => {
  const service = makeService();
  service.session = { guideId: 'guide-fast', paused: false, count: 0, intervalSec: 0 };
  service.frameLoopRunning = true; // a grab is in flight, no frame buffered yet
  service.frameLoopInFlight = true;
  const clickAt = Date.now();
  service.frameLoopGrabStartedAt = clickAt - 10;
  service.shoot = async () => {
    throw new Error('waiting clicks must use the loop frame, not a competing shot');
  };
  const added = [];
  const frames = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: `step-${added.length}` };
  };
  const origStore = service.storeFrameAsStep.bind(service);
  service.storeFrameAsStep = (guideId, mode, frame, clickPos) => {
    frames.push(frame);
    return origStore(guideId, mode, frame, clickPos);
  };

  // Two rapid clicks land before the grab completes.
  const first = service.sessionCapture('click', { x: 1, y: 1 }, { at: clickAt });
  const second = service.sessionCapture('click', { x: 2, y: 2 }, { at: clickAt });
  const loopFrame = makeFrame('loop-frame');
  loopFrame.startedAt = clickAt - 10;
  service.acceptFrame(loopFrame);
  const [r1, r2] = await Promise.all([first, second]);

  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(added.length, 2, 'one step per click — fast clicks are never dropped');
  assert.equal(service.session.count, 2);
  for (const frame of frames) {
    assert.ok(frame.startedAt <= clickAt,
      'strict mode: no step may use a frame whose grab started after its click');
  }
});

// ---- stream backend integration ---------------------------------------------------

test('click frames come from the stream backend when it is active', async () => {
  const service = makeService();
  service._wayland = false; // X11/Windows: click frame-requests are failable
  const clickAt = Date.now();
  service.session = { guideId: 'guide-stream', paused: false, count: 0, intervalSec: 0 };
  const requests = [];
  service.streamBackend = {
    isActive: () => true,
    frameForClick: async (req) => {
      requests.push(req);
      return {
        mode: 'fullscreen',
        png: Buffer.from('stream-frame'),
        size: { width: 200, height: 100 },
        display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
        startedAt: clickAt - 50,
        capturedAt: clickAt - 40,
        source: 'stream',
      };
    },
    stop: () => {},
  };
  service.shoot = async () => {
    throw new Error('the stream frame must be used, not a fresh shot');
  };
  const added = [];
  service.store.addStep = (guideId, fields, png) => {
    added.push(png.toString());
    return { stepId: 'stream-step' };
  };

  const result = await service.sessionCapture('click', { x: 10, y: 10 }, { at: clickAt });

  assert.equal(result.ok, true);
  assert.deepEqual(added, ['stream-frame']);
  assert.deepEqual(requests, [{ clickPos: { x: 10, y: 10 }, clickAt, strict: true, leadMs: 0, failable: true }],
    'the worker receives the hook-time click timestamp, strictness, lead, and failability');
});

test('a stream backend with no qualifying frame falls through to the fresh-shot path', async () => {
  // Balanced (non-strict) mode: the fresh-shot fallback runs. Strict mode
  // would skip rather than store a post-click shot.
  const service = makeService({ settings: { 'capture.strictClickFrames': false } });
  service.session = { guideId: 'guide-stream-miss', paused: false, count: 0, intervalSec: 0 };
  service.streamBackend = {
    isActive: () => true,
    frameForClick: async () => null,
    stop: () => {},
  };
  let shootCalled = false;
  service.shoot = async () => {
    shootCalled = true;
    return { ok: true, step: { stepId: 'fresh-step' } };
  };

  const result = await service.sessionCapture('click', { x: 1, y: 1 });

  assert.equal(result.ok, true);
  assert.equal(shootCalled, true);
});

test('pausing stops the frame loop, drops buffered frames, and stops the stream backend', () => {
  const service = makeService();
  service.session = { guideId: 'guide-pause', paused: false, count: 0, intervalSec: 0 };
  service.frameLoopRunning = true;
  service.latestFrame = makeFrame('pre-pause');
  let backendStopped = false;
  service.streamBackend = { isActive: () => true, stop: () => { backendStopped = true; } };

  service.togglePause(true);

  assert.equal(service.frameLoopRunning, false);
  assert.equal(service.latestFrame, null, 'a resume must never serve a pre-pause frame');
  assert.equal(backendStopped, true);
  assert.equal(service.streamBackend, null);
});

test('an unhealthy stream backend degrades to the in-process frame loop', () => {
  const service = makeService();
  service.session = { guideId: 'guide-degrade', paused: false, count: 0, intervalSec: 0 };
  service.streamBackend = { isActive: () => true, stop: () => {} };
  // Off Wayland the in-process loop is viable (getSources works), so an
  // unhealthy worker must degrade to the loop rather than silently stopping.
  service._wayland = false;
  let loopStarted = false;
  service.startFrameLoop = () => { loopStarted = true; };
  const states = [];
  service.notify = (channel) => states.push(channel);

  service.degradeToFrameLoop();

  assert.equal(service.streamBackend, null);
  assert.equal(loopStarted, true, 'capture must not silently stop when the worker dies');
  assert.ok(states.includes('capture:state'));
});

test('an unhealthy stream backend does NOT start the frame loop on Wayland', () => {
  // On Wayland the 200ms getSources() frame loop is broken (throws) and pops
  // the portal, so it's not a usable fallback — the portal stream is the only
  // capture path and the user must re-share if it stops.
  const service = makeService();
  service.session = { guideId: 'guide-degrade-wl', paused: false, count: 0, intervalSec: 0 };
  service.streamBackend = { isActive: () => true, stop: () => {} };
  service._wayland = true;
  let loopStarted = false;
  service.startFrameLoop = () => { loopStarted = true; };
  service.notify = () => {};

  service.degradeToFrameLoop();

  assert.equal(service.streamBackend, null);
  assert.equal(loopStarted, false, 'no frame loop on Wayland — getSources is unusable there');
});

test('session state reports which frame recorder is serving clicks', () => {
  const service = makeService();
  service.session = { guideId: 'guide-state', paused: false, count: 0, intervalSec: 0 };

  assert.equal(service.state().clickFrameSource, 'idle');
  assert.equal(service.state().strictClickFrames, true);
  service.frameLoopRunning = true;
  assert.equal(service.state().clickFrameSource, 'loop');
  service.streamBackend = { isActive: () => true, stop: () => {} };
  assert.equal(service.state().clickFrameSource, 'stream');
  service.streamBackend = null;
  service.frameLoopRunning = false;
});

// ---- marker + session lifecycle ------------------------------------------------

test('click capture marks the click-time cursor position', async (t) => {
  const service = makeService();
  service.settings.get = (key) => {
    if (key === 'capture.mode') return 'fullscreen';
    if (key === 'capture.delayMs') return 0;
    if (key === 'capture.clickMarker') return true;
    if (key === 'capture.clickMarkerColor') return '#E5484D';
    if (key === 'editor.focusedViewDefaultForNewSteps') return false;
    // Exercise the fresh-shot fallback: strict mode would skip instead.
    if (key === 'capture.strictClickFrames') return false;
    return null;
  };
  service.session = { guideId: 'guide-4', paused: false, count: 0, intervalSec: 0 };
  // No capture cache, so sessionCapture falls back to a fresh shoot().
  let seenCapturePoint = null;
  service.captureCurrentFrame = async (_mode, capturePoint) => {
    seenCapturePoint = capturePoint;
    return {
      mode: 'fullscreen',
      png: Buffer.from('live-png'),
      size: { width: 100, height: 100 },
      display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
      // Grab-time cursor, well outside the display — must not be used.
      cursor: { x: -1, y: -1 },
      capturedAt: Date.now(),
    };
  };

  let added = null;
  service.store.addStep = (guideId, fields, png, size) => {
    added = { guideId, fields, png, size };
    return { stepId: 'step-4', ...fields };
  };
  service.notify = () => {};

  const result = await service.sessionCapture('click', { x: 50, y: 50 });

  assert.equal(result.ok, true);
  assert.deepEqual(seenCapturePoint, { x: 50, y: 50 });
  assert.equal(added.fields.annotations.length, 1);
  assert.equal(added.fields.annotations[0].type, 'oval');

  // AI agents find the click by how the marker is drawn (clickForAgent in core/agent-tools.js).
  const dir = makeTmpDir('capture-agent-click');
  t.after(() => rmrf(dir));
  const store = new GuideStore(dir);
  const { guideId } = store.createGuide({ title: 'G' });
  const { stepId } = store.addStep(guideId, added.fields, TINY_PNG, { width: 100, height: 100 });
  const getStep = createAgentTools({ store, agentSettings: () => ({ enabled: true }) }).find((tool) => tool.name === 'get_step');
  const { click } = JSON.parse((await getStep.handler({ guide_id: guideId, step_id: stepId, include_screenshot: false })).content[0].text);
  assert.deepEqual([click.x, click.y], [50, 50]);
});

test('a new session starts paused and does not hide the window until "Start recording" is pressed', async () => {
  const service = makeService();
  const win = {
    destroyed: false, visible: true, minimized: false, hidden: 0, shown: 0,
    isDestroyed() { return this.destroyed; },
    isVisible() { return this.visible; },
    isMinimized() { return this.minimized; },
    // The window is "tucked away" for recording either by hide() (with a tray)
    // or minimize() (Linux without a tray). Both make it not visible; assert on
    // visibility so the test is independent of which mechanism the platform picks.
    hide() { this.visible = false; this.hidden += 1; },
    minimize() { this.visible = false; this.minimized = true; },
    restore() { this.minimized = false; this.visible = true; },
    show() { this.visible = true; this.shown += 1; },
    showInactive() { this.visible = true; this.shown += 1; },
    focus() {},
    getTitle() { return 'StepForge'; },
    getBounds() { return { x: 0, y: 0, width: 800, height: 600 }; },
  };
  service.getWindow = () => win;
  service.clickCaptureAvailable = () => true;

  try {
    service.startSession('guide-5');

    assert.equal(service.session.paused, true, 'sessions start paused');
    assert.equal(service.state().paused, true);
    assert.equal(win.visible, true, 'window must stay visible until recording starts');

    // User clicks "Start recording" (the resume action).
    service.togglePause(false);
    assert.equal(service.session.paused, false);
    assert.equal(win.visible, true, 'tuck-away is deferred until the resume path runs');

    await new Promise((r) => setTimeout(r, 25));
    assert.equal(win.visible, false, 'window is tucked away once recording actually starts');
  } finally {
    service.finishSession();
  }
});

test('stored clicks automatically focus while preserving screenshot bytes and manual defaults', async () => {
  const service = makeService();
  service.store.addStep = (_guide, fields, png) => ({ ...fields, png });
  const frame = makeFrame('original', 0, {
    size: { width: 1920, height: 1080 },
    display: { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  });
  const point = { x: 1900, y: 1060 };
  const clicked = await service.storeFrameAsStep('guide', 'fullscreen', frame, point);
  assert.deepEqual(clicked.step.focusedView, { enabled: true, zoom: 1.25, panX: 1, panY: 0 });
  assert.equal(clicked.step.png, frame.png);
  const manual = await service.storeFrameAsStep('guide', 'fullscreen', frame);
  assert.equal(manual.step.focusedView.zoom, 1);
  const unknownWindow = await service.storeFrameAsStep('guide', 'window', frame, point);
  assert.equal(unknownWindow.step.focusedView.zoom, 1);
  const knownWindow = await service.storeFrameAsStep('guide', 'window', { ...frame, captureBounds: frame.display.bounds }, point);
  assert.equal(knownWindow.step.focusedView.zoom, 1.25);
  service.settings.get = (key) => key === 'capture.smartCropping' ? false : null;
  const disabled = await service.storeFrameAsStep('guide', 'fullscreen', frame, point);
  assert.equal(disabled.step.focusedView.enabled, false);
  assert.equal(disabled.step.focusedView.zoom, 1);
});


test('Windows control context stays attached to its paired click and clears for the next click', () => {
  const service = makeService();
  const contexts = [];
  service.onOsClick = () => {
    contexts.push(service._pendingWindowContext);
    service._pendingWindowContext = null;
  };
  const b64 = text => Buffer.from(text).toString('base64');
  service.processClickWatcherData([
    `CTX ${b64('Other app')} ${b64('notepad')} 1000`,
    `ELEM ${b64('Close')} ${b64('button')} - ${b64('Docs | StepForge')} 0 0 ${b64('chrome')}`,
    'CLICK 20 30 left 1000',
    `CTX ${b64('Page - Chrome')} ${b64('chrome')} 1500`,
    'CLICK 20 30 left 1500',
    '',
  ].join('\n'), 'win32');
  assert.equal(contexts[0].appName, 'chrome');
  assert.equal(contexts[0].parentTabTitle, 'Docs | StepForge');
  assert.equal(contexts[0].elementRole, 'button');
  assert.equal(contexts[0].inTitleBar, false);
  assert.equal(contexts[0].elementIsPassword, false);
  assert.deepEqual(contexts[1], { windowTitle: 'Page - Chrome', appName: 'chrome' });
});

test('the macOS hook lines give clicks, and their context like the Windows hook', () => {
  const service = makeService();
  const clicks = [];
  service.onOsClick = (at, osPoint, button) => {
    clicks.push({ at, osPoint, button, context: service._pendingWindowContext });
    service._pendingWindowContext = null;
  };
  const b64 = text => Buffer.from(text).toString('base64');
  // Exactly what packaging/macos/stepforge-hook.swift prints.
  service.ingestClickWatcherChunk([
    'READY NOAX',
    `CTX ${b64('Untitled')} ${b64('TextEdit')} 1000`,
    `ELEM ${b64('Password')} ${b64('edit')} - - 0 1 ${b64('TextEdit')}`,
    'CLICK 1512 -40 right 1000',
    '',
  ].join('\n'), 'darwin');
  assert.equal(clicks.length, 1);
  assert.deepEqual({ ...clicks[0], context: undefined }, { at: 1000, osPoint: { x: 1512, y: -40 }, button: 'right', context: undefined });
  assert.equal(clicks[0].context.windowTitle, 'Untitled');
  assert.equal(clicks[0].context.appName, 'TextEdit');
  assert.equal(clicks[0].context.elementIsPassword, true);
  assert.equal(clicks[0].context.parentTabTitle, '');
});

// ---- capture mode gaps -------------------------------------------------------

function streamFrame(clickAt) {
  return {
    mode: 'fullscreen',
    png: Buffer.from('stream-frame'),
    size: { width: 100, height: 100 },
    display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
    startedAt: clickAt - 50,
    capturedAt: clickAt - 40,
    source: 'stream',
  };
}

test('window mode on Wayland uses the full-screen stream frame instead of skipping the click', async () => {
  const service = makeService({ settings: { 'capture.mode': 'window' } });
  service._wayland = true; // KDE, sway and so on: no frame loop
  service._cropsWindows = false; // Linux, also when the suite runs on Windows
  const clickAt = Date.now();
  const events = [];
  service.notify = (name, payload) => events.push([name, payload]);
  service.session = { guideId: 'guide-window-wl', paused: false, count: 0, intervalSec: 0 };
  service.streamBackend = { isActive: () => true, frameForClick: async () => streamFrame(clickAt), stop: () => {} };

  const frame = await service.frameForClick({ x: 10, y: 10 }, clickAt);
  assert.equal(frame.source, 'stream');
  assert.equal(frame.mode, 'fullscreen', 'the step is labelled with what was really captured');

  await service.frameForClick({ x: 10, y: 10 }, clickAt);
  const diagnostics = events.filter(([name, p]) => name === 'capture:diagnostic' && p.kind === 'window-mode-unavailable');
  assert.equal(diagnostics.length, 1, 'the fallback is reported once per session, not once per click');
  assert.match(diagnostics[0][1].reason, /full screen/);
});

test('window mode on X11 still skips the stream and returns no frame without a frame loop', async () => {
  const service = makeService({ settings: { 'capture.mode': 'window' } });
  service._wayland = false;
  service._cropsWindows = false; // X11 grabs the window itself; Windows cuts it from the stream
  service.session = { guideId: 'guide-window-x11', paused: false, count: 0, intervalSec: 0 };
  service.streamBackend = {
    isActive: () => true,
    frameForClick: async () => { throw new Error('window mode must not use the full-screen stream on X11'); },
    stop: () => {},
  };
  assert.equal(await service.frameForClick({ x: 10, y: 10 }, Date.now()), null);
});

function markerService() {
  const service = makeService({ settings: {
    'capture.clickMarker': true, 'capture.clickMarkerColor': '#E5484D', 'capture.smartCropping': false,
  } });
  const added = [];
  service.store.addStep = (guideId, fields) => { added.push(fields); return { stepId: 's', ...fields }; };
  return { service, added };
}

test('a window frame with captureBounds gets a click marker placed inside those bounds', async () => {
  const { service, added } = markerService();
  const bounds = { x: 100, y: 200, width: 400, height: 300 };
  const frame = makeFrame('win', 0, { mode: 'window', display: { bounds }, size: { width: 400, height: 300 } });
  frame.captureBounds = bounds;
  const result = await service.storeFrameAsStep('g', 'window', frame, { x: 300, y: 350 });
  assert.equal(result.ok, true);
  assert.equal(added[0].annotations.length, 1);
  const mark = added[0].annotations[0];
  assert.equal(mark.x + mark.w / 2, 0.5);
  assert.equal(mark.y + mark.h / 2, 0.5);
});

test('a capture without a click gets no marker, wherever the mouse is', async () => {
  const { service, added } = markerService();
  const bounds = { x: 0, y: 0, width: 400, height: 300 };
  // Capture full screen, the hotkey and timed captures: the frame knows the
  // mouse position, but nothing was clicked.
  const frame = makeFrame('full', 0, { mode: 'fullscreen', display: { bounds }, size: { width: 400, height: 300 } });
  frame.cursor = { x: 200, y: 150 };
  assert.equal((await service.storeFrameAsStep('g', 'fullscreen', frame)).ok, true);
  assert.deepEqual(added[0].annotations, []);
  // A click is still marked.
  await service.storeFrameAsStep('g', 'fullscreen', frame, { x: 100, y: 100 });
  assert.equal(added[1].annotations.length, 1);
});

test('click markers use the brand profile’s shape color when it sets one, else the setting', async () => {
  const frame = () => {
    const bounds = { x: 0, y: 0, width: 400, height: 300 };
    const f = makeFrame('win', 0, { mode: 'window', display: { bounds }, size: { width: 400, height: 300 } });
    f.captureBounds = bounds;
    return f;
  };
  const plain = markerService();
  await plain.service.storeFrameAsStep('g', 'window', frame(), { x: 200, y: 150 });
  assert.equal(plain.added[0].annotations[0].style.stroke, '#E5484D');
  const branded = markerService();
  branded.service.markerColor = () => '#173F7A';
  await branded.service.storeFrameAsStep('g', 'window', frame(), { x: 200, y: 150 });
  assert.equal(branded.added[0].annotations[0].style.stroke, '#173F7A');
});

test('a window frame without captureBounds gets no click marker', async () => {
  const { service, added } = markerService();
  const frame = makeFrame('win', 0, { mode: 'window' });
  const result = await service.storeFrameAsStep('g', 'window', frame, { x: 50, y: 50 });
  assert.equal(result.ok, true);
  assert.deepEqual(added[0].annotations, []);
});

test('Settings offers Region next to Fullscreen and Window (it records an area, #383)', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../app/renderer/dialogs.js'), 'utf8');
  const start = source.indexOf('const captureMode = makeSelect');
  const block = source.slice(start, source.indexOf(']);', start));
  assert.match(block, /'window'/);
  assert.match(block, /value: 'region'/);
});

test('Region is a capture mode, and an unknown mode loads as Fullscreen', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Settings } = require('../../core/settings');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-region-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ capture: { mode: 'area', delayMs: 250 } }));
  const settings = new Settings(dir);
  assert.equal(settings.get('capture.mode'), 'fullscreen');
  assert.equal(settings.get('capture.delayMs'), 250, 'the rest of the capture settings are kept');
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ capture: { mode: 'window' } }));
  assert.equal(new Settings(dir).get('capture.mode'), 'window');
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ capture: { mode: 'region' } }));
  assert.equal(new Settings(dir).get('capture.mode'), 'region');
});

test('the click marker on a window frame is placed by captureBounds', async () => {
  const { service, added } = markerService();
  // A backend that reports the window's bounds but leaves the display's own.
  const frame = makeFrame('win', 0, {
    mode: 'window', display: { bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, size: { width: 400, height: 300 },
  });
  frame.captureBounds = { x: 100, y: 200, width: 400, height: 300 };
  await service.storeFrameAsStep('g', 'window', frame, { x: 300, y: 350 });
  const mark = added[0].annotations[0];
  assert.equal(mark.x + mark.w / 2, 0.5);
  assert.equal(mark.y + mark.h / 2, 0.5);
});

test('on Windows, clicks on scaled monitors beside the primary map to the monitor that was clicked', () => {
  // A real 100% / 150% / 125% desktop as Electron reported it. Rebuilding the
  // 150% monitor's physical origin from its DIP bounds put this click on the
  // primary monitor, so the step showed the wrong screen.
  const monitors = [
    { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 3440, height: 1440 }, physical: { x: 0, y: 0, width: 3440, height: 1440 } },
    { id: 2, scaleFactor: 1.5, bounds: { x: 3440, y: 127, width: 1281, height: 721 }, physical: { x: 3440, y: 127, width: 1922, height: 1082 } },
    { id: 3, scaleFactor: 1.25, bounds: { x: -1536, y: 120, width: 1536, height: 960 }, physical: { x: -1920, y: 120, width: 1920, height: 1200 } },
  ];
  const inside = (p, r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
  const service = makeService({ screenApi: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getAllDisplays: () => monitors.map(({ physical, ...display }) => display),
    screenToDipPoint(p) {
      const m = monitors.find((d) => inside(p, d.physical)) || monitors[0];
      return { x: m.bounds.x + (p.x - m.physical.x) / m.scaleFactor, y: m.bounds.y + (p.y - m.physical.y) / m.scaleFactor };
    },
    dipToScreenRect: (_window, rect) => monitors.find((d) => d.bounds.x === rect.x && d.bounds.y === rect.y).physical,
  } });
  const right = service.osPointToDip({ x: 4000, y: 500 });
  assert.ok(Math.abs(right.x - 3813.33) < 0.01 && Math.abs(right.y - 375.67) < 0.01, JSON.stringify(right));
  assert.deepEqual(service.osPointToDip({ x: -1000, y: 600 }), { x: -800, y: 504 });
  assert.deepEqual(service.osPointToDip({ x: 1720, y: 700 }), { x: 1720, y: 700 });
});

// ---- Windows hook screenshots ------------------------------------------------

function hookShotService(t) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { makeTmpDir, rmrf } = require('./helpers');
  const { HookShots } = require('../../app/hook-shots');
  const dir = makeTmpDir('hook-shots');
  t.after(() => rmrf(dir));
  const display = { id: 1, bounds: { x: 0, y: 0, width: 4, height: 2 }, scaleFactor: 1 };
  const service = makeService({ screenApi: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }), getAllDisplays: () => [display], getDisplayNearestPoint: () => display,
  } });
  service.hookShotDir = dir;
  service.hookShots = new HookShots();
  service.imageFromBitmap = (bitmap, size) => ({ bitmap, size });
  service.streamBackend = { isActive: () => true, frameForClick: async () => streamFrame(1000), stop: () => {} };
  const writeShot = (name) => fs.writeFileSync(path.join(dir, name), Buffer.alloc(32, 7)); // 8 pixels
  return { service, dir, writeShot, exists: (name) => fs.existsSync(path.join(dir, name)) };
}

test('a Windows click uses the hook screenshot, with its pixels made opaque and the file removed', async (t) => {
  const { service, writeShot, exists } = hookShotService(t);
  writeShot('1000-1.bgra');
  const frame = service.clickFrame({ x: 1, y: 0 }, 1000);
  service.processClickWatcherData('SHOT 1000 0 0 4 2 1000-1.bgra\r\n', 'win32');
  const shot = await frame;
  assert.equal(shot.source, 'hook');
  assert.deepEqual(shot.size, { width: 4, height: 2 });
  assert.ok(shot.image.bitmap.every((v, i) => v === (i % 4 === 3 ? 255 : 7)), 'colors kept, alpha opaque');
  assert.equal(shot.display.bounds.width, 4);
  assert.equal(exists('1000-1.bgra'), false);
});

test('the hook screenshot keeps its pointer, and the title is read from a copy without it', async (t) => {
  const { service, dir } = hookShotService(t);
  // 4x2 pixels of 7s with a 2x1 pointer of 200s at x 1, y 1, then the 9s that were under it.
  const shot = Buffer.alloc(32, 7);
  shot.fill(200, (4 + 1) * 4, (4 + 3) * 4);
  require('node:fs').writeFileSync(require('node:path').join(dir, '1000-1.bgra'), Buffer.concat([shot, Buffer.alloc(8, 9)]));
  const pending = service.clickFrame({ x: 1, y: 1 }, 1000);
  service.processClickWatcherData('SHOT 1000 0 0 4 2 1000-1.bgra 1 1 2 1\r\n', 'win32');
  const frame = await pending;
  const blue = (bitmap) => [...bitmap].filter((v, i) => i % 4 === 0);
  assert.equal(frame.source, 'hook');
  assert.deepEqual(blue(frame.image.bitmap), [7, 7, 7, 7, 7, 200, 200, 7]);
  assert.deepEqual(blue(frame.clickArea.image.bitmap), [7, 7, 7, 7, 7, 9, 9, 7]);
  assert.deepEqual([frame.clickArea.x, frame.clickArea.y, frame.clickArea.size], [1, 1, { width: 4, height: 2 }]);
});

test('a Windows click falls back to the stream frame when the hook could not screenshot it, or shot another display', async (t) => {
  const { service, writeShot, exists } = hookShotService(t);
  const failed = service.clickFrame({ x: 1, y: 0 }, 1000);
  service.processClickWatcherData('SHOT 1000 -\r\n', 'win32');
  assert.equal((await failed).source, 'stream');

  writeShot('2000-2.bgra');
  service.processClickWatcherData('SHOT 2000 -1920 0 8 1 2000-2.bgra\r\n', 'win32');
  assert.equal((await service.clickFrame({ x: 1, y: 0 }, 2000)).source, 'stream');
  assert.equal(exists('2000-2.bgra'), false);
});

test('the Windows helper is told to hook only while recording runs', () => {
  const service = makeService();
  const sent = [];
  service.clickWatcher = { stdin: { write: (line) => sent.push(line) }, kill() {} };
  service.clickSource = 'windows-hook';
  service.session = { guideId: 'g', paused: true, count: 0, intervalSec: 0 };
  service.syncPower();
  service.session.paused = false;
  service.syncPower();
  service.togglePause(true);
  assert.deepEqual(sent, ['pause\n', 'record\n', 'pause\n']);

  service.clickSource = 'x11';
  service.syncPower();
  assert.equal(sent.length, 3, 'only the Windows helper takes commands');
});

test('losing the Windows helper while recording pauses and brings the window back with a notice', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', platform));
  const service = makeService();
  const seen = [];
  service.showWindow = () => seen.push('window');
  service.notify = (channel, payload) => { if (channel === 'capture:diagnostic') seen.push(payload.kind); };
  service.session = { guideId: 'g', paused: false, count: 0, intervalSec: 0 };
  service.clickSource = 'windows-hook';
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  service.handleClickWatcherLoss('exited with code 1');
  Object.defineProperty(process, 'platform', platform);
  assert.equal(service.session.paused, true);
  assert.deepEqual(seen, ['window', 'click-helper-blocked']);
  service.finishSession();
});

test('a lost click watcher no longer counts as a click source', () => {
  const service = makeService();
  service.session = { guideId: 'g', paused: false, count: 0, intervalSec: 0 };
  service.clickSource = 'windows-hook';
  service.handleClickWatcherLoss('spawn UNKNOWN');
  assert.equal(service.state().clickCapture, false);
  service.finishSession();
});

test('starting a session tells the app first, so background work gives the CPU to capturing', () => {
  const service = makeService();
  service.clickCaptureAvailable = () => false;
  let started = 0;
  service.onSessionStart = () => { started += 1; };
  service.startSession('guide-session-start');
  try {
    assert.equal(started, 1);
  } finally {
    service.finishSession();
  }
});

test('Hide cursor records with the frame loop off Wayland, whose grabs leave the pointer out', async () => {
  for (const hideCursor of [false, true]) {
    const service = makeService({ settings: { 'capture.hideCursor': hideCursor } });
    service._wayland = false;
    let loopStarted = false;
    service.startFrameLoop = () => { loopStarted = true; };
    service.streamBackendStarting = true; // stop before a real worker would start
    await service.startClickFrameBackend();
    assert.equal(loopStarted, hideCursor, 'Chromium\'s desktop stream always draws the cursor');
  }
});
