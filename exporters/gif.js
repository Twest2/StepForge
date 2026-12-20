'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { encodeGif } = require('../core/gif');
const raster = require('../core/raster');
const text = require('../core/text-raster');
const { guideSlug, renderAllImages } = require('./common');
const { guideMetaItems, stepCount } = require('./document-layout');
const { exportText } = require('../core/export-text');
const { withBrand, brandRaster, fitRaster, overlayWatermark, textOn, hexToRgb, coverLogo } = require('./branding');

/**
 * Animated GIF exporter: an optional title card, then one frame per image
 * step with a caption bar (step number + title) and a thin progress line.
 * A brand profile adds its logo to the title card (in its cover style), its
 * text color, and optionally its logo as a watermark on every screenshot.
 */

const DEFAULT_TEMPLATE = {
  width: 960,
  frameDelayCs: 250,
  loop: 0,
  titleCard: true,
  titleOverlay: true,
  progressBar: true,
  accentColor: '#0068FF',
  background: '#F4F6F8',
};

const OPTION_INFO = {
  width: { label: 'Width', unit: 'px', min: 320, max: 1920, step: 10 },
  frameDelayCs: { label: 'Time per step', unit: 'seconds', scale: 100, min: 0.5, max: 30, step: 0.25 },
  loop: { hidden: true },
  titleCard: { label: 'Start with a title card' },
  titleOverlay: { label: 'Show step titles' },
  progressBar: { label: 'Show progress line' },
  accentColor: { label: 'Accent color', type: 'color' },
  background: { label: 'Background color', type: 'color' },
};

const INK = [24, 33, 43, 255];
const MUTED = [101, 113, 129, 255];
const WHITE = [255, 255, 255, 255];
const RULE = [217, 225, 232, 255];

function captionHeight(W) {
  return Math.round(Math.max(44, W * 0.058));
}

/**
 * The title card's detail line: the step count and the guide's details.
 * Every step counts, with a screenshot or not, so the total matches the step
 * numbers on the frames.
 */
function titleCardMeta(ast) {
  return [stepCount(ast), ...guideMetaItems(ast).map((item) => item.value)].join('  ·  ');
}

function drawTitleCard(W, H, ast, accent, bg, ink = INK) {
  const { t } = exportText(ast);
  const brand = ast.branding;
  const style = brand?.cover || 'standard';
  // Band: the whole card in the brand's primary color.
  const onBand = style === 'band' ? [...hexToRgb(textOn(brand.colors.primary)), 255] : null;
  const card = raster.createImage(W, H, style === 'band' ? accent : bg);
  const pad = Math.round(W * 0.08);
  const titleSize = Math.round(Math.max(22, Math.min(W * 0.05, H * 0.1)));
  const lines = text.wrapText(ast.guide.title || t('Untitled guide'), titleSize, W - pad * 2, { weight: 'bold', maxLines: 3 });
  const lineH = titleSize * 1.2;
  const subSize = Math.round(titleSize * 0.42);
  const meta = titleCardMeta(ast);
  // On the band, a logo that wouldn't show up sits on a white card.
  const bandHex = `#${accent.slice(0, 3).map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  const logoImg = brand ? (style === 'band' ? coverLogo(brand, bandHex)?.img : brandRaster(brand.logo)) : null;
  const logo = logoImg ? fitRaster(logoImg, Math.round(W * 0.3), Math.round(H * 0.16)) : null;
  const logoH = logo ? logo.height + Math.round(titleSize * 1.5) : 0;
  const blockH = logoH + lines.length * lineH + titleSize * 0.6 + subSize * 1.6;
  let y = Math.round((H - blockH) / 2) + logoH;
  // Centered lines up each line on the middle; the others start at the padding.
  const x = (width) => (style === 'centered' ? Math.round((W - width) / 2) : pad);

  if (logo) raster.drawImage(card, logo, x(logo.width), y - logoH);
  // Accent rule above the title, like the PDF cover.
  const ruleW = Math.round(titleSize * 1.6);
  raster.fillRoundRect(card, x(ruleW), y - Math.round(titleSize * 0.7), ruleW, Math.max(3, Math.round(titleSize * 0.14)), 3, onBand || accent);
  for (const line of lines) {
    text.drawText(card, x(text.lineWidth(line, titleSize, 'bold')), y, line, titleSize, onBand || ink, { weight: 'bold' });
    y += lineH;
  }
  y += titleSize * 0.35;
  const sub = text.fitText(meta, subSize, W - pad * 2);
  text.drawText(card, x(text.lineWidth(sub, subSize)), y, sub, subSize, onBand || MUTED);
  return card;
}

function drawCaption(frame, y, h, step, accent, ink = INK, ast = null) {
  const { t } = exportText(ast);
  const W = frame.width;
  raster.fillRect(frame, 0, y, W, h, WHITE);
  raster.fillRect(frame, 0, y, W, 1, RULE);
  const size = Math.round(h * 0.36);
  const badgeH = Math.round(h * 0.56);
  const numSize = Math.round(badgeH * 0.5);
  const num = String(step.number);
  const badgeW = Math.max(badgeH, Math.round(text.lineWidth(num, numSize, 'bold') + badgeH * 0.6));
  const pad = Math.round(h * 0.34);
  const by = y + Math.round((h - badgeH) / 2);
  raster.fillRoundRect(frame, pad, by, badgeW, badgeH, badgeH / 2, accent);
  text.drawTextCentered(frame, pad + badgeW / 2, by + badgeH / 2, num, numSize, WHITE, { weight: 'bold' });
  const tx = pad + badgeW + Math.round(h * 0.28);
  // A long title is cut short, never the label.
  const skipped = step.skipped ? ` ${t('(skipped)')}` : '';
  const title = text.fitText(step.title || t('Untitled step'), size, W - tx - pad - text.lineWidth(skipped, size, 'bold'), { weight: 'bold' }) + skipped;
  text.drawTextCentered(frame, tx + text.lineWidth(title, size, 'bold') / 2, y + h / 2, title, size, ink, { weight: 'bold' });
}

function exportGifGuide(ast, outDir, template = {}) {
  const tpl = withBrand('gif', DEFAULT_TEMPLATE, ast, template);
  const brand = ast.branding;
  const ink = brand ? [...hexToRgb(brand.colors.text), 255] : INK;
  const mark = brand?.watermark.enabled ? brandRaster(brand.logo) : null;
  const images = renderAllImages(ast);
  const stepsWithImages = ast.steps.filter((s) => images.has(s.stepId));
  if (!stepsWithImages.length) throw new Error('This guide has no screenshots to put in a GIF.');

  // Frame height derives from the median aspect ratio so most shots fit.
  const ratios = stepsWithImages.map((s) => {
    const img = images.get(s.stepId);
    return img.height / img.width;
  }).sort((a, b) => a - b);
  const ratio = ratios[Math.floor(ratios.length / 2)];
  const W = Math.round(Math.max(160, Math.min(4000, Number(tpl.width) || DEFAULT_TEMPLATE.width)));
  const capH = tpl.titleOverlay ? captionHeight(W) : 0;
  const progH = tpl.progressBar ? Math.max(3, Math.round(W / 240)) : 0;
  const shotH = Math.round(W * ratio);
  const H = shotH + capH + progH;
  const accent = raster.parseColor(tpl.accentColor, [0, 104, 255, 255]);
  const bg = raster.parseColor(tpl.background, [244, 246, 248, 255]);

  const frames = [];
  const delays = [];
  const stepDelay = Math.max(20, Number(tpl.frameDelayCs) || DEFAULT_TEMPLATE.frameDelayCs);

  if (tpl.titleCard) {
    frames.push(drawTitleCard(W, H, ast, accent, bg, ink));
    delays.push(Math.max(150, Math.round(stepDelay * 0.8)));
  }

  stepsWithImages.forEach((step, i) => {
    const frame = raster.createImage(W, H, bg);
    const src = images.get(step.stepId);
    let dw = W, dh = Math.round((src.height / src.width) * W);
    if (dh > shotH) { dh = shotH; dw = Math.round((src.width / src.height) * shotH); }
    const shot = raster.resize(src, dw, dh);
    if (mark) overlayWatermark(shot, mark, brand.watermark);
    raster.drawImage(frame, shot, Math.round((W - dw) / 2), Math.round((shotH - dh) / 2));
    if (tpl.titleOverlay) drawCaption(frame, shotH, capH, step, accent, ink, ast);
    if (tpl.progressBar) {
      raster.fillRect(frame, 0, H - progH, W, progH, RULE);
      raster.fillRect(frame, 0, H - progH, Math.round((W * (i + 1)) / stepsWithImages.length), progH, accent);
    }
    frames.push(frame);
    // Linger on the final step before the loop restarts.
    delays.push(i === stepsWithImages.length - 1 ? Math.round(stepDelay * 1.6) : stepDelay);
  });

  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${guideSlug(ast)}.gif`);
  fs.writeFileSync(file, encodeGif(frames, { delays, loop: tpl.loop }));
  return { file, frameCount: frames.length, width: W, height: H };
}

module.exports = { exportGifGuide, titleCardMeta, DEFAULT_TEMPLATE, OPTION_INFO };
