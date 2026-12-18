// Disc masters: import, verification and the derived formats (CHD, EBOOT.PBP).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const sharp = require('sharp');
const config = require('./config');
const store = require('./db');
const { parseCue, absoluteTracks, mergedCueText, mergeBins } = require('./cue');
const { hashFile } = require('./hash');
const { readSystemCnf } = require('./iso');
const redump = require('./redump');
const { writePbp } = require('./pbp/writer');

const run = promisify(execFile);

function safeName(s) {
  return String(s).replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150) || 'disc';
}

/** Look up a set of track hashes in the Redump table. */
function matchRedump(trackHashes) {
  const games = new Map();
  for (const t of trackHashes) {
    const rows = store.all('SELECT game, rom, serial FROM redump WHERE sha1 = ?', t.sha1);
    for (const r of rows) {
      if (!games.has(r.game)) games.set(r.game, { game: r.game, serial: r.serial, hits: 0 });
      games.get(r.game).hits++;
    }
  }
  const best = [...games.values()].sort((a, b) => b.hits - a.hits)[0];
  if (!best) return null;
  // Only tracks that really are in this Redump entry count as a match.
  const known = new Set(store.all('SELECT sha1 FROM redump WHERE game = ?', best.game).map((r) => r.sha1));
  for (const t of trackHashes) t.matched = known.has(t.sha1) ? 1 : 0;
  return { ...best, total: known.size, verified: best.hits === trackHashes.length && known.size === trackHashes.length };
}

/** Copy a cue/bin set into the masters folder, hash it and identify it. Reuses an identical existing dump. */
async function importCue(cuePath, ctx = { progress() {} }, { sbi } = {}) {
  const cue = parseCue(cuePath);
  for (const f of cue.files) if (!fs.existsSync(f.path)) throw new Error(`Missing file for ${path.basename(cuePath)}: ${f.name}`);
  const total = cue.files.reduce((n, f) => n + fs.statSync(f.path).size, 0);
  let done = 0;
  const hashes = [];
  for (const f of cue.files) {
    const before = done;
    const h = await hashFile(f.path, (n) => ctx.progress((before + n) / total * 0.9, `Checking ${f.name}`));
    done += h.size;
    hashes.push({ file: f, ...h });
  }
  // Same first track already stored? Then it's the same disc.
  const dup = store.get('SELECT dump_id FROM tracks WHERE sha1 = ? AND number = ?', hashes[0].sha1, cue.files[0].tracks[0]?.number || 1);
  if (dup) return { dumpId: dup.dump_id, duplicate: true, ...describeDump(dup.dump_id) };

  const trackRows = [];
  for (const h of hashes) for (const t of h.file.tracks) trackRows.push({ ...h, number: t.number, type: t.type, matched: 0 });
  const hit = matchRedump(hashes);
  for (const r of trackRows) r.matched = r.matched || (hashes.find((h) => h.sha1 === r.sha1)?.matched ? 1 : 0);
  const cnf = readSystemCnf(cue.files[0].path);
  const serial = cnf?.serial || (hit?.serial ? hit.serial.split(',')[0].trim() : null);

  const { lastInsertRowid } = store.run(
    'INSERT INTO dumps(redump_name, verified, serial, system_cnf, total_size, folder, cue_file, source) VALUES(?,?,?,?,?,?,?,?)',
    hit?.game || null, hit?.verified ? 1 : 0, serial, cnf?.raw || null, total, 'pending', path.basename(cuePath), cuePath
  );
  const dumpId = Number(lastInsertRowid);
  const folder = path.join(config.mastersDir, String(dumpId));
  fs.mkdirSync(folder, { recursive: true });
  for (const f of cue.files) {
    ctx.progress(0.9 + (0.1 * cue.files.indexOf(f)) / cue.files.length, `Storing ${f.name}`);
    fs.copyFileSync(f.path, path.join(folder, path.basename(f.path)));
  }
  // Rewrite the cue so it refers to the copied file names exactly.
  let cueText = fs.readFileSync(cuePath, 'latin1');
  for (const f of cue.files) if (f.name !== path.basename(f.path)) cueText = cueText.split(f.name).join(path.basename(f.path));
  fs.writeFileSync(path.join(folder, path.basename(cuePath)), cueText, 'latin1');
  let sbiFile = null;
  if (sbi && fs.existsSync(sbi)) {
    sbiFile = path.basename(cuePath, path.extname(cuePath)) + '.sbi';
    fs.copyFileSync(sbi, path.join(folder, sbiFile));
  }
  store.run('UPDATE dumps SET folder = ?, sbi_file = ? WHERE id = ?', String(dumpId), sbiFile, dumpId);
  for (const r of trackRows) {
    store.run('INSERT INTO tracks(dump_id, number, type, file, size, crc32, md5, sha1, matched) VALUES(?,?,?,?,?,?,?,?,?)', dumpId, r.number, r.type, path.basename(r.file.path), r.size, r.crc32, r.md5, r.sha1, r.matched);
  }
  // in Redump but not bit-perfect: often only the music sits a few samples off; line it up
  if (!hit?.verified) {
    try {
      const a = await require('./align').alignDump(dumpId, { progress: (p, m) => ctx.progress(0.95, m) });
      if (a.changed) console.log(`[align] disc ${dumpId}: ${a.after}/${a.total} tracks match Redump${a.verified ? ' (bit-perfect)' : ''}`);
    } catch (e) { console.log(`[align] disc ${dumpId}: ${e.message}`); }
  }
  return { dumpId, duplicate: false, ...describeDump(dumpId) };
}

/** Title, disc number, region etc. for a dump, from Redump if known, else from the cue name. */
function describeDump(dumpId) {
  const d = store.get('SELECT * FROM dumps WHERE id = ?', dumpId);
  const name = d.redump_name || path.basename(d.cue_file, path.extname(d.cue_file));
  const p = redump.parseName(name);
  return {
    serial: d.serial,
    verified: !!d.verified,
    redumpName: d.redump_name,
    title: redump.displayTitle(p.title),
    disc: p.disc || 1,
    region: redump.regionLabel(p.regions) || (d.serial && /^(SLES|SCES|SLED|SCED)/.test(d.serial) ? 'PAL' : d.serial && /^(SLUS|SCUS)/.test(d.serial) ? 'NTSC-U' : d.serial ? 'NTSC-J' : ''),
    regions: p.regions,
    languages: p.languages,
    extra: p.extra,
  };
}

function dumpPaths(dumpId) {
  const d = store.get('SELECT * FROM dumps WHERE id = ?', dumpId);
  const folder = path.join(config.mastersDir, d.folder);
  return { dump: d, folder, cue: path.join(folder, d.cue_file), sbi: d.sbi_file ? path.join(folder, d.sbi_file) : null };
}

/** Re-check stored files against their hashes. */
async function verifyDump(dumpId, ctx = { progress() {} }) {
  const { folder } = dumpPaths(dumpId);
  const tracks = store.all('SELECT DISTINCT file, sha1, size FROM tracks WHERE dump_id = ?', dumpId);
  const problems = [];
  for (const t of tracks) {
    const f = path.join(folder, t.file);
    if (!fs.existsSync(f)) {
      problems.push(`${t.file} is missing`);
      continue;
    }
    const h = await hashFile(f);
    if (h.sha1 !== t.sha1) problems.push(`${t.file} has changed`);
  }
  ctx.progress(1);
  return { ok: problems.length === 0, problems };
}

function cacheFile(kind, key, ext) {
  const dir = path.join(config.cacheDir, kind);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${key}${ext}`);
}

/** Make (or reuse) the CHD for a dump. */
async function buildChd(dumpId, ctx = { progress() {} }) {
  const out = cacheFile('chd', dumpId, '.chd');
  if (fs.existsSync(out)) return out;
  const { cue } = dumpPaths(dumpId);
  const tmp = out + '.part';
  fs.rmSync(tmp, { force: true });
  ctx.progress(0.05, 'Making CHD');
  await new Promise((resolve, reject) => {
    const p = require('child_process').spawn('chdman', ['createcd', '-i', cue, '-o', tmp, '-f']);
    let err = '';
    p.stderr.on('data', (b) => {
      const s = b.toString();
      err += s;
      const m = s.match(/(\d+(?:\.\d+)?)% complete/g);
      if (m) ctx.progress(Number(m[m.length - 1].replace(/[^\d.]/g, '')) / 100, 'Making CHD');
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`chdman failed: ${err.split('\n').filter(Boolean).pop() || code}`))));
  });
  fs.renameSync(tmp, out);
  return out;
}

/** The loader files the PSP needs, supplied by the user in Settings. */
function loaderFiles() {
  const dataPsp = path.join(config.systemDir, 'DATA.PSP');
  const pgd = path.join(config.systemDir, 'PGD.BIN');
  return { dataPsp: fs.existsSync(dataPsp) ? fs.readFileSync(dataPsp) : null, pgd: fs.existsSync(pgd) ? fs.readFileSync(pgd) : null };
}

async function pbpImages(editionId, title) {
  const scan = (kind) => store.get("SELECT * FROM scans WHERE edition_id = ? AND kind = ? ORDER BY source = 'psxdc', id LIMIT 1", editionId, kind);
  const front = scan('front');
  const frontPath = front ? path.join(config.scansDir, String(editionId), front.file) : null;
  let icon0;
  let pic1;
  if (frontPath) {
    icon0 = await sharp(frontPath).resize(80, 80, { fit: 'cover' }).png().toBuffer();
    const bg = await sharp(frontPath).resize(480, 272, { fit: 'cover' }).blur(12).modulate({ brightness: 0.45 }).toBuffer();
    const cover = await sharp(frontPath).resize(220, 220, { fit: 'inside' }).toBuffer();
    pic1 = await sharp(bg).composite([{ input: cover, left: 480 - 236, top: 26 }]).png().toBuffer();
  } else {
    icon0 = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#30343c' } }).png().toBuffer();
  }
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const boot = await sharp(Buffer.from(`<svg width="480" height="272" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#101216"/><text x="240" y="146" font-family="DejaVu Sans" font-size="18" fill="#e8e8e8" text-anchor="middle">${esc(title).slice(0, 44)}</text></svg>`)).png().toBuffer();
  return { icon0, pic1, boot };
}

/** Make (or reuse) the EBOOT.PBP for an edition. */
async function buildPbp(editionId, ctx = { progress() {} }) {
  const ed = store.get('SELECT e.*, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', editionId);
  const discs = store.all('SELECT * FROM edition_discs WHERE edition_id = ? ORDER BY disc_no', editionId);
  if (!discs.length) throw new Error('This edition has no ripped discs yet');
  const loader = loaderFiles();
  if (!loader.dataPsp || !loader.pgd) throw new Error('Add the PSP loader files (DATA.PSP and PGD.BIN) in Settings first');
  const front = store.get("SELECT id FROM scans WHERE edition_id = ? AND kind = 'front' ORDER BY source = 'psxdc', id LIMIT 1", editionId);
  const key = `ed${editionId}-${discs.map((d) => d.dump_id).join('-')}-f${front?.id || 0}`;
  const out = cacheFile('pbp', key, '.pbp');
  if (fs.existsSync(out)) return out;
  // drop older builds for this edition
  for (const f of fs.readdirSync(path.dirname(out))) if (f.startsWith(`ed${editionId}-`)) fs.rmSync(path.join(path.dirname(out), f), { force: true });

  const tmp = fs.mkdtempSync(path.join(config.tmpDir, 'pbp-'));
  try {
    const parts = [];
    for (const [i, d] of discs.entries()) {
      ctx.progress((i / discs.length) * 0.1, `Preparing disc ${d.disc_no}`);
      const { dump, cue } = dumpPaths(d.dump_id);
      const parsed = parseCue(cue);
      const bin = path.join(tmp, `disc${d.disc_no}.bin`);
      await mergeBins(parsed, bin);
      const mcue = path.join(tmp, `disc${d.disc_no}.cue`);
      fs.writeFileSync(mcue, mergedCueText(parsed, path.basename(bin)));
      const gameId = (dump.serial || ed.serial || 'SLUS00000').replace('-', '');
      parts.push({
        cue: parseCue(mcue),
        bin,
        gameId,
        title: ed.title,
        onProgress: (p) => ctx.progress(0.1 + ((i + p) / discs.length) * 0.9, `Compressing disc ${d.disc_no}`),
      });
    }
    const imgs = await pbpImages(editionId, ed.title);
    const part = out + '.part';
    writePbp(part, { discs: parts, title: ed.title, gameId: parts[0].gameId, res: { ...imgs, dataPsp: loader.dataPsp, pgd: loader.pgd } });
    fs.renameSync(part, out);
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Extract a CHD back to bin/cue (for importing CHD files). */
async function chdToCue(chd, outDir) {
  const base = path.basename(chd, path.extname(chd));
  const cue = path.join(outDir, `${base}.cue`);
  await run('chdman', ['extractcd', '-i', chd, '-o', cue, '-ob', path.join(outDir, `${base}.bin`), '-f'], { maxBuffer: 1 << 24 });
  return cue;
}

module.exports = { importCue, describeDump, dumpPaths, verifyDump, buildChd, buildPbp, chdToCue, loaderFiles, safeName, absoluteTracks };
