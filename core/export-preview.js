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
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return null;
  const ext = path.extname(file).toLowerCase();
  // A new URL each time, so the frame shows the new file rather than the last one.
  const url = (p) => `${pathToFileURL(p).href}?v=${Date.now()}`;
  if (ext === '.pdf') return { kind: 'pdf', url: `${url(file)}#toolbar=0&navpanes=0&view=FitH` };
  if (ext === '.html') return { kind: 'html', url: url(file) };
  if (ext === '.gif' || ext === '.json') return { kind: 'plain', url: url(file) };
  if (ext === '.md') return { kind: 'plain', url: url(writeMarkdownPage(file)) };
  return null;
}

const md = new MarkdownIt({ html: true, linkify: false });

/** The Markdown export as a plain web page beside it (preview.html), for the preview only. */
function writeMarkdownPage(file) {
  const text = fs.readFileSync(file, 'utf8')
    // Front matter is for the site, not the page.
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    // ![alt](src =800x), the size Wiki.js and Azure DevOps read.
    .replace(/!\[([^\]]*)\]\(([^)\s]+) =(\d+)x\)/g, (m, alt, src, width) => `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" width="${width}">`);
  const page = path.join(path.dirname(file), 'preview.html');
  fs.writeFileSync(page, `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; style-src 'unsafe-inline'">
<style>
body { margin: 0 auto; max-width: 1100px; padding: 32px 40px; font: 15px/1.6 system-ui, sans-serif; color: #1f2328; background: #fff; }
img { max-width: 100%; height: auto; }
pre { background: #f6f8fa; padding: 12px 14px; border-radius: 6px; overflow: auto; }
code { font-family: ui-monospace, monospace; font-size: 13px; }
table { border-collapse: collapse; } th, td { border: 1px solid #d0d7de; padding: 6px 12px; }
blockquote { margin: 0; padding: 0 14px; border-left: 4px solid #d0d7de; color: #57606a; }
h1, h2 { border-bottom: 1px solid #d8dee4; padding-bottom: .3em; }
</style></head><body>
${md.render(text)}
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

module.exports = { previewView, previewFrameAllowed, writeMarkdownPage };
