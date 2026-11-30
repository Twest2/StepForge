'use strict';

// Load the Node-API codec only when an image needs it. The same codec works in
// Electron, export workers and the headless MCP process on Windows and Linux.
const sharp = (...args) => require('sharp')(...args);
const { t } = require('./ui-text');

// Electron's nativeImage.toBitmap() is premultiplied BGRA; swap B and R, keep alpha.
const BGRA_TO_RGBA = [[0, 0, 1, 0], [0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 1]];

/** The {x, y, width, height} pixel rectangle as whole numbers, or an error. */
function cropRect({ x, y, width, height } = {}) {
  const rect = { left: x, top: y, width, height };
  if (!Object.values(rect).every(Number.isInteger) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new Error('Invalid crop rectangle.');
  }
  return rect;
}

function bitmapSize(bgra, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || !Buffer.isBuffer(bgra) || bgra.length !== width * height * 4) {
    throw new Error('Bitmap size does not match its pixels.');
  }
  return { width, height };
}

function webpOptions(lossless, quality) {
  return { lossless, quality: Math.round(quality * 100), alphaQuality: 100, exact: true, effort: 4 };
}

function createImageCodec({ platform = process.platform, electron = process.versions.electron, nodePath = '/usr/bin/node' } = {}) {
  // Linux Electron leaks GLib symbols into native addons. A plain Node process
  // keeps libvips isolated in UI, export helpers and Electron-hosted MCP alike.
  if (platform === 'linux' && electron) {
    const { spawn } = require('node:child_process');
    const path = require('node:path');
    const run = (operation, buffer, options = {}) => new Promise((resolve, reject) => {
      const child = spawn(nodePath, [path.join(__dirname, 'image-codec-worker.js'), operation, JSON.stringify(options)], {
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      const chunks = [];
      let size = 0;
      let error = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error(t('Image processing timed out.'))); }, 120000);
      child.stdout.on('data', chunk => {
        size += chunk.length;
        // Raw pixels of a long scrolling capture or flowchart run past half a gigabyte.
        if (size > (operation === 'raw' ? 1024 : 512) * 1024 * 1024) { child.kill(); reject(new Error(t('Decoded image is too large.'))); }
        else chunks.push(chunk);
      });
      child.stderr.on('data', chunk => { if (error.length < 8192) error += chunk; });
      child.on('error', cause => { clearTimeout(timer); reject(cause); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(error.trim() || t('Image processing failed.')));
        else resolve(size ? Buffer.concat(chunks) : null);
      });
      child.stdin.on('error', () => {}); // Exit/error handlers report a refused input pipe.
      child.stdin.end(buffer);
    });
    return {
      decodeToPng: buffer => run('decode', buffer),
      decodeToRaster: async (buffer) => {
        const out = await run('raw', buffer);
        return { width: out.readUInt32BE(0), height: out.readUInt32BE(4), data: out.subarray(8) };
      },
      encodeWebp: (buffer, options) => run('encode', buffer, options),
      cropPng: async (png, rect) => { cropRect(rect); return run('crop', png, rect); },
      bitmapToPng: async (bgra, width, height) => { bitmapSize(bgra, width, height); return run('bitmap', bgra, { width, height }); },
      bitmapToWebp: async (bgra, width, height, { quality = 0.95 } = {}) => {
        bitmapSize(bgra, width, height);
        const webp = await run('bitmap-webp', bgra, { width, height, quality });
        return webp.length ? webp : null;
      },
      close() {},
    };
  }
  return {
    async decodeToPng(buffer) {
      return sharp(buffer).autoOrient().ensureAlpha().png().toBuffer();
    },
    /** The same image as decodeToPng, as RGBA pixels { width, height, data }, with no PNG in between. */
    async decodeToRaster(buffer) {
      const { data, info } = await sharp(buffer).autoOrient().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      return { width: info.width, height: info.height, data };
    },
    /** `rect` ({x, y, width, height}, pixels) of a PNG, as a PNG. */
    async cropPng(png, rect) {
      return sharp(png).extract(cropRect(rect)).png().toBuffer();
    },
    /** A nativeImage.toBitmap() buffer as a PNG, encoded off the main thread. */
    async bitmapToPng(bgra, width, height) {
      const size = bitmapSize(bgra, width, height);
      return sharp(bgra, { raw: { ...size, channels: 4, premultiplied: true } }).recomb(BGRA_TO_RGBA).png().toBuffer();
    },
    /**
     * A nativeImage.toBitmap() buffer as lossless WebP, straight from the
     * pixels: the same image as bitmapToPng then encodeWebp, without
     * encoding and decoding a PNG in between.
     */
    async bitmapToWebp(bgra, width, height, { quality = 0.95 } = {}) {
      const size = bitmapSize(bgra, width, height);
      if (width > 16383 || height > 16383) return null;
      return sharp(bgra, { raw: { ...size, channels: 4, premultiplied: true } }).recomb(BGRA_TO_RGBA)
        .webp(webpOptions(true, quality)).toBuffer();
    },
    async encodeWebp(png, { lossless = true, quality = 0.95 } = {}) {
      const metadata = await sharp(png).metadata();
      // WebP is 8-bit and single-frame here. Keep inputs we cannot preserve.
      if (metadata.depth !== 'uchar' || metadata.bitsPerSample > 8 || metadata.pages > 1
        || metadata.orientation > 1 || metadata.width > 16383 || metadata.height > 16383) return null;
      const options = webpOptions(lossless, quality);
      const webp = await sharp(png).keepMetadata().webp(options).toBuffer();
      if (!lossless) {
        // Text and small colored UI edges are vulnerable to chroma artifacts.
        // Fall back to lossless when a high-quality lossy candidate changes
        // alpha, an individual channel by >8, or RMS color error by >1.5/255.
        const before = await sharp(png).ensureAlpha().raw().toBuffer();
        const after = await sharp(webp).ensureAlpha().raw().toBuffer();
        let error = 0;
        let acceptable = before.length === after.length;
        for (let i = 0; acceptable && i < before.length; i++) {
          const delta = Math.abs(before[i] - after[i]);
          if ((i % 4 === 3 && delta !== 0) || delta > 8) acceptable = false;
          else if (i % 4 !== 3) error += delta * delta;
        }
        if (!acceptable || Math.sqrt(error / (before.length * 0.75)) > 1.5) {
          return sharp(png).keepMetadata().webp({ ...options, lossless: true }).toBuffer();
        }
      }
      return webp;
    },
    close() {},
  };
}

module.exports = { createImageCodec };
