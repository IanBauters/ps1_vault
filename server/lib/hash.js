// Streaming CRC32 / MD5 / SHA-1 for disc tracks and other files.
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32Update(crc, buf) {
  if (zlib.crc32) return zlib.crc32(buf, crc);
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function hashFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const md5 = crypto.createHash('md5');
    const sha1 = crypto.createHash('sha1');
    let crc = 0;
    let size = 0;
    const s = fs.createReadStream(file, { highWaterMark: 1 << 20 });
    s.on('data', (b) => {
      md5.update(b);
      sha1.update(b);
      crc = crc32Update(crc, b);
      size += b.length;
      if (onProgress) onProgress(size);
    });
    s.on('error', reject);
    s.on('end', () =>
      resolve({
        size,
        crc32: (crc >>> 0).toString(16).padStart(8, '0'),
        md5: md5.digest('hex'),
        sha1: sha1.digest('hex'),
      })
    );
  });
}

module.exports = { hashFile };
