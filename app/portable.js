'use strict';

const path = require('node:path');

/*
 * The portable Windows build: StepForge.v<version>.portable.exe, made with
 * electron-builder's "portable" target (scripts/package-windows.js). Its
 * launcher unpacks StepForge into a new temporary folder, sets
 * PORTABLE_EXECUTABLE_DIR, runs StepForge, waits for it to exit, and then
 * deletes that folder.
 *
 * In portable mode everything StepForge writes, Electron's profile and the
 * guide library, goes in a folder inside that temporary folder, so it is
 * deleted with it. Nothing stays on the computer but what the user exported.
 * That is the point: a technician copies the .exe to a customer's PC, records
 * a guide, saves it to the desktop and closes StepForge.
 *
 * STEPFORGE_PORTABLE_DIR turns portable mode on with a folder you choose, on
 * any platform and in a source checkout, for tests and screenshots.
 */

// What the launcher sets. Read once, then cleared, so programs StepForge opens
// (a viewer for an export, an installed StepForge for a .sfgz file) don't
// inherit them and think they are portable too.
const LAUNCHER_VARIABLES = ['PORTABLE_EXECUTABLE_DIR', 'PORTABLE_EXECUTABLE_FILE', 'PORTABLE_EXECUTABLE_APP_FILENAME'];

/**
 * Portable mode's folders, or null when this isn't the portable build.
 * `root` holds everything; `userData` is Electron's profile and `library` the
 * guide library.
 */
function portableMode({ env = process.env, platform = process.platform, execPath = process.execPath, packaged = true } = {}) {
  let root = null;
  if (env.STEPFORGE_PORTABLE_DIR) {
    root = path.resolve(env.STEPFORGE_PORTABLE_DIR);
  } else if (platform === 'win32' && packaged && env.PORTABLE_EXECUTABLE_DIR) {
    // The launcher deletes the folder StepForge.exe runs from once it exits.
    root = path.join(path.dirname(execPath), 'portable-data');
  }
  if (!root) return null;
  return { root, userData: path.join(root, 'profile'), library: path.join(root, 'library') };
}

/** Forgets the launcher's variables (see LAUNCHER_VARIABLES). */
function clearLauncherVariables(env = process.env) {
  for (const name of LAUNCHER_VARIABLES) delete env[name];
}

/**
 * Puts Electron's profile, logs and crash reports in portable mode's folder.
 * Must run before the app is ready: Chromium opens the profile then.
 */
function usePortablePaths(app, portable) {
  app.setPath('userData', portable.userData);
  app.setPath('sessionData', portable.userData);
  app.setPath('logs', path.join(portable.userData, 'logs'));
  app.setPath('crashDumps', path.join(portable.userData, 'Crashpad'));
}

module.exports = { LAUNCHER_VARIABLES, portableMode, clearLauncherVariables, usePortablePaths };
