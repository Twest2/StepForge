'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { captureServiceClass } = require('../../app/platform/capture-service');
const Base = require('../../app/capture');
const Gnome = require('../../app/platform/linux/gnome-capture');
const { PortalBackend } = require('../../app/platform/linux/portal-backend');

test('Windows selects exactly the existing capture class regardless of Linux environment hints', () => {
  assert.equal(captureServiceClass('win32', { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' }), Base);
  assert.equal(captureServiceClass('linux', { XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'GNOME' }), Base);
  assert.equal(captureServiceClass('linux', { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), Gnome);
});

test('Fedora GNOME Wayland selects the shared companion without changing other desktops', () => {
  assert.equal(captureServiceClass('linux', { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' }), Gnome);
  assert.equal(captureServiceClass('linux', { WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'GNOME' }), Gnome);
  assert.equal(captureServiceClass('linux', { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'sway' }), Base);
});

test('Shell button transitions produce one step per press, including simultaneous and held buttons', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../gnome-extension/tyler@stepforge.dev/buttons.js'), 'utf8');
  const { Buttons } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const buttons = new Buttons();
  assert.deepEqual(buttons.update(256), [1]);
  assert.deepEqual(buttons.update(256), []);
  assert.deepEqual(buttons.update(256 | 512 | 1024), [2, 3]);
  assert.deepEqual(buttons.update(0), []);
  assert.deepEqual(buttons.update(256), [1]);
  assert.deepEqual(new Buttons(256).update(256), [], 'held button at arm is not a click');
  assert.deepEqual(new Buttons().update(0xff), [], 'keyboard modifiers are not clicks');
});

test('fractional-scale secondary-monitor crop preserves logical origin and pixel alignment', () => {
  const crop = Gnome.cropGeometry({ x: -1600, y: 200, width: 1600, height: 900 },
    { x: -1500, y: 300, width: 800, height: 500 }, { width: 2400, height: 1350 });
  assert.deepEqual(crop.bounds, { x: -1500, y: 300, width: 800, height: 500 });
  assert.deepEqual(crop.pixels, { x: 150, y: 150, width: 1200, height: 750 });
});

function fixture(options = {}) {
  const events = [];
  const saved = [];
  const backend = new EventEmitter();
  Object.assign(backend, {
    start: async () => true, arm: async () => {}, stop: () => {}, isActive: () => true,
    frameForClick: async () => ({ mode: 'fullscreen', png: Buffer.from('frame'), size: { width: 2400, height: 1350 },
      display: { id: 2, bounds: { x: -1600, y: 0, width: 1600, height: 900 } } }),
  });
  const service = new Gnome({
    store: { addStep: (guideId, data, png) => { const step = { stepId: 's' + saved.length, guideId, ...data, png }; saved.push(step); return step; } },
    settings: { get: (key) => ({ 'capture.clickMarker': true, 'capture.clickDebounceMs': 0 })[key] },
    getWindow: () => null, notify: (name, value) => events.push([name, value]),
    screenApi: {}, backendFactory: () => backend, ensureCompanion: async () => {}, ...options,
  });
  service.session = { guideId: 'first', paused: false, count: 0, intervalSec: 0 };
  service.streamBackend = backend;
  return { service, saved, backend, events };
}

test('GNOME clicks save correctly positioned markers and drain into the original guide', async () => {
  const { service, saved } = fixture();
  const firstSession = service.session;
  for (let i = 0; i < 8; i++) service.onGnomeClick({ x: -800, y: 450, at: 1000 + i * 50, button: 1 });
  service.session = { guideId: 'second', paused: true, count: 0 };
  await service.clickQueue;
  assert.equal(saved.length, 8);
  assert.ok(saved.every(step => step.guideId === 'first'));
  assert.equal(service.session.count, 0);
  assert.equal(firstSession.guideId, 'first');
  const mark = saved[0].annotations[0];
  assert.equal(mark.x + mark.w / 2, 0.5);
  assert.equal(mark.y + mark.h / 2, 0.5);
});

test('a GNOME area recording keeps only clicks inside the area and cuts each step to it', async () => {
  const { service, saved } = fixture();
  service.settings.get = (key) => ({ 'capture.clickMarker': true, 'capture.clickDebounceMs': 0, 'capture.mode': 'window' })[key];
  service.cropPng = async (png, rect) => Buffer.from(JSON.stringify(rect));
  service.session.area = { x: -1200, y: 200, width: 400, height: 200 };
  service.onGnomeClick({ x: -100, y: 800, at: 1000, button: 1 });
  service.onGnomeClick({ x: -1000, y: 300, at: 2000, button: 1 });
  await service.clickQueue;
  assert.equal(saved.length, 1);
  assert.deepEqual(JSON.parse(saved[0].png), { x: 600, y: 300, width: 600, height: 300 });
  const mark = saved[0].annotations[0];
  assert.equal(mark.x + mark.w / 2, 0.5);
  assert.equal(mark.y + mark.h / 2, 0.5);
});

test('GNOME clicks carry a normalised button and flag a double-click', async () => {
  const { service } = fixture();
  service.settings.get = (key) => ({ 'capture.clickMarker': true, 'capture.clickDebounceMs': 200 })[key];
  const metas = [];
  service.storeFrameAsStep = async (guideId, mode, frame, point, meta) => { metas.push(meta); return { ok: false }; };
  service.onGnomeClick({ x: 20, y: 30, at: 1000, button: 3 });
  service.onGnomeClick({ x: 20, y: 30, at: 1100, button: 3 });
  service.onGnomeClick({ x: 20, y: 30, at: 5000, button: 1 });
  service.onGnomeClick({ x: 20, y: 30, at: 5120, button: 1 });
  service.onGnomeClick({ x: 20, y: 30, at: 9000, button: 2 });
  // A second press far from the first is a click elsewhere, not a double-click.
  service.onGnomeClick({ x: 20, y: 30, at: 12000, button: 1 });
  service.onGnomeClick({ x: 600, y: 400, at: 12090, button: 1 });
  await service.clickQueue;
  assert.deepEqual(metas.map((m) => [m.button, m.double === true]),
    [['right', true], ['left', true], ['middle', false], ['left', false]]);
  assert.ok(metas.every((m) => Number.isFinite(m.receivedAt)), 'titling waits on our clock, not the Shell\'s');
});

test('no clicks are stored during warmup, pause, or from StepForge itself', async () => {
  const { service, saved } = fixture();
  const click = { x: 20, y: 30, at: 1000, button: 1 };
  service.warmingUp = true;
  service.onGnomeClick(click);
  service.warmingUp = false;
  service.session.paused = true;
  service.onGnomeClick(click);
  service.session.paused = false;
  service.onGnomeClick({ ...click, windowPid: process.pid });
  await service.clickQueue;
  assert.equal(saved.length, 0);
});

test('missing extension blocks recording and reports actionable error instead of falling back', async () => {
  const { service } = fixture({ ensureCompanion: async () => { throw new Error('Enable StepForge Capture'); } });
  service.armRecording();
  await service.starting;
  assert.equal(service.session.paused, true);
  assert.equal(service.state().captureError, 'Enable StepForge Capture');
  assert.equal(service.state().intervalSec, 0);
});

test('an unshared monitor produces an explicit error, no wrong-monitor screenshot', async () => {
  const { service, backend, saved } = fixture();
  backend.frameForClick = async () => { throw new Error('This monitor was not shared.'); };
  service.onGnomeClick({ x: -800, y: 450, at: 1000, button: 1 });
  await service.clickQueue;
  assert.equal(saved.length, 0);
  assert.match(service.state().captureError, /not shared/);
});

test('a late frame rejection after an intentional stop does not leave a capture warning', async () => {
  const { service, backend } = fixture();
  let rejectFrame;
  backend.frameForClick = () => new Promise((_, reject) => { rejectFrame = reject; });
  service.onGnomeClick({ x: 20, y: 30, at: 1000, button: 1 });
  service.session.paused = true; // mirrors the explicit Stop recording action
  rejectFrame(new Error('GNOME capture stopped.'));
  await service.clickQueue;
  assert.equal(service.state().captureError, '');
});

test('backend keeps selected frames alive while draining and converts monotonic time', async () => {
  const backend = new PortalBackend();
  backend.active = true;
  backend.offset = 10000;
  const messages = [];
  backend.send = (message) => messages.push(message);
  let destroyed = false;
  backend.destroy = () => { destroyed = true; };
  const pending = backend.frameForClick({ clickPos: { x: -10, y: 20 }, clickAt: 12000 });
  assert.equal(messages[0].at, 2000);
  backend.stop();
  assert.equal(destroyed, false);
  backend.receive({ type: 'frame', id: messages[0].id, png: Buffer.from('png').toString('base64'),
    width: 10, height: 20, at: 1980, display: { id: 2 } });
  const frame = await pending;
  assert.equal(frame.capturedAt, 11980);
  assert.equal(frame.png.toString(), 'png');
  assert.equal(destroyed, true);
});

test('a click frame asks for the pointer on the click; a region frame asks for none', async () => {
  const { service, backend } = fixture();
  const requests = [];
  const frameForClick = backend.frameForClick;
  backend.frameForClick = async (options) => { requests.push(options); return frameForClick(options); };
  backend.request = async () => ({ rect: { x: -1500, y: 100, width: 200, height: 100 } });
  service.withWindowHidden = (fn) => fn();
  service.onGnomeClick({ x: -800, y: 450, at: 1000, button: 1 });
  await service.clickQueue;
  await service.regionCapture('first');
  assert.deepEqual(requests[0].pointer, { x: -800, y: 450 });
  assert.deepEqual(requests[1].clickPos, { x: -1500, y: 100 }, 'the region corner still picks the monitor');
  assert.equal(requests[1].pointer ?? null, null, 'no pointer is drawn on a region');
});

test('Hide cursor asks for no pointer on a click frame', async () => {
  const { service, backend } = fixture();
  const settings = service.settings.get;
  service.settings.get = (key) => (key === 'capture.hideCursor' ? true : settings(key));
  const requests = [];
  const frameForClick = backend.frameForClick;
  backend.frameForClick = async (options) => { requests.push(options); return frameForClick(options); };
  service.onGnomeClick({ x: -800, y: 450, at: 1000, button: 1 });
  await service.clickQueue;
  assert.deepEqual(requests[0].clickPos, { x: -800, y: 450 }, 'the click still picks the monitor');
  assert.equal(requests[0].pointer, null);
});

test('Estimated time counts from when recording is armed, not from the screen-sharing dialog', async () => {
  const added = [];
  let share;
  const { service, backend } = fixture();
  service.store.addRecordedTime = (guideId, seconds) => added.push(seconds);
  service.settings.get = () => 0;
  backend.on = () => {};
  backend.start = () => new Promise((resolve, reject) => { share = { resolve, reject }; });
  service.session.paused = true;
  service.togglePause(false);
  await new Promise(setImmediate);
  assert.equal(service.session.recordingSince, null, 'not while the dialog is open');
  share.resolve(true);
  await service.starting;
  assert.ok(service.session.recordingSince > 0, 'counting once armed');
  service.session.recordingSince -= 60_000;
  service.togglePause(true);
  assert.deepEqual(added, [60]);

  service.togglePause(false);
  await new Promise(setImmediate);
  share.reject(new Error('Screen sharing was cancelled.'));
  await service.starting;
  assert.equal(service.session.paused, true);
  assert.deepEqual(added, [60], 'a cancelled dialog adds no time');
});

test('a GNOME area recording hands its area to the capture helper to be outlined', async () => {
  const armed = [];
  const { service, backend } = fixture();
  service.settings.get = () => 0;
  backend.on = () => {};
  backend.arm = async (area) => { armed.push(area); };
  service.session.area = { x: 10, y: 20, width: 300, height: 200 };
  service.armRecording();
  await service.starting;
  assert.deepEqual(armed, [{ x: 10, y: 20, width: 300, height: 200 }]);

  const sent = [];
  const real = new PortalBackend();
  real.active = true;
  real.send = (value) => { sent.push(JSON.parse(JSON.stringify(value))); real.receive({ type: 'armed' }); };
  await real.arm({ x: 1, y: 2, width: 3, height: 4 });
  await real.arm();
  assert.deepEqual(sent, [{ type: 'arm', area: { x: 1, y: 2, width: 3, height: 4 } }, { type: 'arm' }]);
});

// The stand-in gdbus is a shell script, which Windows can't run.
test('a GNOME area is picked by the Shell across monitors and must fit on one', { skip: process.platform === 'win32' }, async (t) => {
  const { makeTmpDir, rmrf } = require('./helpers');
  const dir = makeTmpDir('gdbus');
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; rmrf(dir); });
  // A stand-in gdbus that answers SelectArea like the extension does.
  const answer = (line) => fs.writeFileSync(path.join(dir, 'gdbus'), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${oldPath}`;
  const { service } = fixture({ screenApi: { getAllDisplays: () => [
    { bounds: { x: -1600, y: 0, width: 1600, height: 900 } }, { bounds: { x: 0, y: 0, width: 1920, height: 1080 } }] } });

  answer("echo '(-1500, 100, 400, 300)'");
  assert.deepEqual(await service.pickArea(), { x: -1500, y: 100, width: 400, height: 300 }, 'the left, secondary monitor');
  answer("echo '(-200, 100, 400, 300)'");
  assert.equal(await service.pickArea(), null, 'spans both monitors');
  assert.match(service.captureError, /one shared monitor/);
  answer("echo 'GDBus.Error:org.stepforge.Capture1.Cancelled: Area selection was cancelled.' >&2; exit 1");
  assert.equal(await service.pickArea(), null, 'Esc');
  assert.equal(service.captureError, '', 'Esc clears the old warning');
  answer("echo 'GDBus.Error:org.freedesktop.DBus.Error.UnknownMethod: No such method' >&2; exit 1");
  assert.equal(await service.pickArea(), null, 'extension older than the app');
  assert.match(service.captureError, /log out and back in/);
});

test('a GNOME area pick minimizes the window, since minimizing a hidden one shows it again', async () => {
  const calls = [];
  const win = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
    minimize: () => calls.push('minimize'), hide: () => calls.push('hide') };
  const { service } = fixture({ getWindow: () => win });
  service.session.paused = true;
  service.pickArea = async () => ({ x: 0, y: 0, width: 100, height: 100 });
  service.togglePause = () => calls.push('record');
  assert.equal(await service.recordArea(), true);
  assert.deepEqual(calls, ['minimize', 'record']);
});
