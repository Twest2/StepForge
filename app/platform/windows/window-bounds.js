'use strict';

const { runHookHelper } = require('./helpers');

/**
 * Which window a Window-mode capture shows, on Windows.
 *
 * Window shots are cut out of the full-screen frame (app/capture.js
 * windowFrame), so all StepForge needs is the window's rectangle on screen.
 * Asking desktopCapturer for "the window" instead returned the top of the
 * window stack, which is an input method's toolbar or any other
 * always-on-top window (#203).
 *
 * `SFWindows` in packaging/windows/stepforge-hook.cs finds the rectangle:
 *  - for a click, the top-level window under the click point. The mouse hook
 *    runs before Windows activates that window, so on the first click into
 *    another app the foreground window is still the previous one.
 *  - a menu, dropdown list or tooltip never becomes the active window. The
 *    area grows to include it, and the window that owns it is the one shown.
 *    Combo box lists and text box suggestions name no owner, so the active
 *    window is shown.
 *  - a window that never takes focus and has no owner (an input method's
 *    toolbar, the on-screen keyboard) stands for the active window, which is
 *    shown instead. Its own area is only added when it belongs to the same
 *    app, like a classic popup menu.
 *  - without a click, the active window.
 * Rectangles are DWM's extended frame bounds (the visible frame, without the
 * invisible resize border) in physical pixels, read in a per-monitor DPI
 * aware thread context. The desktop, the taskbar and minimized windows are
 * not windows to show: "-".
 *
 * The click hook reports it as a `WIN` line before each `CLICK`.
 */

/**
 * "left top right bottom pid" -> { left, top, right, bottom, pid }; null for
 * "-" or anything malformed.
 */
function parseWindowBounds(text) {
  const m = /^\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s*$/.exec(String(text || ''));
  if (!m) return null;
  const [left, top, right, bottom, pid] = m.slice(1).map(Number);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom, pid };
}

/**
 * The active window's area in physical pixels, or null. For Window shots
 * without a click (Capture window, Retake, the capture hotkey), read after
 * StepForge has hidden itself.
 */
async function readActiveWindow(options = {}) {
  try {
    return parseWindowBounds(await runHookHelper(['active-window'], { timeout: 5000, ...options }));
  } catch {
    return null;
  }
}

module.exports = { parseWindowBounds, readActiveWindow };
