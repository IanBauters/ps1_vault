// Minimal EBOOT.PBP reader: header, PARAM.SFO and disc extraction (single and multi-disc).
'use strict';
const fs = require('fs');
const zlib = require('zlib');

const BLOCK_SIZE = 0x9300;

function readHeader(fd) {
  const h = Buffer.alloc(0x28);
  fs.readSync(fd, h, 0, 0x28, 0);
  if (h.readUInt32LE(0) !== 0x50425000) throw new Error('Not a PBP file');
  const offsets = [];
  for (let i = 0; i < 8; i++) offsets.push(h.readUInt32LE(8 + i * 4));
  return { offsets, psar: offsets[7] };
}

function readSfo(fd, start, end) {
  const b = Buffer.alloc(end - start);
  fs.readSync(fd, b, 0, b.length, start);
  const keyOff = b.readUInt32LE(8);
  const dataOff = b.readUInt32LE(12);
  const n = b.readUInt32LE(16);
  const out = {};
  for (let i = 0; i < n; i++) {
    const e = 20 + i * 16;
    const k = b.readUInt16LE(e);
    const type = b.readUInt16LE(e + 2);
    const len = b.readUInt32LE(e + 4);
    const d = b.readUInt32LE(e + 12);
    const key = b.toString('latin1', keyOff + k, b.indexOf(0, keyOff + k));
    out[key] = type === 0x0404 ? b.readInt32LE(dataOff + d) : b.toString('latin1', dataOff + d, dataOff + d + len - 1);
  }
  return out;
}

/** Return disc start offsets (absolute) inside the file. */
function discOffsets(fd, psar) {
  const sig = Buffer.alloc(16);
  fs.readSync(fd, sig, 0, 16, psar);
  if (sig.toString('latin1', 0, 12) === 'PSISOIMG0000') return [psar];
  if (sig.toString('latin1', 0, 16) !== 'PSTITLEIMG000000') throw new Error('Unknown PSAR format');
  const pos = Buffer.alloc(20);
  fs.readSync(fd, pos, 0, 20, psar + 0x200);
  const out = [];
  for (let i = 0; i < 5; i++) {
    const p = pos.readUInt32LE(i * 4);
    if (p) out.push(psar + p);
  }
  return out;
}

/** Extract one disc to a raw BIN. Returns { gameId, title, toc, size }. */
function extractDisc(fd, discStart, outFile) {
  const head = Buffer.alloc(0x4000);
  fs.readSync(fd, head, 0, head.length, discStart);
  const gameId = head.toString('latin1', 0x401, 0x405) + head.toString('latin1', 0x406, 0x40b);
  const title = head.toString('latin1', 0x122c, head.indexOf(0, 0x122c));
  const isoSize = head.readUInt32LE(0x0c) - 0x100000; // only valid before patching on single-disc
  const index = Buffer.alloc(0x100000 - 0x4000);
  fs.readSync(fd, index, 0, index.length, discStart + 0x4000);
  const out = fs.openSync(outFile, 'w');
  let written = 0;
  try {
    for (let i = 0; i < index.length / 32; i++) {
      const off = index.readUInt32LE(i * 32);
      const len = index.readUInt32LE(i * 32 + 4);
      if (len === 0 || (i > 0 && off === 0)) break;
      const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, discStart + 0x100000 + off);
      const raw = len === BLOCK_SIZE ? b : zlib.inflateRawSync(b);
      fs.writeSync(out, raw, 0, raw.length, written);
      written += raw.length;
    }
  } finally {
    fs.closeSync(out);
  }
  return { gameId, title, size: written, isoSizeHint: isoSize };
}

function readPbp(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const { offsets, psar } = readHeader(fd);
    const sfo = readSfo(fd, offsets[0], offsets[1]);
    return { sfo, offsets, discs: discOffsets(fd, psar) };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { readPbp, readHeader, readSfo, discOffsets, extractDisc };
