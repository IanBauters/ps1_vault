// Deleting games and editions, and the rips that only they use.
'use strict';
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./db');
require('./console'); // its tables (tags, saves, play sessions) are cleaned up here too

/** Rips linked to these editions and to nothing else. */
function ripsOnlyIn(editionIds) {
  if (!editionIds.length) return [];
  const q = editionIds.map(() => '?').join(',');
  return store.all(
    `SELECT DISTINCT d.id, d.redump_name, d.folder, d.total_size FROM edition_discs x JOIN dumps d ON d.id = x.dump_id
     WHERE x.edition_id IN (${q})
     AND NOT EXISTS (SELECT 1 FROM edition_discs y WHERE y.dump_id = d.id AND y.edition_id NOT IN (${q}))`,
    ...editionIds, ...editionIds
  );
}

function impactOf(editionIds) {
  const q = editionIds.map(() => '?').join(',') || 'NULL';
  const rips = ripsOnlyIn(editionIds);
  const count = (sql) => store.get(sql.replace('$Q', q), ...editionIds).n;
  return {
    editions: editionIds.length,
    scans: count('SELECT COUNT(*) n FROM scans WHERE edition_id IN ($Q)'),
    rips: rips.length,
    bytes: rips.reduce((n, r) => n + (r.total_size || 0), 0),
    shared: count('SELECT COUNT(DISTINCT dump_id) n FROM edition_discs WHERE edition_id IN ($Q)') - rips.length,
    tags: count('SELECT COUNT(*) n FROM tags WHERE edition_id IN ($Q)'),
    saves: count('SELECT COUNT(*) n FROM saves WHERE edition_id IN ($Q)'),
  };
}

const editionsOfGame = (gameId) => store.all('SELECT id FROM editions WHERE game_id = ?', gameId).map((e) => e.id);

function gameImpact(gameId) {
  return impactOf(editionsOfGame(gameId));
}
function editionImpact(editionId) {
  const e = store.get('SELECT game_id FROM editions WHERE id = ?', editionId);
  if (!e) return null;
  const others = store.get('SELECT COUNT(*) n FROM editions WHERE game_id = ? AND id != ?', e.game_id, editionId).n;
  return { ...impactOf([editionId]), last: others === 0, game_id: e.game_id };
}

// ---------- the bin: deleted rips, scans and saves stay 30 days in data/trash ----------
const KEEP_DAYS = 30;
let binNow = null;
function binFolder() {
  if (!binNow) {
    binNow = path.join(config.trashDir, new Date().toISOString().replace(/[:.]/g, '-'));
    setImmediate(() => { binNow = null; }); // one folder per deletion
  }
  return binNow;
}
/** Move a file or folder into the bin, under its path inside the data folder. */
function toBin(p) {
  if (!fs.existsSync(p)) return;
  const rel = path.relative(config.dataDir, p);
  const dest = path.join(binFolder(), rel.startsWith('..') ? path.basename(p) : rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(p, dest);
  } catch {
    fs.cpSync(p, dest, { recursive: true });
    fs.rmSync(p, { recursive: true, force: true });
  }
}
/** Empty bin folders older than 30 days. */
function emptyBin(now = Date.now()) {
  if (!fs.existsSync(config.trashDir)) return 0;
  let n = 0;
  for (const f of fs.readdirSync(config.trashDir)) {
    const p = path.join(config.trashDir, f);
    if (now - fs.statSync(p).mtimeMs > KEEP_DAYS * 864e5) { fs.rmSync(p, { recursive: true, force: true }); n++; }
  }
  return n;
}

function removeRipFiles(d) {
  if (d.folder) toBin(path.join(config.mastersDir, d.folder));
  fs.rmSync(path.join(config.cacheDir, 'chd', `${d.id}.chd`), { force: true }); // made again when needed
}

/** Delete one rip that no edition uses any more (rows now, files to the bin). */
function removeDump(dumpId) {
  if (store.get('SELECT 1 FROM edition_discs WHERE dump_id = ?', dumpId)) return false;
  const d = store.get('SELECT * FROM dumps WHERE id = ?', dumpId);
  if (!d) return false;
  store.tx(() => {
    store.run('DELETE FROM tracks WHERE dump_id = ?', dumpId);
    store.run('DELETE FROM dumps WHERE id = ?', dumpId);
  });
  removeRipFiles(d);
  return true;
}

function removeEditionFiles(editionId) {
  toBin(path.join(config.scansDir, String(editionId)));
  for (const dir of ['pbp', 'zip']) {
    const d = path.join(config.cacheDir, dir);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (f.startsWith(`ed${editionId}-`)) fs.rmSync(path.join(d, f), { force: true });
  }
  // the console's saves for this edition
  const saves = path.join(config.dataDir, 'saves');
  if (fs.existsSync(saves)) {
    for (const p of fs.readdirSync(saves)) {
      for (const k of ['card', 'state']) for (const sfx of ['', '.prev']) toBin(path.join(saves, p, `ed${editionId}.${k}${sfx}`));
    }
  }
}

/** Delete editions with everything that's only theirs: scans, rips, console tags and saves. */
function removeEditions(editionIds) {
  const rips = ripsOnlyIn(editionIds);
  try { store.backup('before-delete'); } catch (e) { console.log('[vault] no database copy before the deletion:', e.message); }
  store.tx(() => {
    for (const id of editionIds) {
      for (const t of ['edition_discs', 'tags', 'saves', 'cover_lookups']) {
        try {
          store.run(`DELETE FROM ${t} WHERE edition_id = ?`, id);
        } catch {
          /* table not there in this version */
        }
      }
      store.run('UPDATE play_sessions SET edition_id = NULL WHERE edition_id = ?', id);
      store.run('DELETE FROM scans WHERE edition_id = ?', id);
      store.run('DELETE FROM editions WHERE id = ?', id);
    }
    for (const d of rips) {
      store.run('DELETE FROM tracks WHERE dump_id = ?', d.id);
      store.run('DELETE FROM dumps WHERE id = ?', d.id);
    }
  });
  for (const id of editionIds) removeEditionFiles(id);
  for (const d of rips) removeRipFiles(d);
  return { rips: rips.length, bytes: rips.reduce((n, r) => n + (r.total_size || 0), 0) };
}

function deleteGame(gameId) {
  const r = removeEditions(editionsOfGame(gameId));
  store.run('DELETE FROM games WHERE id = ?', gameId);
  return r;
}

function deleteEdition(editionId) {
  const e = store.get('SELECT game_id FROM editions WHERE id = ?', editionId);
  if (!e) return { ok: true };
  const others = store.get('SELECT COUNT(*) n FROM editions WHERE game_id = ? AND id != ?', e.game_id, editionId).n;
  // the last edition goes with its game
  if (!others) return { ...deleteGame(e.game_id), gameDeleted: true };
  return removeEditions([editionId]);
}

module.exports = { gameImpact, editionImpact, deleteGame, deleteEdition, ripsOnlyIn, removeDump, toBin, emptyBin, KEEP_DAYS };
