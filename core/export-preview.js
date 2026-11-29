'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const MarkdownIt = require('markdown-it');
const { escapeHtml } = require('./util');

/**
 * What the Export dialog's live preview shows for an export: { kind, url },
 * or null for formats only their own app can show (Word, PowerPoint, folder
 * exports). PDF opens in Chromium's PDF viewer; HTML, GIF and JSON as they
 * are; Markdown as a page rendered beside it, since a .md file has no look of
 * its own.
 */
function previewView(file) {
  if (!file || !fs.existsSync(file)) return null;
  // A new URL each time, so the frame shows the new file rather than the last one.
  const url = (p) => `${pathToFileURL(p).href}?v=${Date.now()}`;
  if (fs.statSync(file).isDirectory()) {
    const page = writeGalleryPage(file);
    return page ? { kind: 'plain', url: url(page) } : null;
  }
  const ext = path.extname(file).toLowerCase();
  if (ext === '.pdf') return { kind: 'pdf', url: `${url(file)}#toolbar=0&navpanes=0&view=FitH` };
  if (ext === '.html') return { kind: 'html', url: url(file) };
  if (ext === '.gif' || ext === '.json') return { kind: 'plain', url: url(file) };
  if (ext === '.md') return { kind: 'plain', url: url(writeMarkdownPage(file)) };
  return null;
}

/**
 * Formats no frame can show, previewed as a close relative instead: Word and
 * PowerPoint as a PDF, Confluence as a web page. Their own options that the
 * relative has too carry over; `note` says what is shown.
 */
const STAND_INS = {
  docx: { format: 'pdf', options: { includeImages: 'includeImages', includeToc: 'includeToc' }, note: 'Shown as a PDF. Word’s own layout differs a little.' },
  pptx: { format: 'pdf', options: { includeImages: 'includeImages', includeToc: 'includeToc', titleSlide: 'includeCover' }, note: 'Shown as a PDF. PowerPoint puts each step on its own slide.' },
  confluence: { format: 'html-simple', options: { includeImages: 'includeImages' }, note: 'Shown as a web page, close to how Confluence shows it.' },
};

/** { format, options, note } to preview `format` with, or null when it shows as itself. */
function standIn(format, options = {}) {
  const entry = STAND_INS[format];
  if (!entry) return null;
  const mapped = {};
  for (const [from, to] of Object.entries(entry.options)) if (options[from] !== undefined) mapped[to] = options[from];
  return { format: entry.format, options: mapped, note: entry.note };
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

const md = new MarkdownIt({ html: true, linkify: false });

// Callout kinds in each site's own words, as the colors the PDF uses.
const CALLOUT_KIND = {
  note: 'info', info: 'info', tip: 'tip', success: 'tip', warning: 'warn', caution: 'warn', important: 'danger', danger: 'danger', error: 'danger',
};
const calloutDiv = (kind, label, body) => `<div class="callout ${CALLOUT_KIND[kind.toLowerCase()] || 'info'}"><p class="callout-label">${escapeHtml(label)}</p>\n\n${body}\n\n</div>\n`;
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
    .replace(/^((?:>.*\n)+)\{\.is-(info|success|warning|danger)\}[ \t]*$/gm, (m, quote, kind) => `<div class="callout ${CALLOUT_KIND[kind]}">\n\n${quote.replace(/^> ?/gm, '').trim()}\n\n</div>\n`);
}
function calloutsAfter(html) {
  return html
    .replace(/<blockquote>\s*<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/g, (m, kind) => `<blockquote class="callout ${CALLOUT_KIND[kind.toLowerCase()]}"><p class="callout-label">${capitalize(kind)}</p><p>`);
}

/** The Markdown export as a plain web page beside it (preview.html), for the preview only. */
function writeMarkdownPage(file) {
  const text = fs.readFileSync(file, 'utf8')
    // Front matter is for the site, not the page.
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    // ![alt](src =800x), the size Wiki.js and Azure DevOps read.
    .replace(/!\[([^\]]*)\]\(([^)\s]+) =(\d+)x\)/g, (m, alt, src, width) => `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" width="${width}">`);
  const body = calloutsAfter(md.render(calloutsBefore(text)));
  const page = path.join(path.dirname(file), 'preview.html');
  writePage(page, `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
body { margin: 0 auto; max-width: 1100px; padding: 32px 40px; font: 15px/1.6 system-ui, sans-serif; color: #1f2328; background: #fff; }
img { max-width: 100%; height: auto; }
pre { background: #f6f8fa; padding: 12px 14px; border-radius: 6px; overflow: auto; }
code { font-family: ui-monospace, monospace; font-size: 13px; }
table { border-collapse: collapse; } th, td { border: 1px solid #d0d7de; padding: 6px 12px; }
blockquote { margin: 0; padding: 0 14px; border-left: 4px solid #d0d7de; color: #57606a; }
h1, h2 { border-bottom: 1px solid #d8dee4; padding-bottom: .3em; }
.callout { margin: 16px 0; padding: 10px 14px; border-left: 4px solid; border-radius: 6px; color: #1f2328; }
.callout > :first-child { margin-top: 0; } .callout > :last-child { margin-bottom: 0; }
.callout p { margin: 4px 0; } .callout-label { font-weight: 700; }
.callout.info { border-color: #3b82f6; background: #eff6ff; } .callout.info .callout-label { color: #1d4ed8; }
.callout.tip { border-color: #10b981; background: #ecfdf5; } .callout.tip .callout-label { color: #047857; }
.callout.warn { border-color: #f59e0b; background: #fffbeb; } .callout.warn .callout-label { color: #b45309; }
.callout.danger { border-color: #ef4444; background: #fef2f2; } .callout.danger .callout-label { color: #b91c1c; }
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

module.exports = { previewView, previewFrameAllowed, writeMarkdownPage, standIn, calloutsBefore, calloutsAfter };
