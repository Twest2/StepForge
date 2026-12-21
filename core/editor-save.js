'use strict';

const { isDeepStrictEqual } = require('node:util');
const { cropAnnotation } = require('./annotation-properties');
const { mergeValue } = require('./guide-merge');
const { t } = require('./ui-text');

/**
 * True when the editor's copy of a screenshot is the stored one, also when
 * the stored one was only re-encoded since (PNG to WebP after a recording):
 * then the editor still has the file names it replaced.
 */
function sameScreenshot(edited, current) {
  if (isDeepStrictEqual(edited, current)) return true;
  if (!edited || !current) return false;
  const { reencodedFrom, ...now } = current;
  const { reencodedFrom: ignored, ...mine } = edited;
  return isDeepStrictEqual(mine, now) || Boolean(reencodedFrom && isDeepStrictEqual(mine, { ...now, ...reencodedFrom }));
}

/**
 * Renderer saves edit existing content. Step creation, deletion and ordering
 * have their own operations, and may have changed in the agent process since
 * the editor loaded its copy.
 */
function saveGuideFromEditor(store, guide, baseGuide = null) {
  if (!store.guideExists(guide.guideId)) throw new Error(t('This guide was moved to the Trash.'));
  const current = store.getGuide(guide.guideId);
  const stale = guide.revision !== current.revision;
  if (stale && (!baseGuide || baseGuide.guideId !== guide.guideId || baseGuide.revision !== guide.revision)) {
    throw new Error(t('This guide changed outside the editor. Your unsaved edits are kept; reopen the guide after copying any text you want to keep.'));
  }
  const content = stale ? mergeValue(baseGuide, [guide, current], { conflicts: 0 }) : guide;
  return store.saveGuide({ ...content, revision: current.revision, stepsOrder: current.stepsOrder, linkedSource: current.linkedSource });
}

function saveStepFromEditor(store, guideId, step, baseStep = null) {
  if (!store.guideExists(guideId)) throw new Error(t('This guide was moved to the Trash.'));
  const guide = store.getGuide(guideId);
  if (!guide.stepsOrder.includes(step.stepId)) throw new Error(t('This step was deleted.'));
  const current = store.getStep(guideId, step.stepId); // Refuse vanished files.
  // A dirty text edit must not undo an agent's move or the promotion of a
  // deleted parent's children. A fresh edit may still choose a new parent.
  const stale = step.revision !== current.revision;
  const imageChanged = !sameScreenshot(step.image, current.image);
  if (stale && (!baseStep || baseStep.stepId !== step.stepId || baseStep.revision !== step.revision)) {
    throw new Error(t('This step changed outside the editor. Your unsaved edits are kept; reopen the guide after copying any text you want to keep.'));
  }
  // Merge each field and each block/annotation by id against the copy the
  // editor loaded. Untouched local lists cannot resurrect deleted blocks or
  // erase annotations added by an agent. The user wins a same-field conflict.
  const content = stale ? mergeValue(baseStep, [step, current], { conflicts: 0 }) : step;
  // Screenshot operations have dedicated routes. A normal save cannot add
  // back a removed image, overwrite its dimensions, or restore its old kind.
  const fields = { ...content, image: current.image, kind: current.kind };
  if (stale) {
    fields.parentStepId = current.parentStepId;
    fields.redaction = current.redaction;
  }
  // Coordinates and privacy state belong to the current screenshot.
  if (imageChanged || !current.image) fields.annotations = current.annotations;
  return store.saveStep(guideId, { ...fields, revision: current.revision });
}

/**
 * Save a cropped screenshot. Changes made outside the editor meanwhile are
 * merged first, so annotations added there move onto the crop too.
 */
function saveCropFromEditor(store, guideId, step, baseStep, buffer, size, crop) {
  const current = store.getStep(guideId, step.stepId);
  if (!current.image || !sameScreenshot(step.image, current.image)) {
    throw new Error(t('This step changed outside the editor. Your unsaved edits are kept; reopen the guide after copying any text you want to keep.'));
  }
  const saved = saveStepFromEditor(store, guideId, step, baseStep);
  const annotations = (saved.annotations || []).map((ann) => cropAnnotation(ann, crop));
  return store.setWorkingImage(guideId, step.stepId, buffer, size, { ...saved, annotations });
}

/** The guide's steps the editor doesn't have yet, in order. */
function stepsNotIn(store, guide, knownStepIds) {
  const known = new Set(knownStepIds);
  return guide.stepsOrder.filter((id) => !known.has(id)).flatMap((id) => {
    // An unreadable step is left out, as opening the guide does.
    try { return [store.getStep(guide.guideId, id)]; } catch { return []; }
  });
}

module.exports = { saveGuideFromEditor, saveStepFromEditor, saveCropFromEditor, sameScreenshot, stepsNotIn };
