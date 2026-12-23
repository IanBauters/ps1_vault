// A tiny disc of our own for the power-on intro. The emulator core only starts the BIOS with a
// disc in the tray, so we give it one: an ISO 9660 image with a SYSTEM.CNF and a program that only
// waits. The BIOS plays the Sony diamond and its chime before it reads the program; the console stops
// the emulator after that. Nothing in this image comes from Sony.
'use strict';
const fs = require('fs');

const SECTOR = 2048;
const SECTORS = 64; // 128 KiB; not a multiple of 2352 bytes, so the core reads it as 2048-byte sectors

const LBA = { pvd: 16, term: 17, pathL: 18, pathM: 19, root: 20, cnf: 21, exe: 22 };
const EXE_LOAD = 0x80010000;

function both16(buf, off, v) {
  buf.writeUInt16LE(v, off);
  buf.writeUInt16BE(v, off + 2);
}
function both32(buf, off, v) {
  buf.writeUInt32LE(v, off);
  buf.writeUInt32BE(v, off + 4);
}
function date7(buf, off) {
  // 1 January 2000, 00:00:00, GMT
  buf.set([100, 1, 1, 0, 0, 0, 0], off);
}

/** One ISO 9660 directory record. */
function record(name, lba, size, dir) {
  const id = Buffer.isBuffer(name) ? name : Buffer.from(name, 'ascii');
  const len = 33 + id.length + (id.length % 2 === 0 ? 1 : 0);
  const r = Buffer.alloc(len);
  r[0] = len;
  both32(r, 2, lba);
  both32(r, 10, size);
  date7(r, 18);
  r[25] = dir ? 2 : 0;
  both16(r, 28, 1);
  r[32] = id.length;
  id.copy(r, 33);
  return r;
}

/** A PS-X EXE that loops on one instruction forever. */
function waitProgram() {
  const exe = Buffer.alloc(SECTOR * 2);
  exe.write('PS-X EXE', 0, 'ascii');
  exe.writeUInt32LE(EXE_LOAD, 0x10); // pc0
  exe.writeUInt32LE(EXE_LOAD, 0x18); // t_addr
  exe.writeUInt32LE(SECTOR, 0x1c); // t_size
  exe.writeUInt32LE(0x801ffff0, 0x30); // stack
  exe.write('PS1 console intro: no game here', 0x4c, 'ascii');
  // j EXE_LOAD ; nop
  exe.writeUInt32LE(0x08000000 | ((EXE_LOAD >>> 2) & 0x03ffffff), SECTOR);
  exe.writeUInt32LE(0, SECTOR + 4);
  return exe;
}

/** The whole image, as a Buffer. */
function build() {
  const img = Buffer.alloc(SECTORS * SECTOR);
  const at = (lba) => lba * SECTOR;
  const cnf = Buffer.from('BOOT = cdrom:\\INTRO.EXE;1\r\nTCB = 4\r\nEVENT = 10\r\nSTACK = 801FFFF0\r\n', 'ascii');
  const exe = waitProgram();

  // root directory: ".", "..", then the files in name order
  const entries = [
    record(Buffer.from([0]), LBA.root, SECTOR, true),
    record(Buffer.from([1]), LBA.root, SECTOR, true),
    record('INTRO.EXE;1', LBA.exe, exe.length, false),
    record('SYSTEM.CNF;1', LBA.cnf, cnf.length, false),
  ];
  Buffer.concat(entries).copy(img, at(LBA.root));
  cnf.copy(img, at(LBA.cnf));
  exe.copy(img, at(LBA.exe));

  // path tables: one entry, the root
  const pathL = Buffer.from([1, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
  pathL.writeUInt32LE(LBA.root, 2);
  const pathM = Buffer.from(pathL);
  pathM.writeUInt32BE(LBA.root, 2);
  pathM.writeUInt16BE(1, 6);
  pathL.copy(img, at(LBA.pathL));
  pathM.copy(img, at(LBA.pathM));

  // primary volume descriptor
  const p = at(LBA.pvd);
  img[p] = 1;
  img.write('CD001', p + 1, 'ascii');
  img[p + 6] = 1;
  img.write('PLAYSTATION'.padEnd(32), p + 8, 'ascii');
  img.write('PS1CONSOLE_INTRO'.padEnd(32), p + 40, 'ascii');
  both32(img, p + 80, SECTORS);
  both16(img, p + 120, 1);
  both16(img, p + 124, 1);
  both16(img, p + 128, SECTOR);
  both32(img, p + 132, pathL.length);
  img.writeUInt32LE(LBA.pathL, p + 140);
  img.writeUInt32BE(LBA.pathM, p + 148);
  entries[0].copy(img, p + 156);
  for (const o of [190, 318, 446, 574, 702, 739, 776]) img.write(' '.repeat(o === 702 || o === 739 || o === 776 ? 37 : 128), p + o, 'ascii');
  for (const o of [813, 830, 847, 864]) img.write('0000000000000000', p + o, 'ascii');
  img[p + 881] = 1;

  // set terminator
  const t = at(LBA.term);
  img[t] = 255;
  img.write('CD001', t + 1, 'ascii');
  img[t + 6] = 1;
  return img;
}

/** Writes the image to a file once, and returns its path. */
function ensure(file) {
  const img = build();
  if (!fs.existsSync(file) || !fs.readFileSync(file).equals(img)) fs.writeFileSync(file, img);
  return file;
}

module.exports = { build, ensure, SECTORS, SECTOR };
