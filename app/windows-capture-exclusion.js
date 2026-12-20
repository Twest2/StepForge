'use strict';

const { runHookHelper } = require('./platform/windows/helpers');

function supportsCaptureExclusion(platform, release) {
  const [major, , build] = String(release).split('.').map(Number);
  return platform === 'win32' && (major > 10 || (major === 10 && build >= 19041));
}

// Electron's isContentProtected() reports the requested state, not whether
// Windows accepted it. Check the actual affinity before showing the window.
async function verifyCaptureExclusion(win, options = {}) {
  const handle = win.getNativeWindowHandle();
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE());
  try {
    // An antivirus scan can slow the helper's first run. A spurious timeout means tray.
    return await runHookHelper(['capture-excluded', String(hwnd)], { timeout: 15000, ...options }) === 'excluded';
  } catch {
    return false;
  }
}

module.exports = { supportsCaptureExclusion, verifyCaptureExclusion };
