'use strict';

const text = require('./text-raster');
const { layoutBoxText, tooltipPadding } = require('./text-wrap');
const { pixelRect, fillFromSurroundings } = require('./blur-fill');
const shapes = require('./annotation-shapes');
const { spotlightAreas } = require('./annotation-properties');

/**
 * Software rasterizer for annotation rendering in exports. Operates on
 * RGBA images ({ width, height, data: Buffer }). The same normalized
 * annotation scene graph drawn by the editor canvas is burned into pixels
 * here, so exports match the editor.
 *
 * Stroke widths are normalized to a 1000px-wide reference image and scaled,
 * font sizes are fractions of image height — both resolution-independent.
 */

function createImage(width, height, color = [255, 255, 255, 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = color[0]; data[p + 1] = color[1]; data[p + 2] = color[2]; data[p + 3] = color[3];
  }
  return { width, height, data };
}

function cloneImage(img) {
  return { width: img.width, height: img.height, data: Buffer.from(img.data) };
}

function parseColor(str, fallback = [0, 0, 0, 255]) {
  if (Array.isArray(str)) return str;
  if (typeof str !== 'string' || str === 'transparent' || str === 'none' || str === '') return str === undefined ? fallback : [0, 0, 0, 0];
  const m = /^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(str.trim());
  if (!m) return fallback;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff, m[2] ? parseInt(m[2], 16) : 255];
}

function blendPixel(img, x, y, color) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const a = color[3] / 255;
  if (a <= 0) return;
  const p = (y * img.width + x) * 4;
  const d = img.data;
  if (a >= 1) {
    d[p] = color[0]; d[p + 1] = color[1]; d[p + 2] = color[2]; d[p + 3] = 255;
    return;
  }
  d[p] = Math.round(color[0] * a + d[p] * (1 - a));
  d[p + 1] = Math.round(color[1] * a + d[p + 1] * (1 - a));
  d[p + 2] = Math.round(color[2] * a + d[p + 2] * (1 - a));
  d[p + 3] = Math.max(d[p + 3], Math.round(255 * a));
}

function fillRect(img, x, y, w, h, color) {
  const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(img.width, Math.round(x + w)), y1 = Math.min(img.height, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) blendPixel(img, xx, yy, color);
  }
}

function strokeRect(img, x, y, w, h, color, t) {
  fillRect(img, x - t / 2, y - t / 2, w + t, t, color);             // top
  fillRect(img, x - t / 2, y + h - t / 2, w + t, t, color);         // bottom
  fillRect(img, x - t / 2, y + t / 2, t, h - t, color);             // left
  fillRect(img, x + w - t / 2, y + t / 2, t, h - t, color);         // right
}

function ovalCoverage(cx, cy, rx, ry, px, py) {
  const dx = (px - cx) / rx, dy = (py - cy) / ry;
  return dx * dx + dy * dy;
}

/** Approximate pixel coverage (0..1) of an ellipse, anti-aliased across its edge. */
function ovalEdgeCoverage(cx, cy, rx, ry, px, py) {
  const dx = px - cx, dy = py - cy;
  const f = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) - 1;
  const gx = (2 * dx) / (rx * rx), gy = (2 * dy) / (ry * ry);
  const g = Math.hypot(gx, gy);
  const dist = g > 1e-9 ? -f / g : Math.min(rx, ry);
  return Math.max(0, Math.min(1, dist + 0.5));
}

function withAlpha(color, cov) {
  return [color[0], color[1], color[2], Math.round(color[3] * cov)];
}

function fillOval(img, x, y, w, h, color) {
  const cx = x + w / 2, cy = y + h / 2, rx = Math.max(1, w / 2), ry = Math.max(1, h / 2);
  const y0 = Math.max(0, Math.floor(y) - 1), y1 = Math.min(img.height, Math.ceil(y + h) + 1);
  const x0 = Math.max(0, Math.floor(x) - 1), x1 = Math.min(img.width, Math.ceil(x + w) + 1);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const cov = ovalEdgeCoverage(cx, cy, rx, ry, xx + 0.5, yy + 0.5);
      if (cov > 0) blendPixel(img, xx, yy, cov >= 1 ? color : withAlpha(color, cov));
    }
  }
}

function strokeOval(img, x, y, w, h, color, t) {
  const cx = x + w / 2, cy = y + h / 2;
  const rxO = Math.max(1, w / 2 + t / 2), ryO = Math.max(1, h / 2 + t / 2);
  const rxI = Math.max(0.5, w / 2 - t / 2), ryI = Math.max(0.5, h / 2 - t / 2);
  const y0 = Math.max(0, Math.floor(cy - ryO) - 1), y1 = Math.min(img.height, Math.ceil(cy + ryO) + 1);
  const x0 = Math.max(0, Math.floor(cx - rxO) - 1), x1 = Math.min(img.width, Math.ceil(cx + rxO) + 1);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const px = xx + 0.5, py = yy + 0.5;
      const cov = ovalEdgeCoverage(cx, cy, rxO, ryO, px, py) - ovalEdgeCoverage(cx, cy, rxI, ryI, px, py);
      if (cov > 0) blendPixel(img, xx, yy, cov >= 1 ? color : withAlpha(color, cov));
    }
  }
}

function drawLine(img, x0, y0, x1, y1, color, t) {
  const half = Math.max(0.5, t / 2);
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1));
  const maxX = Math.min(img.width, Math.ceil(Math.max(x0, x1) + half + 1));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1));
  const maxY = Math.min(img.height, Math.ceil(Math.max(y0, y1) + half + 1));
  const dx = x1 - x0, dy = y1 - y0;
  const lenSq = dx * dx + dy * dy || 1;
  for (let yy = minY; yy < maxY; yy++) {
    for (let xx = minX; xx < maxX; xx++) {
      const px = xx + 0.5, py = yy + 0.5;
      let u = ((px - x0) * dx + (py - y0) * dy) / lenSq;
      u = Math.max(0, Math.min(1, u));
      const ex = x0 + u * dx - px, ey = y0 + u * dy - py;
      if (ex * ex + ey * ey <= half * half) blendPixel(img, xx, yy, color);
    }
  }
}

/** Scanline polygon fill (even-odd). points: [[x,y],...] */
function fillPolygon(img, points, color) {
  const ys = points.map((p) => p[1]);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(img.height, Math.ceil(Math.max(...ys)));
  for (let yy = y0; yy < y1; yy++) {
    const scanY = yy + 0.5;
    const xs = [];
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      if ((ay <= scanY && by > scanY) || (by <= scanY && ay > scanY)) {
        xs.push(ax + ((scanY - ay) / (by - ay)) * (bx - ax));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.round(xs[k]));
      const xb = Math.min(img.width, Math.round(xs[k + 1]));
      for (let xx = xa; xx < xb; xx++) blendPixel(img, xx, yy, color);
    }
  }
}

function drawArrow(img, x0, y0, x1, y1, color, t) {
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const headLen = Math.min(len * 0.4, Math.max(10, t * 4));
  const ux = dx / len, uy = dy / len;
  const bx = x1 - ux * headLen, by = y1 - uy * headLen;
  drawLine(img, x0, y0, bx, by, color, t);
  const wing = headLen * 0.5;
  fillPolygon(img, [
    [x1, y1],
    [bx - uy * wing, by + ux * wing],
    [bx + uy * wing, by - ux * wing],
  ], color);
}

/**
 * Stroke a polyline [[x, y], ...] with round ends and joins. Each pixel is
 * blended once, so a see-through color doesn't darken where segments meet.
 */
function strokePolyline(img, points, color, t) {
  if (!points.length) return;
  const half = Math.max(0.5, t / 2);
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const minX = Math.max(0, Math.floor(Math.min(...xs) - half - 1));
  const maxX = Math.min(img.width, Math.ceil(Math.max(...xs) + half + 1));
  const minY = Math.max(0, Math.floor(Math.min(...ys) - half - 1));
  const maxY = Math.min(img.height, Math.ceil(Math.max(...ys) + half + 1));
  const mw = maxX - minX, mh = maxY - minY;
  if (mw <= 0 || mh <= 0) return;
  const mask = new Uint8Array(mw * mh);
  const segments = points.length === 1 ? [[points[0], points[0]]] : points.slice(1).map((p, i) => [points[i], p]);
  for (const [[x0, y0], [x1, y1]] of segments) {
    const sx0 = Math.max(minX, Math.floor(Math.min(x0, x1) - half - 1));
    const sx1 = Math.min(maxX, Math.ceil(Math.max(x0, x1) + half + 1));
    const sy0 = Math.max(minY, Math.floor(Math.min(y0, y1) - half - 1));
    const sy1 = Math.min(maxY, Math.ceil(Math.max(y0, y1) + half + 1));
    const dx = x1 - x0, dy = y1 - y0;
    const lenSq = dx * dx + dy * dy;
    for (let yy = sy0; yy < sy1; yy++) {
      for (let xx = sx0; xx < sx1; xx++) {
        const m = (yy - minY) * mw + (xx - minX);
        if (mask[m]) continue;
        const px = xx + 0.5, py = yy + 0.5;
        const u = lenSq ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq)) : 0;
        const ex = x0 + u * dx - px, ey = y0 + u * dy - py;
        if (ex * ex + ey * ey <= half * half) mask[m] = 1;
      }
    }
  }
  for (let yy = 0; yy < mh; yy++) {
    for (let xx = 0; xx < mw; xx++) if (mask[yy * mw + xx]) blendPixel(img, xx + minX, yy + minY, color);
  }
}

/** A freehand pen stroke: points are fractions of the box (x, y, w, h in pixels). */
function drawPen(img, points, x, y, w, h, color, t) {
  strokePolyline(img, shapes.penPolyline(shapes.penPoints(points, x, y, w, h)), color, t);
}

/** An arrow bent into a curve (see core/annotation-shapes.js), with the straight arrow's head. */
function drawCurvedArrow(img, x0, y0, x1, y1, bend, color, t) {
  const g = shapes.curvedArrowGeometry(x0, y0, x1, y1, bend, t);
  strokePolyline(img, shapes.shaftPolyline(g.shaft), color, t);
  fillPolygon(img, g.head, color);
}

/** Nearest-neighbour scaled copy of a region (used by magnify). */
function magnifyRegion(img, x, y, w, h, zoom, borderColor, t) {
  const src = cloneImage(img);
  const cx = x + w / 2, cy = y + h / 2;
  const sw = w / zoom, sh = h / zoom;
  const sx0 = cx - sw / 2, sy0 = cy - sh / 2;
  const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(img.width, Math.round(x + w)), y1 = Math.min(img.height, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      // Only inside the oval lens
      if (ovalCoverage(cx, cy, w / 2, h / 2, xx + 0.5, yy + 0.5) > 1) continue;
      const sx = Math.min(img.width - 1, Math.max(0, Math.round(sx0 + ((xx - x) / w) * sw)));
      const sy = Math.min(img.height - 1, Math.max(0, Math.round(sy0 + ((yy - y) / h) * sh)));
      const sp = (sy * src.width + sx) * 4;
      const dp = (yy * img.width + xx) * 4;
      img.data[dp] = src.data[sp]; img.data[dp + 1] = src.data[sp + 1];
      img.data[dp + 2] = src.data[sp + 2]; img.data[dp + 3] = 255;
    }
  }
  strokeOval(img, x, y, w, h, borderColor, t);
}

/** Anti-aliased coverage (0..1) of a pixel centre by a rounded rectangle (w, h >= 0). */
function roundRectCoverage(x, y, w, h, r, px, py) {
  const hw = w / 2, hh = h / 2;
  const qx = Math.abs(px - (x + hw)) - (hw - r);
  const qy = Math.abs(py - (y + hh)) - (hh - r);
  const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  return Math.max(0, Math.min(1, 0.5 - dist));
}

/**
 * Spotlights: one dark overlay over the whole image with every area cut out
 * of it, so overlapping or separate spotlights all stay bright and the rest is
 * darkened once. Matches the editor canvas drawing black at `darkness` and
 * erasing each area (destination-out).
 */
function drawSpotlights(img, areas, darkness) {
  if (!areas.length || !(darkness > 0)) return;
  const a = Math.min(1, darkness);
  const d = img.data;
  for (let yy = 0; yy < img.height; yy++) {
    const py = yy + 0.5;
    const row = areas.filter((s) => py >= s.y - 1 && py <= s.y + s.h + 1);
    for (let xx = 0; xx < img.width; xx++) {
      const px = xx + 0.5;
      let keep = 1; // how much of the overlay is left at this pixel
      for (const s of row) {
        if (px < s.x - 1 || px > s.x + s.w + 1 || s.w <= 0 || s.h <= 0) continue;
        const cov = s.oval
          ? ovalEdgeCoverage(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, px, py)
          : roundRectCoverage(s.x, s.y, s.w, s.h, s.radius, px, py);
        keep *= 1 - cov;
        if (keep <= 0) break;
      }
      if (keep <= 0) continue;
      const alpha = a * keep;
      const p = (yy * img.width + xx) * 4;
      d[p] = Math.round(d[p] * (1 - alpha));
      d[p + 1] = Math.round(d[p + 1] * (1 - alpha));
      d[p + 2] = Math.round(d[p + 2] * (1 - alpha));
      d[p + 3] = Math.max(d[p + 3], Math.round(255 * alpha));
    }
  }
}

// ---- text -----------------------------------------------------------------

function measureText(str, sizePx, opts = {}) {
  return text.measureText(str, sizePx, opts.weight);
}

function drawText(img, x, y, str, sizePx, color, opts) {
  text.drawText(img, x, y, str, sizePx, color, opts);
}

function drawTextCentered(img, cx, cy, str, sizePx, color, opts) {
  text.drawTextCentered(img, cx, cy, str, sizePx, color, opts);
}

/** Filled rectangle with anti-aliased rounded corners. */
function fillRoundRect(img, x, y, w, h, r, color) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (r < 1) { fillRect(img, x, y, w, h, color); return; }
  fillRect(img, x + r, y, w - 2 * r, h, color);
  fillRect(img, x, y + r, r, h - 2 * r, color);
  fillRect(img, x + w - r, y + r, r, h - 2 * r, color);
  const corners = [[x + r, y + r], [x + w - r, y + r], [x + r, y + h - r], [x + w - r, y + h - r]];
  corners.forEach(([cx, cy], i) => {
    const qx = i % 2 === 0 ? Math.floor(x) : Math.round(x + w - r);
    const qy = i < 2 ? Math.floor(y) : Math.round(y + h - r);
    for (let yy = qy; yy < qy + Math.ceil(r) + 1; yy++) {
      for (let xx = qx; xx < qx + Math.ceil(r) + 1; xx++) {
        const inCornerX = i % 2 === 0 ? xx < Math.round(x + r) : xx >= Math.round(x + w - r);
        const inCornerY = i < 2 ? yy < Math.round(y + r) : yy >= Math.round(y + h - r);
        if (!inCornerX || !inCornerY) continue;
        const cov = ovalEdgeCoverage(cx, cy, r, r, xx + 0.5, yy + 0.5);
        if (cov > 0) blendPixel(img, xx, yy, cov >= 1 ? color : withAlpha(color, cov));
      }
    }
  });
}

function drawCursorIcon(img, x, y, sizePx, color) {
  const s = sizePx;
  fillPolygon(img, [
    [x, y], [x, y + s], [x + s * 0.28, y + s * 0.75],
    [x + s * 0.45, y + s * 1.05], [x + s * 0.58, y + s * 0.98],
    [x + s * 0.42, y + s * 0.68], [x + s * 0.72, y + s * 0.68],
  ], [255, 255, 255, 255]);
  // dark outline by drawing slightly smaller inner arrow
  fillPolygon(img, [
    [x + 2, y + 4], [x + 2, y + s - 3], [x + s * 0.26, y + s * 0.7],
    [x + s * 0.42, y + s * 0.98], [x + s * 0.52, y + s * 0.93],
    [x + s * 0.37, y + s * 0.63], [x + s * 0.62, y + s * 0.63],
  ], color);
}

// ---- composition ----------------------------------------------------------

function crop(img, x, y, w, h) {
  const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
  const cw = Math.min(img.width - x0, Math.round(w)), ch = Math.min(img.height - y0, Math.round(h));
  if (cw <= 0 || ch <= 0) throw new Error('crop: empty region');
  const out = createImage(cw, ch);
  for (let yy = 0; yy < ch; yy++) {
    img.data.copy(out.data, yy * cw * 4, ((y0 + yy) * img.width + x0) * 4, ((y0 + yy) * img.width + x0 + cw) * 4);
  }
  return out;
}

/** Area-averaging downscale: every source pixel contributes, so fine UI text stays legible. */
function shrink(img, w, h) {
  const out = createImage(w, h);
  const kx = img.width / w, ky = img.height / h;
  const acc = new Float64Array(4);
  for (let yy = 0; yy < h; yy++) {
    const sy0 = yy * ky, sy1 = sy0 + ky;
    for (let xx = 0; xx < w; xx++) {
      const sx0 = xx * kx, sx1 = sx0 + kx;
      acc.fill(0);
      let area = 0;
      for (let sy = Math.floor(sy0); sy < Math.min(img.height, Math.ceil(sy1)); sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        for (let sx = Math.floor(sx0); sx < Math.min(img.width, Math.ceil(sx1)); sx++) {
          const wgt = wy * (Math.min(sx + 1, sx1) - Math.max(sx, sx0));
          const p = (sy * img.width + sx) * 4;
          acc[0] += img.data[p] * wgt; acc[1] += img.data[p + 1] * wgt;
          acc[2] += img.data[p + 2] * wgt; acc[3] += img.data[p + 3] * wgt;
          area += wgt;
        }
      }
      const dp = (yy * w + xx) * 4;
      for (let c = 0; c < 4; c++) out.data[dp + c] = Math.round(acc[c] / area);
    }
  }
  return out;
}

/** Resize: area-averaged when shrinking, bilinear when enlarging. */
function resize(img, w, h) {
  if (w < img.width && h < img.height) return shrink(img, w, h);
  const out = createImage(w, h);
  for (let yy = 0; yy < h; yy++) {
    const sy = ((yy + 0.5) * img.height) / h - 0.5;
    const y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(img.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let xx = 0; xx < w; xx++) {
      const sx = ((xx + 0.5) * img.width) / w - 0.5;
      const x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(img.width - 1, x0 + 1);
      const fx = sx - x0;
      const dp = (yy * w + xx) * 4;
      for (let c = 0; c < 4; c++) {
        const p00 = img.data[(y0 * img.width + x0) * 4 + c];
        const p01 = img.data[(y0 * img.width + x1) * 4 + c];
        const p10 = img.data[(y1 * img.width + x0) * 4 + c];
        const p11 = img.data[(y1 * img.width + x1) * 4 + c];
        out.data[dp + c] = Math.round(
          p00 * (1 - fx) * (1 - fy) + p01 * fx * (1 - fy) + p10 * (1 - fx) * fy + p11 * fx * fy
        );
      }
    }
  }
  return out;
}

function drawImage(dst, src, dx, dy) {
  for (let yy = 0; yy < src.height; yy++) {
    for (let xx = 0; xx < src.width; xx++) {
      const sp = (yy * src.width + xx) * 4;
      blendPixel(dst, dx + xx, dy + yy, [src.data[sp], src.data[sp + 1], src.data[sp + 2], src.data[sp + 3]]);
    }
  }
}

// ---- annotation rendering ---------------------------------------------------

// Spotlights darken the screenshot (with blurs, highlights and magnifiers);
// shapes, text and badges are drawn over the overlay.
const DRAW_ORDER = { blur: 0, highlight: 1, magnify: 2, spotlight: 2.5, rect: 3, oval: 3, line: 3, pen: 3, arrow: 3, curvedArrow: 3, cursor: 4, number: 5, text: 6, tooltip: 7 };

/**
 * Burn annotations into a copy of the base image. Annotation coords are
 * fractions of the image; returns a new image.
 */
function renderAnnotations(baseImg, annotations = []) {
  const img = cloneImage(baseImg);
  const W = img.width, H = img.height;
  const px = (frac, total) => frac * total;
  const strokePx = (sw) => Math.max(1, Math.round((sw || 3) * W / 1000));
  const fontPx = (style) => Math.max(8, Math.round((style.fontSize || 0.022) * H));
  const semibold = { weight: 'bold' };

  const ordered = [...annotations].sort((a, b) => (DRAW_ORDER[a.type] ?? 3) - (DRAW_ORDER[b.type] ?? 3));
  // No blur may read pixels under any blur, so overlapping blurs can't leak.
  const hidden = annotations.filter((a) => a.type === 'blur')
    .map((a) => pixelRect(img, px(a.x, W), px(a.y, H), px(a.w, W), px(a.h, H))).filter(Boolean);

  const spotlights = spotlightAreas(annotations, (a) => ({ x: px(a.x, W), y: px(a.y, H), w: px(a.w, W), h: px(a.h, H) }), W / 1000);
  let spotlightsDrawn = false;

  for (const ann of ordered) {
    const x = px(ann.x, W), y = px(ann.y, H), w = px(ann.w, W), h = px(ann.h, H);
    const style = ann.style || {};
    const stroke = parseColor(style.stroke, [229, 72, 77, 255]);
    const fill = parseColor(style.fill, [0, 0, 0, 0]);
    const textColor = parseColor(style.textColor, [255, 255, 255, 255]);
    const t = strokePx(style.strokeWidth);

    switch (ann.type) {
      case 'rect':
        if (fill[3] > 0) fillRect(img, x, y, w, h, fill);
        strokeRect(img, x, y, w, h, stroke, t);
        break;
      case 'oval':
        if (fill[3] > 0) fillOval(img, x, y, w, h, fill);
        strokeOval(img, x, y, w, h, stroke, t);
        break;
      case 'line':
        drawLine(img, x, y, x + w, y + h, stroke, t);
        break;
      case 'arrow':
        drawArrow(img, x, y, x + w, y + h, stroke, t);
        break;
      case 'curvedArrow':
        drawCurvedArrow(img, x, y, x + w, y + h, ann.bend, stroke, t);
        break;
      case 'pen':
        drawPen(img, ann.points, x, y, w, h, stroke, t);
        break;
      case 'blur': {
        const r = pixelRect(img, x, y, w, h);
        if (r) fillFromSurroundings(img, r, { radius: ann.radius || 8, hidden });
        break;
      }
      case 'highlight':
        fillRect(img, x, y, w, h, [255, 235, 59, 105]);
        break;
      case 'magnify':
        magnifyRegion(img, x, y, w, h, ann.zoom || 2, stroke, t);
        break;
      case 'spotlight':
        // The first spotlight draws the overlay for all of them.
        if (!spotlightsDrawn) drawSpotlights(img, spotlights.areas, spotlights.darkness);
        spotlightsDrawn = true;
        break;
      case 'text': {
        // Wrapped to the box at its own font size; lines that don't fit are left out, like the editor.
        const layout = layoutBoxText({
          text: ann.text || '', width: w, height: h, size: fontPx(style), minSize: fontPx(style), ellipsis: false,
          measure: (str, size) => text.lineWidth(str, size, semibold.weight),
        });
        drawText(img, x, y, layout.lines.join('\n'), layout.size, stroke[3] > 0 ? stroke : [0, 0, 0, 255], semibold);
        break;
      }
      case 'tooltip': {
        const bg = parseColor(style.fill === 'transparent' || !style.fill ? '#1F2937' : style.fill);
        fillRoundRect(img, x, y, w, h, Math.min(6 * W / 1000 + 2, h / 3), bg);
        const tail = style.tail || 'bottom';
        const ts = Math.max(6, Math.min(w, h) * 0.25);
        if (tail === 'bottom') fillPolygon(img, [[x + w / 2 - ts, y + h], [x + w / 2 + ts, y + h], [x + w / 2, y + h + ts * 1.4]], bg);
        if (tail === 'top') fillPolygon(img, [[x + w / 2 - ts, y], [x + w / 2 + ts, y], [x + w / 2, y - ts * 1.4]], bg);
        if (tail === 'left') fillPolygon(img, [[x, y + h / 2 - ts], [x, y + h / 2 + ts], [x - ts * 1.4, y + h / 2]], bg);
        if (tail === 'right') fillPolygon(img, [[x + w, y + h / 2 - ts], [x + w, y + h / 2 + ts], [x + w + ts * 1.4, y + h / 2]], bg);
        // Wrapped onto as many lines as the box holds (core/text-wrap.js), like the editor.
        const pad = tooltipPadding(fontPx(style));
        const layout = layoutBoxText({
          text: ann.text || '', width: w - pad.x * 2, height: h - pad.y * 2, size: fontPx(style),
          measure: (str, size) => text.lineWidth(str, size, semibold.weight),
        });
        drawTextCentered(img, x + w / 2, y + h / 2, layout.lines.join('\n'), layout.size, textColor, semibold);
        break;
      }
      case 'number': {
        const r = Math.max(8, Math.min(w, h) / 2);
        const cx = x + w / 2, cy = y + h / 2;
        fillOval(img, cx - r, cy - r, r * 2, r * 2, stroke);
        drawTextCentered(img, cx, cy, String(ann.value ?? '?'), Math.max(8, r), textColor, semibold);
        break;
      }
      case 'cursor':
        drawCursorIcon(img, x, y, Math.max(12, Math.min(w, h)), [17, 24, 39, 255]);
        break;
      default:
        break;
    }
  }
  return img;
}

/**
 * Apply focused view (zoom/pan crop, then scale back to original size).
 * panX/panY are 0..1 fractions of the available pan range, not absolute
 * image positions: 0 puts the crop at the left/bottom edge, 1 at the
 * right/top edge, 0.5 centers it. Y is inverted so panY increases upward.
 */
function applyFocusedView(img, fv) {
  if (!fv || !fv.enabled || !(fv.zoom > 1)) return img;
  const vw = img.width / fv.zoom, vh = img.height / fv.zoom;
  const panX = fv.panX ?? 0.5, panY = fv.panY ?? 0.5;
  const cropX = panX * (img.width - vw);
  const cropY = (1 - panY) * (img.height - vh);
  const region = crop(img, cropX, cropY, vw, vh);
  return resize(region, img.width, img.height);
}

module.exports = {
  createImage, cloneImage, parseColor, blendPixel,
  fillRect, strokeRect, fillOval, strokeOval, drawLine, drawArrow,
  strokePolyline, drawPen, drawCurvedArrow,
  fillRoundRect, fillPolygon, magnifyRegion, drawSpotlights,
  measureText, drawText, drawTextCentered, drawCursorIcon,
  crop, resize, drawImage,
  renderAnnotations, applyFocusedView,
};
