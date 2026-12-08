'use strict';

(() => {

/**
 * AnnotationCanvas: renders a step's working image plus its normalized
 * annotation scene graph, and provides editing interactions (create, select,
 * move, resize, nudge, crop). Geometry rules mirror core/raster.js so the
 * editor shows what exports produce.
 */

const textWrap = () => window.StepForgeTextWrap;

const DRAW_ORDER = { blur: 0, highlight: 1, magnify: 2, spotlight: 2.5, rect: 3, oval: 3, line: 3, pen: 3, arrow: 3, curvedArrow: 3, cursor: 4, number: 5, text: 6, tooltip: 7 };
const POINT_TOOLS = new Set(['line', 'arrow', 'curvedArrow']);
// Drawn strokes are picked by distance to the stroke, not by their box.
const STROKE_TOOLS = new Set(['curvedArrow', 'pen']);
const HANDLE_SIZE = 8;
// Pen and curved arrow geometry, shared with exports (core/annotation-shapes.js).
const shapes = () => window.StepForgeAnnotationShapes;

class AnnotationCanvas {
  constructor(canvasEl, callbacks = {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.cb = callbacks; // { onChange, onSelect, onCrop, onRequestText, onToolUsed }
    this.image = null;   // HTMLImageElement
    this.imgW = 0;
    this.imgH = 0;
    this.annotations = [];
    this.tool = 'select';
    this.zoomMode = 'fit';
    this.scale = 1;
    this.selectedId = null;
    this.drag = null;
    this.cropRect = null;
    this.focusedView = null;
    // Size on screen in CSS pixels. The canvas's own pixel grid is this times
    // the display's scale factor, so the screenshot stays sharp on scaled
    // displays (125%, 150%, 200%…).
    this.viewW = 1;
    this.viewH = 1;
    this.dpr = 1;
    // Finished blur fills, keyed by everything a fill depends on, so redraws
    // that don't change a blur reuse it instead of refilling it.
    this.blurCache = new Map();
    this.frame = null;
    this.watchPixelRatio();

    canvasEl.addEventListener('pointerdown', (e) => this.onDown(e));
    canvasEl.addEventListener('pointermove', (e) => this.onMove(e));
    canvasEl.addEventListener('pointerup', (e) => this.onUp(e));
    canvasEl.addEventListener('dblclick', (e) => this.onDblClick(e));
  }

  setImage(image, w, h) {
    this.image = image;
    this.imgW = w || 0;
    this.imgH = h || 0;
    this.cropRect = null;
    this.sourceCtx = null;
    this.blurCache.clear();
    if (!image || !this.imgW || !this.imgH) {
      this.resize(1, 1);
      this.render();
      return;
    }
    // The editor sets the new step's annotations right after this, so draw
    // once on the next frame rather than now with the old ones.
    this.applyZoom({ defer: true });
  }

  setAnnotations(annotations) {
    this.annotations = annotations || [];
    if (!this.annotations.some((a) => a.id === this.selectedId)) this.selectedId = null;
    this.requestRender();
  }

  // The focused view crops and zooms the canvas itself to match what
  // exports produce. Annotation data stays in full-image-normalized
  // coordinates; only the on-screen viewport changes.
  setFocusedView(focusedView) {
    this.focusedView = focusedView || null;
    this.requestRender();
  }

  setTool(tool) {
    this.tool = tool;
    this.cropRect = null;
    if (tool !== 'select') this.select(null);
    this.requestRender();
  }

  setZoom(mode) {
    this.zoomMode = mode;
    this.applyZoom();
  }

  applyZoom({ defer = false } = {}) {
    if (!this.image) return;
    const wrap = this.canvas.parentElement;
    if (this.zoomMode === 'fit') {
      const availW = Math.max(1, wrap.clientWidth - 40);
      const availH = Math.max(1, wrap.clientHeight - 40);
      this.scale = Math.min(availW / this.imgW, availH / this.imgH, 1);
    } else {
      // The stylesheet caps the canvas at the pane's size (max-width and
      // max-height: 100%). Apply that cap here, keeping the image's shape,
      // since the canvas's CSS size is set explicitly below.
      const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' ? window.getComputedStyle(wrap) : null;
      const padX = style ? (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) : 0;
      const padY = style ? (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0) : 0;
      this.scale = Math.min(Number(this.zoomMode) || 1,
        Math.max(1, wrap.clientWidth - padX) / this.imgW,
        this.cb.constrainHeight === false ? Infinity : Math.max(1, wrap.clientHeight - padY) / this.imgH);
    }
    const resized = this.resize(Math.max(1, Math.round(this.imgW * this.scale)), Math.max(1, Math.round(this.imgH * this.scale)));
    // Resizing clears the canvas. Pane resizes land here after this frame's
    // scheduled redraw has run, so redraw now or the canvas flashes blank.
    if (resized && !defer) this.render();
    else this.requestRender();
  }

  // Sets the on-screen size in CSS pixels and the pixel grid behind it.
  // True if anything changed (which clears the canvas).
  resize(viewW, viewH) {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const width = Math.max(1, Math.round(viewW * dpr));
    const height = Math.max(1, Math.round(viewH * dpr));
    if (viewW === this.viewW && viewH === this.viewH && dpr === this.dpr
      && this.canvas.width === width && this.canvas.height === height) return false;
    this.viewW = viewW;
    this.viewH = viewH;
    this.dpr = dpr;
    this.canvas.width = width;
    this.canvas.height = height;
    if (this.canvas.style) {
      this.canvas.style.width = `${viewW}px`;
      this.canvas.style.height = `${viewH}px`;
    }
    return true;
  }

  // Moving the window to a display with another scale factor changes
  // devicePixelRatio without resizing anything, so watch for it directly.
  watchPixelRatio() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    const onChange = () => {
      this.applyZoom();
      this.watchPixelRatio();
    };
    this.pixelRatioQuery = query;
    this.pixelRatioChanged = onChange;
    query.addEventListener('change', onChange, { once: true });
  }

  destroy() {
    this.pixelRatioQuery?.removeEventListener('change', this.pixelRatioChanged);
    if (this.frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.frame);
    this.frame = null;
    this.blurCache.clear();
    this.image = null;
    this.sourceCtx = null;
  }

  select(id) {
    this.selectedId = id;
    if (this.cb.onSelect) this.cb.onSelect(this.annotations.find((a) => a.id === id) || null);
    this.requestRender();
  }

  selected() {
    return this.annotations.find((a) => a.id === this.selectedId) || null;
  }

  changed() {
    if (this.cb.onChange) this.cb.onChange(this.annotations);
    this.requestRender();
  }

  // ---- coordinate helpers ----
  // The focused-view crop region, in coordinates normalized to the full
  // image (0..1). Identity rect when focused view is off, matching
  // core/raster.js applyFocusedView. panX/panY are 0..1 fractions of the
  // available pan range (0 = left/bottom edge, 1 = right/top edge), so the
  // slider's full range always pans the crop across the whole image
  // regardless of zoom. Y is inverted so panY increases upward.
  viewRect() {
    const fv = this.focusedView;
    if (!fv || !fv.enabled || !(fv.zoom > 1)) return { x: 0, y: 0, w: 1, h: 1 };
    const w = 1 / fv.zoom, h = 1 / fv.zoom;
    const panX = fv.panX ?? 0.5, panY = fv.panY ?? 0.5;
    return { x: panX * (1 - w), y: (1 - panY) * (1 - h), w, h };
  }

  toNorm(e) {
    const rect = this.canvas.getBoundingClientRect();
    const r = this.viewRect();
    return {
      x: r.x + ((e.clientX - rect.left) / rect.width) * r.w,
      y: r.y + ((e.clientY - rect.top) / rect.height) * r.h,
    };
  }

  px(ann) {
    const r = this.viewRect();
    return {
      x: (ann.x - r.x) / r.w * this.viewW,
      y: (ann.y - r.y) / r.h * this.viewH,
      w: ann.w / r.w * this.viewW,
      h: ann.h / r.h * this.viewH,
    };
  }

  // A canvas-pixel point as full-image fractions (the inverse of px).
  fromPx(x, y) {
    const r = this.viewRect();
    // HiDPI canvases draw in CSS pixels while their backing grid is larger.
    const width = this.viewW || this.canvas.width;
    const height = this.viewH || this.canvas.height;
    return { x: r.x + x / width * r.w, y: r.y + y / height * r.h };
  }

  // A pen or curved arrow as a polyline in canvas pixels.
  strokeLine(ann) {
    const { x, y, w, h } = this.px(ann);
    if (ann.type === 'pen') return shapes().penPolyline(shapes().penPoints(ann.points, x, y, w, h));
    const g = shapes().curvedArrowGeometry(x, y, x + w, y + h, ann.bend, this.strokePx(ann));
    return [...shapes().shaftPolyline({ x0: x, y0: y, cx: g.control.x, cy: g.control.y, x1: x + w, y1: y + h }), ...g.head];
  }

  // Converts a point in on-screen canvas pixels to image-pixel coordinates in the
  // full (uncropped) source image, for sampling `this.image` directly.
  toImagePx(x, y) {
    const r = this.viewRect();
    return {
      x: (x / this.viewW * r.w + r.x) * this.imgW,
      y: (y / this.viewH * r.h + r.y) * this.imgH,
    };
  }

  toImageLen(len, axis) {
    const r = this.viewRect();
    return axis === 'y' ? len / this.viewH * r.h * this.imgH : len / this.viewW * r.w * this.imgW;
  }

  // ---- rendering ----
  // Redraw on the next frame. Several changes in a row (switching steps,
  // picking a tool, each pointer move of a drag) then cost one redraw.
  requestRender() {
    if (typeof requestAnimationFrame !== 'function') {
      this.render();
      return;
    }
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.render();
    });
  }

  render() {
    if (this.frame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.image) return;
    // Draw in CSS pixels; the transform maps them onto the finer pixel grid.
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const r = this.viewRect();
    ctx.drawImage(this.image,
      r.x * this.imgW, r.y * this.imgH, r.w * this.imgW, r.h * this.imgH,
      0, 0, this.viewW, this.viewH);

    const ordered = [...this.annotations].sort((a, b) => (DRAW_ORDER[a.type] ?? 3) - (DRAW_ORDER[b.type] ?? 3));
    this.blurRects = this.annotations.filter((a) => a.type === 'blur').map((a) => this.blurRect(a)).filter(Boolean);
    const usedBlurs = new Set();
    for (const ann of ordered) this.drawAnnotation(ann, usedBlurs);
    // Forget fills for blurs that were moved, resized or deleted.
    for (const key of this.blurCache.keys()) if (!usedBlurs.has(key)) this.blurCache.delete(key);

    const sel = this.selected();
    if (sel) this.drawSelection(sel);
    if (this.cropRect) this.drawCropOverlay();
  }

  // Annotation strokes/fonts are sized relative to the full image, then
  // magnified by the focused-view crop on export (core/raster.js) — divide
  // by the view rect so the canvas preview matches that magnification.
  strokePx(ann) {
    const r = this.viewRect();
    return Math.max(1, ((ann.style && ann.style.strokeWidth) || 3) * this.viewW / 1000 / r.w);
  }

  /** Width of tooltip text at `size` px, in the font the canvas draws it with. */
  measureLabel(str, size) {
    const { ctx } = this;
    ctx.save();
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    const width = ctx.measureText(str).width;
    ctx.restore();
    return width;
  }

  /**
   * Make a tooltip tall enough for its text at its font size, never
   * shorter. The tail keeps pointing at the same place: a bottom tail
   * grows the box upward, a top tail downward, a side tail both ways.
   * Returns true when the box changed.
   */
  growTooltipToFit(ann) {
    if (!ann || ann.type !== 'tooltip' || !this.image) return false;
    if (!ann.h || !this.imgH) return false;
    const needPx = textWrap().tooltipHeight({
      text: String(ann.text || ''), width: Math.abs(ann.w) * this.imgW, size: this.imageFontPx(ann),
      measure: (str, size) => this.measureLabel(str, size),
    });
    const need = needPx / this.imgH;
    const extra = need - Math.abs(ann.h);
    if (!(extra > 1e-4) || ann.h < 0) return false;
    const tail = ann.style?.tail || 'bottom';
    const shift = tail === 'bottom' ? extra : tail === 'top' ? 0 : extra / 2;
    ann.h = need;
    ann.y = Math.max(0, ann.y - shift);
    return true;
  }

  /** An annotation's font size in screenshot pixels, as exports draw it (core/raster.js). */
  imageFontPx(ann) {
    return Math.max(8, Math.round(((ann.style && ann.style.fontSize) || 0.022) * (this.imgH || this.viewH)));
  }

  /** Screen pixels per screenshot pixel at the current zoom. */
  screenScale() {
    return this.viewH / (this.viewRect().h * (this.imgH || this.viewH));
  }

  /**
   * Lay out box text in screenshot pixels, like exports. Draw it scaled by
   * the returned k, so zooming scales the text like a picture and never
   * moves a line break.
   */
  boxTextLayout(ann, screenW, screenH, opts = {}) {
    const k = this.screenScale();
    const size = this.imageFontPx(ann);
    const pad = opts.pad ? textWrap().tooltipPadding(size) : { x: 0, y: 0 };
    const layout = textWrap().layoutBoxText({
      text: opts.text, width: Math.abs(screenW) / k - pad.x * 2, height: Math.abs(screenH) / k - pad.y * 2, size,
      minSize: opts.fixed ? size : undefined, ellipsis: !opts.fixed, measure: (str, at) => this.measureLabel(str, at),
    });
    return { ...layout, k };
  }

  /**
   * A text box's corner handles scale it like a picture: the box keeps its
   * shape, anchored at the opposite corner, and the font scales with it, so
   * the text looks the same, only bigger or smaller. Side handles change the
   * room the text has, at the same font size. A font size typed into the
   * panel (style.fontSizeFixed) stays as typed, so corners just resize too.
   */
  scaleTextWithBox(ann, orig, handle) {
    if (ann.type !== 'text' || orig.style?.fontSizeFixed || !/^[ns][ew]$/.test(handle) || !(orig.w > 0 && orig.h > 0)) return;
    const fontSize = (orig.style && orig.style.fontSize) || 0.022;
    // The bigger of the two changes, never past zero (no flipping) or a 1 px-high font.
    const k = Math.min(1 / fontSize, Math.max(0.05, ann.w / orig.w, ann.h / orig.h));
    ann.w = orig.w * k;
    ann.h = orig.h * k;
    if (handle.includes('w')) ann.x = orig.x + orig.w - ann.w;
    if (handle.includes('n')) ann.y = orig.y + orig.h - ann.h;
    ann.style = { ...ann.style, fontSize: fontSize * k };
  }

  // A blur's rectangle in whole screenshot pixels, or null if it's empty.
  blurRect(ann) {
    if (!window.StepForgeBlurFill) return null;
    return window.StepForgeBlurFill.pixelRect({ width: this.imgW, height: this.imgH },
      ann.x * this.imgW, ann.y * this.imgH, ann.w * this.imgW, ann.h * this.imgH);
  }

  // Fill a blur exactly as exports do (core/blur-fill.js): at the
  // screenshot's full resolution, from only the pixels around it. Filling
  // is slow on large screenshots, so each fill is kept until the blur, its
  // radius, or another blur touching its edges changes.
  drawBlur(ann, usedBlurs) {
    const fill = window.StepForgeBlurFill;
    const r = this.blurRect(ann);
    if (!r) return;
    // The fill reads the one-pixel ring around r and never reads pixels
    // inside any blur, so only blurs that reach that ring can change it.
    const touching = (this.blurRects || [])
      .filter((q) => q.x0 <= r.x1 && q.x1 >= r.x0 - 1 && q.y0 <= r.y1 && q.y1 >= r.y0 - 1)
      .map((q) => `${q.x0},${q.y0},${q.x1},${q.y1}`)
      .sort();
    const radius = ann.radius || 8;
    const key = `${r.x0},${r.y0},${r.x1},${r.y1}|${radius}|${touching.join(';')}`;
    let off = this.blurCache.get(key);
    if (!off) {
      if (!this.sourceCtx) {
        const src = document.createElement('canvas');
        src.width = this.imgW; src.height = this.imgH;
        this.sourceCtx = src.getContext('2d', { willReadFrequently: true });
        this.sourceCtx.drawImage(this.image, 0, 0, this.imgW, this.imgH);
      }
      const ox = Math.max(0, r.x0 - 1), oy = Math.max(0, r.y0 - 1);
      const pixels = this.sourceCtx.getImageData(ox, oy, Math.min(this.imgW, r.x1 + 1) - ox, Math.min(this.imgH, r.y1 + 1) - oy);
      const shift = (q) => ({ x0: q.x0 - ox, y0: q.y0 - oy, x1: q.x1 - ox, y1: q.y1 - oy });
      fill.fillFromSurroundings(pixels, shift(r), { radius, hidden: (this.blurRects || [r]).map(shift) });
      off = document.createElement('canvas');
      off.width = r.x1 - r.x0; off.height = r.y1 - r.y0;
      off.getContext('2d').putImageData(pixels, ox - r.x0, oy - r.y0);
      this.blurCache.set(key, off);
    }
    if (usedBlurs) usedBlurs.add(key);
    const d = this.px({ x: r.x0 / this.imgW, y: r.y0 / this.imgH, w: off.width / this.imgW, h: off.height / this.imgH });
    this.ctx.drawImage(off, d.x, d.y, d.w, d.h);
  }

  // All spotlights share one dark overlay with every spotlight cut out of it,
  // drawn from the same areas as core/raster.js drawSpotlights.
  drawSpotlights() {
    const view = this.viewRect();
    const width = this.viewW || this.canvas.width;
    const height = this.viewH || this.canvas.height;
    const ratio = this.dpr || 1;
    const spots = window.StepForgeAnnotationProperties.spotlightAreas(this.annotations, (a) => this.px(a), width / 1000 / view.w);
    if (!spots || !(spots.darkness > 0)) return;
    const layer = this.spotlightLayer || (this.spotlightLayer = document.createElement('canvas'));
    layer.width = Math.round(width * ratio);
    layer.height = Math.round(height * ratio);
    const lctx = layer.getContext('2d');
    lctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    lctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, spots.darkness)})`;
    lctx.fillRect(0, 0, width, height);
    lctx.globalCompositeOperation = 'destination-out';
    lctx.fillStyle = '#000';
    for (const s of spots.areas) {
      lctx.beginPath();
      if (s.oval) lctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 0, 0, Math.PI * 2);
      else lctx.roundRect(s.x, s.y, s.w, s.h, s.radius);
      lctx.fill();
    }
    this.ctx.drawImage(layer, 0, 0, width, height);
  }

  drawAnnotation(ann, usedBlurs) {
    const { ctx } = this;
    const { x, y, w, h } = this.px(ann);
    const style = ann.style || {};
    const stroke = style.stroke || '#E5484D';
    const fill = style.fill && style.fill !== 'transparent' ? style.fill : null;
    ctx.save();
    ctx.lineWidth = this.strokePx(ann);
    ctx.strokeStyle = stroke;

    switch (ann.type) {
      case 'rect':
        if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); }
        ctx.strokeRect(x, y, w, h);
        break;
      case 'oval':
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        ctx.stroke();
        break;
      case 'line':
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y + h); ctx.stroke();
        break;
      case 'arrow': {
        const len = Math.hypot(w, h) || 1;
        const head = Math.min(len * 0.4, Math.max(10, ctx.lineWidth * 4));
        const ux = w / len, uy = h / len;
        const bx = x + w - ux * head, by = y + h - uy * head;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(bx, by); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + w, y + h);
        ctx.lineTo(bx - uy * head * 0.5, by + ux * head * 0.5);
        ctx.lineTo(bx + uy * head * 0.5, by - ux * head * 0.5);
        ctx.closePath();
        ctx.fillStyle = stroke; ctx.fill();
        break;
      }
      case 'curvedArrow': {
        const g = shapes().curvedArrowGeometry(x, y, x + w, y + h, ann.bend, ctx.lineWidth);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(g.shaft.x0, g.shaft.y0);
        ctx.quadraticCurveTo(g.shaft.cx, g.shaft.cy, g.shaft.x1, g.shaft.y1);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(...g.head[0]); ctx.lineTo(...g.head[1]); ctx.lineTo(...g.head[2]);
        ctx.closePath();
        ctx.fillStyle = stroke; ctx.fill();
        break;
      }
      case 'pen': {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (const seg of shapes().penPath(shapes().penPoints(ann.points, x, y, w, h))) {
          if (seg.type === 'move') ctx.moveTo(seg.x, seg.y);
          else if (seg.type === 'quad') ctx.quadraticCurveTo(seg.cx, seg.cy, seg.x, seg.y);
          else ctx.lineTo(seg.x, seg.y);
        }
        ctx.stroke();
        break;
      }
      case 'blur': {
        try { this.drawBlur(ann, usedBlurs); } catch { /* region may be degenerate while dragging */ }
        // Blurs added by Find private details get a dashed outline here (never
        // in exports), so they're easy to spot and check.
        if (ann.redact) {
          ctx.save();
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 2;
          ctx.strokeRect(x, y, w, h);
          ctx.restore();
        }
        break;
      }
      case 'spotlight':
        // The first spotlight draws the overlay for all of them.
        if (ann === this.annotations.find((a) => a.type === 'spotlight')) this.drawSpotlights();
        break;
      case 'highlight':
        ctx.fillStyle = 'rgba(255, 235, 59, 0.41)';
        ctx.fillRect(x, y, w, h);
        break;
      case 'magnify': {
        const zoom = ann.zoom || 2;
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
        ctx.clip();
        const sw = w / zoom, sh = h / zoom;
        const center = this.toImagePx(x + w / 2, y + h / 2);
        const srcW = this.toImageLen(sw, 'x');
        const srcH = this.toImageLen(sh, 'y');
        ctx.drawImage(
          this.image,
          center.x - srcW / 2, center.y - srcH / 2,
          srcW, srcH,
          x, y, w, h
        );
        ctx.restore();
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
      case 'text': {
        // Wrapped to the box at its own font size; lines that don't fit are left out, like exports.
        const layout = this.boxTextLayout(ann, w, h, { text: String(ann.text || 'Text'), fixed: true });
        ctx.save();
        ctx.translate(Math.min(x, x + w), Math.min(y, y + h));
        ctx.scale(layout.k, layout.k);
        ctx.font = `600 ${layout.size}px system-ui, sans-serif`;
        ctx.fillStyle = stroke;
        ctx.textBaseline = 'top';
        layout.lines.forEach((line, i) => ctx.fillText(line, 0, i * layout.lineHeight));
        ctx.restore();
        break;
      }
      case 'tooltip': {
        const bg = fill || '#1F2937';
        const ts = Math.max(6, Math.min(Math.abs(w), Math.abs(h)) * 0.25);
        ctx.fillStyle = bg;
        ctx.beginPath();
        const r = 6;
        ctx.roundRect(x, y, w, h, r);
        ctx.fill();
        const tail = style.tail || 'bottom';
        ctx.beginPath();
        if (tail === 'bottom') { ctx.moveTo(x + w / 2 - ts, y + h); ctx.lineTo(x + w / 2 + ts, y + h); ctx.lineTo(x + w / 2, y + h + ts * 1.4); }
        if (tail === 'top') { ctx.moveTo(x + w / 2 - ts, y); ctx.lineTo(x + w / 2 + ts, y); ctx.lineTo(x + w / 2, y - ts * 1.4); }
        if (tail === 'left') { ctx.moveTo(x, y + h / 2 - ts); ctx.lineTo(x, y + h / 2 + ts); ctx.lineTo(x - ts * 1.4, y + h / 2); }
        if (tail === 'right') { ctx.moveTo(x + w, y + h / 2 - ts); ctx.lineTo(x + w, y + h / 2 + ts); ctx.lineTo(x + w + ts * 1.4, y + h / 2); }
        ctx.closePath(); ctx.fill();
        // Wrapped onto as many lines as the box holds (core/text-wrap.js), like exports.
        const layout = this.boxTextLayout(ann, w, h, { text: String(ann.text || '…'), pad: true });
        ctx.save();
        ctx.translate(x + w / 2, y + h / 2);
        ctx.scale(layout.k, layout.k);
        ctx.fillStyle = style.textColor || '#fff';
        ctx.font = `600 ${layout.size}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const top = -((layout.lines.length - 1) * layout.lineHeight) / 2;
        layout.lines.forEach((line, i) => ctx.fillText(line, 0, top + i * layout.lineHeight));
        ctx.restore();
        break;
      }
      case 'number': {
        const rr = Math.max(8, Math.min(Math.abs(w), Math.abs(h)) / 2);
        ctx.fillStyle = stroke;
        ctx.beginPath();
        ctx.arc(x + w / 2, y + h / 2, rr, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = style.textColor || '#fff';
        ctx.font = `700 ${rr}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(ann.value ?? '?'), x + w / 2, y + h / 2 + 1);
        break;
      }
      case 'cursor': {
        const s = Math.max(12, Math.min(Math.abs(w), Math.abs(h)));
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = Math.max(1, s / 12);
        ctx.beginPath();
        ctx.moveTo(x, y); ctx.lineTo(x, y + s); ctx.lineTo(x + s * 0.28, y + s * 0.75);
        ctx.lineTo(x + s * 0.45, y + s * 1.05); ctx.lineTo(x + s * 0.58, y + s * 0.98);
        ctx.lineTo(x + s * 0.42, y + s * 0.68); ctx.lineTo(x + s * 0.72, y + s * 0.68);
        ctx.closePath();
        ctx.fill(); ctx.stroke();
        break;
      }
      default: break;
    }
    ctx.restore();
  }

  drawSelection(ann) {
    const { ctx } = this;
    let { x, y, w, h } = this.px(ann);
    if (ann.type === 'curvedArrow') {
      // The bend can take the curve outside its two ends' box.
      const line = this.strokeLine(ann);
      const xs = line.map((p) => p[0]), ys = line.map((p) => p[1]);
      x = Math.min(...xs); y = Math.min(...ys); w = Math.max(...xs) - x; h = Math.max(...ys) - y;
    }
    ctx.save();
    ctx.strokeStyle = '#2563eb';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.2;
    ctx.strokeRect(Math.min(x, x + w) - 3, Math.min(y, y + h) - 3, Math.abs(w) + 6, Math.abs(h) + 6);
    ctx.setLineDash([]);
    ctx.fillStyle = '#2563eb';
    for (const hd of this.handles(ann)) {
      ctx.fillRect(hd.px - HANDLE_SIZE / 2, hd.py - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
    }
    ctx.restore();
  }

  handles(ann) {
    const { x, y, w, h } = this.px(ann);
    if (POINT_TOOLS.has(ann.type)) {
      const ends = [
        { id: 'p1', px: x, py: y },
        { id: 'p2', px: x + w, py: y + h },
      ];
      if (ann.type !== 'curvedArrow') return ends;
      // The bend handle sits on the curve, halfway along.
      const mid = shapes().curveMidpoint(x, y, x + w, y + h, ann.bend);
      return [...ends, { id: 'bend', px: mid.x, py: mid.y }];
    }
    return [
      { id: 'nw', px: x, py: y }, { id: 'n', px: x + w / 2, py: y }, { id: 'ne', px: x + w, py: y },
      { id: 'w', px: x, py: y + h / 2 }, { id: 'e', px: x + w, py: y + h / 2 },
      { id: 'sw', px: x, py: y + h }, { id: 's', px: x + w / 2, py: y + h }, { id: 'se', px: x + w, py: y + h },
    ];
  }

  drawCropOverlay() {
    const { ctx } = this;
    const r = this.cropRect;
    const view = this.viewRect();
    const x = (Math.min(r.x0, r.x1) - view.x) / view.w * this.viewW;
    const y = (Math.min(r.y0, r.y1) - view.y) / view.h * this.viewH;
    const w = Math.abs(r.x1 - r.x0) / view.w * this.viewW;
    const h = Math.abs(r.y1 - r.y0) / view.h * this.viewH;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath();
    ctx.rect(0, 0, this.viewW, this.viewH);
    ctx.rect(x, y, w, h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#fff';
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  // ---- interactions ----
  hitTest(pt) {
    // topmost first (reverse draw order)
    const ordered = [...this.annotations].sort((a, b) => (DRAW_ORDER[b.type] ?? 3) - (DRAW_ORDER[a.type] ?? 3));
    const at = this.px({ x: pt.x, y: pt.y, w: 0, h: 0 });
    for (const ann of ordered) {
      if (STROKE_TOOLS.has(ann.type)) {
        const reach = Math.max(6, this.strokePx(ann) / 2 + 4);
        if (shapes().polylineDistance(at.x, at.y, this.strokeLine(ann)) <= reach) return ann;
        continue;
      }
      const x0 = Math.min(ann.x, ann.x + ann.w) - 0.008;
      const y0 = Math.min(ann.y, ann.y + ann.h) - 0.008;
      const x1 = Math.max(ann.x, ann.x + ann.w) + 0.008;
      const y1 = Math.max(ann.y, ann.y + ann.h) + 0.008;
      if (pt.x >= x0 && pt.x <= x1 && pt.y >= y0 && pt.y <= y1) return ann;
    }
    return null;
  }

  handleAt(e) {
    const sel = this.selected();
    if (!sel) return null;
    // Handles are placed in the canvas's own CSS pixels; scale in case the
    // page shows it at another size.
    const rect = this.canvas.getBoundingClientRect();
    const px = (e.clientX - rect.left) * (this.viewW / (rect.width || this.viewW));
    const py = (e.clientY - rect.top) * (this.viewH / (rect.height || this.viewH));
    for (const hd of this.handles(sel)) {
      if (Math.abs(px - hd.px) <= HANDLE_SIZE && Math.abs(py - hd.py) <= HANDLE_SIZE) return hd.id;
    }
    return null;
  }

  onDown(e) {
    if (!this.image) return;
    this.canvas.setPointerCapture(e.pointerId);
    const pt = this.toNorm(e);

    if (this.tool === 'crop') {
      this.cropRect = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      this.drag = { kind: 'crop' };
      return;
    }
    if (this.tool === 'select') {
      const handle = this.handleAt(e);
      if (handle) {
        this.drag = { kind: 'resize', handle, start: pt, orig: { ...this.selected() } };
        return;
      }
      const hit = this.hitTest(pt);
      this.select(hit ? hit.id : null);
      if (hit) this.drag = { kind: 'move', start: pt, orig: { ...hit } };
      return;
    }

    // creation tools
    const ann = {
      id: `ann-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
      type: this.tool,
      x: pt.x, y: pt.y, w: 0, h: 0,
      text: this.tool === 'tooltip' ? t('Tooltip') : this.tool === 'text' ? t('Text') : '',
      style: this.cb.defaultStyle ? this.cb.defaultStyle(this.tool) : {},
    };
    if (this.tool === 'number') ann.value = this.cb.nextNumber ? this.cb.nextNumber() : 1;
    if (this.tool === 'magnify') ann.zoom = 2;
    if (this.tool === 'blur') ann.radius = 8;
    if (this.tool === 'curvedArrow') ann.bend = [...shapes().DEFAULT_BEND];
    if (this.tool === 'pen') ann.points = [[0, 0]];
    this.annotations.push(ann);
    this.selectedId = ann.id;
    this.drag = this.tool === 'pen'
      ? { kind: 'pen', ann, stroke: [[pt.x, pt.y]], last: { x: e.clientX, y: e.clientY } }
      : { kind: 'create', start: pt, ann };
  }

  onMove(e) {
    if (!this.drag) return;
    const pt = this.toNorm(e);
    const d = this.drag;

    if (d.kind === 'crop') {
      this.cropRect.x1 = pt.x;
      this.cropRect.y1 = pt.y;
      this.requestRender();
      return;
    }
    if (d.kind === 'pen') {
      // Skip pointer moves of under 2 screen pixels; onUp thins the rest.
      if (Math.hypot(e.clientX - d.last.x, e.clientY - d.last.y) < 2) return;
      d.last = { x: e.clientX, y: e.clientY };
      d.stroke.push([pt.x, pt.y]);
      Object.assign(d.ann, shapes().penFromStroke(d.stroke));
      this.render();
      return;
    }
    if (d.kind === 'create') {
      d.ann.w = pt.x - d.start.x;
      d.ann.h = pt.y - d.start.y;
      this.requestRender();
      return;
    }
    const sel = this.selected();
    if (!sel) return;
    if (d.kind === 'move') {
      sel.x = d.orig.x + (pt.x - d.start.x);
      sel.y = d.orig.y + (pt.y - d.start.y);
      this.requestRender();
    } else if (d.kind === 'resize') {
      this.resizeBy(sel, d, pt);
      this.scaleTextWithBox(sel, d.orig, d.handle);
      this.requestRender();
    }
  }

  resizeBy(ann, d, pt) {
    const dx = pt.x - d.start.x;
    const dy = pt.y - d.start.y;
    const o = d.orig;
    const h = d.handle;
    if (h === 'p1') { ann.x = o.x + dx; ann.y = o.y + dy; ann.w = o.w - dx; ann.h = o.h - dy; return; }
    if (h === 'p2') { ann.w = o.w + dx; ann.h = o.h + dy; return; }
    if (h === 'bend') {
      const p = this.px(ann);
      const at = this.px({ x: pt.x, y: pt.y, w: 0, h: 0 });
      ann.bend = shapes().bendThrough(p.x, p.y, p.x + p.w, p.y + p.h, at.x, at.y);
      return;
    }
    if (h.includes('w')) { ann.x = o.x + dx; ann.w = o.w - dx; }
    if (h.includes('e')) { ann.w = o.w + dx; }
    if (h.includes('n')) { ann.y = o.y + dy; ann.h = o.h - dy; }
    if (h.includes('s')) { ann.h = o.h + dy; }
  }

  onUp(e) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'crop') {
      const r = this.cropRect;
      this.cropRect = null;
      const rect = {
        x: Math.min(r.x0, r.x1), y: Math.min(r.y0, r.y1),
        w: Math.abs(r.x1 - r.x0), h: Math.abs(r.y1 - r.y0),
      };
      this.requestRender();
      if (rect.w > 0.02 && rect.h > 0.02) {
        if (this.cb.onCrop) this.cb.onCrop(rect);
        if (this.cb.onToolUsed) this.cb.onToolUsed('crop');
      }
      return;
    }
    if (d.kind === 'pen') {
      if (d.stroke.length < 2) {
        // A click without a stroke draws nothing.
        this.annotations = this.annotations.filter((a) => a !== d.ann);
        this.selectedId = null;
        this.render();
        return;
      }
      // Thin the stroke in screen pixels, so it keeps its look at any zoom.
      const inPx = d.stroke.map(([nx, ny]) => { const p = this.px({ x: nx, y: ny, w: 0, h: 0 }); return [p.x, p.y]; });
      const kept = shapes().simplifyStroke(inPx).map(([cx, cy]) => { const n = this.fromPx(cx, cy); return [n.x, n.y]; });
      Object.assign(d.ann, shapes().penFromStroke(kept));
      this.changed();
      this.select(d.ann.id);
      if (this.cb.onToolUsed) this.cb.onToolUsed(d.ann.type);
      return;
    }
    if (d.kind === 'create') {
      // degenerate drags get a sensible default size
      if (Math.abs(d.ann.w) < 0.01 && Math.abs(d.ann.h) < 0.01) {
        const defaults = { number: [0.05, 0.08], text: [0.2, 0.05], tooltip: [0.18, 0.07], cursor: [0.04, 0.06] };
        const [dw, dh] = defaults[d.ann.type] || [0.15, 0.1];
        d.ann.w = dw; d.ann.h = dh;
      }
      this.normalizeRect(d.ann);
      this.changed();
      this.select(d.ann.id);
      if (this.cb.onToolUsed) this.cb.onToolUsed(d.ann.type);
      if ((d.ann.type === 'text' || d.ann.type === 'tooltip') && this.cb.onRequestText) {
        this.cb.onRequestText(d.ann);
      }
      return;
    }
    if (d.kind === 'move' || d.kind === 'resize') {
      const sel = this.selected();
      if (sel) this.normalizeRect(sel);
      this.changed();
    }
  }

  normalizeRect(ann) {
    if (POINT_TOOLS.has(ann.type)) return; // lines keep direction
    // A pen's points are fractions of its box, so flip them with it.
    const flip = (axis) => {
      if (ann.type === 'pen' && Array.isArray(ann.points)) ann.points = ann.points.map((p) => (axis === 0 ? [1 - p[0], p[1]] : [p[0], 1 - p[1]]));
    };
    if (ann.w < 0) { ann.x += ann.w; ann.w = -ann.w; flip(0); }
    if (ann.h < 0) { ann.y += ann.h; ann.h = -ann.h; flip(1); }
  }

  onDblClick(e) {
    const hit = this.hitTest(this.toNorm(e));
    if (hit && (hit.type === 'text' || hit.type === 'tooltip') && this.cb.onRequestText) {
      this.select(hit.id);
      this.cb.onRequestText(hit);
    }
  }

  nudgeSelected(dx, dy) {
    const sel = this.selected();
    if (!sel) return false;
    const r = this.viewRect();
    sel.x += dx / this.viewW * r.w;
    sel.y += dy / this.viewH * r.h;
    this.changed();
    return true;
  }

  deleteSelected() {
    if (!this.selectedId) return false;
    this.annotations = this.annotations.filter((a) => a.id !== this.selectedId);
    this.select(null);
    this.changed();
    return true;
  }
}

window.AnnotationCanvas = AnnotationCanvas;
})();
