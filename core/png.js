'use strict';

const zlib = require('node:zlib');
const { crc32 } = require('./zip');

/**
 * Pure-JS PNG codec. Decodes 8-bit greyscale/RGB/palette/grey+alpha/RGBA
 * (non-interlaced) into RGBA; encodes RGBA. Enough for screenshots and
 * export rasterization without native dependencies.
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_DIM = 32768;

function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 57 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('png: bad signature');
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null, trns = null;
  const idat = [];

  while (pos + 8 <= buffer.length) {
    const len = buffer.readUInt32BE(pos);
    const type = buffer.toString('latin1', pos + 4, pos + 8);
    const dataStart = pos + 8;
    if (len > buffer.length - dataStart) throw new Error('png: truncated chunk');
    const data = buffer.subarray(dataStart, dataStart + len);
    const expectCrc = buffer.readUInt32BE(dataStart + len);
    if (crc32(buffer.subarray(pos + 4, dataStart + len)) !== expectCrc) {
      throw new Error(`png: CRC mismatch in ${type}`);
    }
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
      if (width <= 0 || height <= 0 || width > MAX_DIM || height > MAX_DIM) {
        throw new Error('png: unreasonable dimensions');
      }
      if (bitDepth !== 8) throw new Error(`png: unsupported bit depth ${bitDepth}`);
      if (![0, 2, 3, 4, 6].includes(colorType)) throw new Error(`png: bad color type ${colorType}`);
      if (interlace !== 0) throw new Error('png: interlaced images not supported');
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos = dataStart + len + 4;
  }
  if (!width) throw new Error('png: missing IHDR');
  if (idat.length === 0) throw new Error('png: missing IDAT');

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  const bpp = channels; // bytes per pixel at 8-bit depth
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('png: scanline data too short');

  // Unfilter
  const lines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = (stride + 1) * y + 1;
    const dst = stride * y;
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[src + x];
      const left = x >= bpp ? lines[dst + x - bpp] : 0;
      const up = y > 0 ? lines[dst + x - stride] : 0;
      const upLeft = y > 0 && x >= bpp ? lines[dst + x - stride - bpp] : 0;
      let val;
      switch (filter) {
        case 0: val = rawByte; break;
        case 1: val = rawByte + left; break;
        case 2: val = rawByte + up; break;
        case 3: val = rawByte + ((left + up) >> 1); break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
          val = rawByte + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default: throw new Error(`png: bad filter ${filter}`);
      }
      lines[dst + x] = val & 0xff;
    }
  }

  // Expand to RGBA
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const s = i * bpp;
    switch (colorType) {
      case 0:
        out[p] = out[p + 1] = out[p + 2] = lines[s];
        out[p + 3] = 255;
        break;
      case 2:
        out[p] = lines[s]; out[p + 1] = lines[s + 1]; out[p + 2] = lines[s + 2];
        out[p + 3] = 255;
        break;
      case 3: {
        const idx = lines[s];
        if (!palette || idx * 3 + 2 >= palette.length) throw new Error('png: palette index out of range');
        out[p] = palette[idx * 3]; out[p + 1] = palette[idx * 3 + 1]; out[p + 2] = palette[idx * 3 + 2];
        out[p + 3] = trns && idx < trns.length ? trns[idx] : 255;
        break;
      }
      case 4:
        out[p] = out[p + 1] = out[p + 2] = lines[s];
        out[p + 3] = lines[s + 1];
        break;
      case 6:
        out[p] = lines[s]; out[p + 1] = lines[s + 1]; out[p + 2] = lines[s + 2];
        out[p + 3] = lines[s + 3];
        break;
    }
  }
  return { width, height, data: out };
}

function isOpaque(data) {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  return true;
}

// A filtered byte read as a signed value, by magnitude: libpng's heuristic
// for which filter will deflate smallest is the row with the lowest sum.
const COST = Uint8Array.from({ length: 256 }, (_, b) => (b < 128 ? b : 256 - b));

/**
 * Filter scanlines `first`..height-1 with the filter that suits each (none,
 * sub, up, average or paeth), each row prefixed by its filter type byte.
 * Rows before `first` are only read, as the row above.
 */
function filterAdaptive(pixels, height, stride, bpp, first = 0) {
  const raw = Buffer.alloc((stride + 1) * (height - first));
  const candidates = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
  const [none, sub, up, avg, paeth] = candidates;
  for (let y = first; y < height; y++) {
    const row = y * stride;
    const prev = row - stride;
    let c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0;
    for (let x = 0; x < stride; x++) {
      const v = pixels[row + x];
      const a = x >= bpp ? pixels[row + x - bpp] : 0;
      const b = y > 0 ? pixels[prev + x] : 0;
      const c = y > 0 && x >= bpp ? pixels[prev + x - bpp] : 0;
      const p = a + b - c;
      const pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p;
      const f1 = (v - a) & 0xff, f2 = (v - b) & 0xff, f3 = (v - ((a + b) >> 1)) & 0xff;
      const f4 = (v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      none[x] = v; sub[x] = f1; up[x] = f2; avg[x] = f3; paeth[x] = f4;
      c0 += COST[v]; c1 += COST[f1]; c2 += COST[f2]; c3 += COST[f3]; c4 += COST[f4];
    }
    const costs = [c0, c1, c2, c3, c4];
    let best = 0;
    for (let f = 1; f < 5; f++) if (costs[f] < costs[best]) best = f;
    const out = (y - first) * (stride + 1);
    raw[out] = best;
    candidates[best].copy(raw, out + 1);
  }
  return raw;
}

function filterNone(pixels, height, stride) {
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return raw;
}

function adler32(buf) {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length;) {
    // 3800 bytes keep b a small integer before it's reduced.
    const end = Math.min(i + 3800, buf.length);
    for (; i < end; i++) { a += buf[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** The Adler-32 of two pieces joined, from each piece's (zlib's adler32_combine). */
function adler32Combine(adler1, adler2, len2) {
  const BASE = 65521;
  const rem = len2 % BASE;
  let sum1 = adler1 & 0xffff;
  let sum2 = (rem * sum1) % BASE;
  sum1 += (adler2 & 0xffff) + BASE - 1;
  sum2 += (adler1 >>> 16) + (adler2 >>> 16) + BASE - rem;
  if (sum1 >= BASE) sum1 -= BASE;
  if (sum1 >= BASE) sum1 -= BASE;
  if (sum2 >= 2 * BASE) sum2 -= 2 * BASE;
  if (sum2 >= BASE) sum2 -= BASE;
  return (sum1 + sum2 * 65536) >>> 0;
}

// Rows per band. Bands are filtered and compressed on their own (on several
// threads in core/render-pool.js) and joined into one zlib stream.
const BAND_ROWS = 256;

/** The [firstRow, endRow) of each band of an image `height` rows tall. */
function pngBands(height) {
  const bands = [];
  for (let y = 0; y < height; y += BAND_ROWS) bands.push([y, Math.min(height, y + BAND_ROWS)]);
  return bands;
}

/**
 * Rows y0..y1 of an RGBA image, filtered and compressed: the smaller of
 * adaptive filtering and none, as raw deflate data ending on a byte boundary
 * (the last band ends the stream). Opaque images are written as RGB.
 */
function encodeBand(data, width, opaque, y0, y1, last) {
  const bpp = opaque ? 3 : 4;
  const stride = width * bpp;
  const from = Math.max(0, y0 - 1); // the row above the band, which up/average/paeth read
  let pixels;
  if (opaque) {
    pixels = Buffer.alloc(stride * (y1 - from));
    for (let i = from * width * 4, j = 0, end = y1 * width * 4; i < end; i += 4, j += 3) {
      pixels[j] = data[i]; pixels[j + 1] = data[i + 1]; pixels[j + 2] = data[i + 2];
    }
  } else {
    pixels = Buffer.from(data.buffer, data.byteOffset + from * stride, (y1 - from) * stride);
  }
  const first = y0 - from;
  const options = { level: 6, finishFlush: last ? zlib.constants.Z_FINISH : zlib.constants.Z_SYNC_FLUSH };
  const filtered = filterAdaptive(pixels, y1 - from, stride, bpp, first);
  const plain = filterNone(pixels.subarray(first * stride), y1 - y0, stride);
  // The filter heuristic misjudges large flat areas (plain UI screenshots),
  // where leaving rows unfiltered deflates smaller, so keep the smaller.
  const a = zlib.deflateRawSync(filtered, options);
  const b = zlib.deflateRawSync(plain, options);
  const [raw, deflated] = b.length < a.length ? [plain, b] : [filtered, a];
  return { deflated, adler: adler32(raw), length: raw.length };
}

// Native CRC where Node has it (22.2+): an IDAT chunk is megabytes.
const chunkCrc = (type, data) => (zlib.crc32 ? zlib.crc32(data, zlib.crc32(type)) : crc32(Buffer.concat([type, data])));
function chunkOf(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(chunkCrc(head.subarray(4), data) >>> 0);
  return [head, data, tail];
}

/** A PNG from its bands (encodeBand), in order. */
function assemblePng(width, height, opaque, bands) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = opaque ? 2 : 6; // RGB : RGBA; compression, filter and interlace stay 0
  let adler = 1;
  for (const band of bands) adler = adler32Combine(adler, band.adler, band.length);
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE(adler);
  const idat = Buffer.concat([Buffer.from([0x78, 0x9c]), ...bands.map((band) => band.deflated), trailer]);
  return Buffer.concat([SIGNATURE, ...chunkOf('IHDR', ihdr), ...chunkOf('IDAT', idat), ...chunkOf('IEND', Buffer.alloc(0))]);
}

// Rasters whose PNG is already known (core/render-pool.js encodes them on worker threads).
const known = new WeakMap();
function rememberPng(img, png) {
  known.set(img, png);
}
function knownPng(img) {
  return known.get(img) || null;
}

/**
 * Encode an RGBA image { width, height, data } to PNG bytes. Opaque images
 * (every screenshot) are written as RGB, and scanlines are filtered, which
 * makes screenshots about a fifth smaller than RGBA with no filtering.
 * Lossless either way.
 */
function encodePng(img) {
  if (known.has(img)) return known.get(img);
  const { width, height, data } = img;
  if (!width || !height || data.length !== width * height * 4) {
    throw new Error('png: encode expects RGBA data of width*height*4');
  }
  const opaque = isOpaque(data);
  const bands = pngBands(height);
  return assemblePng(width, height, opaque, bands.map(([y0, y1], i) => encodeBand(data, width, opaque, y0, y1, i === bands.length - 1)));
}

/** A PNG's header fields and its compressed image data (every IDAT chunk joined), without decoding it. */
function pngStream(png) {
  if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) return null;
  const idat = [];
  let ihdr = null;
  for (let pos = 8; pos + 8 <= png.length;) {
    const len = png.readUInt32BE(pos);
    const type = png.toString('latin1', pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += len + 12;
  }
  if (!ihdr || !idat.length) return null;
  return { width: ihdr.readUInt32BE(0), height: ihdr.readUInt32BE(4), bitDepth: ihdr[8], colorType: ihdr[9], interlace: ihdr[12], idat: Buffer.concat(idat) };
}

module.exports = { decodePng, encodePng, rememberPng, knownPng, isOpaque, pngBands, encodeBand, assemblePng, pngStream, adler32, adler32Combine };
