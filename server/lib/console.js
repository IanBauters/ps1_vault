// The disc console: a Raspberry Pi that starts a game when you put a mini disc with an NFC tag on it.
// The vault keeps who plays (players), which tag is which game, play time and the saves.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const store = require('./db');

store.db.exec(`
CREATE TABLE IF NOT EXISTS players (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  colour TEXT DEFAULT '#3b82f6',
  daily_minutes INTEGER,          -- NULL: no limit
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tags (
  uid TEXT PRIMARY KEY,
  edition_id INTEGER REFERENCES editions(id) ON DELETE CASCADE,
  player_id INTEGER REFERENCES players(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tag_scans (
  uid TEXT PRIMARY KEY,
  device TEXT,
  seen_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS play_sessions (
  id INTEGER PRIMARY KEY,
  player_id INTEGER REFERENCES players(id) ON DELETE CASCADE,
  edition_id INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  device TEXT,
  day TEXT NOT NULL,
  started_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  ended_at TEXT,
  seconds INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS play_sessions_day ON play_sessions(player_id, day);
CREATE TABLE IF NOT EXISTS bonus_time (
  player_id INTEGER REFERENCES players(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  PRIMARY KEY (player_id, day)
);
CREATE TABLE IF NOT EXISTS saves (
  player_id INTEGER REFERENCES players(id) ON DELETE CASCADE,
  edition_id INTEGER REFERENCES editions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,             -- card (memory card) or state (where you stopped)
  size INTEGER,
  sha1 TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  device TEXT,
  PRIMARY KEY (player_id, edition_id, kind)
);
CREATE TABLE IF NOT EXISTS devices (
  name TEXT PRIMARY KEY,
  last_seen TEXT,
  ip TEXT,
  version TEXT,
  status TEXT
);
`);

for (const sql of [
  'ALTER TABLE players ADD COLUMN debug INTEGER DEFAULT 0',
  'ALTER TABLE devices ADD COLUMN keep_all INTEGER DEFAULT 0',
  'ALTER TABLE play_sessions ADD COLUMN offline_id TEXT',
  'CREATE UNIQUE INDEX IF NOT EXISTS play_sessions_offline ON play_sessions(offline_id)',
]) {
  try {
    store.db.exec(sql);
  } catch {
    /* already there */
  }
}

const savesDir = path.join(config.dataDir, 'saves');
const biosDir = path.join(config.systemDir, 'bios');
const SAVE_KINDS = ['card', 'state'];

// Known PS1 BIOS dumps (MD5), only used to label uploads.
const KNOWN_BIOS = {
  '924e392ed05558ffdb115408c263dccf': 'SCPH-1001 (America)',
  '54847e693405ffeb0359c6287434cbef': 'SCPH-1002 (Europe)',
  '490f666e1afb15b7362b406ed1cea246': 'SCPH-5501 (America)',
  '32736f17079d0b2b7024407c39bd3050': 'SCPH-5502 (Europe)',
  '1e68c231d0896b7eadcad1d7d8e76129': 'SCPH-7001 (America)',
  'b9d9a0286c33dc6b7237bb13cd46fdee': 'SCPH-7502 (Europe)',
  '8dd7d5296a650fac7319bce665a6a53c': 'SCPH-5500 (Japan)',
  'dc2b9bf8da62ec93e868cfd29f0d067d': 'SCPH-101 (PS one, America)',
};

/** Local calendar day (the container's TZ), used for daily limits. */
function today(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function normUid(uid) {
  const u = String(uid || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (u.length < 8 || u.length > 20) throw Object.assign(new Error('That is not a tag ID'), { status: 400 });
  return u;
}

// ---------- players ----------
function playedToday(playerId, day = today()) {
  return store.get('SELECT COALESCE(SUM(seconds), 0) s FROM play_sessions WHERE player_id = ? AND day = ?', playerId, day).s;
}
function bonusToday(playerId, day = today()) {
  return (store.get('SELECT minutes FROM bonus_time WHERE player_id = ? AND day = ?', playerId, day) || {}).minutes || 0;
}
/** Seconds left today, or null when this player has no limit. */
function remaining(player, day = today()) {
  if (player.daily_minutes == null) return null;
  return Math.max(0, (player.daily_minutes + bonusToday(player.id, day)) * 60 - playedToday(player.id, day));
}

function listPlayers() {
  const day = today();
  return store.all('SELECT * FROM players ORDER BY id').map((p) => ({
    ...p,
    debug: !!p.debug,
    tag: (store.get('SELECT uid FROM tags WHERE player_id = ?', p.id) || {}).uid || null,
    played_today: playedToday(p.id, day),
    bonus_today: bonusToday(p.id, day),
    remaining: remaining(p, day),
  }));
}

function getPlayer(id) {
  return listPlayers().find((p) => p.id === Number(id)) || null;
}

function cleanPlayer(body) {
  const out = {};
  if (body.name !== undefined) {
    out.name = String(body.name).trim().slice(0, 40);
    if (!out.name) throw Object.assign(new Error('Give the player a name'), { status: 400 });
  }
  if (body.debug !== undefined) out.debug = body.debug === true || body.debug === 1 || body.debug === '1' || body.debug === 'on' ? 1 : 0;
  if (body.colour !== undefined) out.colour = /^#[0-9a-f]{6}$/i.test(body.colour) ? body.colour : '#3b82f6';
  if (body.daily_minutes !== undefined) {
    const m = body.daily_minutes === null || body.daily_minutes === '' ? null : Math.round(Number(body.daily_minutes));
    if (m !== null && !(m >= 0 && m <= 24 * 60)) throw Object.assign(new Error('Daily time must be between 0 and 1440 minutes'), { status: 400 });
    out.daily_minutes = m;
  }
  return out;
}

function createPlayer(body) {
  const p = cleanPlayer({ colour: '#3b82f6', daily_minutes: null, ...body });
  if (!p.name) throw Object.assign(new Error('Give the player a name'), { status: 400 });
  const r = store.run('INSERT INTO players(name, colour, daily_minutes) VALUES(?,?,?)', p.name, p.colour, p.daily_minutes);
  return getPlayer(Number(r.lastInsertRowid));
}

function updatePlayer(id, body) {
  const p = cleanPlayer(body);
  const keys = Object.keys(p);
  if (keys.length) store.run(`UPDATE players SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => p[k]), id);
  return getPlayer(id);
}

function deletePlayer(id) {
  store.run('DELETE FROM players WHERE id = ?', id);
  fs.rmSync(path.join(savesDir, `p${Number(id)}`), { recursive: true, force: true });
  if (String(store.setting('console_default_player')) === String(id)) store.setting('console_default_player', '');
}

function addBonus(playerId, minutes) {
  const m = Math.round(Number(minutes));
  if (!m || Math.abs(m) > 600) throw Object.assign(new Error('Bonus must be between -600 and 600 minutes'), { status: 400 });
  if (!store.get('SELECT id FROM players WHERE id = ?', playerId)) throw Object.assign(new Error('Unknown player'), { status: 404 });
  const day = today();
  const next = Math.max(0, bonusToday(playerId, day) + m);
  store.run('INSERT INTO bonus_time(player_id, day, minutes) VALUES(?,?,?) ON CONFLICT(player_id, day) DO UPDATE SET minutes = excluded.minutes', playerId, day, next);
  return getPlayer(playerId);
}

function settings() {
  const def = store.setting('console_default_player');
  return {
    default_player: def ? Number(def) : null,
    // after this many idle minutes without a disc the console goes back to the default player
    reset_minutes: Number(store.setting('console_reset_minutes') || 10),
    // the Sony diamond with its chime, played from the console's own BIOS, once at power-on
    intro: store.setting('console_intro') !== '0',
  };
}

function saveSettings(body) {
  if (body.default_player !== undefined) {
    const v = body.default_player ? Number(body.default_player) : '';
    if (v && !store.get('SELECT id FROM players WHERE id = ?', v)) throw Object.assign(new Error('Unknown player'), { status: 400 });
    store.setting('console_default_player', String(v));
  }
  if (body.reset_minutes !== undefined) {
    const m = Math.round(Number(body.reset_minutes));
    if (!(m >= 1 && m <= 240)) throw Object.assign(new Error('Pick between 1 and 240 minutes'), { status: 400 });
    store.setting('console_reset_minutes', String(m));
  }
  if (body.intro !== undefined) store.setting('console_intro', body.intro === false || body.intro === '0' || body.intro === 'off' ? '0' : '1');
  return settings();
}

// ---------- tags ----------
function linkTag(uidRaw, { editionId, playerId }) {
  const uid = normUid(uidRaw);
  if (!!editionId === !!playerId) throw Object.assign(new Error('Link the tag to a game or a player'), { status: 400 });
  if (editionId && !store.get('SELECT id FROM editions WHERE id = ?', editionId)) throw Object.assign(new Error('Unknown edition'), { status: 400 });
  if (playerId) {
    if (!store.get('SELECT id FROM players WHERE id = ?', playerId)) throw Object.assign(new Error('Unknown player'), { status: 400 });
    store.run('DELETE FROM tags WHERE player_id = ?', playerId); // one token per player
  }
  store.run(
    'INSERT INTO tags(uid, edition_id, player_id) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET edition_id = excluded.edition_id, player_id = excluded.player_id, created_at = datetime(\'now\')',
    uid, editionId || null, playerId || null
  );
  store.run('DELETE FROM tag_scans WHERE uid = ?', uid);
  return uid;
}

function unlinkTag(uidRaw) {
  store.run('DELETE FROM tags WHERE uid = ?', normUid(uidRaw));
}

function listTags() {
  const games = store.all(`SELECT t.uid, t.created_at, e.id edition_id, e.label, e.region, g.id game_id, g.title
    FROM tags t JOIN editions e ON e.id = t.edition_id JOIN games g ON g.id = e.game_id ORDER BY g.title`).map((t) => ({ ...t, cover: coverUrl(t.edition_id), ready: discsFor(t.edition_id).every((d) => d.ready) }));
  const unknown = store.all("SELECT * FROM tag_scans WHERE seen_at > datetime('now', '-1 day') ORDER BY seen_at DESC LIMIT 10");
  return { games, unknown };
}

// ---------- discs for the console ----------
function discsFor(editionId) {
  // the newest CHD job for this edition failed and none is waiting: the console should stop waiting
  const last = store.get("SELECT status FROM jobs WHERE kind = 'chd' AND json_extract(payload, '$.editionId') = ? ORDER BY id DESC LIMIT 1", editionId);
  const failed = last?.status === 'failed';
  return store.all(
    'SELECT ed.disc_no, d.id dump_id, d.sbi_file, d.folder, d.total_size FROM edition_discs ed JOIN dumps d ON d.id = ed.dump_id WHERE ed.edition_id = ? ORDER BY ed.disc_no',
    editionId
  ).map((d) => {
    const chd = path.join(config.cacheDir, 'chd', `${d.dump_id}.chd`);
    const ready = fs.existsSync(chd);
    return { no: d.disc_no, dump_id: d.dump_id, ready, failed: !ready && failed, size: ready ? fs.statSync(chd).size : null, sbi: !!d.sbi_file };
  });
}

function coverUrl(editionId) {
  const s = store.get(
    "SELECT * FROM scans WHERE edition_id = ? AND kind = 'front' ORDER BY CASE source WHEN 'own' THEN 0 ELSE 1 END, id LIMIT 1",
    editionId
  );
  // a new picture gets a new address, so consoles fetch it again
  return s ? require('./media').scanUrl(editionId, s.file) : null;
}

/** What the console should do with a tag it just read. */
function resolveTag(uidRaw, device) {
  const uid = normUid(uidRaw);
  const t = store.get('SELECT * FROM tags WHERE uid = ?', uid);
  if (!t) {
    store.run("INSERT INTO tag_scans(uid, device, seen_at) VALUES(?,?,datetime('now')) ON CONFLICT(uid) DO UPDATE SET device = excluded.device, seen_at = excluded.seen_at", uid, device || null);
    return { kind: 'unknown', uid };
  }
  if (t.player_id) return { kind: 'player', uid, player: getPlayer(t.player_id) };
  const e = store.get('SELECT e.id, e.label, e.region, e.serial, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', t.edition_id);
  return { kind: 'game', uid, edition: { ...e, cover: coverUrl(e.id) }, discs: discsFor(e.id) };
}

// ---------- sessions ----------
function startSession({ playerId, editionId, device }) {
  const p = getPlayer(playerId);
  if (!p) throw Object.assign(new Error('Unknown player'), { status: 404 });
  if (p.remaining === 0) return { allowed: false, remaining: 0, player: p };
  const r = store.run('INSERT INTO play_sessions(player_id, edition_id, device, day) VALUES(?,?,?,?)', p.id, editionId || null, device || null, today());
  return { allowed: true, session: Number(r.lastInsertRowid), remaining: p.remaining, player: p };
}

/** Add played seconds to a session. Returns the seconds left (null: no limit). */
function tickSession(sessionId, seconds, { end = false } = {}) {
  const s = store.get('SELECT * FROM play_sessions WHERE id = ?', sessionId);
  if (!s) throw Object.assign(new Error('Unknown session'), { status: 404 });
  const add = Math.max(0, Math.min(Math.round(Number(seconds) || 0), 3600));
  const day = today();
  if (s.day !== day && add) {
    // played past midnight: the new day's time is counted on a new row
    store.run("UPDATE play_sessions SET ended_at = datetime('now') WHERE id = ?", s.id);
    const r = store.run('INSERT INTO play_sessions(player_id, edition_id, device, day, seconds) VALUES(?,?,?,?,?)', s.player_id, s.edition_id, s.device, day, add);
    sessionId = Number(r.lastInsertRowid);
  } else {
    store.run("UPDATE play_sessions SET seconds = seconds + ?, updated_at = datetime('now') WHERE id = ?", add, s.id);
  }
  if (end) store.run("UPDATE play_sessions SET ended_at = datetime('now') WHERE id = ?", sessionId);
  const p = store.get('SELECT * FROM players WHERE id = ?', s.player_id);
  return { session: sessionId, remaining: p ? remaining(p) : null };
}

function recentSessions(limit = 15) {
  return store.all(
    `SELECT s.*, p.name player, p.colour, g.title FROM play_sessions s
     LEFT JOIN players p ON p.id = s.player_id LEFT JOIN editions e ON e.id = s.edition_id LEFT JOIN games g ON g.id = e.game_id
     WHERE s.seconds > 0 OR s.ended_at IS NULL ORDER BY s.id DESC LIMIT ?`,
    limit
  );
}

// ---------- saves ----------
function savePath(playerId, editionId, kind) {
  if (!SAVE_KINDS.includes(kind)) throw Object.assign(new Error('Unknown save kind'), { status: 400 });
  return path.join(savesDir, `p${Number(playerId)}`, `ed${Number(editionId)}.${kind}`);
}

function saveInfo(playerId, editionId) {
  const out = {};
  for (const r of store.all('SELECT * FROM saves WHERE player_id = ? AND edition_id = ?', playerId, editionId)) {
    if (fs.existsSync(savePath(playerId, editionId, r.kind))) out[r.kind] = { size: r.size, sha1: r.sha1, updated_at: r.updated_at, device: r.device };
  }
  return out;
}

function putSave(playerId, editionId, kind, buf, device) {
  if (!store.get('SELECT id FROM players WHERE id = ?', playerId)) throw Object.assign(new Error('Unknown player'), { status: 404 });
  if (!store.get('SELECT id FROM editions WHERE id = ?', editionId)) throw Object.assign(new Error('Unknown edition'), { status: 404 });
  if (!buf?.length) throw Object.assign(new Error('Empty save'), { status: 400 });
  const file = savePath(playerId, editionId, kind);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // keep the previous version, in case a save goes wrong
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.prev');
  fs.writeFileSync(file + '.part', buf);
  fs.renameSync(file + '.part', file);
  const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
  store.run(
    "INSERT INTO saves(player_id, edition_id, kind, size, sha1, device, updated_at) VALUES(?,?,?,?,?,?,datetime('now')) ON CONFLICT(player_id, edition_id, kind) DO UPDATE SET size = excluded.size, sha1 = excluded.sha1, device = excluded.device, updated_at = excluded.updated_at",
    playerId, editionId, kind, buf.length, sha1, device || null
  );
  return { size: buf.length, sha1 };
}

function deleteSave(playerId, editionId, kind) {
  const file = savePath(playerId, editionId, kind);
  fs.rmSync(file, { force: true });
  fs.rmSync(file + '.prev', { force: true });
  store.run('DELETE FROM saves WHERE player_id = ? AND edition_id = ? AND kind = ?', playerId, editionId, kind);
}

function listSaves() {
  return store.all(
    `SELECT s.*, p.name player, g.title, e.label FROM saves s JOIN players p ON p.id = s.player_id
     JOIN editions e ON e.id = s.edition_id JOIN games g ON g.id = e.game_id ORDER BY s.updated_at DESC`
  );
}

// ---------- BIOS ----------
/** The version and region a PS1 BIOS reports about itself ("System ROM Version 4.1 12/16/97 E"). */
function biosInfo(buf) {
  const m = buf.toString('latin1').match(/System ROM Version (\d+\.\d+) (\d\d\/\d\d\/\d\d) ([AEJ])/);
  if (!m) return { version: null, date: null, region: null };
  return { version: m[1], date: m[2], region: { A: 'America', E: 'Europe', J: 'Japan' }[m[3]] };
}

let biosCache = { key: '', list: [] };
function listBios() {
  if (!fs.existsSync(biosDir)) return [];
  const files = fs.readdirSync(biosDir).filter((f) => !f.startsWith('.')).sort();
  const key = files.map((f) => f + fs.statSync(path.join(biosDir, f)).mtimeMs).join('|');
  if (biosCache.key === key) return biosCache.list;
  const list = files.map((f) => {
    const buf = fs.readFileSync(path.join(biosDir, f));
    const md5 = crypto.createHash('md5').update(buf).digest('hex');
    const info = biosInfo(buf);
    const known = KNOWN_BIOS[md5] || null;
    const region = info.region || (known && /Europe/.test(known) ? 'Europe' : known && /Japan/.test(known) ? 'Japan' : known ? 'America' : null);
    return { name: f, size: buf.length, md5, known, version: info.version, date: info.date, region };
  });
  biosCache = { key, list };
  return list;
}

function saveBios(tmpPath, originalName) {
  const size = fs.statSync(tmpPath).size;
  if (size !== 512 * 1024) throw Object.assign(new Error(`${originalName} is not a PS1 BIOS (those are exactly 512 KB)`), { status: 400 });
  let name = path.basename(originalName).replace(/[^\w.-]/g, '_').toLowerCase();
  if (!name.endsWith('.bin')) name += '.bin';
  fs.mkdirSync(biosDir, { recursive: true });
  // the same BIOS under another name is not added twice
  const md5 = crypto.createHash('md5').update(fs.readFileSync(tmpPath)).digest('hex');
  const same = listBios().find((b) => b.md5 === md5);
  if (same) return { ...same, duplicate: true };
  // another BIOS under this name: keep both
  for (let n = 2; fs.existsSync(path.join(biosDir, name)); n++) name = name.replace(/(-\d+)?\.bin$/, `-${n}.bin`);
  fs.copyFileSync(tmpPath, path.join(biosDir, name));
  return listBios().find((b) => b.name === name);
}

function deleteBios(name) {
  const f = path.join(biosDir, path.basename(name));
  if (f.startsWith(biosDir + path.sep)) fs.rmSync(f, { force: true });
}

function biosFile(name) {
  const f = path.join(biosDir, path.basename(name));
  return f.startsWith(biosDir + path.sep) && fs.existsSync(f) ? f : null;
}

// ---------- devices ----------
function heartbeat(name, { ip, version, status }) {
  const n = String(name || 'console').slice(0, 60);
  store.run(
    "INSERT INTO devices(name, last_seen, ip, version, status) VALUES(?, datetime('now'), ?, ?, ?) ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen, ip = excluded.ip, version = excluded.version, status = excluded.status",
    n, ip || null, version || null, JSON.stringify(status || {})
  );
}

function listDevices() {
  return store.all('SELECT *, (julianday(\'now\') - julianday(last_seen)) * 86400 AS ago FROM devices ORDER BY last_seen DESC').map((d) => ({
    ...d,
    online: d.ago < 90,
    status: d.status ? JSON.parse(d.status) : {},
  }));
}

function deleteDevice(name) {
  store.run('DELETE FROM devices WHERE name = ?', name);
}

/** Everything the console needs to know on start-up and after each heartbeat. */
function consoleState() {
  // what still exists, so consoles can clear out games and saves that were deleted in the vault
  const known = {
    dumps: store.all('SELECT id FROM dumps').map((r) => r.id),
    editions: store.all('SELECT id FROM editions').map((r) => r.id),
    players: store.all('SELECT id FROM players').map((r) => r.id),
  };
  return { known, players: listPlayers(), settings: settings(), bios: listBios().map((b) => b.name), bios_info: listBios().map(({ name, region, version, md5 }) => ({ name, region, version, md5 })), offline: offlineCopy() };
}

/**
 * What a console keeps to play without the vault: every tag with its game or player, and the
 * day and time zone the time limits count in. Players and their time left come with the heartbeat.
 */
function offlineCopy() {
  const tags = store.all('SELECT uid, edition_id, player_id FROM tags ORDER BY uid');
  const editions = {};
  for (const id of [...new Set(tags.map((t) => t.edition_id).filter(Boolean))]) {
    const e = store.get('SELECT e.id, e.label, e.region, e.serial, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', id);
    if (e) editions[id] = { ...e, cover: coverUrl(id), discs: discsFor(id).map(({ no, dump_id, size, sbi }) => ({ no, dump_id, size, sbi })) };
  }
  return { today: today(), tz: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone, tags, editions };
}

/** Play time from a console that played without the vault. Each session is added once, by its own id. */
function addOfflineSessions(list, device) {
  let added = 0;
  for (const x of Array.isArray(list) ? list.slice(0, 500) : []) {
    const oid = String(x.id || '').slice(0, 64);
    if (!oid || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.day || ''))) continue;
    if (store.get('SELECT 1 x FROM play_sessions WHERE offline_id = ?', oid)) continue;
    const p = store.get('SELECT id FROM players WHERE id = ?', Number(x.player_id));
    if (!p) continue;
    const ed = store.get('SELECT id FROM editions WHERE id = ?', Number(x.edition_id));
    const secs = Math.max(0, Math.min(Math.round(Number(x.seconds) || 0), 24 * 3600));
    store.run("INSERT INTO play_sessions(player_id, edition_id, device, day, seconds, ended_at, offline_id) VALUES(?,?,?,?,?,datetime('now'),?)", p.id, ed ? ed.id : null, device || null, x.day, secs, oid);
    added++;
  }
  return { added };
}

function keepAll(name) {
  return !!store.get('SELECT keep_all FROM devices WHERE name = ?', name)?.keep_all;
}
function setKeepAll(name, on) {
  store.run('UPDATE devices SET keep_all = ? WHERE name = ?', on ? 1 : 0, name);
  return { name, keep_all: !!on };
}
/** The editions a console that keeps all games must have: every edition with a tag. */
function taggedEditions() {
  return store.all('SELECT DISTINCT edition_id id FROM tags WHERE edition_id IS NOT NULL').map((r) => r.id);
}

module.exports = {
  today, normUid,
  listPlayers, getPlayer, createPlayer, updatePlayer, deletePlayer, addBonus, remaining,
  settings, saveSettings,
  linkTag, unlinkTag, listTags, resolveTag, discsFor, coverUrl, offlineCopy, addOfflineSessions, keepAll, setKeepAll, taggedEditions,
  startSession, tickSession, recentSessions,
  savePath, saveInfo, putSave, deleteSave, listSaves,
  listBios, saveBios, deleteBios, biosFile, biosInfo, KNOWN_BIOS,
  heartbeat, listDevices, deleteDevice, consoleState,
};
