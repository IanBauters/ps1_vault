// A key per console, like an API key: shown once, stored only as a hash, revocable.
// Consoles get theirs by pairing: the TV shows a code, you type it in the vault.
'use strict';
const crypto = require('crypto');
const store = require('./db');

store.db.exec(`
CREATE TABLE IF NOT EXISTS console_keys (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL UNIQUE,
  hint TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  last_used TEXT,
  last_ip TEXT
);
`);
// what the key is for: a console, the Mac ripping app or the phone app
try { store.db.exec("ALTER TABLE console_keys ADD COLUMN kind TEXT NOT NULL DEFAULT 'console'"); } catch { /* already there */ }
const KINDS = ['console', 'mac', 'phone'];
const kindOf = (k) => (KINDS.includes(k) ? k : 'console');

const PREFIX = 'pk_';
const hash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
const err = (msg, status) => Object.assign(new Error(msg), { status });

function cleanName(name) {
  const n = String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40);
  if (!n) throw err('Give the console a name', 400);
  return n;
}

function uniqueName(name) {
  let n = cleanName(name);
  for (let i = 2; store.get('SELECT id FROM console_keys WHERE name = ?', n); i++) n = `${cleanName(name).slice(0, 36)} ${i}`;
  return n;
}

/** A new key; the only time the key itself is seen. */
function create(name, kind = 'console') {
  const key = PREFIX + crypto.randomBytes(24).toString('base64url');
  const n = uniqueName(name);
  const r = store.run('INSERT INTO console_keys(name, hash, hint, kind) VALUES(?,?,?,?)', n, hash(key), key.slice(-4), kindOf(kind));
  return { id: Number(r.lastInsertRowid), name: n, key, kind: kindOf(kind) };
}

/** The console this key belongs to, or null. Records when and from where it was used. */
function check(key, ip) {
  if (!key || !String(key).startsWith(PREFIX)) return null;
  const k = store.get('SELECT * FROM console_keys WHERE hash = ?', hash(key));
  if (!k) return null;
  // at most once a minute, to spare the database
  if (!k.last_used || Date.now() - Date.parse(k.last_used + 'Z') > 60000 || k.last_ip !== ip) {
    store.run("UPDATE console_keys SET last_used = datetime('now'), last_ip = ? WHERE id = ?", ip || null, k.id);
  }
  return { id: k.id, name: k.name, kind: k.kind || 'console' };
}

const isDeviceKey = (key) => String(key || '').startsWith(PREFIX);

function list() {
  return store.all('SELECT id, name, kind, hint, created_at, last_used, last_ip FROM console_keys ORDER BY name');
}

function get(id) {
  return store.get('SELECT id, name, kind, hint, created_at, last_used, last_ip FROM console_keys WHERE id = ?', id);
}

function rename(id, name) {
  const k = get(id);
  if (!k) throw err('No such console', 404);
  const n = cleanName(name);
  if (n !== k.name && store.get('SELECT id FROM console_keys WHERE name = ?', n)) throw err('Another console already has that name', 409);
  store.run('UPDATE console_keys SET name = ? WHERE id = ?', n, id);
  store.run('UPDATE devices SET name = ? WHERE name = ?', n, k.name);
  return get(id);
}

/** A new key for the same console; the old one stops working straight away. */
function renew(id) {
  const k = get(id);
  if (!k) throw err('No such console', 404);
  const key = PREFIX + crypto.randomBytes(24).toString('base64url');
  store.run('UPDATE console_keys SET hash = ?, hint = ? WHERE id = ?', hash(key), key.slice(-4), id);
  return { ...get(id), key };
}

function revoke(id) {
  const k = get(id);
  if (!k) throw err('No such console', 404);
  store.run('DELETE FROM console_keys WHERE id = ?', id);
  if (k.kind === 'console') store.run('DELETE FROM devices WHERE name = ?', k.name);
  return { ok: true };
}

// ---------- pairing ----------
// in memory: a pairing only lives for 10 minutes, a restart of the vault just means a new code on the TV
const pairings = new Map();
const PAIR_MS = 10 * 60 * 1000;

function prune() {
  const now = Date.now();
  for (const [id, p] of pairings) if (p.expires < now) pairings.delete(id);
}

/** The console asks to be paired: it gets a code to show on the TV and a secret to poll with. */
function startPairing(name, kind = 'console', from = '') {
  prune();
  // a few waiting per address, so one machine cannot take every place
  if ([...pairings.values()].filter((p) => p.from === from && !p.key).length >= 3) throw err('This device already waits to be added, try again in a few minutes', 429);
  if (pairings.size >= 100) throw err('Too many devices waiting to be added, try again in a few minutes', 429);
  let code;
  do code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  while ([...pairings.values()].some((p) => p.code === code));
  const id = crypto.randomBytes(9).toString('base64url');
  const secret = crypto.randomBytes(24).toString('base64url');
  pairings.set(id, { code, secret, kind: kindOf(kind), name: String(name || 'Console').slice(0, 40), expires: Date.now() + PAIR_MS, key: null, attempts: 0, from });
  return { id, secret, code, expires_in: PAIR_MS / 1000 };
}

/** What a code belongs to, shown before it is added: a console, the Mac app or the phone app, and its name. */
function previewPairing(code) {
  prune();
  const c = String(code || '').replace(/\D/g, '');
  const p = [...pairings.values()].find((x) => x.code === c && !x.key);
  if (!p) throw err('That code isn’t (or no longer) on a device. Check the screen: codes change every 10 minutes.', 404);
  return { kind: p.kind, name: p.name };
}

/** You type the TV's code in the vault. */
function approvePairing(code, name) {
  prune();
  const c = String(code || '').replace(/\D/g, '');
  const entry = [...pairings.entries()].find(([, p]) => p.code === c && !p.key);
  if (!entry) throw err('That code isn’t (or no longer) on a console. Check the TV: codes change every 10 minutes.', 404);
  const [, p] = entry;
  const made = create(name || p.name, p.kind);
  p.key = made.key;
  p.name = made.name;
  return { id: made.id, name: made.name, kind: made.kind };
}

/** The console polls; it gets its key once, after which the pairing is gone. */
function pollPairing(id, secret) {
  prune();
  const p = pairings.get(String(id));
  if (!p) return { status: 'expired' };
  const a = Buffer.from(hash(secret));
  const b = Buffer.from(hash(p.secret));
  if (!crypto.timingSafeEqual(a, b)) {
    if (++p.attempts > 5) pairings.delete(String(id));
    throw err('Not your pairing', 403);
  }
  if (!p.key) return { status: 'waiting' };
  pairings.delete(String(id));
  return { status: 'done', key: p.key, name: p.name };
}

module.exports = { KINDS, create, check, isDeviceKey, list, get, rename, renew, revoke, startPairing, previewPairing, approvePairing, pollPairing, PREFIX };
