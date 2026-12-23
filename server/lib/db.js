'use strict';
const fs = require('fs');
const path = require('path');
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w);
});
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
const db = new DatabaseSync(path.join(config.dataDir, 'vault.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  franchise TEXT,
  year INTEGER,
  publisher TEXT,
  developer TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS editions (
  id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  label TEXT,
  region TEXT,
  languages TEXT,
  serial TEXT,
  barcode TEXT,
  owned INTEGER DEFAULT 1,
  cond_disc TEXT,
  cond_case TEXT,
  cond_booklet TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS editions_serial ON editions(serial);
CREATE TABLE IF NOT EXISTS dumps (
  id INTEGER PRIMARY KEY,
  redump_name TEXT,
  verified INTEGER DEFAULT 0,
  serial TEXT,
  system_cnf TEXT,
  total_size INTEGER,
  folder TEXT NOT NULL,
  cue_file TEXT NOT NULL,
  sbi_file TEXT,
  source TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY,
  dump_id INTEGER NOT NULL REFERENCES dumps(id) ON DELETE CASCADE,
  number INTEGER,
  type TEXT,
  file TEXT,
  size INTEGER,
  crc32 TEXT,
  md5 TEXT,
  sha1 TEXT,
  matched INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tracks_sha1 ON tracks(sha1);
CREATE TABLE IF NOT EXISTS edition_discs (
  edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  disc_no INTEGER NOT NULL,
  dump_id INTEGER NOT NULL REFERENCES dumps(id),
  PRIMARY KEY (edition_id, disc_no)
);
CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY,
  edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  page INTEGER,
  file TEXT NOT NULL,
  original TEXT,
  width INTEGER,
  height INTEGER,
  dpi INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS redump (
  id INTEGER PRIMARY KEY,
  game TEXT,
  rom TEXT,
  size INTEGER,
  crc TEXT,
  md5 TEXT,
  sha1 TEXT,
  serial TEXT
);
CREATE INDEX IF NOT EXISTS redump_sha1 ON redump(sha1);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT,
  title TEXT,
  status TEXT DEFAULT 'queued',
  progress REAL DEFAULT 0,
  message TEXT,
  result TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS manuals (
  edition_id INTEGER PRIMARY KEY REFERENCES editions(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);
`);

// Columns added after the first release.
for (const [table, col, def] of [
  ['scans', 'source', "TEXT DEFAULT 'own'"],
  ['scans', 'remote_url', 'TEXT'],
  ['games', 'title_locked', 'INTEGER DEFAULT 0'],
  ['games', 'genre', 'TEXT'],
  ['editions', 'psxdc_serial', 'TEXT'],
  ['scans', 'proc', 'TEXT'],
  ['editions', 'case_origin', 'TEXT'],
]) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

const q = {
  all: (sql, ...p) => db.prepare(sql).all(...p),
  get: (sql, ...p) => db.prepare(sql).get(...p),
  run: (sql, ...p) => db.prepare(sql).run(...p),
  tx(fn) {
    db.exec('BEGIN');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  },
  setting(key, value) {
    if (value === undefined) return (q.get('SELECT value FROM settings WHERE key = ?', key) || {}).value ?? null;
    q.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
    return value;
  },
};

module.exports = { db, ...q };
