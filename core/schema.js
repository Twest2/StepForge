'use strict';

const { newId, nowIso } = require('./util');
const { sanitizeHtml } = require('./sanitize');
const { blockText } = require('./blocks');
const { normalizeFlowchart, normalizePlacement } = require('./flowchart');
const markdownDescription = require('./markdown-description');

/**
 * A step's description: sanitized HTML (what every export uses) and, for a
 * description written in Markdown, its source plus a fingerprint of the HTML
 * it produced. The source only counts while the HTML is still that HTML (or
 * the source still renders to it). When something else rewrote the HTML (AI,
 * an agent, Find and replace, the private-detail check), the source is
 * rebuilt from the HTML, so the HTML always wins. The fingerprint keeps a
 * source when a newer Markdown renderer would draw it slightly differently.
 */
const htmlFingerprint = (html) => require('node:crypto').createHash('sha256').update(html).digest('hex').slice(0, 16);
function descriptionFields(fields) {
  const descriptionHtml = sanitizeHtml(fields.descriptionHtml || '');
  if (typeof fields.descriptionMarkdown !== 'string') return { descriptionHtml };
  const fingerprint = htmlFingerprint(descriptionHtml);
  let source = fields.descriptionMarkdown.slice(0, 200000);
  if (fields.descriptionMarkdownFor !== fingerprint && sanitizeHtml(markdownDescription.render(source)) !== descriptionHtml) {
    source = require('./description-markdown').descriptionToMarkdown(descriptionHtml);
  }
  return { descriptionHtml, descriptionMarkdown: source, descriptionMarkdownFor: fingerprint };
}
const { normalizeReviewDays, normalizeDateOnly } = require('./review');
const { bendOf, normalizePenPoints } = require('./annotation-shapes');
const { SPOTLIGHT_DARKNESS, SPOTLIGHT_CORNER_RADIUS } = require('./annotation-properties');

const SCHEMA_VERSION = 1;

const STEP_KINDS = ['image', 'empty', 'content'];
const STEP_STATUSES = ['todo', 'in-progress', 'done'];
const ANNOTATION_TYPES = [
  'rect', 'oval', 'line', 'pen', 'arrow', 'curvedArrow', 'text', 'tooltip', 'number',
  'blur', 'highlight', 'magnify', 'cursor', 'spotlight',
];
const SPOTLIGHT_SHAPES = ['rect', 'oval'];
// A spotlight darkens everything outside it. darkness: 0..1 of black over the
// rest of the screenshot; cornerRadius: px on a 1000px-wide image, like strokeWidth.
const SPOTLIGHT_DEFAULTS = { shape: 'rect', darkness: SPOTLIGHT_DARKNESS, cornerRadius: SPOTLIGHT_CORNER_RADIUS };
const TEXTBLOCK_LEVELS = ['info', 'warn', 'error', 'success'];
const TEXTBLOCK_POSITIONS = [
  'before-title', 'after-title', 'before-image', 'after-image',
  'before-description', 'after-description',
];

const DEFAULT_ANNOTATION_STYLE = {
  stroke: '#E5484D',
  fill: 'transparent',
  textColor: '#FFFFFF',
  strokeWidth: 3,
  fontSize: 0.022, // fraction of image height
};

/** Keep only known annotation types, each with plain string or number style values. */
function normalizeAnnotationStyles(value) {
  const styles = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return styles;
  for (const type of ANNOTATION_TYPES) {
    const style = Object.hasOwn(value, type) ? value[type] : null;
    if (!style || typeof style !== 'object' || Array.isArray(style)) continue;
    const clean = {};
    for (const [key, v] of Object.entries(style).slice(0, 20)) {
      if (key !== '__proto__' && ((typeof v === 'string' && v.length <= 64) || Number.isFinite(v))) clean[key] = v;
    }
    if (Object.keys(clean).length) styles[type] = clean;
  }
  return styles;
}

const positiveInt = (value, max = Number.MAX_SAFE_INTEGER) => (Number.isInteger(value) && value > 0 && value <= max ? value : null);

// guide.json comes from archives and sync too: only a bounded WebP data URL is kept.
const isThumbnailImage = (value) => typeof value === 'string' && value.length <= 400000
  && /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/.test(value);

function createGuide(fields = {}) {
  const now = nowIso();
  return {
    schemaVersion: SCHEMA_VERSION,
    guideId: fields.guideId || newId('guide'),
    title: fields.title || 'Untitled guide',
    descriptionHtml: sanitizeHtml(fields.descriptionHtml || ''),
    placeholders: { ...(fields.placeholders || {}) },
    metadata: {
      author: '',
      coAuthors: '',
      organization: '',
      ...(fields.metadata || {}),
      // Review dates (see core/review.js). reviewAfterDays: null uses the
      // default from Settings, 0 turns reviews off for this guide.
      lastVerified: normalizeDateOnly(fields.metadata?.lastVerified),
      guideVersion: typeof fields.metadata?.guideVersion === 'string' ? fields.metadata.guideVersion.slice(0, 50) : '',
      softwareVersion: typeof fields.metadata?.softwareVersion === 'string' ? fields.metadata.softwareVersion.slice(0, 200) : '',
      reviewAfterDays: normalizeReviewDays(fields.metadata?.reviewAfterDays),
      // Seconds spent recording, and the Estimated time it fills in (store.addRecordedTime); null shows none.
      // Once the user sets or empties it in Guide information, recording leaves it alone.
      recordedSeconds: positiveInt(fields.metadata?.recordedSeconds) || 0,
      estimatedMinutes: positiveInt(fields.metadata?.estimatedMinutes, 100000),
      estimateSetByUser: fields.metadata?.estimateSetByUser === true,
    },
    flags: {
      focusedViewDefault: false,
      hideSkippedStepsInExports: true,
      ...(fields.flags || {}),
    },
    themeOverride: fields.themeOverride || 'system',
    createdAt: now,
    updatedAt: now,
    stepsOrder: [],
    favorite: Boolean(fields.favorite),
    // Guide-level opt-out for private Google Drive sharing. Existing guides
    // retain the default of sharing when the account-level setting is enabled.
    cloud: {
      sharingEnabled: fields.cloud?.sharingEnabled !== false,
      // Set only after a successful cloud sync. It lets an offline restart
      // distinguish a formerly shared guide from a local-only guide.
      wasShared: fields.cloud?.wasShared === true,
    },
    linkedSource: fields.linkedSource || null,
    exportProfiles: { ...(fields.exportProfiles || {}) },
    // Annotation type -> style that new annotations of that type start with,
    // set by Apply style to the entire guide.
    annotationStyles: normalizeAnnotationStyles(fields.annotationStyles),
    // The library card picture (More → Library thumbnail): an image the user
    // chose, already scaled to a small WebP, or else a step's screenshot.
    // Neither means the first shown step with a screenshot.
    ...(isThumbnailImage(fields.thumbnailImage) ? { thumbnailImage: fields.thumbnailImage } : {}),
    ...(typeof fields.thumbnailStepId === 'string' && fields.thumbnailStepId ? { thumbnailStepId: fields.thumbnailStepId } : {}),
    // Monotonic revision for optimistic concurrency. Absent in v1 data (reads
    // as 0), bumped on every store write.
    revision: Number.isInteger(fields.revision) && fields.revision >= 0 ? fields.revision : 0,
  };
}

function createStep(fields = {}) {
  let nextOrder = 1;
  const takeOrder = (block) => {
    const order = Number.isFinite(block && block.order) ? block.order : nextOrder;
    nextOrder = Math.max(nextOrder, order + 1);
    return order;
  };
  return {
    stepId: fields.stepId || newId('step'),
    parentStepId: fields.parentStepId || null,
    kind: STEP_KINDS.includes(fields.kind) ? fields.kind : 'image',
    status: STEP_STATUSES.includes(fields.status) ? fields.status : 'todo',
    title: fields.title || '',
    ...descriptionFields(fields),
    hidden: Boolean(fields.hidden),
    skipped: Boolean(fields.skipped),
    forceNewPage: Boolean(fields.forceNewPage),
    focusedView: {
      enabled: false,
      zoom: 1,
      panX: 0.5,
      panY: 0.5,
      ...(fields.focusedView || {}),
    },
    image: fields.image || null, // { originalPath, workingPath, size:{width,height} }
    annotations: (fields.annotations || []).map(normalizeAnnotation),
    textBlocks: (fields.textBlocks || []).map((tb) => normalizeTextBlock(tb, takeOrder(tb))),
    codeBlocks: (fields.codeBlocks || []).map((cb) => normalizeCodeBlock(cb, takeOrder(cb))),
    tableBlocks: (fields.tableBlocks || []).map((tb) => normalizeTableBlock(tb, takeOrder(tb))),
    // An optional flowchart (core/flowchart.js) and where exports put it.
    flowchart: normalizeFlowchart(fields.flowchart),
    flowchartPlacement: normalizePlacement(fields.flowchartPlacement),
    // As a block: where it goes, like a text block's position (after the screenshot by default).
    flowchartPosition: TEXTBLOCK_POSITIONS.includes(fields.flowchartPosition) ? fields.flowchartPosition : 'after-image',
    links: fields.links || [], // { id, label, targetStepId }
    // Private-detail check: when it last ran, and what the user said isn't private.
    redaction: normalizeRedaction(fields.redaction),
    captureMetadata: (fields.captureMetadata && typeof fields.captureMetadata === 'object' && !Array.isArray(fields.captureMetadata))
      ? { ...fields.captureMetadata }
      : null,
    // Monotonic revision for optimistic concurrency (see createGuide).
    revision: Number.isInteger(fields.revision) && fields.revision >= 0 ? fields.revision : 0,
  };
}

function normalizeAnnotation(a) {
  const ann = {
    id: a.id || newId('ann'),
    type: ANNOTATION_TYPES.includes(a.type) ? a.type : 'rect',
    x: num(a.x, 0.25),
    y: num(a.y, 0.25),
    w: num(a.w, 0.2),
    h: num(a.h, 0.1),
    text: typeof a.text === 'string' ? a.text : '',
    style: { ...DEFAULT_ANNOTATION_STYLE, ...(a.style || {}) },
  };
  if (ann.type === 'number') ann.value = Number.isFinite(a.value) ? a.value : null;
  if (ann.type === 'magnify') ann.zoom = num(a.zoom, 2);
  if (ann.type === 'blur') ann.radius = num(a.radius, 8);
  // A blur StepForge added for a private detail (see core/redaction.js).
  if (ann.type === 'blur' && a.redact && typeof a.redact.kind === 'string' && typeof a.redact.key === 'string') {
    ann.redact = { kind: a.redact.kind.slice(0, 20), key: a.redact.key.slice(0, 80) };
  }
  // A pen's points are fractions of its box; a curved arrow's bend is relative
  // to its start-to-end line (core/annotation-shapes.js).
  if (ann.type === 'pen') ann.points = normalizePenPoints(a.points);
  if (ann.type === 'curvedArrow') ann.bend = bendOf(a.bend);
  if (ann.type === 'spotlight') {
    const st = ann.style;
    st.shape = SPOTLIGHT_SHAPES.includes(st.shape) ? st.shape : SPOTLIGHT_DEFAULTS.shape;
    st.darkness = Math.min(1, Math.max(0, num(st.darkness, SPOTLIGHT_DEFAULTS.darkness)));
    st.cornerRadius = Math.max(0, num(st.cornerRadius, SPOTLIGHT_DEFAULTS.cornerRadius));
  }
  if (ann.type === 'tooltip') ann.style.tail = a.style && a.style.tail ? a.style.tail : 'bottom';
  return ann;
}

function normalizeRedaction(r) {
  if (!r || typeof r !== 'object') return null;
  const dismissed = Array.isArray(r.dismissed) ? r.dismissed.filter((k) => typeof k === 'string').slice(-500) : [];
  const checked = typeof r.checked === 'string' ? r.checked : '';
  return checked || dismissed.length ? { checked, dismissed } : null;
}

function normalizeTextBlock(tb, order = null) {
  return {
    id: tb.id || newId('tb'),
    position: TEXTBLOCK_POSITIONS.includes(tb.position) ? tb.position : 'after-description',
    level: TEXTBLOCK_LEVELS.includes(tb.level) ? tb.level : 'info',
    order: Number.isFinite(tb.order) ? tb.order : order,
    title: tb.title || '',
    descriptionHtml: sanitizeHtml(tb.descriptionHtml || ''),
  };
}

function normalizeCodeBlock(cb, order = null) {
  return {
    id: cb.id || newId('cb'),
    order: Number.isFinite(cb.order) ? cb.order : order,
    language: typeof cb.language === 'string' ? cb.language : '',
    code: blockText(cb),
  };
}

function normalizeTableBlock(tb, order = null) {
  return {
    id: tb.id || newId('tbl'),
    order: Number.isFinite(tb.order) ? tb.order : order,
    rows: Array.isArray(tb.rows)
      ? tb.rows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : []))
      : [],
  };
}

function num(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.length > 0;
}

/** Throws with a descriptive message when the guide object is invalid. */
function validateGuide(guide) {
  const errors = [];
  if (!guide || typeof guide !== 'object') throw new Error('guide must be an object');
  if (guide.schemaVersion !== SCHEMA_VERSION) errors.push(`unsupported schemaVersion ${guide.schemaVersion}`);
  if (!isNonEmptyString(guide.guideId)) errors.push('guideId missing');
  if (typeof guide.title !== 'string') errors.push('title must be a string');
  if (!Array.isArray(guide.stepsOrder)) errors.push('stepsOrder must be an array');
  else if (new Set(guide.stepsOrder).size !== guide.stepsOrder.length) errors.push('stepsOrder has duplicates');
  if (guide.placeholders && typeof guide.placeholders !== 'object') errors.push('placeholders must be an object');
  if (guide.metadata && typeof guide.metadata !== 'object') errors.push('metadata must be an object');
  if (guide.cloud && typeof guide.cloud !== 'object') errors.push('cloud must be an object');
  if (guide.cloud && typeof guide.cloud.sharingEnabled !== 'boolean') errors.push('cloud.sharingEnabled must be a boolean');
  if (guide.cloud && typeof guide.cloud.wasShared !== 'boolean') errors.push('cloud.wasShared must be a boolean');
  if (errors.length) throw new Error(`invalid guide: ${errors.join('; ')}`);
  return guide;
}

function validateStep(step) {
  const errors = [];
  if (!step || typeof step !== 'object') throw new Error('step must be an object');
  if (!isNonEmptyString(step.stepId)) errors.push('stepId missing');
  if (!STEP_KINDS.includes(step.kind)) errors.push(`bad kind ${step.kind}`);
  if (!STEP_STATUSES.includes(step.status)) errors.push(`bad status ${step.status}`);
  if (step.kind === 'image' && step.image) {
    if (!isNonEmptyString(step.image.originalPath)) errors.push('image.originalPath missing');
    if (!step.image.size || !Number.isFinite(step.image.size.width) || !Number.isFinite(step.image.size.height)) {
      errors.push('image.size invalid');
    }
  }
  for (const a of step.annotations || []) {
    if (!ANNOTATION_TYPES.includes(a.type)) errors.push(`bad annotation type ${a.type}`);
    for (const k of ['x', 'y', 'w', 'h']) {
      if (!Number.isFinite(a[k])) errors.push(`annotation ${a.id} ${k} not a number`);
    }
  }
  if (errors.length) throw new Error(`invalid step: ${errors.join('; ')}`);
  return step;
}

/** Fill defaults on objects loaded from disk (forward-compatible load). */
function normalizeGuide(raw) {
  const guide = { ...createGuide(raw), guideId: raw.guideId };
  guide.createdAt = raw.createdAt || guide.createdAt;
  guide.updatedAt = raw.updatedAt || guide.updatedAt;
  guide.stepsOrder = Array.isArray(raw.stepsOrder) ? [...raw.stepsOrder] : [];
  return guide;
}

function normalizeStep(raw) {
  return { ...createStep(raw), stepId: raw.stepId };
}

module.exports = {
  SCHEMA_VERSION,
  STEP_KINDS,
  STEP_STATUSES,
  ANNOTATION_TYPES,
  SPOTLIGHT_DEFAULTS,
  TEXTBLOCK_LEVELS,
  TEXTBLOCK_POSITIONS,
  DEFAULT_ANNOTATION_STYLE,
  createGuide,
  createStep,
  normalizeAnnotation,
  normalizeAnnotationStyles,
  normalizeTextBlock,
  normalizeCodeBlock,
  normalizeTableBlock,
  validateGuide,
  validateStep,
  normalizeGuide,
  normalizeStep,
};
