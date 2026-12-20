'use strict';

/**
 * Which package manager updates this StepForge on Linux, so the update notice
 * can show its command (app/update-check.js). StepForge never runs it.
 */

const nodeFs = require('node:fs');

const APP_DIR = '/opt/stepforge/';
const DPKG_RECORD = '/var/lib/dpkg/info/stepforge.list';

/**
 * 'apt' for the .deb, 'dnf' for the .rpm, else null. Both packages install to
 * /opt/stepforge and add StepForge's repository. The portable archive and a
 * source checkout run from elsewhere, and a command would not update them,
 * even on a computer that has the package too.
 */
function linuxPackageManager({ platform = process.platform, execPath = process.execPath, fs = nodeFs } = {}) {
  if (platform !== 'linux' || !String(execPath).startsWith(APP_DIR)) return null;
  if (fs.existsSync(DPKG_RECORD)) return 'apt';
  return fs.existsSync('/usr/bin/dnf') ? 'dnf' : null;
}

module.exports = { linuxPackageManager };
