'use strict';

/**
 * When to ask for a Microsoft Store review or a GitHub star: after the first
 * export or publish that works, and once more on the fourth unless the answer
 * was final ("done"). The count never leaves this computer.
 */

const LAST_ASK = 4;

/**
 * A result that really shared something: an export says ok, a publish says when
 * it published. Cancelled, conflicting and "confirm first" results say neither.
 */
const shared = (result) => result?.ok === true || typeof result?.publishedAt === 'string';

/** After one more share: the new count and which popup to show ('first', 'last' or null). Null when there's nothing left to count. */
function afterShare({ shares = 0, done = false } = {}) {
  if (done || shares >= LAST_ASK) return null;
  const next = shares + 1;
  return { shares: next, ask: next === 1 ? 'first' : next === LAST_ASK ? 'last' : null };
}

module.exports = { LAST_ASK, shared, afterShare };
