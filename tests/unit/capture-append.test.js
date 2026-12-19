'use strict';

// While recording, the open editor takes in new steps without reading the whole guide again.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { GuideStore } = require('../../core/store');
const { saveStepFromEditor, stepsNotIn } = require('../../core/editor-save');
const { makeTmpDir, rmrf, rendererI18n } = require('./helpers');

test('captured steps are added in order, and unsaved edits stay', async (t) => {
  const root = makeTmpDir('append');
  t.after(() => rmrf(root));
  const store = new GuideStore(root);
  const { guideId } = store.createGuide({ title: 'Guide' });
  const first = store.addStep(guideId, { title: 'First' });

  const fetched = [];
  const api = {
    guide: { get: async ({ knownStepIds }) => {
      const guide = store.getGuide(guideId);
      const steps = stepsNotIn(store, guide, knownStepIds);
      fetched.push(steps.map((step) => step.title));
      return structuredClone({ guide, steps });
    } },
    step: { save: async ({ step, baseStep }) => saveStepFromEditor(store, guideId, step, baseStep) },
  };
  const context = { ...rendererI18n(), window: { stepforge: api }, api, structuredClone };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/util.js'), 'utf8'), context);
  context.api = api;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../app/renderer/editor.js'), 'utf8'), context);
  const editor = Object.create(context.window.GuideEditor.prototype);
  const open = structuredClone(store.getStep(guideId, first.stepId));
  Object.assign(editor, {
    guideId, guide: store.getGuide(guideId), steps: [open], stepMap: new Map([[open.stepId, open]]),
    savedStepBaselines: new Map([[open.stepId, structuredClone(open)]]),
    pendingSave: false, selectStep: async (id) => { editor.selectedStepId = id; }, renderStepList() {}, emitMeta() {},
  });

  open.title = 'Typed, not saved yet';
  editor.guide.title = 'Guide title being typed';
  const second = store.addStep(guideId, { title: 'Second' });
  const third = store.addStep(guideId, { title: 'Third' });
  // Two clicks' notices arrive together.
  await Promise.all([editor.addCapturedStep(second.stepId), editor.addCapturedStep(third.stepId)]);

  assert.deepEqual([...editor.steps].map((step) => step.title), ['Typed, not saved yet', 'Second', 'Third']);
  assert.equal(editor.guide.title, 'Guide title being typed');
  assert.equal(editor.selectedStepId, third.stepId);
  assert.deepEqual(fetched[0], ['Second', 'Third'], 'only new steps are read');

  editor.replaceStep({ ...store.getStep(guideId, second.stepId), title: 'Blurred meanwhile' });
  assert.equal(editor.stepMap.get(second.stepId).title, 'Blurred meanwhile');
  assert.equal(editor.steps[0], open, 'other steps are untouched');

  // A blur announced before the step arrived wins over the older copy that follows.
  const fourth = store.addStep(guideId, { title: 'Fourth' });
  editor.replaceStep({ ...store.getStep(guideId, fourth.stepId), title: 'Fourth, blurred', revision: 99 });
  await editor.addCapturedStep(fourth.stepId);
  assert.equal(editor.stepMap.get(fourth.stepId).title, 'Fourth, blurred');

  // A save that fails keeps its step open; a step that can't be read doesn't stop the next one.
  const fifth = store.addStep(guideId, { title: 'Fifth' });
  const sixth = store.addStep(guideId, { title: 'Sixth' });
  fs.writeFileSync(path.join(store.stepDir(guideId, fifth.stepId), 'step.json'), 'not json');
  editor.pendingSave = true;
  editor.flushStep = async () => {};
  await editor.addCapturedStep(sixth.stepId);
  assert.equal(editor.selectedStepId, fourth.stepId);
  assert.equal(editor.stepMap.get(sixth.stepId).title, 'Sixth');
});
