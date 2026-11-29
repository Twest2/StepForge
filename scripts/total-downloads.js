'use strict';

// Writes total-downloads.json for the README's "Total downloads" badge: the
// GitHub release downloads plus every other count already in the badges folder.

const fs = require('node:fs');
const path = require('node:path');

const { SOURCES, githubDownloads } = require('./sort-download-badges');

const TOTAL_FILE = 'total-downloads.json';

async function writeTotal(dir, { fetchImpl = fetch, token } = {}) {
  let total = await githubDownloads(fetchImpl, SOURCES['GitHub downloads'].repo, token);
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('-downloads.json') || file === TOTAL_FILE) continue;
    const message = String(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).message ?? '');
    if (!/^\d+$/.test(message)) throw new Error(`${file} has no count: ${message || 'empty message'}`);
    total += Number(message);
  }
  const badge = { schemaVersion: 1, label: 'Total downloads', message: String(total), color: 'blue' };
  fs.writeFileSync(path.join(dir, TOTAL_FILE), `${JSON.stringify(badge)}\n`);
  return total;
}

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node scripts/total-downloads.js <badges-dir>');
    process.exit(2);
  }
  writeTotal(dir, { token: process.env.GITHUB_TOKEN }).then(
    (total) => console.log(`Total downloads: ${total}`),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}

module.exports = { TOTAL_FILE, writeTotal };
