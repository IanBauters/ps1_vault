// Redump DAT loading and the PSP loader files.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('./config');
const store = require('./db');
const { parseDat } = require('./redump');
const { readHeader } = require('./pbp/reader');

const run = promisify(execFile);

/** Load a .dat (or a zip containing one) into the redump table, replacing what was there. */
async function loadRedump(file, ctx = { progress() {} }) {
  let datPath = file;
  let tmp = null;
  if (!/\.dat$/i.test(file)) {
    tmp = fs.mkdtempSync(path.join(config.tmpDir, 'dat-'));
    await run('7z', ['x', '-y', `-o${tmp}`, file]);
    const found = fs.readdirSync(tmp).find((f) => /\.dat$/i.test(f));
    if (!found) throw new Error('No .dat file found in that archive');
    datPath = path.join(tmp, found);
  }
  try {
    ctx.progress(0.2, 'Reading the Redump list');
    const text = fs.readFileSync(datPath, 'utf8');
    if (!/<datafile/i.test(text)) throw new Error('This does not look like a Redump DAT file');
    const games = parseDat(text);
    if (!games.length) throw new Error('The DAT file lists no games');
    const header = (text.match(/<name>([^<]*)<\/name>/) || [])[1] || 'Redump';
    const version = (text.match(/<version>([^<]*)<\/version>/) || [])[1] || '';
    ctx.progress(0.5, 'Saving the Redump list');
    store.tx(() => {
      store.run('DELETE FROM redump');
      const ins = store.db.prepare('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)');
      for (const g of games) for (const r of g.roms) if (!/\.cue$/i.test(r.name)) ins.run(g.game, r.name, r.size, r.crc, r.md5, r.sha1, g.serial);
    });
    fs.mkdirSync(path.join(config.dataDir, 'redump'), { recursive: true });
    fs.copyFileSync(datPath, path.join(config.dataDir, 'redump', 'psx.dat'));
    store.setting('redump_info', JSON.stringify({ name: header, version, games: games.length, loaded: new Date().toISOString() }));
    ctx.progress(0.8, 'Checking your discs against the new list');
    const updated = rematchAll();
    return { games: games.length, version, updated };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Re-check every stored dump against the current Redump table. */
function rematchAll() {
  let updated = 0;
  for (const d of store.all('SELECT id, redump_name, verified FROM dumps')) {
    const tracks = store.all('SELECT DISTINCT file, sha1 FROM tracks WHERE dump_id = ?', d.id);
    const games = new Map();
    for (const t of tracks) for (const r of store.all('SELECT game, serial FROM redump WHERE sha1 = ?', t.sha1)) games.set(r.game, { ...r, hits: (games.get(r.game)?.hits || 0) + 1 });
    const best = [...games.values()].sort((a, b) => b.hits - a.hits)[0];
    const total = best ? store.get('SELECT COUNT(*) n FROM redump WHERE game = ?', best.game).n : 0;
    const verified = best && best.hits === tracks.length && total === tracks.length ? 1 : 0;
    const name = best?.game || null;
    if (name !== d.redump_name || verified !== d.verified) {
      store.run('UPDATE dumps SET redump_name = ?, verified = ? WHERE id = ?', name, verified, d.id);
      updated++;
    }
    const known = new Set(best ? store.all('SELECT sha1 FROM redump WHERE game = ?', best.game).map((r) => r.sha1) : []);
    for (const t of tracks) store.run('UPDATE tracks SET matched = ? WHERE dump_id = ? AND sha1 = ?', known.has(t.sha1) ? 1 : 0, d.id, t.sha1);
  }
  return updated;
}

async function fetchRedump(ctx) {
  ctx.progress(0.05, 'Downloading from redump.org');
  const r = await require('./net').fetchSecure(config.redumpUrl, { redirect: 'follow' }, 10 * 60000);
  if (!r.ok) throw new Error(`redump.org answered ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.mkdirSync(config.tmpDir, { recursive: true });
  const file = path.join(config.tmpDir, `redump-${Date.now()}.zip`);
  fs.writeFileSync(file, buf);
  try {
    return await loadRedump(file, ctx);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function loaderStatus() {
  const out = {};
  for (const name of ['DATA.PSP', 'PGD.BIN']) {
    const f = path.join(config.systemDir, name);
    if (!fs.existsSync(f)) out[name] = { present: false };
    else {
      const b = fs.readFileSync(f);
      out[name] = { present: true, size: b.length, known: sha1(b) === config.knownLoader[name] };
    }
  }
  return out;
}

/**
 * Store an uploaded loader file. Accepts DATA.PSP, PGD.BIN, or a PS1 Classic EBOOT/BASE.PBP
 * (from which DATA.PSP is taken).
 */
function saveLoader(uploadPath, originalName) {
  fs.mkdirSync(config.systemDir, { recursive: true });
  const buf = fs.readFileSync(uploadPath);
  const name = originalName.toUpperCase();
  const saved = [];
  if (buf.readUInt32LE(0) === 0x50425000) {
    const fd = fs.openSync(uploadPath, 'r');
    const { offsets } = readHeader(fd);
    fs.closeSync(fd);
    const dataPsp = buf.subarray(offsets[6], offsets[7]);
    if (!dataPsp.length) throw new Error('That PBP has no DATA.PSP');
    fs.writeFileSync(path.join(config.systemDir, 'DATA.PSP'), dataPsp);
    saved.push('DATA.PSP');
  } else if (name.includes('PGD') || buf.subarray(0, 4).toString('latin1') === '\0PGD') {
    fs.writeFileSync(path.join(config.systemDir, 'PGD.BIN'), buf);
    saved.push('PGD.BIN');
  } else if (name.includes('DATA') || ['~PSP', '\x7fELF'].includes(buf.subarray(0, 4).toString('latin1'))) {
    fs.writeFileSync(path.join(config.systemDir, 'DATA.PSP'), buf);
    saved.push('DATA.PSP');
  } else {
    throw new Error(`Not sure what ${originalName} is. Upload DATA.PSP, PGD.BIN or a PS1 Classic PBP.`);
  }
  // Cached PSP files were made without (or with other) loader files.
  fs.rmSync(path.join(config.cacheDir, 'pbp'), { recursive: true, force: true });
  return saved;
}

module.exports = { loadRedump, fetchRedump, rematchAll, loaderStatus, saveLoader };
