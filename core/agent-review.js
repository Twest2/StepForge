'use strict';

const { collectGuidePlaceholders, resolveScopes, systemPlaceholders } = require('./placeholders');
const { orderedBlocks } = require('./blocks');
const { normalizeWhitespace, isPlaceholderTitle, descriptionForAi } = require('./text-intel');

/**
 * What a guide still needs before it's finished, for the review_guide agent
 * tool: [{ issue, message, step_id?, number?, steps? }], in guide order.
 * `steps` is the guide's numbered steps: [{ step, number }]. Hidden steps are
 * left out, as they are from exports.
 */
function reviewGuide({ guide, steps, globals = {} }) {
  const findings = [];
  const values = resolveScopes({ guide, globals, system: systemPlaceholders(guide) });
  const unknownIn = (g, s) => collectGuidePlaceholders(g, s).filter((name) => !Object.hasOwn(values, name) || values[name] == null);
  const unknownPlaceholders = (names) => `${names.map((name) => `[[${name}]]`).join(', ')} ${names.length === 1 ? 'has' : 'have'} no value, so exports show the token as it is. Fix the name, or add it with create_placeholder.`;

  if (!normalizeWhitespace(guide.title) || guide.title === 'Untitled guide') {
    findings.push({ issue: 'guide_untitled', message: 'The guide has no title of its own. Say what the reader will get done.' });
  }
  if (!descriptionForAi(guide.descriptionHtml).trim()) {
    findings.push({ issue: 'guide_no_description', message: 'The guide has no description.' });
  }
  const inGuide = unknownIn(guide, []);
  if (inGuide.length) findings.push({ issue: 'unknown_placeholder', message: `In the guide's title or description: ${unknownPlaceholders(inGuide)}` });

  const byTitle = new Map();
  for (const { step, number } of steps) {
    if (step.hidden) continue;
    const at = { step_id: step.stepId, number };
    const title = normalizeWhitespace(step.title);
    if (isPlaceholderTitle(title)) {
      findings.push({ issue: 'untitled_step', ...at, message: 'The step has no title of its own. Name the action.' });
    } else {
      const key = title.toLowerCase();
      byTitle.set(key, [...(byTitle.get(key) || []), { ...at, title }]);
    }
    if (!descriptionForAi(step.descriptionHtml).trim() && !orderedBlocks(step).length && !step.flowchart) {
      findings.push({ issue: 'no_description', ...at, message: 'The step has no description.' });
    }
    const unknown = unknownIn({}, [step]);
    if (unknown.length) findings.push({ issue: 'unknown_placeholder', ...at, message: unknownPlaceholders(unknown) });
  }
  for (const same of byTitle.values()) {
    if (same.length < 2) continue;
    findings.push({
      issue: 'repeated_title',
      steps: same.map(({ step_id, number }) => ({ step_id, number })),
      message: `${same.length} steps are titled "${same[0].title}". If they do different things, say what differs; if one is an accidental click, hide it.`,
    });
  }
  return findings;
}

module.exports = { reviewGuide };
