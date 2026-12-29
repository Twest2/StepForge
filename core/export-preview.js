'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const MarkdownIt = require('markdown-it');
const { renderWikiJsHtml } = require('./wikijs-html');
const { escapeHtml } = require('./util');
const { writeSlidesPage } = require('./pptx-preview');
const { writeDocumentPage } = require('./docx-preview');

/**
 * What the Export dialog's live preview shows for an export: { kind, url },
 * or null when there's nothing to show. PDF opens in Chromium's PDF viewer;
 * HTML, GIF and JSON as they are; Word, PowerPoint and Confluence drawn from
 * their own files; Markdown as a page rendered beside it; an image folder as
 * a gallery.
 */
function previewView(file, { format = '', site = 'standard' } = {}) {
  if (!file || !fs.existsSync(file)) return null;
  // A new URL each time, so the frame shows the new file rather than the last one.
  const url = (p) => `${pathToFileURL(p).href}?v=${Date.now()}`;
  if (fs.statSync(file).isDirectory()) {
    const page = writeGalleryPage(file);
    return page ? { kind: 'plain', url: url(page) } : null;
  }
  const ext = path.extname(file).toLowerCase();
  // Pages run only the scripts their CSP allows: Word's layout, exported HTML's own, and contents links (withJumps).
  const page = (p) => ({ kind: 'html', url: url(withJumps(p)) });
  if (ext === '.pdf') return { kind: 'pdf', url: `${url(file)}#toolbar=0&navpanes=0&view=FitH` };
  if (ext === '.html') {
    const copy = path.join(path.dirname(file), 'preview-page.html');
    writePage(copy, fs.readFileSync(file, 'utf8'), path.dirname(file));
    return page(copy);
  }
  if (ext === '.gif' || ext === '.json') return { kind: 'plain', url: url(file) };
  if (ext === '.md') return page(writeMarkdownPage(file, { site }));
  if (ext === '.pptx') return page(writeSlidesPage(file));
  if (ext === '.docx') return page(writeDocumentPage(file, { mode: format === 'confluence' ? 'confluence' : 'word' }));
  return null;
}

// A sandboxed frame can't follow a #link within a file on disk (it would be a
// new load from file:), so contents and step links scroll to their target here.
const JUMP_SCRIPT = "document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href^=\"#\"]');if(!a)return;e.preventDefault();var el=document.getElementById(decodeURIComponent(a.getAttribute('href').slice(1)));if(el)el.scrollIntoView();});";
const JUMP_HASH = `'sha256-${crypto.createHash('sha256').update(JUMP_SCRIPT).digest('base64')}'`;

/** Add the link script to a preview page, allowed by its hash where the page's CSP has no script-src yet. */
function withJumps(page) {
  const html = fs.readFileSync(page, 'utf8')
    .replace(/(<meta http-equiv="Content-Security-Policy" content="(?![^"]*script-src)[^"]*)"/, `$1; script-src ${JUMP_HASH}"`);
  const at = html.lastIndexOf('</body>');
  fs.writeFileSync(page, at < 0 ? `${html}<script>${JUMP_SCRIPT}</script>` : `${html.slice(0, at)}<script>${JUMP_SCRIPT}</script>${html.slice(at)}`);
  return page;
}

/** A page of a folder's images (the image bundle), beside the folder; null when it has none. */
function writeGalleryPage(dir) {
  const images = fs.readdirSync(dir).filter((name) => /\.(png|gif|jpe?g|webp)$/i.test(name)).sort();
  if (!images.length) return null;
  const page = path.join(path.dirname(dir), 'preview-gallery.html');
  const folder = encodeURI(path.basename(dir));
  writePage(page, `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
body { margin: 0; padding: 24px; font: 13px/1.5 system-ui, sans-serif; color: #1f2328; background: #fff; }
figure { margin: 0 auto 28px; max-width: 900px; }
img { display: block; max-width: 100%; height: auto; border: 1px solid #d0d7de; border-radius: 6px; }
figcaption { margin-top: 6px; color: #57606a; }
</style></head><body>
${images.map((name) => `<figure><img src="${folder}/${encodeURI(name)}" alt=""><figcaption>${escapeHtml(name)}</figcaption></figure>`).join('\n')}
</body></html>
`, path.dirname(dir));
  return page;
}

const MIME = { '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/**
 * Write a preview page with its images (paths relative to `dir`) inlined: the
 * sandboxed preview frame can't load files from disk itself.
 */
function writePage(page, html, dir = path.dirname(page)) {
  fs.writeFileSync(page, html.replace(/<img src="([^"]+)"/g, (m, src) => {
    let file;
    try { file = path.resolve(dir, decodeURI(src)); } catch { return m; }
    const type = MIME[path.extname(file).toLowerCase()];
    if (!type || path.relative(dir, file).startsWith('..') || !fs.existsSync(file)) return m;
    return `<img src="data:${type};base64,${fs.readFileSync(file).toString('base64')}"`;
  }));
}


// Wiki.js shows an icon in a callout's thick edge (Material Design Icons: information, check-circle, alert, alert-circle).
const WIKIJS_ICONS = {
  info: 'M13,9H11V7H13M13,17H11V11H13M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z',
  tip: 'M12 2C6.5 2 2 6.5 2 12S6.5 22 12 22 22 17.5 22 12 17.5 2 12 2M10 17L5 12L6.41 10.59L10 14.17L17.59 6.58L19 8L10 17Z',
  warn: 'M13,14H11V10H13M13,18H11V16H13M1,21H23L12,2L1,21Z',
  danger: 'M13,13H11V7H13M13,17H11V15H13M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z',
};

/**
 * The look of each site a Markdown export is written for (the Export
 * dialog's "Write for", and Wiki.js): its text, headings and callouts, after
 * each site's default theme. `base` is GitHub's, which GitLab, Gitea and most
 * viewers resemble; Standard and Azure DevOps callouts carry their own styles.
 */
const SITE_CSS = {
  base: `body { margin: 0 auto; max-width: 1012px; padding: 32px 40px; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; color: #1f2328; background: #fff; }
img { max-width: 100%; height: auto; }
a { color: #0969da; }
pre { background: #f6f8fa; padding: 16px; border-radius: 6px; overflow: auto; font-size: 85%; line-height: 1.45; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 85%; }
pre code { font-size: 100%; }
table { border-collapse: collapse; } th, td { border: 1px solid #d1d9e0; padding: 6px 13px; } th { font-weight: 600; } tr:nth-child(2n) { background: #f6f8fa; }
blockquote { margin: 0; padding: 0 1em; border-left: .25em solid #d1d9e0; color: #59636e; }
h1, h2 { border-bottom: 1px solid #d1d9e0; padding-bottom: .3em; font-weight: 600; } h1 { font-size: 2em; } h2 { font-size: 1.5em; } h3 { font-size: 1.25em; font-weight: 600; }
.callout { margin: 16px 0; padding: 8px 16px; border-left: .25em solid; color: inherit; }
.callout > :first-child { margin-top: 0; } .callout > :last-child { margin-bottom: 0; }
.callout p { margin: 4px 0; } .callout-label { font-weight: 500; }
.callout.info { border-color: #0969da; } .callout.info .callout-label { color: #0969da; }
.callout.tip { border-color: #1a7f37; } .callout.tip .callout-label { color: #1a7f37; }
.callout.warn { border-color: #9a6700; } .callout.warn .callout-label { color: #9a6700; }
.callout.danger { border-color: #8250df; } .callout.danger .callout-label { color: #8250df; }`,
  azure: `body { font: 14px/1.6 "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", sans-serif; color: rgba(0,0,0,.9); max-width: none; }
h1, h2 { border: 0; } a { color: #0078d4; }`,
  obsidian: `body { max-width: 700px; font: 16px/1.5 Inter, -apple-system, "Segoe UI", sans-serif; color: #222; }
h1, h2 { border: 0; padding: 0; } h1 { font-size: 1.802em; font-weight: 700; } h2 { font-size: 1.602em; } a { color: #8a5cf5; }
.callout { border: 0; border-radius: 4px; padding: 12px 12px 12px 24px; }
.callout-label { font-weight: 600; }
.callout.info { background: rgba(8,109,221,.1); } .callout.info .callout-label { color: #086ddd; }
.callout.tip { background: rgba(0,191,188,.1); } .callout.tip .callout-label { color: #00a8a5; }
.callout.warn { background: rgba(236,117,0,.1); } .callout.warn .callout-label { color: #ec7500; }
.callout.danger { background: rgba(233,49,71,.1); } .callout.danger .callout-label { color: #e93147; }
.callout.example { background: rgba(120,82,238,.1); } .callout.example .callout-label { color: #7852ee; }`,
  mkdocs: `body { max-width: 61rem; font: 16px/1.6 Roboto, -apple-system, "Helvetica Neue", Arial, sans-serif; color: rgba(0,0,0,.87); }
h1, h2 { border: 0; padding: 0; font-weight: 300; color: rgba(0,0,0,.54); } h1 { font-size: 2em; letter-spacing: -.01em; } h2 { font-size: 1.5625em; font-weight: 400; color: inherit; }
a { color: #4051b5; } pre { background: #f5f5f5; border-radius: .1rem; }
.callout { border: .075rem solid; border-left-width: .2rem; border-radius: .2rem; padding: 0 .75rem .6rem; font-size: .8em; box-shadow: 0 .2rem .5rem rgba(0,0,0,.05), 0 0 .05rem rgba(0,0,0,.1); }
.callout-label { margin: 0 -.75rem .6rem !important; padding: .5rem .75rem; font-weight: 700; color: inherit !important; }
.callout.info { border-color: #448aff; } .callout.info .callout-label { background: rgba(68,138,255,.1); }
.callout.tip { border-color: #00bfa5; } .callout.tip .callout-label { background: rgba(0,191,165,.1); }
.callout.warn { border-color: #ff9100; } .callout.warn .callout-label { background: rgba(255,145,0,.1); }
.callout.danger { border-color: #ff1744; } .callout.danger .callout-label { background: rgba(255,23,68,.1); }`,
  docusaurus: `body { max-width: 800px; font: 16px/1.65 system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, "Noto Sans", sans-serif; color: #1c1e21; }
h1, h2 { border: 0; padding: 0; font-weight: 700; } h1 { font-size: 3rem; line-height: 1.25; } h2 { font-size: 2rem; } a { color: #2e8555; }
.callout { border-left: 5px solid; border-radius: .4rem; padding: 1rem; }
.callout-label { text-transform: uppercase; font-size: .875rem; font-weight: 700; margin-bottom: .3rem !important; color: inherit !important; }
.callout.info { border-color: #4cb3d4; background: #eef9fd; color: #193c47; }
.callout.tip { border-color: #009400; background: #e6f6e6; color: #003100; }
.callout.warn { border-color: #e6a700; background: #fff8e6; color: #4d3800; }
.callout.danger { border-color: #e13238; background: #ffebec; color: #4b1113; }`,
  wikijs: `body { max-width: none; font: 14px/1.6 Roboto, -apple-system, "Segoe UI", sans-serif; color: rgba(0,0,0,.87); }
h1, h2 { border: 0; color: #1565c0; font-weight: 500; } h1 { font-size: 2em; } h2 { font-size: 1.5em; } h3 { color: #1976d2; font-weight: 500; }
a { color: #1976d2; }
.callout { border-left: 55px solid; border-radius: 7px; padding: 1rem; box-shadow: inset 0 0 0 1px rgba(0,0,0,.04); }
.callout.info { border-color: #2196f3; background: #e3f2fd; color: #0d47a1; }
.callout.tip { border-color: #4caf50; background: #e8f5e9; color: #1b5e20; }
.callout.warn { border-color: #ff9800; background: #fff3e0; color: #e65100; }
.callout.danger { border-color: #f44336; background: #ffebee; color: #b71c1c; }
.callout { position: relative; }
.callout::before { content: ''; position: absolute; left: -55px; top: 0; bottom: 0; width: 55px; background: center / 24px no-repeat; }
${Object.entries(WIKIJS_ICONS).map(([kind, svgPath]) => `.callout.${kind}::before { background-image: url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path fill='#fff' d='${svgPath}'/></svg>`)}"); }`).join('\n')}`,
};

const md = new MarkdownIt({ html: true, linkify: false });
const mdBreaks = new MarkdownIt({ html: true, linkify: false, breaks: true });

// Callout kinds in each site's own words, as the colors the PDF uses.
const CALLOUT_KIND = {
  note: 'info', info: 'info', tip: 'tip', success: 'tip', warning: 'warn', caution: 'warn', important: 'danger', danger: 'danger', error: 'danger',
};
const calloutDiv = (kind, label, body) => `<div class="callout ${CALLOUT_KIND[kind.toLowerCase()] || 'info'}"><p class="callout-label">${escapeHtml(label)}</p>\n\n${body}\n\n</div>\n\n`;
const capitalize = (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/**
 * Callouts as the site would show them: MkDocs (!!! tip "Title"), Docusaurus
 * (:::tip[Title]) and Wiki.js ({.is-success} after a quote) before
 * rendering, GitHub alerts (> [!TIP]) after.
 */
function calloutsBefore(text) {
  return text
    .replace(/^!!! (\w+)(?: "([^"]*)")?\n((?:(?: {4}.*)?\n)*)/gm, (m, kind, title, body) => calloutDiv(kind, title || capitalize(kind), body.replace(/^ {4}/gm, '').trim()))
    .replace(/^:::(\w+)(?:\[((?:\\.|[^\]])*)\])?\n([\s\S]*?)\n:::[ \t]*$/gm, (m, kind, title, body) => calloutDiv(kind, title ? title.replace(/\\(.)/g, '$1') : capitalize(kind), body.trim()))
    // Wiki.js: a quote, then {.is-warning} on the line after it.
    .replace(/^((?:>.*\n)+)\{\.is-(info|success|warning|danger)\}[ \t]*$/gm, (m, quote, kind) => `<div class="callout ${CALLOUT_KIND[kind]}">\n\n${quote.replace(/^> ?/gm, '').trim()}\n\n</div>\n\n`);
}
/** Apply `fn` to the Markdown outside fenced code blocks; code examples stay as written. */
function outsideCode(text, fn) {
  const blocks = [];
  const held = text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n(?:[^\n]*\n)*? {0,3}\1[`~]*[ \t]*$|^ {0,3}(?:`{3,}|~{3,})[\s\S]*/gm, (m) => `\u0000${blocks.push(m) - 1}\u0000`);
  return fn(held).replace(/\u0000(\d+)\u0000/g, (m, i) => blocks[Number(i)]);
}
function calloutsAfter(html) {
  return html
    .replace(/<blockquote>\s*<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/g, (m, kind) => `<blockquote class="callout ${CALLOUT_KIND[kind.toLowerCase()]}"><p class="callout-label">${capitalize(kind)}</p><p>`)
    // Obsidian's titled example callout, which its export uses for Important.
    .replace(/<blockquote>\s*<p>\[!example\] ([^<\n]+)/g, (m, title) => `<blockquote class="callout example"><p class="callout-label">${title.trim()}</p><p>`);
}

/** The Markdown export as a plain web page beside it (preview.html), for the preview only. */
function writeMarkdownPage(file, { site = 'standard' } = {}) {
  // Front matter is for the site, not the page.
  const text = outsideCode(fs.readFileSync(file, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, ''), (prose) => calloutsBefore(prose
    // ![alt](src =800x), the size Wiki.js and Azure DevOps read.
    .replace(/!\[([^\]]*)\]\(([^)\s]+) =(\d+)x\)/g, (m, alt, src, width) => `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" width="${width}">`)));
  // Wiki.js and Obsidian keep single line breaks by default; GitHub, MkDocs and Docusaurus join the lines.
  const body = calloutsAfter(site === 'wikijs' ? renderWikiJsHtml(text) : (site === 'obsidian' ? mdBreaks : md).render(text));
  const page = path.join(path.dirname(file), 'preview.html');
  writePage(page, `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
${SITE_CSS.base}
${SITE_CSS[site] || ''}
</style></head><body>
${body}
</body></html>
`);
  return page;
}

/**
 * True for the URLs a preview frame may load: files in the app's preview
 * folders (temp/preview-*), and the built-in PDF viewer they open in.
 */
function previewFrameAllowed(url, tempDir) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol === 'chrome-extension:') return parsed.hostname === PDF_VIEWER_ID;
  if (parsed.protocol !== 'file:') return false;
  parsed.search = '';
  parsed.hash = '';
  let file;
  try { file = fileURLToPath(parsed); } catch { return false; }
  const rel = path.relative(path.resolve(tempDir), path.resolve(file));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel) && rel.split(path.sep)[0].startsWith('preview-');
}

// Chromium's built-in PDF viewer extension, the same id in every Electron.
const PDF_VIEWER_ID = 'mhjfbmdgcfjbbpaeojofohoefgiehjai';

module.exports = { previewView, previewFrameAllowed, writeMarkdownPage, calloutsBefore, calloutsAfter };
