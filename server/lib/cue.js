// Cue sheet parsing and multi-bin merging.
'use strict';
const fs = require('fs');
const path = require('path');

const SECTOR = 2352;

function msfToFrames(msf) {
  const [m, s, f] = msf.split(':').map(Number);
  return (m * 60 + s) * 75 + f;
}

function framesToMsf(frames) {
  const m = Math.floor(frames / (75 * 60));
  const s = Math.floor(frames / 75) % 60;
  const f = frames % 75;
  return [m, s, f].map((n) => String(n).padStart(2, '0')).join(':');
}

/** Parse a cue sheet. Returns { files: [{ name, path, tracks: [{ number, type, indexes: {n: frames} }] }] } */
function parseCue(cuePath) {
  const dir = path.dirname(cuePath);
  const text = fs.readFileSync(cuePath, 'latin1');
  const files = [];
  let file = null;
  let track = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^FILE\s+"(.+)"\s+(\S+)$/i) || line.match(/^FILE\s+(\S+)\s+(\S+)$/i))) {
      file = { name: m[1], path: resolveCaseInsensitive(dir, m[1]), type: m[2].toUpperCase(), tracks: [] };
      files.push(file);
      track = null;
    } else if ((m = line.match(/^TRACK\s+(\d+)\s+(\S+)$/i))) {
      if (!file) throw new Error('TRACK before FILE in cue sheet');
      track = { number: Number(m[1]), type: m[2].toUpperCase(), indexes: {}, pregap: 0 };
      file.tracks.push(track);
    } else if ((m = line.match(/^INDEX\s+(\d+)\s+(\d+:\d+:\d+)$/i))) {
      if (!track) throw new Error('INDEX before TRACK in cue sheet');
      track.indexes[Number(m[1])] = msfToFrames(m[2]);
    } else if ((m = line.match(/^PREGAP\s+(\d+:\d+:\d+)$/i))) {
      if (track) track.pregap = msfToFrames(m[1]);
    }
  }
  if (!files.length) throw new Error('Cue sheet lists no files');
  return { path: cuePath, files };
}

function resolveCaseInsensitive(dir, name) {
  const direct = path.join(dir, name);
  if (fs.existsSync(direct)) return direct;
  const base = path.basename(name).toLowerCase();
  const hit = fs.readdirSync(dir).find((f) => f.toLowerCase() === base);
  return hit ? path.join(dir, hit) : direct;
}

/** Flatten a parsed cue into absolute tracks (frames from the start of the whole disc). */
function absoluteTracks(cue) {
  const out = [];
  let base = 0;
  for (const f of cue.files) {
    const size = fs.statSync(f.path).size;
    for (const t of f.tracks) {
      const idx = {};
      for (const [n, fr] of Object.entries(t.indexes)) idx[n] = base + fr;
      out.push({ number: t.number, type: t.type, indexes: idx, file: f.path, fileName: f.name });
    }
    base += Math.floor(size / SECTOR);
  }
  return { tracks: out, totalFrames: base };
}

/** Total raw size of all files referenced by the cue. */
function totalSize(cue) {
  return cue.files.reduce((sum, f) => sum + fs.statSync(f.path).size, 0);
}

/** Build a single-file cue text for a merged bin. */
function mergedCueText(cue, binName) {
  const { tracks } = absoluteTracks(cue);
  let s = `FILE "${binName}" BINARY\n`;
  for (const t of tracks) {
    s += `  TRACK ${String(t.number).padStart(2, '0')} ${t.type}\n`;
    for (const n of Object.keys(t.indexes).sort((a, b) => a - b)) {
      s += `    INDEX ${String(n).padStart(2, '0')} ${framesToMsf(t.indexes[n])}\n`;
    }
  }
  return s;
}

/** Concatenate the cue's bin files into one stream target. */
async function mergeBins(cue, outPath) {
  const out = fs.createWriteStream(outPath);
  for (const f of cue.files) {
    await new Promise((resolve, reject) => {
      const r = fs.createReadStream(f.path);
      r.on('error', reject);
      r.on('end', resolve);
      r.pipe(out, { end: false });
    });
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
}

module.exports = { SECTOR, parseCue, absoluteTracks, totalSize, mergedCueText, mergeBins, msfToFrames, framesToMsf };
