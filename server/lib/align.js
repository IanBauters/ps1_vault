// Lines up a rip's music tracks with Redump.
//
// Some drives (like the Pioneer BDR-XS07U) hand over data sectors already lined up, so the rip
// tool can't tell where the music really starts: every audio track comes out a fixed number of
// samples early or late (and some drives slip again at every track), and sometimes the track
// boundaries are a sector off. Redump lists the
// size and CRC of every track, so we look for the shift (and boundaries) that make the music match,
// using a rolling CRC: one pass over each track, however many shifts we try.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const config = require('./config');
const store = require('./db');
const { parseCue, absoluteTracks } = require('./cue');
const { hashFile } = require('./hash');

const SECTOR = 2352;
const MAX_SHIFT = 5880; // samples either way (10 sectors)

// ---------- CRC-32 algebra ----------
const TAB = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Apply a 32×32 GF(2) matrix (columns) to a vector. */
function times(mat, vec) {
  let sum = 0;
  for (let i = 0; vec; i++, vec >>>= 1) if (vec & 1) sum ^= mat[i];
  return sum >>> 0;
}
function square(mat) {
  return mat.map((col) => times(mat, col));
}
/** The matrix that runs the CRC register through n zero bytes. */
function zerosOperator(n) {
  // one zero byte: r -> TAB[r & 0xff] ^ (r >>> 8)
  let op = Array.from({ length: 32 }, (_, i) => (TAB[(1 << i) & 0xff] ^ ((1 << i) >>> 8)) >>> 0);
  let result = null;
  while (n > 0) {
    if (n & 1) result = result ? result.map((col) => times(op, col)) : op.slice();
    n = Math.floor(n / 2);
    if (n) op = square(op);
  }
  return result || Array.from({ length: 32 }, (_, i) => (1 << i) >>> 0);
}

/** Standard CRC-32 of n zero bytes. */
function crcOfZeros(n) {
  const z = Buffer.alloc(1 << 20);
  let c = 0;
  while (n > 0) {
    const k = Math.min(n, z.length);
    c = zlib.crc32(z.subarray(0, k), c);
    n -= k;
  }
  return c >>> 0;
}

// ---------- the rip as one stream of bytes ----------
class DiscStream {
  constructor(files) {
    this.files = files.map((f) => ({ path: f, size: fs.statSync(f).size }));
    let o = 0;
    for (const f of this.files) { f.start = o; o += f.size; }
    this.total = o;
  }

  /** Bytes [start, start+len); outside the disc reads as silence. */
  read(start, len) {
    const out = Buffer.alloc(len);
    for (const f of this.files) {
      const a = Math.max(start, f.start);
      const b = Math.min(start + len, f.start + f.size);
      if (a >= b) continue;
      const fd = fs.openSync(f.path, 'r');
      try { fs.readSync(fd, out, a - start, b - a, a - f.start); } finally { fs.closeSync(fd); }
    }
    return out;
  }

  /** Standard CRC-32 of [start, start+len), in 4 MB pieces. */
  crc(start, len) {
    let c = 0;
    for (let o = 0; o < len; o += 1 << 22) c = zlib.crc32(this.read(start + o, Math.min(1 << 22, len - o)), c);
    return c >>> 0;
  }

  /** Copy [start, start+len) to a file. */
  write(start, len, file) {
    const fd = fs.openSync(file, 'w');
    try {
      for (let o = 0; o < len; o += 1 << 22) fs.writeSync(fd, this.read(start + o, Math.min(1 << 22, len - o)));
    } finally { fs.closeSync(fd); }
  }
}

/**
 * Every shift (in samples, within ±max) at which the window [start + 4k, +len) has this CRC.
 * One CRC of the window, then one step per byte.
 */
function findShifts(stream, start, len, target, max = MAX_SHIFT) {
  const span = max * 4;
  const base = start - span;
  const c0 = crcOfZeros(len);
  const op = zerosOperator(len);
  const T = new Uint32Array(256);
  for (let b = 0; b < 256; b++) T[b] = times(op, TAB[b]);
  let f = (stream.crc(base, len) ^ c0) >>> 0; // the CRC register without its start and end values
  const out = stream.read(base, 2 * span + 1);
  const inn = stream.read(base + len, 2 * span + 1);
  const hits = [];
  for (let j = 0; j <= 2 * span; j++) {
    if (j % 4 === 0 && ((f ^ c0) >>> 0) === target) hits.push(j / 4 - max);
    if (j === 2 * span) break;
    f = ((f >>> 8) ^ TAB[(f ^ inn[j]) & 0xff] ^ T[out[j]]) >>> 0;
  }
  return hits;
}

// ---------- lining up a stored rip ----------
const trackNo = (rom) => Number((rom.match(/\(Track (\d+)\)/i) || [])[1] || 1);

/** Redump's tracks for a game, in order, without the cue. */
function redumpTracks(game) {
  return store.all('SELECT rom, size, crc, md5, sha1 FROM redump WHERE game = ?', game)
    .filter((r) => !/\.cue$/i.test(r.rom))
    .sort((a, b) => trackNo(a.rom) - trackNo(b.rom));
}

/** Redump entries with this serial and the same number of tracks and length. */
function candidates(serial, tracks, total) {
  if (!serial) return [];
  const want = serial.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const games = [...new Set(store.all('SELECT game, serial FROM redump').filter((r) => String(r.serial || '').toUpperCase().replace(/[^A-Z0-9,]/g, '').split(',').includes(want)).map((r) => r.game))];
  return games.filter((g) => {
    const t = redumpTracks(g);
    return t.length === tracks && t.reduce((n, x) => n + Number(x.size), 0) === total;
  });
}

/** For one Redump entry: where each track should come from, and how many would match. */
function planFor(game, ours, stream, ctx) {
  const theirs = redumpTracks(game);
  if (theirs.length !== ours.length) return { reason: 'A different number of tracks than Redump' };
  if (theirs.reduce((n, t) => n + Number(t.size), 0) !== stream.total) return { reason: 'A different length than Redump' };
  let s = 0;
  const plan = theirs.map((t, i) => {
    const p = { ...t, size: Number(t.size), start: s, audio: ours[i].type === 'AUDIO', target: parseInt(t.crc, 16) >>> 0 };
    s += p.size;
    return p;
  });
  const audio = plan.filter((p) => p.audio);
  if (!audio.length) return { reason: 'No music tracks' };
  const votes = new Map();
  for (const [i, p] of audio.entries()) {
    ctx.progress(0.05 + 0.6 * (i / audio.length), `Lining up track ${trackNo(p.rom)} with Redump`);
    p.hits = findShifts(stream, p.start, p.size, p.target);
    for (const k of p.hits) votes.set(k, (votes.get(k) || 0) + 1);
  }
  const best = [...votes.entries()].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]))[0];
  if (!best) return { reason: 'No shift makes the music match Redump: the tracks were misread. Clean the disc and rip it again.' };
  // Drives without "accurate stream" can slip a few hundred samples when they move between tracks,
  // so each track gets its own shift; one that matches nowhere gets the most common one.
  const shift = best[0];
  for (const p of plan) {
    if (p.audio) {
      p.shift = p.hits.length ? p.hits.reduce((a, b) => (Math.abs(b - shift) < Math.abs(a - shift) ? b : a)) : shift;
      p.from = p.start + p.shift * 4;
      p.match = p.hits.length > 0;
    } else {
      p.shift = 0;
      p.from = p.start;
      p.match = stream.crc(p.from, p.size) === p.target;
    }
  }
  return { plan, shift, matches: plan.filter((p) => p.match).length };
}

/**
 * Tries to line up a stored dump with its Redump entry. Rewrites the tracks only when more of
 * them match than before. Keeps the original files in "unaligned" unless the result is bit-perfect.
 */
async function alignDump(dumpId, ctx = { progress() {} }) {
  const d = store.get('SELECT * FROM dumps WHERE id = ?', dumpId);
  if (!d) throw new Error('No such disc');
  if (d.verified) return { changed: false, reason: 'Already bit-perfect' };
  const folder = path.join(config.mastersDir, d.folder);
  const cuePath = path.join(folder, d.cue_file);
  const cue = parseCue(cuePath);
  const ours = absoluteTracks(cue).tracks;
  const stream = new DiscStream(cue.files.map((f) => f.path));
  if (cue.files.length !== ours.length) return { changed: false, reason: 'Needs one file per track' };

  // the Redump entry it matched, or else every entry with its serial and the same layout
  const games = d.redump_name ? [d.redump_name] : candidates(d.serial, ours.length, stream.total);
  if (!games.length) return { changed: false, reason: d.serial ? 'Not in the Redump list with this serial and length' : 'Not in the Redump list' };
  let found = null;
  for (const game of games) {
    const r = planFor(game, ours, stream, ctx);
    if (r.plan && (!found || r.matches > found.matches)) found = { game, ...r };
    if (!found && r.reason) found = { reason: r.reason };
  }
  if (!found?.plan) return { changed: false, reason: found?.reason || 'No match' };
  const { plan, shift, game } = found;
  const before = store.get('SELECT COUNT(*) n FROM tracks WHERE dump_id = ? AND matched = 1', dumpId).n;
  const after = plan.filter((p) => p.match).length;
  if (after <= before) return { changed: false, shift, before, after, reason: 'Lining up would not make more tracks match' };

  // write the new tracks next to the old ones, check them, then swap
  ctx.progress(0.7, 'Writing the lined-up tracks');
  const work = path.join(folder, '.align');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work);
  const names = cue.files.map((f) => path.basename(f.path));
  const rows = [];
  for (const [i, p] of plan.entries()) {
    const file = path.join(work, names[i]);
    stream.write(p.from, p.size, file);
    const h = await hashFile(file);
    const ok = h.sha1 === p.sha1;
    if (p.match && !ok) { fs.rmSync(work, { recursive: true, force: true }); return { changed: false, reason: 'A checksum agreed but the file did not; left as it was' }; }
    rows.push({ number: ours[i].number, type: ours[i].type, file: names[i], ...h, matched: ok ? 1 : 0 });
  }
  // the cue: same files, indexes measured from the new track starts
  const lines = [];
  for (const [i, p] of plan.entries()) {
    const startFrame = p.start / SECTOR;
    lines.push(`FILE "${names[i]}" BINARY`, `  TRACK ${String(ours[i].number).padStart(2, '0')} ${cue.files[i].tracks[0].type}`);
    for (const [n, abs] of Object.entries(ours[i].indexes).sort((a, b) => a[0] - b[0])) {
      const rel = Number(n) === 1 && !p.audio ? 0 : Math.max(0, abs - startFrame);
      lines.push(`    INDEX ${String(n).padStart(2, '0')} ${msf(rel)}`);
    }
  }
  fs.writeFileSync(path.join(work, d.cue_file), lines.join('\r\n') + '\r\n', 'latin1');

  const verified = rows.every((r) => r.matched);
  const keep = path.join(folder, 'unaligned');
  if (!verified) fs.mkdirSync(keep, { recursive: true });
  for (const n of [...names, d.cue_file]) {
    const cur = path.join(folder, n);
    if (verified) fs.rmSync(cur, { force: true });
    else if (fs.existsSync(cur)) fs.renameSync(cur, path.join(keep, n));
    fs.renameSync(path.join(work, n), cur);
  }
  fs.rmSync(work, { recursive: true, force: true });
  if (verified) fs.rmSync(keep, { recursive: true, force: true });

  store.tx(() => {
    store.run('DELETE FROM tracks WHERE dump_id = ?', dumpId);
    for (const r of rows) store.run('INSERT INTO tracks(dump_id, number, type, file, size, crc32, md5, sha1, matched) VALUES(?,?,?,?,?,?,?,?,?)', dumpId, r.number, r.type, r.file, r.size, r.crc32, r.md5, r.sha1, r.matched);
    store.run('UPDATE dumps SET verified = ?, redump_name = ? WHERE id = ?', verified ? 1 : 0, game, dumpId);
  });
  dropDerived(dumpId);
  return { changed: true, shift, shifts: plan.filter((p) => p.audio).map((p) => p.shift), before, after, total: plan.length, verified };
}

function msf(frames) {
  return [Math.floor(frames / 4500), Math.floor(frames / 75) % 60, frames % 75].map((n) => String(n).padStart(2, '0')).join(':');
}

/** CHD and PSP files made from the old tracks. */
function dropDerived(dumpId) {
  fs.rmSync(path.join(config.cacheDir, 'chd', `${dumpId}.chd`), { force: true });
  const pbpDir = path.join(config.cacheDir, 'pbp');
  if (!fs.existsSync(pbpDir)) return;
  for (const e of store.all('SELECT DISTINCT edition_id FROM edition_discs WHERE dump_id = ?', dumpId)) {
    for (const f of fs.readdirSync(pbpDir)) if (f.startsWith(`ed${e.edition_id}-`)) fs.rmSync(path.join(pbpDir, f), { force: true });
  }
}

module.exports = { alignDump, findShifts, DiscStream, crcOfZeros, zerosOperator };
