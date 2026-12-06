'use strict';

/**
 * Table blocks are edited as text: one row per line, `|` between cells, and
 * `\|` for a pipe inside a cell. Used by the editor; plain Node for tests.
 */
(function attach(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.StepForgeTableText = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  function tableRowsFromText(text) {
    return String(text).split('\n').filter((line) => line.trim() !== '')
      .map((line) => line.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|')));
  }

  function tableRowsToText(rows) {
    return (rows || []).map((row) => row.map((cell) => String(cell).replace(/\|/g, '\\|')).join(' | ')).join('\n');
  }

  return { tableRowsFromText, tableRowsToText };
});
