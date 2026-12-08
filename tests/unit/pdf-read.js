'use strict';

// Reading a PDF back in tests: its objects, and the text a viewer would copy.

const zlib = require('node:zlib');

function pdfObjects(buf) {
  const text = buf.toString('latin1');
  const objects = new Map();
  const re = /(\d+) 0 obj\n([\s\S]*?)\nendobj\n/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    let body = m[2];
    let stream = null;
    const s = body.indexOf('\nstream\n');
    if (s >= 0) {
      const start = m.index + m[0].indexOf('\nstream\n') + 8;
      const length = Number(/\/Length (\d+)/.exec(body)[1]);
      stream = buf.subarray(start, start + length);
      if (/\/FlateDecode/.test(body.slice(0, s))) stream = zlib.inflateSync(stream);
      body = body.slice(0, s);
    }
    objects.set(Number(m[1]), { body, stream });
  }
  return objects;
}

/** Every page's text in reading order, decoding embedded fonts through their ToUnicode maps. */
function extractText(buf) {
  const objects = pdfObjects(buf);
  const fonts = new Map(); // resource name -> null (built-in) | Map<hex glyph, text>
  for (const { body } of objects.values()) {
    const res = /\/Font << ([^>]*) >>/.exec(body);
    if (!res) continue;
    for (const [, name, id] of res[1].matchAll(/\/(\w+) (\d+) 0 R/g)) {
      const font = objects.get(Number(id)).body;
      const toUnicode = /\/ToUnicode (\d+) 0 R/.exec(font);
      if (!toUnicode) { fonts.set(name, null); continue; }
      const cmap = objects.get(Number(toUnicode[1])).stream.toString('latin1');
      const map = new Map();
      for (const [, glyph, utf16] of cmap.matchAll(/<([0-9A-F]{4})> <([0-9A-F]+)>/g)) {
        map.set(glyph, Buffer.from(utf16, 'hex').swap16().toString('utf16le'));
      }
      fonts.set(name, map);
    }
  }
  const pages = [];
  for (const { body } of objects.values()) {
    if (!/\/Type \/Page /.test(body)) continue;
    const content = objects.get(Number(/\/Contents (\d+) 0 R/.exec(body)[1])).stream.toString('latin1');
    let font = null;
    let out = '';
    for (const [, name, literal, hex] of content.matchAll(/\/(\w+) [\d.]+ Tf|\(((?:\\.|[^\\)])*)\) Tj|<([0-9A-F]*)> Tj/g)) {
      if (name) font = fonts.get(name);
      else if (literal !== undefined) out += literal.replace(/\\(.)/g, '$1');
      else for (let i = 0; i < hex.length; i += 4) out += font.get(hex.slice(i, i + 4)) ?? '�';
    }
    pages.push(out);
  }
  return pages.join('\n');
}

module.exports = { pdfObjects, extractText };
