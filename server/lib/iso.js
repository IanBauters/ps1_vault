// Reads the PlayStation serial from SYSTEM.CNF inside the first (data) track of a raw BIN.
'use strict';
const fs = require('fs');

const RAW = 2352;

/** Return the 2048-byte user data of a raw sector (Mode 1 or Mode 2 Form 1). */
function readSector(fd, lba, startOffset = 0) {
  const buf = Buffer.alloc(RAW);
  const n = fs.readSync(fd, buf, 0, RAW, startOffset + lba * RAW);
  if (n < RAW) return null;
  const mode = buf[15];
  const dataStart = mode === 2 ? 24 : 16;
  return buf.subarray(dataStart, dataStart + 2048);
}

function readExtent(fd, lba, size, startOffset) {
  const out = [];
  let left = size;
  let i = 0;
  while (left > 0) {
    const s = readSector(fd, lba + i, startOffset);
    if (!s) break;
    out.push(s.subarray(0, Math.min(2048, left)));
    left -= 2048;
    i++;
  }
  return Buffer.concat(out);
}

function parseDir(buf) {
  const entries = [];
  let p = 0;
  while (p < buf.length) {
    const len = buf[p];
    if (len === 0) {
      // skip to next sector boundary
      p = (Math.floor(p / 2048) + 1) * 2048;
      continue;
    }
    const lba = buf.readUInt32LE(p + 2);
    const size = buf.readUInt32LE(p + 10);
    const flags = buf[p + 25];
    const nameLen = buf[p + 32];
    const name = buf.toString('latin1', p + 33, p + 33 + nameLen);
    entries.push({ name, lba, size, dir: !!(flags & 2) });
    p += len;
  }
  return entries;
}

/** Normalise "SLES_027.33" / "SLES02733" to "SLES-02733". */
function normaliseSerial(s) {
  const m = String(s).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/^([A-Z]{4})(\d{5})$/);
  return m ? `${m[1]}-${m[2]}` : null;
}

/** Read SYSTEM.CNF and return { serial, bootFile, raw } or null. */
function readSystemCnf(binPath) {
  const fd = fs.openSync(binPath, 'r');
  try {
    const pvd = readSector(fd, 16);
    if (!pvd || pvd.toString('ascii', 1, 6) !== 'CD001') return null;
    const rootLba = pvd.readUInt32LE(156 + 2);
    const rootSize = pvd.readUInt32LE(156 + 10);
    const root = parseDir(readExtent(fd, rootLba, rootSize));
    const cnf = root.find((e) => e.name.toUpperCase().startsWith('SYSTEM.CNF'));
    if (!cnf) {
      // Some discs boot PSX.EXE directly; fall back to any file that looks like a serial.
      const exe = root.find((e) => normaliseSerial(e.name.split(';')[0].replace('.', '')));
      return exe ? { serial: normaliseSerial(exe.name.split(';')[0].replace('.', '')), bootFile: exe.name, raw: '' } : null;
    }
    const text = readExtent(fd, cnf.lba, cnf.size).toString('latin1');
    const boot = (text.match(/BOOT\s*=\s*cdrom:\\?\\?([^\s;]+)/i) || [])[1];
    let serial = null;
    if (boot) {
      const file = boot.split('\\').pop();
      serial = normaliseSerial(file.replace(/\./g, ''));
    }
    return { serial, bootFile: boot || null, raw: text };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { readSystemCnf, normaliseSerial };
