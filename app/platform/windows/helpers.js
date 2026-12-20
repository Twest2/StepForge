'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

/**
 * StepForge's Windows helpers (packaging/windows/*.cs): in the app's
 * Resources when packaged, in build/windows after
 * `npm run build:windows-helpers` in a checkout. Null when neither exists.
 * There is no PowerShell fallback: compiling a hook at run time is what
 * security software reports.
 */
function windowsHelperPath(name, { resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  const candidates = [
    resourcesPath && path.join(resourcesPath, `${name}.exe`),
    path.join(__dirname, '..', '..', '..', 'build', 'windows', `${name}.exe`),
  ].filter(Boolean);
  return candidates.find((file) => exists(file)) || null;
}

/** One stepforge-hook.exe command. Resolves its output; rejects when the helper is missing, blocked or fails. */
async function runHookHelper(args, { timeout, run = execFile, file = windowsHelperPath('stepforge-hook') } = {}) {
  if (!file) throw new Error('stepforge-hook.exe is missing');
  return new Promise((resolve, reject) => {
    run(file, args, { encoding: 'utf8', timeout, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout || '').trim())));
  });
}

module.exports = { windowsHelperPath, runHookHelper };
