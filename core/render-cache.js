'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Finished step images (annotated, as PNG) kept on disk by what they're
 * drawn from, so a preview or export after the first draws nothing again:
 * <data>/cache/rendered-steps/<key>.png. Every export format and the preview
 * share them. The least recently used are removed past CACHE_LIMIT.
 */

const CACHE_LIMIT = 2 * 1024 * 1024 * 1024;

// Any change to the drawing code (core/*.js) gives every image a new key.
let version = null;
function renderVersion() {
  if (version) return version;
  const hash = crypto.createHash('sha256');
  for (const name of fs.readdirSync(__dirname).filter((n) => n.endsWith('.js')).sort()) {
    hash.update(name).update(fs.readFileSync(path.join(__dirname, name)));
  }
  version = hash.digest('hex');
  return version;
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** The key of an image drawn from the source `sourceId` (a hash of its bytes) with these annotations and focused view. */
function renderKey(sourceId, annotations, focusedView) {
  return sha256(`${renderVersion()}\n${sourceId}\n${JSON.stringify([annotations || [], focusedView || null])}`);
}

async function readCached(dir, key) {
  if (!dir) return null;
  const file = path.join(dir, `${key}.png`);
  try {
    const png = await fs.promises.readFile(file);
    const now = new Date();
    await fs.promises.utimes(file, now, now).catch(() => {}); // recently used
    return png;
  } catch {
    return null;
  }
}

/** Write atomically: a preview and an export may draw the same image at once. */
async function writeCached(dir, key, png) {
  if (!dir) return;
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `${key}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    await fs.promises.writeFile(tmp, png);
    await fs.promises.rename(tmp, path.join(dir, `${key}.png`));
  } catch {
    // A full disk or a read-only folder only costs the next export its speed.
  }
}

/** Remove the least recently used images past `limit` bytes, and temp files left by a crash. */
async function pruneCache(dir, limit = CACHE_LIMIT) {
  if (!dir) return;
  let names;
  try { names = await fs.promises.readdir(dir); } catch { return; }
  const files = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat) continue;
    if (name.endsWith('.tmp') && Date.now() - stat.mtimeMs > 60 * 60 * 1000) await fs.promises.rm(file, { force: true });
    else if (name.endsWith('.png')) files.push({ file, size: stat.size, used: stat.mtimeMs });
  }
  let total = files.reduce((sum, f) => sum + f.size, 0);
  for (const f of files.sort((a, b) => a.used - b.used)) {
    if (total <= limit) break;
    await fs.promises.rm(f.file, { force: true });
    total -= f.size;
  }
}

/** Where a data folder keeps them. */
const renderCacheDir = (dataDir) => path.join(dataDir, 'cache', 'rendered-steps');

module.exports = { renderKey, sha256, readCached, writeCached, pruneCache, renderCacheDir, CACHE_LIMIT };
