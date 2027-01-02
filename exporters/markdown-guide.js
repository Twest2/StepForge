'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { escapeHtml } = require('../core/util');
const { guideSlug, imagesDirName, writeStepImages, LEVEL_LABEL, levelLabel, stepContentGroups, codeBlockText, flowchartImageKey, flowchartAlt, stepLinkText, goToParts } = require('./common');
const { exportText, stepHeading } = require('../core/export-text');
const { markdownFenceLanguage } = require('../core/code-highlight');
const { exportMarkdownText, indentFences, codeFence, collapseBlankLines } = require('./htmlmd');
const markdownDescription = require('../core/markdown-description');
const { sanitizeHtml } = require('../core/sanitize');
const { tocEntries, guideMetaLines, guideSummary } = require('./document-layout');
const { scaledPng } = require('./branding');

const DEFAULT_TEMPLATE = {
  toc: true,
  includeImages: true,
  target: 'standard', // standard | github | azure | mkdocs | docusaurus
  imageMaxWidth: 800, // where the target can size images; 0 = natural size
};

const WIKIJS_CALLOUT_CLASS = {
  info: 'is-info',
  success: 'is-success',
  warn: 'is-warning',
  error: 'is-danger',
};

// MkDocs (admonition extension) and Docusaurus admonition types.
const MKDOCS_KIND = { info: 'note', success: 'tip', warn: 'warning', error: 'danger' };
const DOCUSAURUS_KIND = { info: 'info', success: 'tip', warn: 'warning', error: 'danger' };

const HTML_CALLOUT_THEME = {
  info: { border: '#2563eb', fg: '#1d4ed8', kind: 'note' },
  success: { border: '#10b981', fg: '#047857', kind: 'tip' },
  warn: { border: '#f59e0b', fg: '#b45309', kind: 'warning' },
  error: { border: '#ef4444', fg: '#b91c1c', kind: 'important' },
};

/** Alt text inside ![…]: backslash-escape what would end it early or read as markup. */
function markdownAlt(text) {
  return String(text || '').replace(/[\\[\]]/g, '\\$&').replace(/</g, '&lt;');
}

/**
 * A title used as link text: a [ or ] without its partner would break the
 * link, so only those are escaped. Code spans and existing escapes stay as they are.
 */
function escapeUnmatchedBrackets(text) {
  const open = [];
  const unmatched = new Set();
  for (const m of text.matchAll(/\\.|(`+)(?:[\s\S]*?[^`])?\1(?!`)|`+|[[\]]/g)) {
    if (m[0] === '[') open.push(m.index);
    else if (m[0] === ']' && open.pop() === undefined) unmatched.add(m.index);
  }
  for (const index of open) unmatched.add(index);
  return text.replace(/[[\]]/g, (bracket, index) => (unmatched.has(index) ? `\\${bracket}` : bracket));
}

function anchorFor(step) {
  return `step-${step.number.replace(/\./g, '-')}`;
}

function quoteBody(text) {
  return text ? text.replace(/\n/g, '\n> ') : '';
}

/**
 * A description written in Markdown, as written: step links point at the
 * step's heading, and active HTML (scripts, styles, frames) is left out.
 */
function markdownSource(source) {
  return source
    .replace(/<(script|style|iframe|object|embed|template)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style|iframe|object|embed|template)\b[^>]*>/gi, '')
    .replace(/\]\(step:([A-Za-z0-9_-]+)\)/g, '](#step-$1)')
    .trim();
}

/**
 * A description written in Markdown, for MkDocs: rewritten, because
 * Python-Markdown misreads GitHub's (lists right under text, two-space
 * nesting, ~~strikethrough~~). \u0001 carries what the sanitizer would
 * drop: code's language, and links to other pages (../setup.md).
 */
function pythonMarkdownSource(source) {
  // "./" keeps [text](setup.md) a file: StepForge would link a bare "setup.md" to https://setup.md.
  const files = source.replace(/\]\((?=(?:[\w-]+\/)*[\w.-]+\.(?:md|html?|pdf|png|jpe?g|gif|svg|webp)[#\s)])/gi, '](./');
  const html = sanitizeHtml(markdownDescription.render(files)
    .replace(/<pre><code class="language-([\w+#.-]+)">/g, '<pre><code>\u0001$1\n')
    .replace(/(<a href=")(?![a-z][a-z0-9+.-]*:|#)/gi, '$1#\u0001'));
  return exportMarkdownText(html, { pythonMarkdown: true })
    .replaceAll('](#\u0001', '](')
    .replace(/^(`{3,})\n\u0001(\S+)$/gm, '$1$2')
    .replace(/^[> \t]*\u0001.*\n/gm, '');
}

/**
 * A title as typed, except that a tag-like "<Default>", which a page would
 * hide, is written as text. Code spans show it already.
 */
function titleText(title) {
  return title.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part.replace(/<(?=[a-z/!?])/gi, '&lt;'))).join('');
}

/**
 * Under a flowchart picture: its shapes' step links, which a picture can't
 * hold in Markdown ("Go to: [Step 3](#step-…) · [Step 5](#step-…)").
 */
function chartLinkLine(chart, ast) {
  const seen = new Set();
  const links = (chart?.links || []).filter((link) => !seen.has(link.stepId) && seen.add(link.stepId)).map((link) => {
    const target = ast.steps.find((s) => s.stepId === link.stepId);
    return target ? `[${titleText(escapeUnmatchedBrackets(stepLinkText(target, ast)))}](#step-${target.stepId})` : '';
  }).filter(Boolean);
  const { before, after } = goToParts(ast);
  return links.length ? [`${before}${links.join(' · ')}${after}`, ''] : [];
}

function emitBlock(lines, tb, { alertStyle = 'gfm', ast = null } = {}) {
  const { t } = exportText(ast);
  const body = exportMarkdownText(tb.descriptionHtml, { pythonMarkdown: alertStyle === 'mkdocs' });
  const blockTitle = titleText(tb.title || '');
  if (alertStyle === 'html') {
    const level = HTML_CALLOUT_THEME[tb.level] ? tb.level : 'info';
    const theme = HTML_CALLOUT_THEME[level];
    const label = levelLabel(level, ast);
    const title = tb.title ? t('{label}: {title}', { label, title: tb.title }) : label;
    const style = `border-left: 4px solid ${theme.border}; padding: 14px 16px; margin: 14px 0; border-radius: 0 16px 16px 0;`;
    lines.push(
      `<div class="sf-callout sf-callout-${theme.kind}" style="${style}">`,
      `<div style="font-weight: 700; color: ${theme.fg}; margin-bottom: ${body ? '6px' : '0'};">${escapeHtml(title)}</div>`,
    );
    if (body) {
      // Step links become Markdown's (#step-…) form, and a blank line, which would end the HTML block, an entity.
      const html = tb.descriptionHtml.replace(/<a\b[^>]*\bhref="step:([^"]+)"[^>]*>/gi, (link, id) => {
        const target = ast?.steps.find((step) => step.stepId === id);
        return target ? `<a href="#${anchorFor(target)}">` : '<a>';
      }).replace(/(?<=\n[ \t]*)\n/g, '&#10;');
      lines.push(`<div style="color: inherit;">${html}</div>`);
    }
    lines.push('</div>', '');
    return;
  }
  if (alertStyle === 'mkdocs') {
    // !!! note "Title", then the body indented four spaces.
    const title = (blockTitle || levelLabel(tb.level, ast)).replace(/\s+/g, ' ');
    lines.push(`!!! ${MKDOCS_KIND[tb.level] || 'note'} "${title}"`);
    if (body) lines.push(...indentFences(body).split('\n').map((line) => (line ? `    ${line}` : '')));
    lines.push('');
    return;
  }
  if (alertStyle === 'docusaurus') {
    const title = (blockTitle || levelLabel(tb.level, ast)).replace(/\s+/g, ' ').replace(/[[\]\\]/g, '\\$&');
    lines.push(`:::${DOCUSAURUS_KIND[tb.level] || 'info'}[${title}]`, '');
    if (body) lines.push(body, '');
    lines.push(':::', '');
    return;
  }
  if (alertStyle === 'wikijs') {
    const label = blockTitle || levelLabel(tb.level, ast);
    const className = WIKIJS_CALLOUT_CLASS[tb.level] || 'is-info';
    lines.push(`> **${label}**`);
    if (body) lines.push(`> ${quoteBody(body)}`);
    lines.push(`{.${className}}`, '');
    return;
  }

  // GitHub only knows the English alert names (> [!NOTE]). Obsidian shows
  // [!important] as a Tip, so Important is its purple example callout, titled.
  const label = LEVEL_LABEL[tb.level] || 'Note';
  if (alertStyle === 'obsidian' && tb.level === 'error') lines.push(`> [!example] ${levelLabel('error', ast)}`);
  else lines.push(`> [!${label.toUpperCase()}]`);
  // GitHub joins lines in a file; two spaces keep the title on its own.
  if (tb.title) lines.push(`> **${blockTitle}**${body && alertStyle === 'gfm' ? '  ' : ''}`);
  if (body) lines.push(`> ${quoteBody(body)}`);
  lines.push('');
}

/** Plain text that Markdown shouldn't read as formatting. */
function markdownText(text) {
  return String(text || '').replace(/[\\`*_[\]<>#|]/g, '\\$&');
}

const BRAND_FILES = ['brand-banner.png', 'brand-logo.png'];

/**
 * The brand's banner and logo as PNGs beside the screenshots, and the lines
 * that show them. `html` writes <img> tags sized for a sharp logo (GitHub,
 * GitLab and Azure DevOps render them); otherwise plain Markdown images at
 * their own size, for wikis that don't allow HTML.
 */
function brandImageLines(ast, outDir, { html, imageUrl }) {
  const { t } = exportText(ast);
  const brand = ast.branding;
  const dir = path.join(outDir, imagesDirName(ast));
  if (!brand) {
    // An earlier branded export into this folder shouldn't leave its logo behind.
    for (const name of BRAND_FILES) fs.rmSync(path.join(dir, name), { force: true });
    return [];
  }
  const lines = [];
  const align = brand.cover === 'centered' ? ' align="center"' : '';
  const write = (name, png) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), png.data);
    return imageUrl(`${imagesDirName(ast)}/${name}`);
  };
  const banner = brand.banner ? scaledPng(brand.banner, 1600, 480) : null;
  if (banner) {
    const url = write('brand-banner.png', banner);
    lines.push(html ? `<p${align}><img src="${escapeHtml(url)}" alt="" width="100%"></p>` : `![](${url})`, '');
  }
  const logo = brand.logo ? scaledPng(brand.logo, html ? 480 : 320, html ? 96 : 64) : null;
  if (logo) {
    const url = write('brand-logo.png', logo);
    const alt = t('Logo');
    lines.push(html ? `<p${align}><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" height="${Math.min(48, logo.height)}"></p>` : `![${markdownAlt(alt)}](${url})`, '');
  }
  if (brand.header.text) lines.push(`*${markdownText(brand.header.text)}*`, '');
  return lines;
}

/**
 * Docusaurus reads .md files as MDX, where `{` starts a JavaScript
 * expression and `<` a JSX tag: escape them outside code, keeping the
 * step anchors StepForge writes.
 */
function mdxSafe(markdown) {
  let fence = null;
  return markdown.split('\n').map((line) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      return line;
    }
    if (marker) { fence = marker[1]; return line; }
    if (/^<a id="[\w-]+"><\/a>$/.test(line)) return line;
    // Odd parts are inline code and tags that are safe as JSX, which stay as they are.
    // MDX reads a line starting with import or export as JavaScript.
    return line.replace(/^(im|ex)(?=port\b)/, (m) => `&#${m.charCodeAt(0)};${m[1]}`)
      .split(/((?<!\\)`+[^`]*`+|<br\s*\/?>|<(?:sub|sup|kbd)>[^<>{}]*<\/(?:sub|sup|kbd)>)/).map((part, i) => (i % 2 ? part.replace(/^<br.*/, '<br />')
      : part.replace(/\\*[{}<]/g, (m) => (m.length % 2 ? `${m.slice(0, -1)}\\${m.at(-1)}` : m)))).join('');
  }).join('\n');
}

/**
 * Obsidian finds a #link by heading text and ignores HTML ids, so
 * [label](#step-2) becomes [[#2. Title|label]].
 */
function obsidianHeadingLinks(text, ast, t) {
  const headings = new Map(ast.steps.map((step) => [anchorFor(step), titleText(stepHeading(step, t))]));
  // Obsidian can't link to these characters in a heading, and skips them when matching.
  const linkable = (heading) => heading.replace(/[#|^:%[\]\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.replace(/\[((?:\\.|[^\]\\])*)\]\(#(step-[\w-]+)\)/g, (link, label, anchor) => {
    if (!headings.has(anchor)) return link;
    // shortcut: | [ ] are dropped from the label because they end a wikilink early; escape them if titles ever need them.
    const shown = label.replace(/\\(.)/g, '$1').replace(/[|[\]]/g, '');
    return `[[#${linkable(headings.get(anchor))}|${shown}]]`;
  });
}

function renderMarkdownGuide(ast, outDir, template = {}, {
  defaults = DEFAULT_TEMPLATE,
  alertStyle = 'gfm',
  tocTitle = null, // the export language's "Contents"
  fileExt = '.md',
  accentBar = true,
  titleHeading = true,
  frontMatter = null, // (ast) => lines, written before the body
  imageUrl = (relPath) => relPath,
  brandHtml = true, // show the brand's logo and banner with <img> tags
  imageSize = null, // how to cap an image's width: 'imsize' (=WIDTHx: Azure DevOps, Wiki.js), 'html' (<img width>), or null
  mdx = false, // escape text that MDX (Docusaurus) would read as code
  headingIds = false, // write step anchors as heading IDs (## Title {#step-1}), which work with raw HTML off: Wiki.js
  headingLinks = false, // link steps by heading text ([[#2. Title|label]]), not <a id> anchors: Obsidian
} = {}) {
  const tpl = { ...defaults, ...template };
  const { t, tc } = exportText(ast);
  fs.mkdirSync(outDir, { recursive: true });
  const images = tpl.includeImages ? writeStepImages(ast, outDir) : new Map();
  const head = frontMatter ? frontMatter(ast) : [];
  const lines = [];
  const withToc = tpl.toc && ast.steps.length > 1;
  const maxWidth = Math.max(0, Number(tpl.imageMaxWidth) || 0);
  // An image shown `shownWidth` wide (a flowchart is drawn at 2x), no wider than the maximum.
  const imageLine = (alt, img, shownWidth = img.width) => {
    const url = imageUrl(img.relPath);
    const width = Math.round(Math.min(shownWidth, maxWidth || Infinity));
    if (!imageSize || width >= img.width) return `![${markdownAlt(alt)}](${url})`;
    if (imageSize === 'imsize') return `![${markdownAlt(alt)}](${url} =${width}x)`;
    return `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" width="${width}">`;
  };

  lines.push(...brandImageLines(ast, outDir, { html: brandHtml, imageUrl }));
  if (titleHeading) lines.push(`# ${titleText(ast.guide.title)}`, '');
  const accent = ast.branding ? ast.branding.colors.primary.toLowerCase() : '#2563eb';
  if (accentBar) lines.push(`<div style="height:4px;background:${accent};border-radius:999px;margin:12px 0 18px;"></div>`, '');
  const metaLines = guideMetaLines(ast);
  if (metaLines.length) lines.push(metaLines.join(' · '), '');
  lines.push(`*${guideSummary(ast)}*`, '');
  const pythonMarkdown = alertStyle === 'mkdocs';
  if (ast.guide.descriptionHtml) lines.push(exportMarkdownText(ast.guide.descriptionHtml, { pythonMarkdown }), '');

  if (withToc) {
    lines.push(`## ${tocTitle || tc('Table of contents', 'Contents')}`, '');
    for (const entry of tocEntries(ast)) {
      const indent = (pythonMarkdown ? '    ' : '  ').repeat(entry.depth);
      // Obsidian escapes it all, so a [ ] in a title can't hide the entry from obsidianHeadingLinks.
      const title = headingLinks ? markdownText(entry.title) : titleText(escapeUnmatchedBrackets(entry.title));
      lines.push(`${indent}- [${entry.number}. ${title}](#${entry.anchor})`);
    }
    lines.push('');
  }

  // Steps something links to (a description's Step link, a flowchart
  // shape) always get their heading anchor, which those links point at.
  const linkTargets = new Set();
  const collectTargets = (text) => {
    for (const m of String(text || '').matchAll(/step:([A-Za-z0-9_-]+)/g)) linkTargets.add(m[1]);
  };
  collectTargets(ast.guide.descriptionHtml);
  for (const step of ast.steps) {
    collectTargets(step.descriptionHtml);
    collectTargets(step.descriptionMarkdown);
    for (const block of step.blocks || []) collectTargets(block.descriptionHtml);
    for (const link of [...(step.image?.links || []), ...(step.flowchartImage?.links || [])]) linkTargets.add(link.stepId);
  }

  for (const step of ast.steps) {
    const heading = step.depth > 0 ? '###' : '##';
    const {
      beforeTitle,
      afterTitle,
      beforeDescription,
      afterDescription,
      beforeImage,
      afterImage,
      rest,
    } = stepContentGroups(step);
    // Text blocks and the flowchart block, at their positions.
    const emit = (tb) => {
      if (tb.kind !== 'flowchart') { emitBlock(lines, tb, { alertStyle, ast }); return; }
      const chart = images.get(flowchartImageKey(step.stepId));
      if (chart) lines.push(imageLine(flowchartAlt(step, ast), chart, chart.width / 2), '', ...chartLinkLine(step.flowchartImage, ast));
    };
    const anchored = !headingLinks && (accentBar || withToc || linkTargets.has(step.stepId));
    // shortcut: blocks before the title need the anchor above them, so those steps keep raw HTML; use a callout's own ID if wikis without raw HTML need them.
    const inHeading = headingIds && !beforeTitle.length;
    if (anchored && !inHeading) lines.push(`<a id="${anchorFor(step)}"></a>`, '');
    for (const tb of beforeTitle) emit(tb);
    lines.push(`${heading} ${titleText(stepHeading(step, t))}${anchored && inHeading ? ` {#${anchorFor(step)}}` : ''}`, '');
    for (const tb of afterTitle) emit(tb);
    for (const tb of beforeDescription) emit(tb);
    if (step.descriptionMarkdown) lines.push((pythonMarkdown ? pythonMarkdownSource : markdownSource)(step.descriptionMarkdown), '');
    else if (step.descriptionHtml) lines.push(exportMarkdownText(step.descriptionHtml, { pythonMarkdown }), '');
    for (const tb of afterDescription) emit(tb);

    for (const tb of beforeImage) emit(tb);
    const img = images.get(step.stepId);
    if (img) {
      lines.push(imageLine(step.altText, img), '');
      if (step.image?.flowchart) lines.push(...chartLinkLine(step.image, ast));
    }
    for (const tb of afterImage) emit(tb);

    for (const block of rest) {
      if (block.kind === 'text') {
        emitBlock(lines, block, { alertStyle, ast });
      } else if (block.kind === 'code') {
        lines.push(codeFence(codeBlockText(block), markdownFenceLanguage(block.language)), '');
      } else if (block.kind === 'table') {
        const rows = block.markdownRows || block.rows;
        if (!rows || !rows.length) continue;
        const width = Math.max(...rows.map((r) => r.length));
        const tableRow = (row) => {
          // Cells are Markdown, kept as is. Escape every pipe so it doesn't split the row:
          // a table reads `\|` as `|` before the cell's Markdown, so the cell renders as in PDF.
          const cells = row.map((cell) => cell.replace(/\|/g, '\\|'));
          while (cells.length < width) cells.push('');
          return `| ${cells.join(' | ')} |`;
        };
        lines.push(tableRow(rows[0]));
        lines.push(`|${' --- |'.repeat(width)}`);
        for (const row of rows.slice(1)) lines.push(tableRow(row));
        lines.push('');
      }
    }
  }

  if (ast.branding?.footer.text) lines.push('---', '', `*${markdownText(ast.branding.footer.text)}*`);

  const file = path.join(outDir, `${guideSlug(ast)}${fileExt}`);
  let body = lines.join('\n');
  if (mdx) body = mdxSafe(body);
  let text = collapseBlankLines([...head, body].join('\n'));
  // Step links in descriptions point at step ids; retarget them to the
  // exported heading anchors.
  for (const step of ast.steps) text = text.split(`(#step-${step.stepId})`).join(`(#${anchorFor(step)})`);
  if (headingLinks) text = obsidianHeadingLinks(text, ast, t);
  fs.writeFileSync(file, text + '\n');
  return { file, imageCount: images.size };
}

module.exports = {
  DEFAULT_TEMPLATE,
  anchorFor,
  renderMarkdownGuide,
  mdxSafe,
};
