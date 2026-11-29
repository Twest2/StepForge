'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { unzipSync } = require('./zip');
const { escapeHtml } = require('./util');

/**
 * The Export dialog's PowerPoint preview: the slides of a StepForge .pptx
 * drawn as a web page, from the positions, colors, fonts and pictures in the
 * file itself, so it matches what PowerPoint shows. It reads the DrawingML
 * that exporters/pptx-xml.js writes (shapes, pictures, tables, text runs,
 * bullets, backgrounds, the master's logo and footer), not PPTX in general.
 */

/** A small XML reader for the well-formed XML StepForge writes: { name, attrs, children }. */
function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  const decode = (s) => s.replace(/&(lt|gt|quot|apos|amp|#x[0-9a-f]+|#\d+);/gi, (m, e) => {
    const named = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e.toLowerCase()];
    if (named) return named;
    return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) {
      // Only text runs keep whitespace-only text (a run of spaces): DrawingML's and Word's.
      if (m[5].trim() || top.name === 'a:t' || top.name === 'w:t') top.children.push(decode(m[5]));
    } else if (m[2]) {
      if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
      const attrs = {};
      for (const [, k, v] of m[3].matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) attrs[k] = decode(v);
      const node = { name: m[2], attrs, children: [] };
      top.children.push(node);
      if (!m[4]) stack.push(node);
    }
  }
  return root;
}

const kids = (node, name) => (node?.children || []).filter((c) => typeof c === 'object' && (!name || c.name === name));
const kid = (node, name) => kids(node, name)[0] || null;
/** The first descendant named `name`. */
function find(node, name) {
  for (const c of kids(node)) {
    if (c.name === name) return c;
    const deep = find(c, name);
    if (deep) return deep;
  }
  return null;
}
const text = (node) => (node?.children || []).map((c) => (typeof c === 'string' ? c : text(c))).join('');

// Without Calibri or Carlito (which has Calibri's widths), a common font
// narrowed to about Calibri's width, so lines break where PowerPoint's do.
const NARROWED = '"SF Narrow Arial", "SF Narrow DejaVu"';
const NARROWED_FACES = '@font-face { font-family: "SF Narrow Arial"; src: local("Arial"), local("Liberation Sans"), local("Arimo"); size-adjust: 90%; }\n'
  + '@font-face { font-family: "SF Narrow Arial"; src: local("Arial Bold"), local("Arial-BoldMT"), local("Liberation Sans Bold"), local("Arimo Bold"); font-weight: 700; size-adjust: 90%; }\n'
  + '@font-face { font-family: "SF Narrow DejaVu"; src: local("DejaVu Sans"); size-adjust: 84%; }\n'
  + '@font-face { font-family: "SF Narrow DejaVu"; src: local("DejaVu Sans Bold"), local("DejaVuSans-Bold"); font-weight: 700; size-adjust: 84%; }';

const SCHEME_ALIAS = { tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2' };
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

/** Write the slides of `file` (a .pptx) as a page beside it; returns the page's path. */
function writeSlidesPage(file) {
  const entries = new Map(unzipSync(fs.readFileSync(file)).map(({ name, data }) => [name, data]));
  const xmlOf = (name) => (entries.has(name) ? parseXml(entries.get(name).toString('utf8')) : null);
  /** Relationship id -> zip path, for the part `part`. */
  const relsOf = (part) => {
    const rels = xmlOf(`${path.posix.dirname(part)}/_rels/${path.posix.basename(part)}.rels`);
    const map = new Map();
    for (const r of kids(find(rels, 'Relationships'), 'Relationship')) map.set(r.attrs.Id, path.posix.normalize(`${path.posix.dirname(part)}/${r.attrs.Target}`));
    return map;
  };
  const dataUri = (zipPath) => {
    const data = entries.get(zipPath);
    const type = MIME[path.extname(zipPath || '').toLowerCase()];
    return data && type ? `data:${type};base64,${data.toString('base64')}` : '';
  };

  const presPart = 'ppt/presentation.xml';
  const pres = xmlOf(presPart);
  const presRels = relsOf(presPart);
  const size = find(pres, 'p:sldSz');
  const W = Number(size?.attrs.cx) || 12192000;
  const H = Number(size?.attrs.cy) || 6858000;
  // Lengths relative to the slide's width, so everything scales with it.
  const u = (emu) => `${((Number(emu) || 0) / W * 100).toFixed(4)}cqw`;
  const pt = (points) => u(points * 12700);

  const themePath = [...entries.keys()].find((n) => /^ppt\/theme\/theme\d+\.xml$/.test(n));
  const theme = themePath ? xmlOf(themePath) : null;
  const scheme = {};
  for (const c of kids(find(theme, 'a:clrScheme'))) scheme[c.name.slice(2)] = kid(c, 'a:srgbClr')?.attrs.val || kid(c, 'a:sysClr')?.attrs.lastClr;
  const fonts = {
    '+mj-lt': kid(find(theme, 'a:majorFont'), 'a:latin')?.attrs.typeface || 'Calibri',
    '+mn-lt': kid(find(theme, 'a:minorFont'), 'a:latin')?.attrs.typeface || 'Calibri',
  };
  const fontCss = (face) => {
    const name = String(fonts[face] || face || fonts['+mn-lt']).replace(/["'<>;\\]/g, '');
    const fallback = /consolas|courier|mono/i.test(name) ? 'Consolas, "DejaVu Sans Mono", monospace'
      : /cambria|georgia|times|serif/i.test(name) && !/sans/i.test(name) ? 'Georgia, serif' : `Calibri, Carlito, ${NARROWED}, sans-serif`;
    return `"${name}", ${fallback}`;
  };
  /** A fill's color as CSS, or '' for none. */
  const color = (fillNode) => {
    const c = kid(fillNode, 'a:srgbClr') || kid(fillNode, 'a:schemeClr');
    if (!c) return '';
    const hex = c.name === 'a:srgbClr' ? c.attrs.val : scheme[SCHEME_ALIAS[c.attrs.val] || c.attrs.val];
    if (!/^[0-9a-f]{6}$/i.test(hex || '')) return '';
    const alpha = kid(c, 'a:alpha') ? Number(kid(c, 'a:alpha').attrs.val) / 100000 : 1;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return alpha < 1 ? `rgba(${r}, ${g}, ${b}, ${alpha})` : `#${hex}`;
  };

  const runHtml = (node, slideNumber, rels) => {
    if (node.name === 'a:br') return '<br>';
    const rPr = kid(node, 'a:rPr') || { attrs: {}, children: [] };
    let value = text(kid(node, 'a:t'));
    if (node.name === 'a:fld') value = value.replace('‹#›', String(slideNumber));
    const a = rPr.attrs;
    const deco = [a.u && a.u !== 'none' ? 'underline' : '', a.strike && a.strike !== 'noStrike' ? 'line-through' : ''].filter(Boolean).join(' ');
    const style = [
      a.sz ? `font-size:${pt(Number(a.sz) / 100)}` : '',
      a.b === '1' ? 'font-weight:700' : '',
      a.i === '1' ? 'font-style:italic' : '',
      deco ? `text-decoration:${deco}` : '',
      color(kid(rPr, 'a:solidFill')) ? `color:${color(kid(rPr, 'a:solidFill'))}` : '',
      kid(rPr, 'a:latin') ? `font-family:${fontCss(kid(rPr, 'a:latin').attrs.typeface)}` : '',
    ].filter(Boolean).join(';');
    const span = `<span style='${style}'>${escapeHtml(value)}</span>`;
    // A jump to another slide scrolls to it; web links stay plain text.
    const click = kid(rPr, 'a:hlinkClick');
    const target = click?.attrs.action === 'ppaction://hlinksldjump' ? slideParts.indexOf(rels?.get(click.attrs['r:id'])) + 1 : 0;
    return target ? `<a href='#slide-${target}'>${span}</a>` : span;
  };

  /** A text body's paragraphs; numbered lists count on through it. */
  const parasHtml = (txBody, slideNumber, rels) => {
    let number = 0;
    return kids(txBody, 'a:p').map((p) => {
      const pPr = kid(p, 'a:pPr') || { attrs: {}, children: [] };
      const runs = kids(p).filter((c) => ['a:r', 'a:fld', 'a:br'].includes(c.name));
      const firstSize = Number(kid(runs[0], 'a:rPr')?.attrs.sz || kid(p, 'a:endParaRPr')?.attrs.sz || 1800) / 100;
      const spc = (tag) => Number(kid(kid(pPr, tag), 'a:spcPts')?.attrs.val || 0) / 100;
      const marL = Number(pPr.attrs.marL || 0);
      const indent = Number(pPr.attrs.indent || 0);
      let bullet = '';
      const autoNum = kid(pPr, 'a:buAutoNum');
      if (autoNum) {
        number = autoNum.attrs.startAt ? Number(autoNum.attrs.startAt) : number + 1;
        bullet = `${number}.`;
      } else {
        number = 0;
        if (kid(pPr, 'a:buChar')) bullet = kid(pPr, 'a:buChar').attrs.char;
      }
      const align = { ctr: 'center', r: 'right', just: 'justify' }[pPr.attrs.algn] || 'left';
      const style = `margin:0;text-align:${align};padding-left:${u(marL)};text-indent:${u(indent)};margin-top:${pt(spc('a:spcBef'))};margin-bottom:${pt(spc('a:spcAft'))};font-size:${pt(firstSize)}`;
      const lead = bullet ? `<span style='display:inline-block;text-indent:0;width:${u(-indent || 285750)}'>${escapeHtml(bullet)}</span>` : '';
      const body = runs.map((r) => runHtml(r, slideNumber, rels)).join('') || '&nbsp;';
      return `<p style='${style}'>${lead}${body}</p>`;
    }).join('');
  };

  const boxStyle = (xfrm) => {
    const off = kid(xfrm, 'a:off');
    const ext = kid(xfrm, 'a:ext');
    return `left:${u(off?.attrs.x)};top:${u(off?.attrs.y)};width:${u(ext?.attrs.cx)};height:${u(ext?.attrs.cy)}`;
  };
  const lineCss = (ln) => {
    if (!ln || kid(ln, 'a:noFill') || !color(kid(ln, 'a:solidFill'))) return '';
    return `box-shadow:inset 0 0 0 max(1px, ${u(ln.attrs.w || 9525)}) ${color(kid(ln, 'a:solidFill'))};`;
  };

  /** One shape, picture or table of a slide (or of the master). */
  const shapeHtml = (node, rels, slideNumber) => {
    if (node.name === 'p:sp') {
      const spPr = kid(node, 'p:spPr');
      const xfrm = kid(spPr, 'a:xfrm');
      const txBody = kid(node, 'p:txBody');
      if (!xfrm || (!txBody && !kid(spPr, 'a:solidFill'))) return '';
      const geom = kid(spPr, 'a:prstGeom');
      const ext = kid(xfrm, 'a:ext');
      let radius = '';
      if (geom?.attrs.prst === 'ellipse') radius = 'border-radius:50%;';
      if (geom?.attrs.prst === 'roundRect') {
        const adj = Number((find(geom, 'a:gd')?.attrs.fmla || 'val 16667').replace('val ', ''));
        radius = `border-radius:${u(Math.min(Number(ext.attrs.cx), Number(ext.attrs.cy)) * adj / 100000)};`;
      }
      const fill = color(kid(spPr, 'a:solidFill'));
      const shadow = find(spPr, 'a:outerShdw') ? 'filter:drop-shadow(0 0.15cqw 0.4cqw rgba(15,23,42,.16));' : '';
      const bodyPr = kid(txBody, 'a:bodyPr') || { attrs: {} };
      const ins = (k, d) => u(bodyPr.attrs[k] ?? d);
      const justify = { ctr: 'center', b: 'flex-end' }[bodyPr.attrs.anchor] || 'flex-start';
      const style = `${boxStyle(xfrm)};${fill ? `background:${fill};` : ''}${radius}${lineCss(kid(spPr, 'a:ln'))}${shadow}`
        // Text insets only where there's text: padding would widen a thin bar.
        + (txBody ? `display:flex;flex-direction:column;justify-content:${justify};padding:${ins('tIns', 45720)} ${ins('rIns', 91440)} ${ins('bIns', 45720)} ${ins('lIns', 91440)}` : '');
      return `<div class='shape' style='${style}'>${txBody ? parasHtml(txBody, slideNumber, rels) : ''}</div>`;
    }
    if (node.name === 'p:pic') {
      const spPr = kid(node, 'p:spPr');
      const src = dataUri(rels.get(find(node, 'a:blip')?.attrs['r:embed']));
      if (!src) return '';
      const shadow = find(spPr, 'a:outerShdw') ? 'filter:drop-shadow(0 0.15cqw 0.4cqw rgba(15,23,42,.16));' : '';
      return `<img class='shape' alt='' src='${src}' style='${boxStyle(kid(spPr, 'a:xfrm'))};${lineCss(kid(spPr, 'a:ln'))}${shadow}'>`;
    }
    if (node.name === 'p:graphicFrame') {
      const tbl = find(node, 'a:tbl');
      if (!tbl) return '';
      const cols = kids(kid(tbl, 'a:tblGrid'), 'a:gridCol').map((c) => Number(c.attrs.w));
      const total = cols.reduce((a, b) => a + b, 0) || 1;
      const rows = kids(tbl, 'a:tr').map((tr) => `<tr style='height:${u(tr.attrs.h)}'>${kids(tr, 'a:tc').map((tc) => {
        const tcPr = kid(tc, 'a:tcPr') || { attrs: {}, children: [] };
        const edge = color(kid(kid(tcPr, 'a:lnT'), 'a:solidFill')) || '#D1D5DB';
        const pad = (k) => u(tcPr.attrs[k] || 0);
        const fill = color(kid(tcPr, 'a:solidFill'));
        return `<td style='border:max(1px, ${u(9525)}) solid ${edge};padding:${pad('marT')} ${pad('marR')} ${pad('marB')} ${pad('marL')};vertical-align:top;${fill ? `background:${fill}` : ''}'>${parasHtml(kid(tc, 'a:txBody'), slideNumber, rels)}</td>`;
      }).join('')}</tr>`).join('');
      return `<div class='shape' style='${boxStyle(kid(node, 'p:xfrm'))}'><table><colgroup>${cols.map((w) => `<col style='width:${(w / total * 100).toFixed(3)}%'>`).join('')}</colgroup>${rows}</table></div>`;
    }
    return '';
  };
  // A master's placeholders only hold prompt text ("Title"), which slides never show.
  const treeHtml = (part, slideNumber, { master = false } = {}) => {
    const doc = xmlOf(part);
    const rels = relsOf(part);
    return kids(find(doc, 'p:spTree')).filter((n) => !(master && find(n, 'p:ph'))).map((n) => shapeHtml(n, rels, slideNumber)).join('');
  };
  /** A part's own background as CSS, or null when it has none. */
  const backgroundCss = (part) => {
    const bg = find(xmlOf(part), 'p:bg');
    if (!bg) return null;
    const blip = find(bg, 'a:blip');
    if (blip) {
      const src = dataUri(relsOf(part).get(blip.attrs['r:embed']));
      if (src) return `background:#fff url("${src}") center/100% 100% no-repeat`;
    }
    const fill = color(find(bg, 'a:solidFill') ? find(bg, 'a:solidFill') : find(bg, 'p:bgRef'));
    return fill ? `background:${fill}` : null;
  };

  const masterPart = [...entries.keys()].find((n) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(n));
  const slideParts = kids(find(pres, 'p:sldIdLst'), 'p:sldId').map((s) => presRels.get(s.attrs['r:id'])).filter((p) => entries.has(p));
  const slides = slideParts.map((part, i) => {
    const slide = find(xmlOf(part), 'p:sld');
    const showMaster = slide?.attrs.showMasterSp !== '0';
    const background = backgroundCss(part) || (masterPart && backgroundCss(masterPart)) || 'background:#fff';
    const master = masterPart && showMaster ? treeHtml(masterPart, i + 1, { master: true }) : '';
    return `<section class='slide' id='slide-${i + 1}' style='${background}'>${master}${treeHtml(part, i + 1)}</section>`;
  });

  const page = path.join(path.dirname(file), 'preview-slides.html');
  fs.writeFileSync(page, `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
${NARROWED_FACES}
body { margin: 0; padding: 24px; background: #eef0f3; font-family: ${fontCss('+mn-lt')}; color: #111827; }
.slide { position: relative; container-type: inline-size; max-width: 1100px; margin: 0 auto 24px; aspect-ratio: ${W} / ${H}; overflow: hidden; box-shadow: 0 1px 3px rgba(15,23,42,.18); }
a { color: inherit; text-decoration: none; }
/* PowerPoint keeps every space in a run (indented code, repeated spaces); lines still wrap. */
.shape span { white-space: pre-wrap; }
.shape { position: absolute; box-sizing: border-box; overflow: visible; line-height: 1.2; overflow-wrap: break-word; }
img.shape { object-fit: fill; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
</style></head><body>
${slides.join('\n')}
</body></html>
`);
  return page;
}

module.exports = { writeSlidesPage, parseXml, kids, kid, find, text, NARROWED, NARROWED_FACES };
