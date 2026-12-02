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

test('recording time adds up each stretch of recording, leaving out paused time', () => {
  const added = [];
  const svc = new CaptureService({ store: { addRecordedTime: (id, s) => added.push([id, s]) }, settings: { get: () => null },
    getWindow: () => null, notify: () => {} });
  svc.armRecording = () => {};
  svc.session = { guideId: 'guide-1', paused: true, count: 0 };
  svc.finishSession();
  assert.deepEqual(added, [], 'a session set up but never started adds nothing');

  svc.session = { guideId: 'guide-1', paused: true, count: 0 };
  svc.togglePause(false);
  svc.session.recordingSince -= 60_000;
  svc.togglePause(true);
  svc.togglePause(true); // pausing again adds nothing
  svc.togglePause(false);
  svc.session.recordingSince -= 125_000;
  svc.finishSession();
  assert.deepEqual(added, [['guide-1', 60], ['guide-1', 125]]);
});
