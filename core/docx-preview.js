'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { unzipSync } = require('./zip');
const { escapeHtml } = require('./util');
const { parseXml, kids, kid, find, text, NARROWED, NARROWED_FACES } = require('./pptx-preview');

/**
 * The Export dialog's Word and Confluence previews, drawn from the .docx
 * StepForge writes (exporters/docx.js, exporters/confluence-word.js):
 * paragraphs with their styles, borders and shading, runs, tabs with dot
 * leaders, fields, tables, pictures, and the header and footer.
 *
 * `word` lays it out on pages the way Word does: a small script in the page
 * fills each page in turn, starts a new one at page breaks, keeps "keep with
 * next" paragraphs with what follows, and fills in PAGE, NUMPAGES and the
 * contents' PAGEREF numbers. `confluence` shows what Confluence's Word import
 * keeps (headings, text styling, tables, pictures) in Confluence's look.
 */

// Confluence panels by their fill (exporters/confluence-word.js), and their icons (Material Design Icons paths).
const PANEL_KIND = { DEEBFF: 'info', E3FCEF: 'success', FFFAE6: 'warning', FFEBE6: 'error' };
const PANEL_ICON = {
  info: ['#0052CC', 'M13,9H11V7H13M13,17H11V11H13M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z'],
  success: ['#00875A', 'M12 2C6.5 2 2 6.5 2 12S6.5 22 12 22 22 17.5 22 12 17.5 2 12 2M10 17L5 12L6.41 10.59L10 14.17L17.59 6.58L19 8L10 17Z'],
  warning: ['#FF8B00', 'M13,14H11V10H13M13,18H11V16H13M1,21H23L12,2L1,21Z'],
  error: ['#DE350B', 'M12,2C17.53,2 22,6.47 22,12C22,17.53 17.53,22 12,22C6.47,22 2,17.53 2,12C2,6.47 6.47,2 12,2M15.59,7L12,10.59L8.41,7L7,8.41L10.59,12L7,15.59L8.41,17L12,13.41L15.59,17L17,15.59L13.41,12L17,8.41L15.59,7Z'],
};
const panelCss = Object.entries(PANEL_ICON).map(([kind, [color, d]]) => `.panel.${kind}::before { background-image: url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path fill='${color}' d='${d}'/></svg>`)}"); }`).join('\n');

const TWIP = 1 / 20; // points
const EMU = 1 / 12700; // points
const pts = (v) => `${(Number(v) || 0).toFixed(2)}pt`;
const on = (node) => Boolean(node) && !['0', 'false', 'off'].includes(String(node.attrs['w:val'] ?? 'true'));
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' };

/** Merge property elements: later ones win, per element and per attribute. */
function mergeProps(...lists) {
  const out = new Map();
  for (const list of lists) {
    for (const node of kids(list)) {
      const prev = out.get(node.name);
      out.set(node.name, prev ? { ...node, attrs: { ...prev.attrs, ...node.attrs }, children: node.children.length ? node.children : prev.children } : node);
    }
  }
  return { name: 'props', attrs: {}, children: [...out.values()] };
}

function writeDocumentPage(file, { mode = 'word' } = {}) {
  const entries = new Map(unzipSync(fs.readFileSync(file)).map(({ name, data }) => [name, data]));
  const xmlOf = (name) => (entries.has(name) ? parseXml(entries.get(name).toString('utf8')) : null);
  const relsOf = (part) => {
    const rels = xmlOf(`${path.posix.dirname(part)}/_rels/${path.posix.basename(part)}.rels`);
    const map = new Map();
    for (const r of kids(find(rels, 'Relationships'), 'Relationship')) {
      map.set(r.attrs.Id, r.attrs.TargetMode === 'External' ? r.attrs.Target : path.posix.normalize(`${path.posix.dirname(part)}/${r.attrs.Target}`));
    }
    return map;
  };
  const confluence = mode === 'confluence';

  // Styles: document defaults, then each style on top of the one it's based on.
  const stylesDoc = xmlOf('word/styles.xml');
  const defaults = find(stylesDoc, 'w:docDefaults');
  const defaultP = find(kid(defaults, 'w:pPrDefault'), 'w:pPr');
  const defaultR = find(kid(defaults, 'w:rPrDefault'), 'w:rPr');
  const styles = new Map(kids(find(stylesDoc, 'w:styles'), 'w:style').map((s) => [s.attrs['w:styleId'], s]));
  const defaultStyle = [...styles.values()].find((s) => s.attrs['w:type'] === 'paragraph' && s.attrs['w:default'] === '1');
  const chain = (id, seen = new Set()) => {
    const style = styles.get(id);
    if (!style || seen.has(id)) return [];
    seen.add(id);
    return [...chain(kid(style, 'w:basedOn')?.attrs['w:val'], seen), style];
  };

  // List numbering (word/numbering.xml): each list's levels, and its counters as the document goes.
  const numbering = find(xmlOf('word/numbering.xml'), 'w:numbering');
  const abstracts = new Map(kids(numbering, 'w:abstractNum').map((a) => [a.attrs['w:abstractNumId'], a]));
  const nums = new Map(kids(numbering, 'w:num').map((n) => [n.attrs['w:numId'], n]));
  const counters = new Map(); // numId -> [count per level]
  const levelOf = (numId, ilvl) => kids(abstracts.get(kid(nums.get(numId), 'w:abstractNumId')?.attrs['w:val']), 'w:lvl').find((l) => l.attrs['w:ilvl'] === String(ilvl)) || null;
  const roman = (n) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
    .reduce((out, [v, r]) => { while (n >= v) { out += r; n -= v; } return out; }, '');
  const formatNumber = (n, fmt) => ({
    lowerLetter: String.fromCharCode(96 + ((n - 1) % 26) + 1), upperLetter: String.fromCharCode(64 + ((n - 1) % 26) + 1),
    lowerRoman: roman(n), upperRoman: roman(n).toUpperCase(),
  }[fmt] ?? String(n));
  /** The marker ("1.", "a.", "•") of a list paragraph, counting it; null when it isn't in a list. */
  const listMarker = (numPr) => {
    const numId = kid(numPr, 'w:numId')?.attrs['w:val'];
    const ilvl = Number(kid(numPr, 'w:ilvl')?.attrs['w:val'] || 0);
    const lvl = numId && numId !== '0' ? levelOf(numId, ilvl) : null;
    if (!lvl) return null;
    const count = counters.get(numId) || [];
    const start = (l) => Number(kid(levelOf(numId, l), 'w:start')?.attrs['w:val'] || 1);
    count[ilvl] = count[ilvl] === undefined ? start(ilvl) : count[ilvl] + 1;
    count.length = ilvl + 1; // a deeper list starts over after this item
    counters.set(numId, count);
    const fmt = kid(lvl, 'w:numFmt')?.attrs['w:val'];
    let marker = String(kid(lvl, 'w:lvlText')?.attrs['w:val'] ?? '');
    if (fmt === 'bullet') marker = /[\uF000-\uF0FF]/.test(marker) || !marker ? '•' : marker; // Symbol-font bullets
    else marker = marker.replace(/%(\d)/g, (m, d) => formatNumber(count[d - 1] ?? start(d - 1), kid(levelOf(numId, d - 1), 'w:numFmt')?.attrs['w:val']));
    return { marker, ilvl, pPr: kid(lvl, 'w:pPr') };
  };

  const fontCss = (rFonts) => {
    const name = String(rFonts?.attrs['w:ascii'] || rFonts?.attrs['w:hAnsi'] || 'Calibri').replace(/["'<>;\\]/g, '');
    if (/courier|consolas|mono/i.test(name)) return `"${name}", Consolas, "DejaVu Sans Mono", monospace`;
    if (/cambria|georgia|times/i.test(name)) return `"${name}", Georgia, serif`;
    return `"${name}", Calibri, Carlito, ${NARROWED}, sans-serif`;
  };
  const hex = (v, fallback = '') => (/^[0-9a-f]{6}$/i.test(v || '') ? `#${v}` : fallback);
  const border = (b) => {
    if (!b || ['nil', 'none'].includes(b.attrs['w:val'])) return null;
    return { width: Math.max(0.5, Number(b.attrs['w:sz'] || 4) / 8), space: Number(b.attrs['w:space'] || 0), color: hex(b.attrs['w:color'], '#000') };
  };

  const runCss = (rPr) => {
    const p = (name) => kid(rPr, name);
    const deco = [p('w:u') && p('w:u').attrs['w:val'] !== 'none' ? 'underline' : '', on(p('w:strike')) ? 'line-through' : ''].filter(Boolean).join(' ');
    const shade = hex(p('w:shd')?.attrs['w:fill']);
    if (confluence) {
      return [on(p('w:b')) ? 'font-weight:700' : '', on(p('w:i')) ? 'font-style:italic' : '', deco ? `text-decoration:${deco}` : '',
        /courier|consolas|mono/i.test(p('w:rFonts')?.attrs['w:ascii'] || '') ? 'font-family:SFMono-Medium,"SF Mono",Consolas,monospace;font-size:12px' : ''].filter(Boolean).join(';');
    }
    return [
      `font-size:${pts(Number(p('w:sz')?.attrs['w:val'] || 22) / 2)}`,
      on(p('w:b')) ? 'font-weight:700' : '',
      on(p('w:i')) ? 'font-style:italic' : '',
      deco ? `text-decoration:${deco}` : '',
      `color:${hex(p('w:color')?.attrs['w:val'], '#000')}`,
      `font-family:${fontCss(p('w:rFonts'))}`,
      shade ? `background:${shade}` : '',
      p('w:vertAlign')?.attrs['w:val'] === 'superscript' ? 'vertical-align:super;font-size:smaller' : '',
    ].filter(Boolean).join(';');
  };

  /**
   * Paragraph and table rendering for one part (the body, a header or a
   * footer). Fields can span paragraphs (the contents), so their state lives
   * across the part.
   */
  const renderer = (part) => {
    const rels = relsOf(part);
    const fields = []; // { instr, phase: 'instr' | 'result' }
    const imageHtml = (drawing) => {
      const extent = find(drawing, 'wp:extent');
      const target = rels.get(find(drawing, 'a:blip')?.attrs['r:embed']);
      const data = entries.get(target);
      const type = MIME[path.extname(target || '').toLowerCase()];
      if (!data || !type) return '';
      const ln = find(find(drawing, 'pic:spPr'), 'a:ln');
      const lineColor = ln && find(ln, 'a:srgbClr')?.attrs.val;
      const w = Number(extent?.attrs.cx) * EMU;
      const h = Number(extent?.attrs.cy) * EMU;
      const style = confluence ? `max-width:100%;width:${pts(w * 4 / 3).replace('pt', 'px')};height:auto` : `width:${pts(w)};height:${pts(h)}`;
      return `<img alt="${escapeHtml(find(drawing, 'wp:docPr')?.attrs.descr || '')}" src="data:${type};base64,${data.toString('base64')}" style="${style};vertical-align:bottom${lineColor ? `;box-shadow:0 0 0 0.75pt #${lineColor}` : ''}">`;
    };
    /** A paragraph's content as HTML pieces; 'TAB' marks a tab. */
    const inline = (nodes, baseR, pieces) => {
      for (const node of nodes) {
        if (typeof node !== 'object') continue;
        if (node.name === 'w:r') {
          const rPr = mergeProps(baseR, kid(node, 'w:rPr'));
          for (const c of kids(node)) {
            if (c.name === 'w:fldChar') {
              const type = c.attrs['w:fldCharType'];
              if (type === 'begin') fields.push({ instr: '', phase: 'instr' });
              else if (type === 'separate' && fields.length) {
                const field = fields[fields.length - 1];
                field.phase = 'result';
                const [kind, ref] = field.instr.trim().split(/\s+/);
                if (['PAGE', 'NUMPAGES', 'PAGEREF'].includes(kind)) { field.wrapped = true; pieces.push(`<span data-field="${kind}" data-ref="${escapeHtml(ref || '')}">`); }
              } else if (type === 'end' && fields.length) {
                if (fields.pop().wrapped) pieces.push('</span>');
              }
              continue;
            }
            const field = fields[fields.length - 1];
            if (c.name === 'w:instrText') { if (field) field.instr += text(c); continue; }
            if (field && field.phase === 'instr') continue;
            if (c.name === 'w:t') pieces.push(`<span style='${runCss(rPr)}'>${escapeHtml(text(c))}</span>`);
            else if (c.name === 'w:tab') pieces.push('TAB');
            else if (c.name === 'w:br') pieces.push(c.attrs['w:type'] === 'page' ? 'PAGEBREAK' : '<br>');
            else if (c.name === 'w:drawing') pieces.push(imageHtml(c));
          }
        } else if (node.name === 'w:hyperlink') {
          // Links to a bookmark (contents entries, step links) jump to it.
          const anchor = node.attrs['w:anchor'];
          if (anchor) pieces.push(`<a href="#bm-${escapeHtml(anchor)}">`);
          inline(kids(node), baseR, pieces);
          if (anchor) pieces.push('</a>');
        } else if (node.name === 'w:fldSimple') {
          const [kind] = String(node.attrs['w:instr'] || '').trim().split(/\s+/);
          const wrap = ['PAGE', 'NUMPAGES'].includes(kind);
          if (wrap) pieces.push(`<span data-field="${kind}">`);
          inline(kids(node), baseR, pieces);
          if (wrap) pieces.push('</span>');
        } else if (node.name === 'w:bookmarkStart') {
          pieces.push(`<a id="bm-${escapeHtml(node.attrs['w:name'] || '')}" data-bookmark="${escapeHtml(node.attrs['w:name'] || '')}"></a>`);
        }
      }
      return pieces;
    };

    const paragraph = (p) => {
      const direct = kid(p, 'w:pPr');
      const styleId = kid(direct, 'w:pStyle')?.attrs['w:val'] || defaultStyle?.attrs['w:styleId'];
      const styleChain = chain(styleId);
      const list = listMarker(kid(direct, 'w:numPr') || find(styleChain.map((s) => kid(s, 'w:pPr')).reverse().find((x) => kid(x, 'w:numPr')), 'w:numPr'));
      // A list level's indent sits between the style's and the paragraph's own.
      const pPr = mergeProps(defaultP, ...styleChain.map((s) => kid(s, 'w:pPr')), list?.pPr, direct);
      const baseR = mergeProps(defaultR, ...styleChain.map((s) => kid(s, 'w:rPr')));
      const pieces = inline(kids(p), baseR, []);
      const sizes = kids(p).flatMap((n) => (n.name === 'w:hyperlink' ? kids(n, 'w:r') : n.name === 'w:r' ? [n] : []))
        .filter((r) => find(r, 'w:t'))
        .map((r) => Number(kid(mergeProps(baseR, kid(r, 'w:rPr')), 'w:sz')?.attrs['w:val'] || 22) / 2);
      const lineSize = sizes.length ? Math.max(...sizes) : Number(kid(baseR, 'w:sz')?.attrs['w:val'] || 22) / 2;
      const pageBreak = pieces.includes('PAGEBREAK');
      const content = pieces.filter((x) => x !== 'PAGEBREAK');
      if (confluence) {
        const level = /^Heading([1-6])$/.exec(styleId || '')?.[1];
        const body = content.map((x) => (x === 'TAB' ? ' ' : x)).join('');
        if (!body.replace(/<[^>]+>/g, '').trim() && !/<img/.test(body)) return '';
        const shade = hex(kid(pPr, 'w:shd')?.attrs['w:fill']);
        if (styleId === 'Code' || (shade && /monospace/.test(body))) return `<pre>${body.replace(/<br>/g, '\n')}</pre>`;
        if (list) return `<p class="li" style="margin-left:${(list.ilvl + 1) * 24}px">${list.marker && `<span class="marker">${escapeHtml(list.marker)}</span>`}${body}</p>`;
        return level ? `<h${level}>${body}</h${level}>` : `<p>${body}</p>`;
      }
      const spacing = kid(pPr, 'w:spacing');
      const ind = kid(pPr, 'w:ind');
      const jc = { center: 'center', right: 'right', end: 'right', both: 'justify' }[kid(pPr, 'w:jc')?.attrs['w:val']] || 'left';
      const lineRule = spacing?.attrs['w:lineRule'] || 'auto';
      const line = Number(spacing?.attrs['w:line'] || 240);
      // Single spacing in Word is about 1.22 times the font size for Calibri.
      const lineHeight = lineRule === 'auto' ? `${(1.22 * line / 240).toFixed(3)}` : pts(line * TWIP);
      const left = Number(ind?.attrs['w:left'] ?? ind?.attrs['w:start'] ?? 0) * TWIP;
      const right = Number(ind?.attrs['w:right'] ?? ind?.attrs['w:end'] ?? 0) * TWIP;
      const first = Number(ind?.attrs['w:firstLine'] || 0) * TWIP - Number(ind?.attrs['w:hanging'] || 0) * TWIP;
      const bdr = kid(pPr, 'w:pBdr');
      const [bl, bb, bt] = ['w:left', 'w:bottom', 'w:top'].map((n) => border(kid(bdr, n)));
      const shade = hex(kid(pPr, 'w:shd')?.attrs['w:fill']);
      // A paragraph's border sits outside its text, in the indent.
      const inner = [
        `margin-left:${pts(left - (bl ? bl.width + bl.space : 0))}`, `margin-right:${pts(right)}`, `text-indent:${pts(first)}`,
        `text-align:${jc}`, `line-height:${lineHeight}`,
        bl ? `border-left:${pts(bl.width)} solid ${bl.color};padding-left:${pts(bl.space)}` : '',
        bb ? `border-bottom:${pts(bb.width)} solid ${bb.color};padding-bottom:${pts(bb.space)}` : '',
        bt ? `border-top:${pts(bt.width)} solid ${bt.color};padding-top:${pts(bt.space)}` : '',
        shade ? `background:${shade}` : '',
        // Lines are as tall as the largest text on them (an empty paragraph, as its own text).
        `font-size:${pts(lineSize)}`,
      ].filter(Boolean).join(';');
      // A list item's marker hangs in its indent, the text starting at the indent.
      if (list) {
        const hanging = Number(ind?.attrs['w:hanging'] || 0) * TWIP;
        content.unshift(`<span class="marker" style="display:inline-block;min-width:${pts(hanging)};text-indent:0">${escapeHtml(list.marker)}</span>`);
      }
      // A right tab (the contents' page numbers) pushes what follows it to the right edge, over a dot leader.
      const tab = kids(kid(pPr, 'w:tabs'), 'w:tab').find((x) => x.attrs['w:val'] === 'right');
      let body;
      const at = content.indexOf('TAB');
      if (tab && at >= 0) {
        const leader = tab.attrs['w:leader'] === 'dot' ? 'border-bottom:1.2pt dotted currentColor;margin:0 3pt 0.28em' : '';
        body = `<span class="tabs"><span>${content.slice(0, at).join('')}</span><span class="leader" style="${leader}"></span><span>${content.slice(at + 1).map((x) => (x === 'TAB' ? '' : x)).join('')}</span></span>`;
      } else {
        body = content.map((x) => (x === 'TAB' ? '<span class="tab"></span>' : x)).join('') || '&#8203;';
      }
      const attrs = [
        on(kid(pPr, 'w:keepNext')) ? 'data-keep-next' : '',
        on(kid(pPr, 'w:pageBreakBefore')) ? 'data-break-before' : '',
        on(kid(pPr, 'w:keepLines')) ? 'data-keep-lines' : '',
        pageBreak && !content.some((x) => x !== 'TAB' && x.replace(/<[^>]+>/g, '').trim()) ? 'data-break-only' : (pageBreak ? 'data-break-after' : ''),
      ].filter(Boolean).join(' ');
      // Space between paragraphs is the larger of one's "after" and the next one's "before", as in Word; CSS margins collapse the same way.
      const outer = `margin-top:${pts(Number(spacing?.attrs['w:before'] || 0) * TWIP)};margin-bottom:${pts(Number(spacing?.attrs['w:after'] || 0) * TWIP)}`;
      return `<div class="p" ${attrs} style="${outer}"><div style="${inner}">${body}</div></div>`;
    };

    const table = (tbl) => {
      const tblPr = kid(tbl, 'w:tblPr');
      // A Confluence callout (a shaded one-cell table) shows as the panel Publish to Confluence makes.
      const only = kids(tbl, 'w:tr').length === 1 && kids(kid(tbl, 'w:tr'), 'w:tc');
      const panel = confluence && only?.length === 1 && PANEL_KIND[String(kid(kid(only[0], 'w:tcPr'), 'w:shd')?.attrs['w:fill']).toUpperCase()];
      if (panel) return `<div class="panel ${panel}">${blocks(kids(only[0]))}</div>`;
      const cols = kids(kid(tbl, 'w:tblGrid'), 'w:gridCol').map((c) => Number(c.attrs['w:w']) * TWIP);
      const bdr = kid(tblPr, 'w:tblBorders');
      const edge = (name) => {
        const b = border(kid(bdr, name));
        return b ? `${pts(b.width)} solid ${b.color}` : 'none';
      };
      const mar = kid(tblPr, 'w:tblCellMar');
      const cellPad = (tcPr) => ['w:top', 'w:right', 'w:bottom', 'w:left'].map((side) => {
        const own = kid(kid(tcPr, 'w:tcMar'), side) || kid(mar, side);
        return pts(Number(own?.attrs['w:w'] ?? (side === 'w:left' || side === 'w:right' ? 108 : 0)) * TWIP);
      }).join(' ');
      const tblW = kid(tblPr, 'w:tblW');
      const width = tblW?.attrs['w:type'] === 'pct' ? `${Number(tblW.attrs['w:w']) / 50}%` : (cols.length ? pts(cols.reduce((a, b) => a + b, 0)) : '100%');
      const rows = kids(tbl, 'w:tr').map((tr, r, all) => `<tr>${kids(tr, 'w:tc').map((tc, c, cells) => {
        const tcPr = kid(tc, 'w:tcPr');
        const fill = hex(kid(tcPr, 'w:shd')?.attrs['w:fill']);
        const span = Number(kid(tcPr, 'w:gridSpan')?.attrs['w:val'] || 1);
        const borders = confluence ? '' : `border-top:${edge(r ? 'w:insideH' : 'w:top')};border-bottom:${edge(r === all.length - 1 ? 'w:bottom' : 'w:insideH')};`
          + `border-left:${edge(c ? 'w:insideV' : 'w:left')};border-right:${edge(c === cells.length - 1 ? 'w:right' : 'w:insideV')};`;
        const style = `${borders}${confluence ? '' : `padding:${cellPad(tcPr)};`}vertical-align:top;${fill ? `background:${fill}` : ''}`;
        const tag = confluence && r === 0 && fill === '#F4F5F7' ? 'th' : 'td';
        return `<${tag}${span > 1 ? ` colspan="${span}"` : ''} style="${style}">${blocks(kids(tc))}</${tag}>`;
      }).join('')}</tr>`).join('');
      const colgroup = cols.length ? `<colgroup>${cols.map((w) => `<col style="width:${(w / cols.reduce((a, b) => a + b, 0) * 100).toFixed(3)}%">`).join('')}</colgroup>` : '';
      return `<table style="width:${width}">${colgroup}${rows}</table>`;
    };

    const blocks = (nodes) => nodes.map((n) => {
      if (n.name === 'w:p') return paragraph(n);
      if (n.name === 'w:tbl') return confluence ? table(n) : `<div class="p tbl">${table(n)}</div>`;
      return '';
    }).join('');
    return { blocks };
  };

  const docPart = 'word/document.xml';
  const body = find(xmlOf(docPart), 'w:body');
  const content = renderer(docPart).blocks(kids(body));
  const page = path.join(path.dirname(file), 'preview-document.html');
  // Word's pages are laid out by their inline script; Confluence's page has none of its own.
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'${confluence ? '' : "; script-src 'unsafe-inline'"}">`;

  if (confluence) {
    fs.writeFileSync(page, `<!doctype html>
<html><head><meta charset="utf-8">${csp}
<style>
body { margin: 0; padding: 32px 40px; background: #fff; color: #172b4d; font: 14px/1.714 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", Ubuntu, "Droid Sans", "Helvetica Neue", sans-serif; }
main { max-width: 760px; margin: 0 auto; }
a { color: #0052cc; text-decoration: none; } a:hover { text-decoration: underline; }
.page-title { font-size: 28px; font-weight: 500; letter-spacing: -0.01em; line-height: 1.14; margin: 0 0 24px; }
h1 { font-size: 24px; font-weight: 500; letter-spacing: -0.01em; margin: 1.67em 0 0; line-height: 1.17; }
h2 { font-size: 20px; font-weight: 500; letter-spacing: -0.008em; margin: 1.8em 0 0; line-height: 1.2; }
h3 { font-size: 16px; font-weight: 600; letter-spacing: -0.006em; margin: 2em 0 0; line-height: 1.25; }
p { margin: 0.75em 0 0; } main > :first-child { margin-top: 0; }
pre { background: #f4f5f7; border-radius: 3px; padding: 8px 16px; font: 12px/1.67 SFMono-Medium, "SF Mono", Consolas, monospace; white-space: pre-wrap; margin: 0.75em 0 0; }
table { border-collapse: collapse; margin: 0.75em 0 0; width: 100%; }
td, th { border: 1px solid #c1c7d0; padding: 7px 10px; vertical-align: top; text-align: left; }
th { background: #f4f5f7; font-weight: 600; }
td > p:first-child, th > p:first-child { margin-top: 0; }
p.li { margin-top: 4px; } p.li .marker { display: inline-block; min-width: 20px; margin-left: -20px; }
img { max-width: 100%; }
.panel { position: relative; margin: 0.75em 0 0; padding: 8px 12px 8px 40px; border-radius: 3px; }
.panel > :first-child { margin-top: 0; } .panel p { margin-top: 4px; }
.panel::before { content: ''; position: absolute; left: 12px; top: 10px; width: 20px; height: 20px; background: center / 20px no-repeat; }
.panel.info { background: #deebff; } .panel.success { background: #e3fcef; } .panel.warning { background: #fffae6; } .panel.error { background: #ffebe6; }
${panelCss}
</style></head><body><main>
<h1 class="page-title">${escapeHtml(path.basename(file, path.extname(file)))}</h1>
${content}
</main></body></html>
`);
    return page;
  }

  // Word: the page size, margins, and header and footer from the section.
  const sect = kid(body, 'w:sectPr');
  const pgSz = kid(sect, 'w:pgSz');
  const pgMar = kid(sect, 'w:pgMar');
  const twips = (node, name, fallback) => Number(node?.attrs[name] ?? fallback) * TWIP;
  const layout = {
    w: twips(pgSz, 'w:w', 11906), h: twips(pgSz, 'w:h', 16838),
    top: twips(pgMar, 'w:top', 1440), bottom: twips(pgMar, 'w:bottom', 1440), left: twips(pgMar, 'w:left', 1440), right: twips(pgMar, 'w:right', 1440),
    header: twips(pgMar, 'w:header', 720), footer: twips(pgMar, 'w:footer', 720), titlePg: on(kid(sect, 'w:titlePg')),
  };
  const docRels = relsOf(docPart);
  const partHtml = (ref) => {
    const target = ref && docRels.get(ref.attrs['r:id']);
    if (!target || !entries.has(target)) return '';
    const root = kids(xmlOf(target)).find((n) => n.name === 'w:hdr' || n.name === 'w:ftr');
    return renderer(target).blocks(kids(root));
  };
  const refs = (name) => Object.fromEntries(kids(sect, name).map((r) => [r.attrs['w:type'], r]));
  const headers = refs('w:headerReference');
  const footers = refs('w:footerReference');
  const margins = {
    header: { default: partHtml(headers.default), first: partHtml(headers.first) },
    footer: { default: partHtml(footers.default), first: partHtml(footers.first) },
  };

  fs.writeFileSync(page, `<!doctype html>
<html><head><meta charset="utf-8">${csp}
<style>
${NARROWED_FACES}
html { background: #eef0f3; }
body { margin: 0; padding: 16pt 0; font-family: ${fontCss(null)}; }
.page { position: relative; width: ${pts(layout.w)}; height: ${pts(layout.h)}; margin: 0 auto 16pt; background: #fff; box-shadow: 0 1px 3px rgba(15,23,42,.18); overflow: hidden; }
.content { position: absolute; display: flow-root; left: ${pts(layout.left)}; right: ${pts(layout.right)}; top: ${pts(layout.top)}; height: ${pts(layout.h - layout.top - layout.bottom)}; }
.header { position: absolute; left: ${pts(layout.left)}; right: ${pts(layout.right)}; top: ${pts(layout.header)}; }
.footer { position: absolute; left: ${pts(layout.left)}; right: ${pts(layout.right)}; bottom: ${pts(layout.footer)}; }
.p > div { overflow-wrap: break-word; }
/* Word keeps every space in a run (indented code, repeated spaces); lines still wrap. */
.p span { white-space: pre-wrap; }
a { color: inherit; text-decoration: none; }
.tabs { display: flex; align-items: baseline; }
.tabs > .leader { flex: 1; }
.tab { display: inline-block; width: 36pt; }
table { border-collapse: collapse; table-layout: fixed; }
/* A word too long for its cell (a URL, a path) wraps inside it, as Word does. */
td, th { overflow-wrap: anywhere; }
#flow { display: none; }
</style></head><body>
<div id="flow">${content}</div>
<template id="header-default">${margins.header.default}</template><template id="header-first">${margins.header.first}</template>
<template id="footer-default">${margins.footer.default}</template><template id="footer-first">${margins.footer.first}</template>
<script>
(function () {
  var flow = document.getElementById('flow');
  var blocks = Array.prototype.slice.call(flow.children);
  var pages = [];
  function newPage() {
    var page = document.createElement('div');
    page.className = 'page';
    page.innerHTML = '<div class="header"></div><div class="content"></div><div class="footer"></div>';
    document.body.appendChild(page);
    pages.push(page);
    return page.querySelector('.content');
  }
  var content = newPage();
  // Only text has to fit: the space after a page's last paragraph may run into the margin, as in Word.
  var full = function () { var last = content.lastElementChild; return last.offsetTop + last.offsetHeight > content.clientHeight + 0.5; };
  // The space above a paragraph is dropped where it starts a page, as Word does.
  var place = function (node) {
    if (node.dataset.top === undefined) node.dataset.top = node.style.marginTop;
    node.style.marginTop = content.children.length ? node.dataset.top : '0';
    content.appendChild(node);
  };
  var breakNext = false;
  var bottom = function () { var r = content.getBoundingClientRect(); return r.top + content.clientHeight; };
  // The first character (as a position) whose line ends below the page, by halving: lines only go down.
  function firstOverflow(inner) {
    var walker = document.createTreeWalker(inner, NodeFilter.SHOW_TEXT);
    var chars = [];
    for (var n = walker.nextNode(); n; n = walker.nextNode()) for (var k = 0; k < n.data.length; k++) chars.push([n, k]);
    // A character's box ends a little above its line's, so the line must end a few pixels short of the page.
    var limit = bottom() - 3;
    var range = document.createRange();
    var below = function (i) { range.setStart(chars[i][0], chars[i][1]); range.setEnd(chars[i][0], chars[i][1] + 1); return range.getBoundingClientRect().bottom > limit; };
    var lo = 0, hi = chars.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (below(mid)) hi = mid; else lo = mid + 1; }
    return lo < chars.length && lo > 0 ? chars[lo] : null;
  }
  // A paragraph too long for the page goes on to the next one, from the first line that doesn't fit.
  function splitParagraph(block) {
    var inner = block.firstElementChild;
    var at = inner && firstOverflow(inner);
    if (!at) return null;
    var tail = document.createRange();
    tail.setStart(at[0], at[1]);
    tail.setEnd(inner, inner.childNodes.length);
    var rest = block.cloneNode(false);
    var restInner = inner.cloneNode(false);
    restInner.appendChild(tail.extractContents());
    restInner.style.textIndent = '0';
    rest.appendChild(restInner);
    rest.removeAttribute('data-break-before');
    block.style.marginBottom = '0';
    return rest;
  }
  // A table goes on to the next page between rows.
  function splitTable(block) {
    var rows = Array.prototype.slice.call(block.querySelectorAll(':scope > table > tbody > tr, :scope > table > tr'));
    var limit = bottom() + 0.5;
    var first = rows.findIndex(function (r) { return r.getBoundingClientRect().bottom > limit; });
    if (first <= 0) return null;
    var rest = block.cloneNode(false);
    var table = block.querySelector('table').cloneNode(false);
    var cols = block.querySelector('colgroup');
    if (cols) table.appendChild(cols.cloneNode(true));
    rows.slice(first).forEach(function (r) { table.appendChild(r); });
    rest.appendChild(table);
    return rest;
  }
  var queue = blocks.slice();
  while (queue.length) {
    var block = queue.shift();
    if (block.hasAttribute('data-break-only')) { if (content.children.length) breakNext = true; continue; }
    if ((breakNext || block.hasAttribute('data-break-before')) && content.children.length) content = newPage();
    block.removeAttribute('data-break-before');
    breakNext = block.hasAttribute('data-break-after');
    place(block);
    if (!full()) continue;
    var alone = content.children.length === 1;
    // "Keep lines together" moves a paragraph whole when a page can hold it; anything else splits at the page's end.
    if (alone || !block.hasAttribute('data-keep-lines')) {
      var rest = block.querySelector('table') ? splitTable(block) : splitParagraph(block);
      if (rest) { content = newPage(); queue.unshift(rest); continue; }
    }
    if (alone) continue; // too tall to split (a picture): it runs off this page
    // Paragraphs kept with the next one move to the new page with it, unless they'd fill it alone.
    var moving = [block];
    var prev = block.previousElementSibling;
    while (prev && prev.hasAttribute('data-keep-next') && moving.length < content.children.length - 1) { moving.unshift(prev); prev = prev.previousElementSibling; }
    content = newPage();
    moving.slice(0, -1).forEach(place);
    queue.unshift(block); // placed again, and split there if it's still too tall
  }
  var total = pages.length;
  pages.forEach(function (page, i) {
    var which = ${layout.titlePg ? 'i === 0 ? "first" : "default"' : '"default"'};
    page.querySelector('.header').innerHTML = document.getElementById('header-' + which).innerHTML;
    page.querySelector('.footer').innerHTML = document.getElementById('footer-' + which).innerHTML;
    page.querySelectorAll('[data-field="PAGE"]').forEach(function (f) { f.textContent = String(i + 1); });
  });
  document.querySelectorAll('[data-field="NUMPAGES"]').forEach(function (f) { f.textContent = String(total); });
  document.querySelectorAll('[data-field="PAGEREF"]').forEach(function (f) {
    var mark = document.querySelector('.page [data-bookmark="' + f.getAttribute('data-ref') + '"]');
    var page = mark && mark.closest('.page');
    if (page) f.textContent = String(pages.indexOf(page) + 1);
  });
  // Whole pages fit the preview's width.
  var fit = Math.min(1, (window.innerWidth - 24) / pages[0].offsetWidth);
  if (fit < 1) document.body.style.zoom = String(fit);
})();
</script>
</body></html>
`);
  return page;
}

module.exports = { writeDocumentPage };
