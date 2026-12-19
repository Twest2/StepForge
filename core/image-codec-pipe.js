'use strict';
// Messages between core/image-codec.js and its helper process: the two lengths
// (32-bit each), a JSON header, then the bytes. Not Node's IPC, whose binary
// format Electron's newer Node writes and an older system Node can't read.

function writeMessage(stream, header, body = Buffer.alloc(0)) {
  const json = Buffer.from(JSON.stringify(header));
  const lengths = Buffer.alloc(8);
  lengths.writeUInt32BE(json.length, 0);
  lengths.writeUInt32BE(body.length, 4);
  stream.write(Buffer.concat([lengths, json]));
  stream.write(body);
}

/** Call `onMessage(header, body)` for each message on `stream`. */
function readMessages(stream, onMessage) {
  let chunks = [];
  let size = 0;
  let need = 8;
  stream.on('data', (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
    // Joined only once a whole message is in, so a large image is copied once.
    while (size >= need) {
      const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
      chunks = [all];
      const jsonEnd = 8 + all.readUInt32BE(0);
      need = jsonEnd + all.readUInt32BE(4);
      if (size < need) return;
      const header = JSON.parse(all.toString('utf8', 8, jsonEnd));
      const body = all.subarray(jsonEnd, need);
      // Copied, so a small remainder doesn't keep the whole image in memory.
      chunks = size > need ? [Buffer.from(all.subarray(need))] : [];
      size -= need;
      need = 8;
      onMessage(header, body);
    }
  });
}

module.exports = { writeMessage, readMessages };
