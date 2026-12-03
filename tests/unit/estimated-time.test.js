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
  assert.equal(createGuide().metadata.estimateSetByUser, false);
  assert.equal(createGuide({ metadata: { estimateSetByUser: 'yes' } }).metadata.estimateSetByUser, false);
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
  // What Guide information saves when the user changes the field.
  const setMinutes = (value) => { const g = store.getGuide(id); store.saveGuide({ ...g, metadata: { ...g.metadata, estimatedMinutes: value, estimateSetByUser: true } }); };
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
  store.addRecordedTime(id, 60);
  assert.equal(minutes(), null, 'emptied in Guide information stays empty');
  assert.ok(!lines().some((line) => line.startsWith('Estimated time')), 'and is left out of exports');
});

test('a typed estimate stays even when the recording time catches up with it', (t) => {
  const root = makeTmpDir('estimated-time-catch-up');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const id = guide.guideId;
  store.addRecordedTime(id, 60);
  const g = store.getGuide(id);
  store.saveGuide({ ...g, metadata: { ...g.metadata, estimatedMinutes: 10, estimateSetByUser: true } });
  store.addRecordedTime(id, 5 * 60); // 6 min recorded: the recording would also say 10
  store.addRecordedTime(id, 5 * 60); // 11 min: the recording would say 15
  assert.equal(store.getGuide(id).metadata.estimatedMinutes, 10);
});

test('recording time alone does not publish an empty capture draft', (t) => {
  const root = makeTmpDir('estimated-time-draft');
  t.after(() => rmrf(root));
  const { store } = buildFixtureGuide(path.join(root, 'data'));
  const draft = store.createGuide({ title: 'Untitled capture' }, { captureDraft: true });
  store.addRecordedTime(draft.guideId, 90); // e.g. screen sharing was cancelled
  assert.equal(store.isCaptureDraft(store.getGuide(draft.guideId)), true);
  assert.ok(!store.listGuides().some((g) => g.guideId === draft.guideId), 'no empty "Untitled capture" in the library');
  const g = store.getGuide(draft.guideId);
  store.saveGuide({ ...g, title: 'Real guide' });
  assert.equal(store.isCaptureDraft(store.getGuide(draft.guideId)), false, 'a real edit still publishes it');
  assert.equal(store.getGuide(draft.guideId).metadata.recordedSeconds, 90, 'and keeps the recorded time');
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
