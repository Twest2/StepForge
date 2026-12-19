'use strict';

const { buildRenderAst } = require('./renderast');
const { qualityFindings } = require('./quality');
const { orderedBlocks } = require('./blocks');
const { normalizeWhitespace, descriptionForAi, inEveryLanguage } = require('./text-intel');

const UNTITLED_GUIDE = new Set(inEveryLanguage(['Untitled guide', 'Untitled capture']));

/**
 * What a guide still needs before it's finished, for the review_guide agent
 * tool: [{ issue, message, step_id?, number?, steps? }]. It's the check people
 * get before exporting (core/quality.js) plus missing descriptions and
 * repeated titles. `steps` is the guide's numbered steps: [{ step, number }].
 * Steps that exports leave out aren't checked.
 */
function reviewGuide({ store, guide, steps, globals = {} }) {
  const findings = [];
  const ast = buildRenderAst(store, guide.guideId, { globals });
  // Step id -> title as exports show it, with placeholders filled in.
  const exported = new Map(ast.steps.map((step) => [step.stepId, step.title]));
  const shown = steps.filter(({ step }) => exported.has(step.stepId));

  if (!normalizeWhitespace(guide.title) || UNTITLED_GUIDE.has(guide.title)) {
    findings.push({ issue: 'guide_untitled', message: 'The guide has no title of its own. Say what the reader will get done.' });
  }
  if (!descriptionForAi(guide.descriptionHtml).trim()) {
    findings.push({ issue: 'guide_no_description', message: 'The guide has no description.' });
  }

  // A step that never had a screenshot isn't missing one.
  const withImage = new Set(shown.filter(({ step }) => step.image).map(({ step }) => step.stepId));
  const untitled = new Set();
  for (const found of qualityFindings(ast, new Map(steps.map(({ step, number }) => [step.stepId, number])))) {
    const at = found.stepId ? { step_id: found.stepId, number: found.stepNumber } : {};
    if (found.kind === 'title') {
      untitled.add(found.stepId);
      findings.push({ issue: 'untitled_step', ...at, message: 'The step has no title of its own. Name the action.' });
    } else if (found.kind === 'placeholder') {
      const names = found.names.map((name) => `[[${name}]]`).join(', ');
      findings.push({
        issue: 'unknown_placeholder', ...at,
        message: `${found.stepId ? '' : 'In the guide\'s title, description or information: '}${names} ${found.names.length === 1 ? 'has' : 'have'} no value, so exports show the token as it is. Fix the name, or add it with create_placeholder.`,
      });
    } else if (found.detail === 'file-missing' && withImage.has(found.stepId)) {
      findings.push({ issue: 'missing_screenshot', ...at, message: 'The step\'s screenshot file is missing. Tell the user.' });
    }
  }

  const byTitle = new Map();
  for (const { step, number } of shown) {
    if (!descriptionForAi(step.descriptionHtml).trim() && !orderedBlocks(step).length && !step.flowchart) {
      findings.push({ issue: 'no_description', step_id: step.stepId, number, message: 'The step has no description.' });
    }
    if (untitled.has(step.stepId)) continue;
    const key = normalizeWhitespace(exported.get(step.stepId)).toLowerCase();
    byTitle.set(key, [...(byTitle.get(key) || []), { step, number }]);
  }
  for (const same of byTitle.values()) {
    if (same.length < 2) continue;
    findings.push({
      issue: 'repeated_title',
      steps: same.map(({ step, number }) => ({ step_id: step.stepId, number })),
      message: `${same.length} steps are titled "${exported.get(same[0].step.stepId)}". If they do different things, say what differs; if one is an accidental click, hide it.`,
    });
  }
  return findings;
}

module.exports = { reviewGuide };
