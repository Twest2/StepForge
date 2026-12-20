'use strict';

const os = require('node:os');
const childProcess = require('node:child_process');
const { windowsHelperPath } = require('./platform/windows/helpers');

// What keepProcessesResponsive raised: pid -> the priority it had before.
const raised = new Map();
// Helpers still running, which could raise a process after it was restored.
const helpers = new Set();

/**
 * Opt a set of OS processes out of Windows Power Throttling (EcoQoS) and raise
 * them to high priority, so the capture pipeline keeps running at full CPU
 * speed while the laptop is on battery in a power-saving plan.
 *
 * Why this exists: during a recording StepForge hides its window, so Windows
 * treats the frame-capture worker renderer (and the GPU / screen-capture
 * utility processes feeding it) as background work and CPU-throttles them on
 * DC power. Throttled, the worker can't sample frames fast enough — every
 * click then finds no fresh pre-click frame and falls back to a slow
 * post-click shot, which is what broke recordings on battery only.
 *
 * The Chromium command-line switches in main.js stop Chromium's own
 * backgrounding; this goes one level lower and clears the OS EcoQoS flag via
 * SetProcessInformation(ProcessPowerThrottling, EXECUTION_SPEED → off), which
 * has no Node binding, so stepforge-hook.exe does it (SFPower).
 *
 * Best-effort and fire-and-forget: any failure (older Windows without the API,
 * the helper blocked by policy, a process that already exited) is swallowed —
 * the Chromium switches still apply and capture degrades gracefully.
 *
 * No-op on every non-Windows platform. restorePriorities() undoes the high
 * priority when recording stops.
 *
 * @param {number[]} pids OS process ids to keep responsive.
 */
function keepProcessesResponsive(pids, { platform = process.platform, spawn = childProcess.spawn, priorities = os,
  helper = platform === 'win32' ? windowsHelperPath('stepforge-hook') : null } = {}) {
  if (platform !== 'win32' || !helper) return;
  const list = [...new Set((pids || []).filter((p) => Number.isInteger(p) && p > 0))];
  if (!list.length) return;
  for (const pid of list) {
    if (raised.has(pid)) continue;
    // Read before the helper runs; Chromium gives some processes more than Normal.
    try { raised.set(pid, priorities.getPriority(pid)); } catch { /* already gone */ }
  }

  try {
    const child = spawn(helper, ['responsive', ...list.map(String)], { stdio: 'ignore', windowsHide: true });
    helpers.add(child);
    child.on('error', () => { helpers.delete(child); /* missing or blocked — best effort */ });
    child.on('exit', () => helpers.delete(child));
    child.unref();
  } catch {
    // spawn itself failed; the Chromium switches remain in effect.
  }
}

/** Put every raised process back to the priority it had, so StepForge stops competing with other apps. */
function restorePriorities({ priorities = os } = {}) {
  for (const helper of helpers) helper.kill();
  helpers.clear();
  for (const [pid, priority] of raised) {
    try {
      // Only what is still high: an ended process's id may belong to another by now.
      if (priorities.getPriority(pid) === os.constants.priority.PRIORITY_HIGH) priorities.setPriority(pid, priority);
    } catch { /* the process has ended */ }
  }
  raised.clear();
}

module.exports = { keepProcessesResponsive, restorePriorities };
