'use strict';

const { decodeEntities } = require('./util');

/**
 * Parse sanitized description HTML (see core/sanitize.js) into a flat list
 * of blocks with inline formatting runs, for renderers (PDF) that need to
 * preserve bold/italic/links/lists rather than flattening to plain text.
 *
 * Each block: { type, runs, indent, n? }
 *   type:   'p' | 'h1'..'h4' | 'blockquote' | 'li' | 'oli' | 'hr' | 'tr'
 *   runs:   [{ text, bold, italic, strike, code, href }] (absent for 'hr')
 *   indent: list/quote nesting depth (0 = top level)
 *   n:      list item number, only for 'oli'
 *   cells:  for 'tr', each cell's text; its runs show the cells joined by
 *           " | " (header cells bold), for renderers without tables
 *   cellRuns: for 'tr', each cell's own runs (bold, code, links…)
 *   header: for 'tr', true for a row of <th> cells
 *   cont:   true for the text after a line break, or a further paragraph,
 *           inside a list item or quote: it continues that item (no new
 *           bullet or number)
 *   pre:    true for a code block, whose runs keep their line breaks
 */

const TAG_RE = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const HREF_RE = /href\s*=\s*"([^"]*)"|href\s*=\s*'([^']*)'/i;

function htmlToBlocks(html) {
  const blocks = [];
  let current = null;
  const styleStack = [{}];
  const context = []; // nesting of <ul>/<ol>/<blockquote>; a list's open item is its `item`
  let pre = false; // inside <pre>, where whitespace counts

  const indentLevel = () => context.length;
  const currentStyle = () => styleStack[styleStack.length - 1];

  let cellStart = null; // runs index where the open table cell began
  const flushBlock = () => {
    if (!current) return;
    const end = current.runs?.[current.runs.length - 1];
    if (end) end.text = end.text.replace(current.pre ? /\n$/ : /(?<! ) +$/, '');
    if (current.type === 'hr' || current.runs.some((r) => r.text.trim() !== '')) blocks.push(current);
    current = null;
  };
  const startBlock = (type, extra = {}) => {
    flushBlock();
    current = { type, runs: [], indent: indentLevel(), ...extra };
  };
  /** A block for more text here: a paragraph, or a further part of the open list item or quote. */
  const startText = () => {
    const ctx = context[context.length - 1];
    const type = ctx?.item?.type || (ctx?.kind === 'blockquote' ? 'blockquote' : 'p');
    if (current && type !== 'p' && current.type === type && !current.runs.length) return; // just opened
    startBlock(type, ctx?.item ? { ...ctx.item, cont: true } : {});
  };
  const pushText = (raw) => {
    // As in a browser, a line break in the HTML source is a space, and nothing between blocks.
    let text = pre ? raw : raw.replace(/[ \t\r\n]+/g, (s) => (s.includes('\n') ? ' ' : s));
    if (!pre && (!current?.runs?.length || current.runs[current.runs.length - 1].text.endsWith(' '))) text = text.replace(/^ +/, '');
    if (!text || (current?.type === 'tr' && cellStart === null && !text.trim())) return;
    if (!current) startText();
    current.runs.push({ text, ...currentStyle() });
  };

  let last = 0;
  let m;
  while ((m = TAG_RE.exec(html)) !== null) {
    if (m.index > last) pushText(decodeEntities(html.slice(last, m.index)));
    last = TAG_RE.lastIndex;
    const closing = Boolean(m[1]);
    const tag = m[2].toLowerCase();
    const rawAttrs = m[3];

    switch (tag) {
      case 'p':
      case 'div':
        if (cellStart !== null) pushText(' '); // a table cell is one block
        else if (closing) flushBlock();
        else startText();
        break;
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        if (context[context.length - 1]?.item) { // bold text of its list item
          if (closing) { flushBlock(); styleStack.pop(); } else { startText(); styleStack.push({ ...currentStyle(), bold: true }); }
        } else if (closing) flushBlock();
        else startBlock(tag > 'h4' ? 'h4' : tag);
        break;
      case 'blockquote':
        if (closing) { flushBlock(); context.pop(); }
        else { context.push({ kind: 'blockquote' }); startBlock('blockquote'); }
        break;
      case 'ul':
      case 'ol':
        if (closing) context.pop();
        else context.push({ kind: tag, counter: 0 });
        break;
      case 'li':
        if (closing) {
          flushBlock();
          if (context.length) delete context[context.length - 1].item;
        } else {
          const ctx = context[context.length - 1];
          const depth = Math.max(0, indentLevel() - 1);
          if (ctx && ctx.kind === 'ol') { ctx.counter += 1; startBlock('oli', { n: ctx.counter, indent: depth }); }
          else startBlock('li', { indent: depth });
          if (ctx) ctx.item = { type: current.type, indent: depth, ...(current.n ? { n: current.n } : {}) };
        }
        break;
      case 'table':
        flushBlock();
        break;
      case 'tr':
        if (closing) flushBlock();
        else startBlock('tr', { cells: [], cellRuns: [], header: false });
        break;
      case 'td':
      case 'th':
        if (!current || current.type !== 'tr') break;
        if (closing) {
          if (cellStart === null) break;
          styleStack.pop();
          current.cells.push(current.runs.slice(cellStart).map((r) => r.text).join('').trim());
          current.cellRuns.push(current.runs.slice(cellStart));
          cellStart = null;
        } else {
          if (current.cells.length) current.runs.push({ text: ' | ' });
          if (tag === 'th') current.header = true;
          cellStart = current.runs.length;
          styleStack.push(tag === 'th' ? { ...currentStyle(), bold: true } : { ...currentStyle() });
        }
        break;
      case 'br':
        if (pre) pushText('\n');
        else if (current && current.type === 'tr') pushText(' ');
        else if (current && ['li', 'oli', 'blockquote'].includes(current.type)) {
          // The next line belongs to the same list item or quote.
          const { type, indent, n } = current;
          startBlock(type, { indent, ...(n ? { n } : {}), cont: true });
        } else flushBlock();
        break;
      case 'hr':
        flushBlock();
        blocks.push({ type: 'hr' });
        break;
      case 'b':
      case 'strong':
        if (closing) styleStack.pop();
        else styleStack.push({ ...currentStyle(), bold: true });
        break;
      case 'i':
      case 'em':
        if (closing) styleStack.pop();
        else styleStack.push({ ...currentStyle(), italic: true });
        break;
      case 's':
      case 'del':
        if (closing) styleStack.pop();
        else styleStack.push({ ...currentStyle(), strike: true });
        break;
      case 'pre':
        if (cellStart === null) {
          if (closing) flushBlock();
          else { startText(); current.pre = true; }
          pre = !closing;
        }
        if (closing) styleStack.pop();
        else styleStack.push({ ...currentStyle(), code: true });
        break;
      case 'code':
        if (closing) styleStack.pop();
        else styleStack.push({ ...currentStyle(), code: true });
        break;
      case 'a':
        if (closing) styleStack.pop();
        else {
          const hrefM = HREF_RE.exec(rawAttrs);
          // Decoded like text: "?a=1&amp;b=2" is the link "?a=1&b=2".
          styleStack.push({ ...currentStyle(), href: hrefM ? decodeEntities(hrefM[1] ?? hrefM[2]) : undefined });
        }
        break;
      default:
        // Unrecognized/transparent allowed tags (thead, tbody, span, u, sub, sup):
        // no block or style change.
        break;
    }
  }
  pushText(decodeEntities(html.slice(last)));
  flushBlock();

  return blocks;
}

module.exports = { htmlToBlocks };
