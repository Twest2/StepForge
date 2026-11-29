'use strict';

/**
 * The single factory that selects a platform implementation. The rest of the
 * app depends on the interfaces in ./interfaces.js and asks this module for a
 * concrete adapter — it never branches on `process.platform` itself.
 *
 * As Linux runtime capture is implemented, its ClickSource / ScreenFrameSource
 * adapters are added here; today this provides the WindowContextProvider for
 * every platform and the Linux capability diagnostics.
 */

const { assertWindowContextProvider } = require('./interfaces');

function detectPlatform(platform = process.platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'linux') return 'linux';
  if (platform === 'darwin') return 'macos';
  return 'unsupported';
}

/**
 * Build the WindowContextProvider for the current OS. `platform` is injectable
 * so the selection logic is unit-testable off the target OS.
 */
function createWindowContextProvider({ platform = process.platform } = {}) {
  const os = detectPlatform(platform);
  let provider;
  switch (os) {
    case 'windows':
      provider = require('./windows/window-context').createWindowsWindowContextProvider();
      break;
    case 'linux':
      provider = require('./linux/window-context').createLinuxWindowContextProvider();
      break;
    default:
      // macOS (its hook sends context with each click) and unsupported
      // systems: a null-object provider so callers still work.
      provider = { async collect() { return { appName: '', windowTitle: '' }; } };
  }
  return assertWindowContextProvider(provider);
}

/**
 * Capability profile for the current OS (used by diagnostics UI). Only Linux
 * has a rich profile today; other platforms report their OS and a capable
 * baseline.
 */
function detectCapabilities({ platform = process.platform, env = process.env } = {}) {
  const os = detectPlatform(platform);
  if (os === 'linux') {
    return require('./linux/diagnostics').detectLinuxCapabilities({ env });
  }
  return {
    os,
    sessionType: os,
    isWayland: false,
    clickCapture: os === 'windows' ? 'windows-hook' : os === 'macos' ? 'macos-tap' : os,
    screenCapture: os,
    messages: [],
  };
}

/**
 * The honest capture-trigger decision for the current capabilities. On Linux
 * this defers to the diagnostics helper (which never promises per-click
 * capture with coordinates on Wayland); other platforms have a fixed answer.
 */
function chooseCaptureTrigger(capabilities, userTriggerPreference = 'hotkey') {
  if (capabilities && capabilities.os === 'linux') {
    return require('./linux/diagnostics').chooseCaptureTrigger(capabilities, userTriggerPreference);
  }
  if (capabilities && capabilities.os === 'windows') {
    return { trigger: 'click', clickSource: 'windows-hook', coordinates: true, marker: true, note: '' };
  }
  if (capabilities && capabilities.os === 'macos') {
    return { trigger: 'click', clickSource: 'macos-tap', coordinates: true, marker: true, note: '' };
  }
  return { trigger: 'click', clickSource: capabilities ? capabilities.os : 'unavailable', coordinates: true, marker: true, note: '' };
}

module.exports = { detectPlatform, createWindowContextProvider, detectCapabilities, chooseCaptureTrigger };
