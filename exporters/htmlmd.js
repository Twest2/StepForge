'use strict';

const { decodeEntities } = require('../core/util');

/**
 * Convert sanitized description HTML fragments to Markdown. Handles the tags
 * the sanitizer allows; anything unexpected degrades to its text content.
 */

function htmlToMarkdown(html) {
  if (!html) return '';
  return decodeEntities(tidy(convert(String(html)))).trim();
}

// Stands for a hard line break ("  " at the end of a line) until the text is tidied.
const HARD_BREAK = '\u0002';

/**
 * Description HTML as Markdown for an exported file, where it has to show as
 * it does in StepForge: literal text that reads as Markdown or HTML is
 * escaped, and line breaks stay. (htmlToMarkdown is for text edited in
 * StepForge, whose own Markdown has no escapes.) `pythonMarkdown` writes what
 * MkDocs' Python-Markdown needs: four-space nesting and code indented inside lists.
 */
function exportMarkdownText(html, { pythonMarkdown = false } = {}) {
  if (!html) return '';
  let source = escapeText(String(html))
    .replace(/<pre>[\s\S]*?<\/pre>/gi, (code) => code.replace(/<br\s*\/?>/gi, '\n').replace(/\n(?=(<\/code>)?\s*<\/pre>$)/i, ''))
    .replace(/<br\s*\/?>(?=\s*<\/(?:p|div|li|h\d)>)/gi, '')
    .replace(/(?<![ \t])[ \t]*<br\s*\/?>\s*/gi, `${HARD_BREAK}<br>`)
    .replace(/<(\/?)(sub|sup|kbd)>/gi, '&lt;$1$2&gt;');
  if (pythonMarkdown) {
    source = source
      .replace(/<(\/?)(?:s|del)>/gi, '&lt;$1del&gt;') // it has no ~~strikethrough~~
      .replace(/<\/(ul|ol)>\s*(?=<(?:ul|ol)>)/gi, '$&<p>&lt;!-- --&gt;</p>'); // or it joins the two lists
  }
  return decodeEntities(tidy(convert(source, { pythonMarkdown }))).trim().replaceAll(HARD_BREAK, '  ');
}

/** Escape the text outside code that Markdown would read as formatting or HTML (still entity-encoded, see stripTags). */
function escapeText(html) {
  let code = 0;
  let lineStart = true;
  return html.split(/(<[^>]+>)/).map((part, i) => {
    if (i % 2) {
      const [, closing, tag] = /^<(\/?)([a-z0-9]+)/i.exec(part) || [];
      if (/^(code|pre)$/i.test(tag)) code += closing ? -1 : 1;
      else if (!/^(a|b|strong|i|em|u|s|del|ins|mark|span|sub|sup|kbd)$/i.test(tag)) lineStart = true;
      return part;
    }
    if (code > 0 || !part) { if (part) lineStart = false; return part; }
    const text = part
      .replace(/&amp;(?=#?\w+;)/g, '&amp;amp;')
      .replace(/&lt;/g, '&amp;lt;')
      .replace(/\\(?=[!-/:-@[-`{-~]|$)|[`*[\]]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&')
      .replace(/(?<=\S)~/g, '&amp;#126;'); // Python-Markdown would show a backslash here
    const first = lineStart;
    if (part.trim()) lineStart = false;
    return first ? text
      .replace(/^(\s*)(#{1,6}(?=\s|$)|[-+](?=\s|$)|-{2,}\s*$|&gt;)/, '$1\\$2')
      .replace(/^(\s*)=(?==*\s*$)/, '$1&amp;#61;')
      .replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2') : text;
  }).join('');
}

/**
 * Fenced code as indented code, for places Python-Markdown reads no fences
 * (lists, quotes and admonitions). The comment ends a list the code comes after.
 */
function indentFences(md, comment = '<!-- -->') {
  const out = [];
  let fence = null;
  for (const line of md.split('\n')) {
    if (fence) {
      if (line === fence) { fence = null; out.push(''); } else out.push(line && `    ${line}`);
      continue;
    }
    fence = /^`{3,}/.exec(line)?.[0] || null;
    if (!fence) { out.push(line); continue; }
    const before = out.findLast((l) => l.trim()) || '';
    out.push('', ...(/^\s*([-*]|\d+\.) |^ {4}/.test(before) ? [comment, ''] : []));
  }
  return out.join('\n');
}

const tidy = (md) => collapseBlankLines(md.replace(/(?<![ \t])[ \t]+\n/g, '\n'));

/** A fenced code block whose fence is longer than any backtick run in the code, so the code can't close it. */
function codeFence(code, language = '') {
  const fence = '`'.repeat(Math.max(3, ...[...String(code).matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}${language}\n${code}\n${fence}`;
}

/** Runs of blank lines become one, except inside fenced code, which keeps its exact lines. */
function collapseBlankLines(md) {
  let fence = null;
  let blank = false;
  return md.split('\n').filter((line) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      blank = false;
      return true;
    }
    if (marker) fence = marker[1];
    const keep = !(blank && line === '');
    blank = line === '';
    return keep;
  }).join('\n');
}

// Innermost first, so nested quotes and lists keep their structure.
const INNER_QUOTE = /<blockquote>((?:(?!<\/?blockquote>)[\s\S])*?)<\/blockquote>/i;
const INNER_LIST = /<(ul|ol)>((?:(?!<\/?(?:ul|ol)>)[\s\S])*?)<\/\1>/i;

/** Markdown with entities still encoded (see stripTags). */
function convert(html, options = {}) {
  let out = html;

  // tables first (their inner tags would otherwise be consumed)
  out = out.replace(/<table>([\s\S]*?)<\/table>/gi, (m, body) => tableToMd(body, options));

  // A quote's contents are converted on their own, then every line gets "> ".
  while (INNER_QUOTE.test(out)) {
    out = out.replace(INNER_QUOTE, (m, q) => {
      let inner = tidy(convert(q, options)).trim();
      if (options.pythonMarkdown) inner = indentFences(inner, '&lt;!-- --&gt;').trim();
      return `\n${inner.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}\n`;
    });
  }

  out = out
    .replace(/<pre>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (m, code) => `\n${codeFence(code)}\n`)
    .replace(/<pre>([\s\S]*?)<\/pre>/gi, (m, code) => `\n${codeFence(code)}\n`)
    .replace(/<h([1-6])>([\s\S]*?)<\/h\1>/gi, (m, level, text) => `\n${'#'.repeat(level)} ${text}\n`)
    .replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(i|em)>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<u>([\s\S]*?)<\/u>/gi, '$1')
    .replace(/<s>([\s\S]*?)<\/s>/gi, '~~$1~~')
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    .replace(/<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href, label) => {
      if (href.startsWith('step:')) return `[${stripTags(label)}](#step-${href.slice(5)})`;
      return `[${stripTags(label)}](${href})`;
    })
    .replace(/<a[^>]*>([\s\S]*?)<\/a>/gi, '$1');

  // lists
  while (INNER_LIST.test(out)) {
    out = out.replace(INNER_LIST, (m, tag, body) => listToMd(body, tag.toLowerCase() === 'ol', options));
  }

  out = out
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n---\n')
    .replace(/<p>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<div>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  return out;
}

function listToMd(body, ordered, { pythonMarkdown = false } = {}) {
  let i = 0;
  const items = [];
  for (const m of body.matchAll(/<li>([\s\S]*?)<\/li>/gi)) {
    i += 1;
    const marker = ordered ? `${i}. ` : '- ';
    // A nested list is already Markdown text here; indent it under its item.
    let text = stripTags(m[1].replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p>/gi, '\n\n').replace(/<\/?p>/gi, '\n')).trim();
    const hasCode = /^`{3,}/m.test(text);
    if (hasCode && pythonMarkdown) text = indentFences(`\n${text}`, '&lt;!-- --&gt;').trim();
    // Blank lines are dropped to keep the list tight, unless they belong to code.
    const lines = text.split('\n').filter((line) => hasCode || line.trim());
    const pad = ' '.repeat(pythonMarkdown ? 4 : marker.length);
    items.push(`${marker}${(lines.shift() || '').trim()}`, ...lines.map((line) => (line ? pad + line : '')), ...(hasCode && pythonMarkdown ? [''] : []));
  }
  return `\n${items.join('\n')}\n`;
}

function tableToMd(body, options) {
  const rows = [];
  for (const rowM of body.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
    const cells = [];
    for (const cellM of rowM[1].matchAll(/<(td|th)[^>]*>([\s\S]*?)<\/\1>/gi)) {
      cells.push(convert(cellM[2], options).replaceAll(HARD_BREAK, '').trim().replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|'));
    }
    rows.push(cells);
  }
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r) => { while (r.length < width) r.push(''); return r; };
  const lines = [`| ${pad(rows[0]).join(' | ')} |`, `|${' --- |'.repeat(width)}`];
  for (const row of rows.slice(1)) lines.push(`| ${pad(row).join(' | ')} |`);
  return `\n${lines.join('\n')}\n`;
}

// Entities stay encoded until htmlToMarkdown's final decode, so escaped text
// such as `&lt;b&gt;` is never mistaken for a tag and decoded only once.
function stripTags(html) {
  return String(html).replace(/<[^>]+>/g, '');
}

module.exports = { htmlToMarkdown, exportMarkdownText, indentFences, codeFence, collapseBlankLines };
