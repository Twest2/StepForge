'use strict';
// A plain Node helper isolates libvips from Linux Electron's global GLib symbols.
// It serves every operation of the process that started it (core/image-codec.js).
const { createImageCodec } = require('./image-codec');
const { writeMessage, readMessages } = require('./image-codec-pipe');

const codec = createImageCodec();
const operations = {
  encode: (input, options) => codec.encodeWebp(input, options),
  decode: (input) => codec.decodeToPng(input),
  raw: (input) => codec.decodeToRaster(input),
  crop: (input, rect) => codec.cropPng(input, rect),
  bitmap: (input, { width, height }) => codec.bitmapToPng(input, width, height),
  'bitmap-webp': (input, options) => codec.bitmapToWebp(input, options.width, options.height, options),
};

// The app that started this process has gone.
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
readMessages(process.stdin, async ({ id, operation, options }, input) => {
  try {
    if (!Object.hasOwn(operations, operation)) throw new Error('Unknown image operation.');
    const result = await operations[operation](input, options || {});
    if (operation === 'raw') writeMessage(process.stdout, { id, width: result.width, height: result.height }, result.data);
    else if (result) writeMessage(process.stdout, { id }, result);
    else writeMessage(process.stdout, { id, none: true });
  } catch (error) {
    writeMessage(process.stdout, { id, error: error.message });
  }
});
