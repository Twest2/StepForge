'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { TOTAL_FILE, writeTotal } = require('../../scripts/total-downloads');

const badge = (message) => JSON.stringify({ schemaVersion: 1, label: 'x', message, color: 'blue' });
const fetchImpl = async () => ({ ok: true, json: async () => [{ assets: [{ download_count: 40 }, { download_count: 2 }] }] });

test('the total adds GitHub downloads to every count on the badges branch, but not the old total', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'badges-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'apt-downloads.json'), badge('5'));
  fs.writeFileSync(path.join(dir, 'microsoft-store-downloads.json'), badge('3'));
  fs.writeFileSync(path.join(dir, TOTAL_FILE), badge('999'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# Badges\n');

  assert.equal(await writeTotal(dir, { fetchImpl }), 50);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, TOTAL_FILE), 'utf8')), {
    schemaVersion: 1,
    label: 'Total downloads',
    message: '50',
    color: 'blue',
  });
});

test('a count file without a number aborts instead of counting as zero', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'badges-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'dnf-downloads.json'), badge('invalid'));
  await assert.rejects(writeTotal(dir, { fetchImpl }), /dnf-downloads.json has no count/);
  assert.equal(fs.existsSync(path.join(dir, TOTAL_FILE)), false);
});
