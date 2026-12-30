'use strict';

const MarkdownIt = require('markdown-it');

/*
 * Wiki.js 3 renders a page in the author's browser and stores the HTML it is
 * sent, so publishing sends HTML beside the Markdown. This covers what
 * exporters/wikijs.js writes; the wiki sanitizes the result, and renders the
 * Markdown itself when someone edits the page there.
 */

const SIZED_IMAGE = /!\[((?:\\.|[^\]\\])*)\]\(([^)\s]+) =(\d+)x\)/y;

/** ![alt](src =800x): a width on an image. */
function sizedImage(state, silent) {
  SIZED_IMAGE.lastIndex = state.pos;
  const match = SIZED_IMAGE.exec(state.src);
  // Kept here: parsing the alt text below can run this rule again.
  const end = SIZED_IMAGE.lastIndex;
  if (!match || end > state.posMax) return false;
  const src = state.md.normalizeLink(match[2]);
  if (!state.md.validateLink(src)) return false;
  if (!silent) {
    const token = state.push('image', 'img', 0);
    token.attrs = [['src', src], ['alt', ''], ['width', match[3]]];
    token.content = match[1];
    token.children = [];
    state.md.inline.parse(match[1], state.md, state.env, token.children);
  }
  state.pos = end;
  return true;
}

/** `## Title {#step-1}` gives a heading its id, and `{.is-info}` after a quote makes it a callout. */
function blockAttributes(state) {
  const { tokens } = state;
  const removed = new Set();
  const quotes = [];
  let lastQuote = null;
  tokens.forEach((token, i) => {
    if (token.type === 'blockquote_open') quotes.push(token);
    else if (token.type === 'blockquote_close') lastQuote = { token: quotes.pop(), end: i };
    if (token.type !== 'inline') return;
    if (tokens[i - 1].type === 'heading_open') {
      token.content = token.content.replace(/ \{#([\w-]+)\}$/, (m, id) => { tokens[i - 1].attrSet('id', id); return ''; });
      return;
    }
    const match = /(?:^|\n)\{\.(is-(?:info|success|warning|danger))\}$/.exec(token.content);
    // Right after the quote's text the line belongs to it; after a list or code in the quote it stands alone.
    const quote = quotes[0] || (lastQuote?.end === i - 2 ? lastQuote.token : null);
    if (!match || !quote) return;
    quote.attrJoin('class', match[1]);
    token.content = token.content.slice(0, match.index);
    if (!token.content && tokens[i - 1].type === 'paragraph_open') for (const at of [i - 1, i, i + 1]) removed.add(at);
  });
  state.tokens = tokens.filter((token, i) => !removed.has(i));
}

// Wiki.js keeps single line breaks by default.
const md = new MarkdownIt({ html: true, linkify: false, breaks: true });
md.inline.ruler.before('image', 'wikijs_sized_image', sizedImage);
md.core.ruler.after('block', 'wikijs_attributes', blockAttributes);

/** A Wiki.js page's Markdown as HTML. */
function renderWikiJsHtml(markdown) {
  return md.render(markdown);
}

/** The same, with images at the address Wiki.js 3 serves uploads from: /guides/a.png is /_files/guides/a.png. */
function renderWikiJs3Page(markdown) {
  return renderWikiJsHtml(markdown).replace(/(<img src=")\/(?![/_])/g, '$1/_files/');
}

module.exports = { renderWikiJsHtml, renderWikiJs3Page };
