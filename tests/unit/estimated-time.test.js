'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { estimatedMinutes } = require('../../core/review');
const { createGuide } = require('../../core/schema');
const { buildRenderAst } = require('../../core/renderast');
const { guideMetaLines } = require('../../exporters/document-layout');
const CaptureService = require('../../app/capture');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

test('Estimated time rounds the recording time up to the next 5 minutes; the user’s own number wins', () => {
  assert.equal(estimatedMinutes({ recordedSeconds: 12 * 60 }), 15);
  assert.equal(estimatedMinutes({ recordedSeconds: 15 * 60 }), 15);
  assert.equal(estimatedMinutes({ recordedSeconds: 15 * 60 + 1 }), 20);
  assert.equal(estimatedMinutes({ recordedSeconds: 20 }), 5);
  assert.equal(estimatedMinutes({ recordedSeconds: 0 }), 0);
  assert.equal(estimatedMinutes({ recordedSeconds: 12 * 60, estimatedMinutes: 7 }), 7);
  assert.equal(estimatedMinutes(undefined), 0);
});

test('guide.json keeps only valid Estimated time fields', () => {
  assert.deepEqual(
    (({ recordedSeconds, estimatedMinutes: m, showEstimatedTime }) => ({ recordedSeconds, m, showEstimatedTime }))(createGuide().metadata),
    { recordedSeconds: 0, m: null, showEstimatedTime: true });
  const bad = createGuide({ metadata: { recordedSeconds: -5, estimatedMinutes: '10', showEstimatedTime: 0 } }).metadata;
  assert.equal(bad.recordedSeconds, 0);
  assert.equal(bad.estimatedMinutes, null);
  assert.equal(bad.showEstimatedTime, true);
  assert.equal(createGuide({ metadata: { estimatedMinutes: 2.5 } }).metadata.estimatedMinutes, null);
  assert.equal(createGuide({ metadata: { showEstimatedTime: false } }).metadata.showEstimatedTime, false);
});

test('exports show Estimated time from the recording, the user’s number, or not at all', (t) => {
  const root = makeTmpDir('estimated-time');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const lines = () => guideMetaLines(buildRenderAst(store, guide.guideId));
  assert.ok(!lines().some((line) => line.startsWith('Estimated time')), 'nothing before anything is recorded');

  store.addRecordedTime(guide.guideId, 7 * 60);
  store.addRecordedTime(guide.guideId, 5 * 60);
  assert.equal(store.getGuide(guide.guideId).metadata.recordedSeconds, 12 * 60);
  assert.ok(lines().includes('Estimated time: 15 min'));

  const g = store.getGuide(guide.guideId);
  store.saveGuide({ ...g, metadata: { ...g.metadata, estimatedMinutes: 8 } });
  assert.ok(lines().includes('Estimated time: 8 min'));

  const h = store.getGuide(guide.guideId);
  store.saveGuide({ ...h, metadata: { ...h.metadata, showEstimatedTime: false } });
  assert.ok(!lines().some((line) => line.startsWith('Estimated time')));
});

test('recording time counts only while recording, and only once steps were taken', () => {
  const added = [];
  const svc = new CaptureService({ store: { addRecordedTime: (id, s) => added.push([id, s]) }, settings: { get: () => null },
    getWindow: () => null, notify: () => {} });
  svc.armRecording = () => {};
  svc.session = { guideId: 'guide-1', paused: true, count: 0 };
  svc.togglePause(false);
  svc.session.recordingSince -= 90_000;
  svc.togglePause(true);
  assert.deepEqual(added, [], 'no steps yet');

  svc.togglePause(false);
  svc.session.count = 3;
  svc.session.recordingSince -= 125_000;
  svc.togglePause(true);
  svc.finishSession();
  assert.deepEqual(added, [['guide-1', 125]], 'paused time and the finish after a pause add nothing');
});
