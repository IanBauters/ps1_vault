// EBOOT.PBP writer for PS1 discs (POPS format).
// Ported from PSXPackager's Popstation (MIT License, Copyright (c) 2020 David Khristepher Santos),
// itself based on popstation / popstation-md. See THIRD_PARTY.md.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { absoluteTracks } = require('../cue');

const BLOCK_SIZE = 0x9300; // 16 sectors * 2352 bytes
const PBP_MAGIC = 0x50425000;

const data1 = fs.readFileSync(path.join(__dirname, 'data1.bin'));
const data2 = fs.readFileSync(path.join(__dirname, 'data2.bin'));
const data3 = fs.readFileSync(path.join(__dirname, 'data3.bin'));

class Out {
  constructor(file) {
    this.fd = fs.openSync(file, 'w');
    this.pos = 0;
  }
  write(buf) {
    fs.writeSync(this.fd, buf, 0, buf.length, this.pos);
    this.pos += buf.length;
  }
  u32(v, count = 1) {
    const b = Buffer.alloc(4 * count);
    for (let i = 0; i < count; i++) b.writeUInt32LE(v >>> 0, i * 4);
    this.write(b);
  }
  zeros(n) {
    if (n > 0) this.write(Buffer.alloc(n));
  }
  ascii(s) {
    this.write(Buffer.from(s, 'latin1'));
  }
  patchU32(at, v) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    fs.writeSync(this.fd, b, 0, 4, at);
  }
  close() {
    fs.closeSync(this.fd);
  }
}

const bcd = (v) => Math.floor(v / 10) * 0x10 + (v % 10);

function msf(frames) {
  return { m: Math.floor(frames / 4500), s: Math.floor(frames / 75) % 60, f: frames % 75 };
}

/** Build the 10-byte-per-entry TOC that POPS expects. */
function buildToc(tracks, isoSize) {
  const type = (t) => (t.type === 'AUDIO' ? 0x01 : 0x41);
  const toc = Buffer.alloc(10 * (tracks.length + 3));
  const first = tracks[0];
  const last = tracks[tracks.length - 1];
  const len = msf(Math.floor(isoSize / 2352));
  toc.set([type(first), 0, 0xa0, 0, 0, 0, 0, bcd(first.number), bcd(0x20), 0], 0);
  toc.set([type(last), 0, 0xa1, 0, 0, 0, 0, bcd(last.number), 0, 0], 10);
  toc.set([0x01, 0, 0xa2, 0, 0, 0, 0, bcd(len.m), bcd(len.s), bcd(len.f)], 20);
  tracks.forEach((t, i) => {
    const start = t.indexes[1] ?? t.indexes[0] ?? 0;
    const a = msf(start);
    const r = msf(start + 150); // 2-second lead-in
    toc.set([type(t), 0, bcd(t.number), bcd(a.m), bcd(a.s), bcd(a.f), 0, bcd(r.m), bcd(r.s), bcd(r.f)], 30 + i * 10);
  });
  return toc;
}

const SFO_KEYS = {
  BOOTABLE: { type: 0x0404, max: 4 },
  CATEGORY: { type: 0x0204, max: 4 },
  DISC_ID: { type: 0x0204, max: 16 },
  DISC_VERSION: { type: 0x0204, max: 8 },
  LICENSE: { type: 0x0204, max: 512 },
  PARENTAL_LEVEL: { type: 0x0404, max: 4 },
  PSP_SYSTEM_VER: { type: 0x0204, max: 8 },
  REGION: { type: 0x0404, max: 4 },
  TITLE: { type: 0x0204, max: 128 },
};

function buildSfo(entries) {
  const list = Object.entries(entries);
  const keyTable = list.reduce((n, [k]) => n + k.length + 1, 0);
  const padding = keyTable % 4 ? 4 - (keyTable % 4) : 0;
  const keyOff = 20 + list.length * 16;
  const dataOff = keyOff + keyTable + padding;
  const dataLen = list.reduce((n, [k]) => n + SFO_KEYS[k].max, 0);
  const buf = Buffer.alloc(dataOff + dataLen);
  buf.writeUInt32LE(0x46535000, 0);
  buf.writeUInt32LE(0x00000101, 4);
  buf.writeUInt32LE(keyOff, 8);
  buf.writeUInt32LE(dataOff, 12);
  buf.writeUInt32LE(list.length, 16);
  let k = 0;
  let d = 0;
  list.forEach(([key, value], i) => {
    const def = SFO_KEYS[key];
    const isStr = def.type === 0x0204;
    const strBuf = isStr ? Buffer.from(String(value) + '\0', 'latin1') : null;
    const length = isStr ? strBuf.length : 4;
    if (length > def.max) throw new Error(`${key} is too long for PARAM.SFO`);
    const e = 20 + i * 16;
    buf.writeUInt16LE(k, e);
    buf.writeUInt16LE(def.type, e + 2);
    buf.writeUInt32LE(length, e + 4);
    buf.writeUInt32LE(def.max, e + 8);
    buf.writeUInt32LE(d, e + 12);
    buf.write(key + '\0', keyOff + k, 'latin1');
    if (isStr) strBuf.copy(buf, dataOff + d);
    else buf.writeInt32LE(Number(value), dataOff + d);
    k += key.length + 1;
    d += def.max;
  });
  return buf;
}

/** ASCII-only, as POPS shows titles in its own font. */
function asciiTitle(s, max = 127) {
  return String(s)
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .slice(0, max);
}

/** gameId: "SLES02733" (no dash). */
function writeDisc(out, disc, psarOffset, isMulti, level) {
  const isoPosition = out.pos - psarOffset;
  const actualSize = fs.statSync(disc.bin).size;
  let isoSize = actualSize;
  if (isoSize % BLOCK_SIZE) isoSize += BLOCK_SIZE - (isoSize % BLOCK_SIZE);
  const blocks = isoSize / BLOCK_SIZE;

  out.ascii('PSISOIMG0000');
  const p1 = out.pos;
  out.u32(isoSize + 0x100000);
  out.u32(0, 0xfc);

  const d1 = Buffer.from(data1);
  const id = Buffer.from(disc.gameId, 'latin1');
  id.copy(d1, 1, 0, 4);
  id.copy(d1, 6, 4, 9);
  disc.toc.copy(d1, 1024);
  out.write(d1);

  let p2 = null;
  if (isMulti) out.u32(0);
  else {
    p2 = out.pos;
    out.u32(isoSize + 0x100000 + 0x2d31);
  }

  const d2 = Buffer.from(data2);
  d2.fill(0, 8, 8 + 0x80); // clear the template's save title
  Buffer.from(asciiTitle(disc.title), 'latin1').copy(d2, 8);
  out.write(d2);

  const indexOffset = out.pos;
  // placeholder index table, filled in after compression
  out.zeros(blocks * 32);
  out.zeros(isoPosition + psarOffset + 0x100000 - out.pos);

  const index = Buffer.alloc(blocks * 32);
  const fd = fs.openSync(disc.bin, 'r');
  const block = Buffer.alloc(BLOCK_SIZE);
  let offset = 0;
  try {
    for (let i = 0; i < blocks; i++) {
      block.fill(0);
      fs.readSync(fd, block, 0, BLOCK_SIZE, i * BLOCK_SIZE);
      let payload = block;
      if (level > 0) {
        const c = zlib.deflateRawSync(block, { level });
        if (c.length < BLOCK_SIZE) payload = c;
        const sha = crypto.createHash('sha1').update(block).digest();
        sha.copy(index, i * 32 + 8, 0, 16);
      }
      index.writeUInt32LE(offset, i * 32);
      index.writeUInt32LE(payload.length, i * 32 + 4);
      out.write(payload);
      offset += payload.length;
      if (disc.onProgress) disc.onProgress((i + 1) / blocks);
    }
  } finally {
    fs.closeSync(fd);
  }

  if (!isMulti) {
    let end = out.pos;
    if (end % 0x10) {
      const pad = 0x10 - (end % 0x10);
      out.write(Buffer.alloc(pad, 0x30)); // popstation pads with '0' characters
      end += pad;
    }
    end -= psarOffset;
    out.patchU32(p1, end);
    out.patchU32(p2, end + 0x2d31);
  }
  fs.writeSync(out.fd, index, 0, index.length, indexOffset);
}

/**
 * Write an EBOOT.PBP.
 * discs: [{ cue (parsed cue of a single merged bin), bin, gameId, title, onProgress }]
 * res: { icon0, icon1?, pic0?, pic1?, snd0?, dataPsp, boot, pgd } as Buffers
 */
function writePbp(outFile, { discs, title, gameId, res, level = 9 }) {
  if (!discs.length || discs.length > 5) throw new Error('A PBP holds 1 to 5 discs');
  if (!res.dataPsp || !res.pgd) throw new Error('The PSP loader files (DATA.PSP and PGD.BIN) have not been added in Settings');
  for (const d of discs) {
    const { tracks } = absoluteTracks(d.cue);
    d.toc = buildToc(tracks, fs.statSync(d.bin).size);
  }
  const sfo = buildSfo({
    BOOTABLE: 1,
    CATEGORY: 'ME',
    DISC_ID: gameId,
    DISC_VERSION: '1.00',
    LICENSE: 'Library programs Copyright(C) Sony ComputerEntertainment Inc.',
    PARENTAL_LEVEL: 1,
    PSP_SYSTEM_VER: '3.71',
    REGION: 0x8000,
    TITLE: asciiTitle(title),
  });
  const parts = [sfo, res.icon0 || Buffer.alloc(0), res.icon1 || Buffer.alloc(0), res.pic0 || Buffer.alloc(0), res.pic1 || Buffer.alloc(0), res.snd0 || Buffer.alloc(0), res.dataPsp];
  const header = Buffer.alloc(0x28);
  header.writeUInt32LE(PBP_MAGIC, 0);
  header.writeUInt32LE(0x10000, 4);
  let cur = 0x28;
  for (let i = 0; i < 7; i++) {
    header.writeUInt32LE(cur, 8 + i * 4);
    cur += parts[i].length;
  }
  let psarOffset = cur;
  if (psarOffset % 0x10000) psarOffset += 0x10000 - (psarOffset % 0x10000);
  header.writeUInt32LE(psarOffset, 0x24);

  const out = new Out(outFile);
  try {
    out.write(header);
    for (const p of parts) out.write(p);
    out.zeros(psarOffset - out.pos);

    if (discs.length === 1) {
      writeDisc(out, discs[0], psarOffset, false, level);
    } else {
      out.ascii('PSTITLEIMG000000');
      const p1 = out.pos;
      out.u32(0, 2);
      for (const v of [0x2cc9c5bc, 0x33b5a90f, 0x06f6b4b3, 0xb25945ba]) out.u32(v);
      out.u32(0, 0x76);
      const mOffset = out.pos;
      out.u32(0, 5);
      out.write(crypto.randomBytes(48).map((b, i) => (i % 4 >= 2 ? 0 : b)));
      out.u32(0, 8);
      out.ascii('_' + gameId.slice(0, 4) + '_' + gameId.slice(4, 9));
      out.zeros(0x15);
      const p2 = out.pos;
      out.u32(0, 2);
      out.write(data3);
      const t = asciiTitle(title);
      out.ascii(t);
      out.zeros(0x80 - t.length);
      out.u32(7);
      out.u32(0, 0x1c);
      const positions = [0, 0, 0, 0, 0];
      discs.forEach((d, i) => {
        if (out.pos % 0x8000) out.zeros(0x8000 - (out.pos % 0x8000));
        positions[i] = out.pos - psarOffset;
        writeDisc(out, d, psarOffset, true, level);
      });
      let end = out.pos;
      if (end % 0x10) {
        const pad = 0x10 - (end % 0x10);
        out.write(Buffer.alloc(pad, 0x30));
        end += pad;
      }
      end -= psarOffset;
      out.patchU32(p1, end);
      out.patchU32(p2, end + 0x2d31);
      positions.forEach((p, i) => out.patchU32(mOffset + i * 4, p));
    }

    // STARTDAT + boot image + PGD
    const sd = Buffer.alloc(0x50);
    Buffer.from([0x53, 0x54, 0x41, 0x52, 0x54, 0x44, 0x41, 0x54, 1, 0, 0, 0, 1, 0, 0, 0]).copy(sd, 0);
    sd.writeUInt32LE(0x50, 16);
    sd.writeUInt32LE(res.boot.length, 20);
    out.write(sd);
    out.write(res.boot);
    out.write(res.pgd);
  } finally {
    out.close();
  }
}

module.exports = { writePbp, buildToc, buildSfo, asciiTitle };
