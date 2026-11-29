'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * The macOS input hook (packaging/macos/stepforge-hook.swift): in the app's
 * Resources when packaged, in build/macos after scripts/build-macos-hook.sh
 * in a checkout. Null when neither exists.
 */
function macHookPath({ resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  const candidates = [
    resourcesPath && path.join(resourcesPath, 'stepforge-hook'),
    path.join(__dirname, '..', '..', '..', 'build', 'macos', 'stepforge-hook'),
  ].filter(Boolean);
  return candidates.find((file) => exists(file)) || null;
}

module.exports = { macHookPath };
