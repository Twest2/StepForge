'use strict';

// Load the Node-API codec only when an image needs it. The same codec works in
// Electron, export workers and the headless MCP process on Windows and Linux.
const sharp = (...args) => require('sharp')(...args);
const { t } = require('./ui-text');
const { writeMessage, readMessages } = require('./image-codec-pipe');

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

// The helper is retired after this long without work, so it costs no memory between sessions.
const HELPER_IDLE_MS = 60 * 1000;
const HELPER_TIMEOUT_MS = 120 * 1000;

/**
 * One long-lived plain Node process for image work (core/image-codec-worker.js),
 * started on demand. Starting one per operation cost more than most operations.
 */
function createHelper(nodePath) {
  const { spawn } = require('node:child_process');
  const os = require('node:os');
  const path = require('node:path');
  let current = null;
  let seq = 0;

  // An idle helper never keeps the app, a worker or a test run alive.
  const hold = ({ child }, held) => {
    for (const handle of [child, child.stdin, child.stdout]) handle?.[held ? 'ref' : 'unref']?.();
  };
  const rest = (helper) => {
    hold(helper, false);
    helper.idle = setTimeout(() => { if (current === helper) current = null; helper.child.kill(); }, HELPER_IDLE_MS);
    helper.idle.unref?.();
  };
  const start = () => {
    const child = spawn(nodePath, [path.join(__dirname, 'image-codec-worker.js')], {
      stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
      // Each operation occupies one of these threads; Node's default of 4 would queue a bulk conversion.
      env: { ...process.env, UV_THREADPOOL_SIZE: String(Math.min(8, os.availableParallelism())) },
    });
    const helper = { child, jobs: new Map(), idle: null, closed: false };
    const lost = (cause) => {
      if (current === helper) current = null;
      clearTimeout(helper.idle);
      const jobs = [...helper.jobs.values()];
      helper.jobs.clear();
      for (const job of jobs) job.lost(cause);
    };
    readMessages(child.stdout, ({ id, error, none, width, height }, body) => {
      const result = none ? null : width ? { width, height, data: body } : body;
      helper.jobs.get(id)?.answer(result, error);
    });
    child.stdin.on('error', () => {}); // The exit and error handlers report a lost helper.
    child.on('error', lost);
    child.on('close', () => lost(new Error(t('Image processing failed.'))));
    return helper;
  };

  const run = (operation, input, options = {}, retry = true) => new Promise((resolve, reject) => {
    const helper = current || (current = start());
    const id = ++seq;
    const done = (settle, value) => {
      clearTimeout(timer);
      helper.jobs.delete(id);
      if (!helper.jobs.size && current === helper) rest(helper);
      settle(value);
    };
    const timer = setTimeout(() => { done(reject, new Error(t('Image processing timed out.'))); helper.child.kill(); }, HELPER_TIMEOUT_MS);
    helper.jobs.set(id, {
      answer: (result, error) => (error ? done(reject, new Error(error)) : done(resolve, result)),
      // One crash fails every operation in the helper, so each gets a second try in a new one.
      lost: (cause) => {
        clearTimeout(timer);
        if (retry && !helper.closed && helper.child.pid) resolve(run(operation, input, options, false));
        else reject(cause);
      },
    });
    clearTimeout(helper.idle);
    hold(helper, true);
    writeMessage(helper.child.stdin, { id, operation, options }, input);
  });

  return {
    run,
    get pid() { return current?.child.pid ?? null; },
    close() {
      if (!current) return;
      current.closed = true;
      current.child.kill();
      current = null;
    },
  };
}

function createImageCodec({ platform = process.platform, electron = process.versions.electron, nodePath = '/usr/bin/node' } = {}) {
  // Linux Electron leaks GLib symbols into native addons. A plain Node process
  // keeps libvips isolated in UI, export helpers and Electron-hosted MCP alike.
  if (platform === 'linux' && electron) {
    const helper = createHelper(nodePath);
    const run = async (operation, buffer, options) => {
      const out = await helper.run(operation, buffer, options);
      // Raw pixels of a long scrolling capture or flowchart run past half a gigabyte.
      if ((out?.data || out)?.length > (operation === 'raw' ? 1024 : 512) * 1024 * 1024) throw new Error(t('Decoded image is too large.'));
      return out;
    };
    return {
      decodeToPng: buffer => run('decode', buffer),
      decodeToRaster: buffer => run('raw', buffer),
      encodeWebp: (buffer, options) => run('encode', buffer, options),
      cropPng: async (png, rect) => { cropRect(rect); return run('crop', png, rect); },
      bitmapToPng: async (bgra, width, height) => { bitmapSize(bgra, width, height); return run('bitmap', bgra, { width, height }); },
      bitmapToWebp: async (bgra, width, height, { quality = 0.95 } = {}) => {
        bitmapSize(bgra, width, height);
        return run('bitmap-webp', bgra, { width, height, quality });
      },
      get helperPid() { return helper.pid; },
      close: helper.close,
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
