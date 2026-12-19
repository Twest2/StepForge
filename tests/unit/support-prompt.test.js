'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { shared, afterShare } = require('../../core/support-prompt');

test('asks on the first share and once more on the fourth, then never', () => {
  let state = { shares: 0, done: false };
  const asks = [];
  for (let i = 0; i < 8; i += 1) {
    const next = afterShare(state);
    asks.push(next?.ask ?? null);
    if (next) state = { ...state, shares: next.shares };
  }
  assert.deepEqual(asks, ['first', null, null, 'last', null, null, null, null]);
});

test('a final answer stops the counting', () => {
  assert.equal(afterShare({ shares: 1, done: true }), null);
  assert.equal(afterShare({ shares: 3, done: true }), null);
});

test('cancelled, conflicting and unfinished shares do not count', () => {
  for (const result of [undefined, null, { ok: false }, { conflict: { title: 'x' } }, { needsCode: true }, { edited: { title: 'x' } }]) {
    assert.equal(shared(result), false, JSON.stringify(result));
  }
  assert.equal(shared({ ok: true, file: 'a.pdf' }), true);
  assert.equal(shared({ url: 'https://example.com/page', publishedAt: '2026-12-19T00:00:00.000Z' }), true);
});
