'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createGuide } = require('../../core/schema');
const { buildRenderAst } = require('../../core/renderast');
const { guideMetaLines } = require('../../exporters/document-layout');
const CaptureService = require('../../app/capture');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

test('guide.json keeps only valid Estimated time fields', () => {
  const { recordedSeconds, estimatedMinutes } = createGuide().metadata;
  assert.deepEqual({ recordedSeconds, estimatedMinutes }, { recordedSeconds: 0, estimatedMinutes: null });
  const bad = createGuide({ metadata: { recordedSeconds: -5, estimatedMinutes: '10' } }).metadata;
  assert.equal(bad.recordedSeconds, 0);
  assert.equal(bad.estimatedMinutes, null);
  assert.equal(createGuide({ metadata: { estimatedMinutes: 2.5 } }).metadata.estimatedMinutes, null);
});

test('recording fills in Estimated time rounded up to 5 minutes; a typed number is kept; empty shows none', (t) => {
  const root = makeTmpDir('estimated-time');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const id = guide.guideId;
  const minutes = () => store.getGuide(id).metadata.estimatedMinutes;
  const lines = () => guideMetaLines(buildRenderAst(store, id));
  const setMinutes = (value) => { const g = store.getGuide(id); store.saveGuide({ ...g, metadata: { ...g.metadata, estimatedMinutes: value } }); };
  assert.ok(!lines().some((line) => line.startsWith('Estimated time')), 'nothing before anything is recorded');

  store.addRecordedTime(id, 20);
  assert.equal(minutes(), 5);
  store.addRecordedTime(id, 12 * 60 - 20);
  assert.equal(minutes(), 15, '12 minutes of recording → 15');
  assert.ok(lines().includes('Estimated time: 15 min'));
  store.addRecordedTime(id, 3 * 60);
  assert.equal(minutes(), 15, '15 minutes exactly stays 15');
  store.addRecordedTime(id, 1);
  assert.equal(minutes(), 20);

  setMinutes(8);
  store.addRecordedTime(id, 10 * 60);
  assert.equal(minutes(), 8, 'the user’s own number survives another recording');
  assert.ok(lines().includes('Estimated time: 8 min'));

  setMinutes(null);
  assert.ok(!lines().some((line) => line.startsWith('Estimated time')), 'emptied in Guide information: left out of exports');
});

test('recording time counts each stretch that took steps, once its queued clicks are stored', async () => {
  const added = [];
  const svc = new CaptureService({ store: { addRecordedTime: (id, s) => added.push([id, s]) }, settings: { get: () => null },
    getWindow: () => null, notify: () => {} });
  svc.armRecording = () => {};
  svc.session = { guideId: 'guide-1', paused: true, count: 0 };
  const stretch = (ms, steps = 0) => {
    svc.togglePause(false);
    svc.session.stretch.since -= ms;
    // Clicks are stored one after another on the click queue, as in a real recording.
    for (let i = 0; i < steps; i += 1) svc.clickQueue = svc.clickQueue.then(() => svc.noteStepAdded({}, 'click', 'guide-1'));
  };

  stretch(90_000);
  svc.togglePause(true);
  stretch(60_000, 2);
  svc.togglePause(true);
  stretch(300_000); // resumed after steps were taken, but took none itself
  svc.togglePause(true);
  await svc.clickQueue;
  await new Promise(setImmediate);
  assert.deepEqual(added, [['guide-1', 60]], 'only the stretch with steps counts');

  // Finishing while the stretch's only click is still being stored keeps its time.
  stretch(125_000);
  let store;
  const saving = new Promise((resolve) => { store = resolve; });
  svc.clickQueue = svc.clickQueue.then(() => saving).then(() => svc.noteStepAdded({}, 'click', 'guide-1'));
  svc.finishSession();
  assert.equal(svc.session, null);
  await new Promise(setImmediate);
  assert.equal(added.length, 1, 'waits for the click still being stored');
  store();
  await svc.clickQueue;
  await new Promise(setImmediate);
  assert.deepEqual(added, [['guide-1', 60], ['guide-1', 125]]);
});
