'use strict';
// A plain Node helper isolates libvips from Linux Electron's global GLib symbols.
const { createImageCodec } = require('./image-codec');
// Width and height (32-bit each), then the RGBA pixels.
const rasterBytes = ({ width, height, data }) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  return Buffer.concat([head, data]);
};
(async () => {
  const [operation, options] = process.argv.slice(2);
  if (!['encode', 'decode', 'raw', 'crop', 'bitmap', 'bitmap-webp'].includes(operation)) throw new Error('Unknown image operation.');
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const codec = createImageCodec();
  const input = Buffer.concat(chunks);
  const opts = JSON.parse(options || '{}');
  const result = operation === 'encode' ? await codec.encodeWebp(input, opts)
    : operation === 'crop' ? await codec.cropPng(input, opts)
      : operation === 'bitmap' ? await codec.bitmapToPng(input, opts.width, opts.height)
        : operation === 'bitmap-webp' ? await codec.bitmapToWebp(input, opts.width, opts.height, opts)
          : operation === 'raw' ? rasterBytes(await codec.decodeToRaster(input))
            : await codec.decodeToPng(input);
  if (result) process.stdout.write(result);
})().catch(error => { console.error(error.message); process.exitCode = 1; });
