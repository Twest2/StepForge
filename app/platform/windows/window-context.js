'use strict';

const { runHookHelper } = require('./helpers');

/**
 * Windows WindowContextProvider. Reads the active window and, when a click
 * point is given, the UI Automation element under it (SFContext in
 * packaging/windows/stepforge-hook.cs). Best-effort: resolves {} on any failure.
 */
function createWindowsWindowContextProvider(options = {}) {
  return {
    async collect(osPoint = null) {
      const hasPoint = osPoint && Number.isFinite(osPoint.x) && Number.isFinite(osPoint.y);
      const point = hasPoint ? [String(Math.round(osPoint.x)), String(Math.round(osPoint.y))] : [];
      try {
        const out = await runHookHelper(['context', ...point], { timeout: 4000, ...options });
        const context = {};
        for (const [, name, value] of out.matchAll(/^(\w+) (\S+)\s*$/gm)) {
          context[name] = value === '-' ? '' : Buffer.from(value, 'base64').toString('utf8');
        }
        context.elementIsPassword = context.elementIsPassword === 'true';
        return context;
      } catch {
        return {};
      }
    },
  };
}

module.exports = { createWindowsWindowContextProvider };
