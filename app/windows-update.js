'use strict';

/**
 * Whether Chocolatey updates this StepForge. If it does, the update notice
 * shows the command to run (app/update-check.js). StepForge never runs it:
 * starting an administrator PowerShell is what security software reports.
 */

const nodeFs = require('node:fs');
const { win32 } = require('node:path');

const DEFAULT_CHOCOLATEY_ROOT = 'C:\\ProgramData\\chocolatey';

function isFile(fs, file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Chocolatey keeps a registered package in %ChocolateyInstall%\lib\<id>, with
 * its .nuspec. `choco install` leaves one there, and so did the .exe installer's
 * Chocolatey option up to 1.8.7. Not for a development build, or a Microsoft Store install,
 * which the Store updates even when Chocolatey has an installer copy too.
 */
function updatedByChocolatey({ platform = process.platform, packaged = true, store = false, env = process.env, fs = nodeFs } = {}) {
  if (platform !== 'win32' || packaged !== true || store === true) return false;
  const root = String(env.ChocolateyInstall || '').trim() || DEFAULT_CHOCOLATEY_ROOT;
  return isFile(fs, win32.join(root, 'lib', 'stepforge', 'stepforge.nuspec'))
    && isFile(fs, win32.join(root, 'bin', 'choco.exe'));
}

module.exports = { DEFAULT_CHOCOLATEY_ROOT, updatedByChocolatey };
