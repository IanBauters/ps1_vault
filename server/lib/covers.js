// Finding a front cover for games that have none, from the libretro thumbnails project
// (box art for nearly every PS1 release, named after the Redump list).
'use strict';
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./db');

const API = (process.env.BOXART_API || 'https://api.github.com/repos/libretro-thumbnails/Sony_-_PlayStation').replace(/\/+$/, '');
const RAW = (process.env.BOXART_RAW || 'https://raw.githubusercontent.com/libretro-thumbnails/Sony_-_PlayStation/master').replace(/\/+$/, '');
const INDEX_MAX_AGE = 7 * 864e5;
const RETRY_AFTER = 7 * 864e5;
const UA = 'PS1Vault/1.0 (personal collection manager)';

store.db.exec(`
CREATE TABLE IF NOT EXISTS boxart_index (name TEXT PRIMARY KEY, base TEXT, norm TEXT, region TEXT, tags TEXT);
CREATE INDEX IF NOT EXISTS boxart_norm ON boxart_index(norm);
CREATE TABLE IF NOT EXISTS cover_lookups (edition_id INTEGER PRIMARY KEY, tried_at TEXT, found TEXT);
`);

/** Titles compare equal however the Disney branding and punctuation are written. */
function norm(t) {
  return String(t || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[_&]/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(walt disneys|disney pixars?|disneys?|disneyn)\s+/, '')
    .replace(/^the /, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Disney's Tarzan (USA) (Rerelease).png" → { base, region, tags } */
function parseName(file) {
  const name = file.replace(/\.png$/i, '');
  const i = name.indexOf(' (');
  const base = i > 0 ? name.slice(0, i) : name;
  const tags = [...name.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  return { name, base, region: tags[0] || '', tags: tags.slice(1) };
}

/** The file name libretro uses for a Redump name. */
const thumbName = (redumpName) => redumpName.replace(/[&*/:`<>?\\|"]/g, '_');

async function get(url, as = 'json') {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: as === 'json' ? 'application/vnd.github+json' : '*/*' }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw Object.assign(new Error(`${new URL(url).host} answered ${r.status}`), { status: r.status });
  return as === 'json' ? r.json() : Buffer.from(await r.arrayBuffer());
}

/** The list of box art names, read once a week (two small requests to GitHub). */
async function refreshIndex() {
  const top = await get(`${API}/git/trees/master`);
  const dir = top.tree.find((t) => t.path === 'Named_Boxarts');
  if (!dir) throw new Error('No box art folder found');
  const list = await get(`${API}/git/trees/${dir.sha}`);
  const names = list.tree.filter((t) => t.type === 'blob' && t.path.endsWith('.png')).map((t) => t.path);
  if (names.length < (Number(process.env.BOXART_MIN_ENTRIES) || 1000)) throw new Error('The box art list looks incomplete');
  store.tx(() => {
    store.run('DELETE FROM boxart_index');
    const ins = store.db.prepare('INSERT OR REPLACE INTO boxart_index(name, base, norm, region, tags) VALUES(?,?,?,?,?)');
    for (const f of names) {
      const p = parseName(f);
      ins.run(p.name, p.base, norm(p.base), p.region, p.tags.join('|'));
    }
  });
  store.setting('boxart_index', JSON.stringify({ updated: new Date().toISOString(), entries: names.length }));
  return names.length;
}

async function ensureIndex() {
  const info = JSON.parse(store.setting('boxart_index') || 'null');
  if (!info || Date.now() - Date.parse(info.updated) > INDEX_MAX_AGE) {
    try {
      await refreshIndex();
    } catch (e) {
      if (!info) throw e; // an old list still works
      console.warn('[covers]', e.message);
    }
  }
}

const SKIP = /^(demo|beta|proto|sample|kiosk|promo|preview|trial)/i;
/** Which regions fit an edition, best first. */
function regionOrder(region) {
  const r = String(region || '').toLowerCase();
  if (/usa|ntsc-u|america|canada/.test(r)) return ['usa', 'canada'];
  if (/japan|ntsc-j|asia|korea/.test(r)) return ['japan', 'asia'];
  if (/france/.test(r)) return ['france', 'europe'];
  if (/germany/.test(r)) return ['germany', 'europe'];
  if (/netherlands|belgium/.test(r)) return ['netherlands', 'europe'];
  if (/spain/.test(r)) return ['spain', 'europe'];
  if (/italy/.test(r)) return ['italy', 'europe'];
  if (/uk|united kingdom/.test(r)) return ['uk', 'europe'];
  return ['europe', 'uk', 'netherlands'];
}

/** Pick the best box art for a title in a region. Returns the file name or null. */
function match(title, region) {
  const n = norm(title);
  if (!n) return null;
  let rows = store.all('SELECT * FROM boxart_index WHERE norm = ?', n);
  if (!rows.length && n.split(' ').length >= 2) {
    // "Toy Story 2" for "Disney-Pixar Toy Story 2 - Buzz Lightyear to the Rescue!": only when it points at one game
    const pre = store.all("SELECT * FROM boxart_index WHERE norm LIKE ? || ' %'", n);
    if (new Set(pre.map((r) => r.norm)).size === 1) rows = pre;
  }
  rows = rows.filter((r) => !r.tags.split('|').some((t) => SKIP.test(t)));
  if (!rows.length) return null;
  const order = regionOrder(region);
  const score = (r) => {
    const reg = r.region.toLowerCase().split(/,\s*/);
    const i = order.findIndex((o) => reg.includes(o));
    return (i < 0 ? 50 : i * 10) + (r.tags ? 1 : 0) + r.name.length / 1000;
  };
  rows.sort((a, b) => score(a) - score(b));
  return rows[0].name + '.png';
}

const hasFront = (editionId) => !!store.get("SELECT 1 x FROM scans WHERE edition_id = ? AND kind = 'front'", editionId);

/**
 * Give an edition a front cover if it has none. Tries the exact Redump name of its disc first,
 * then the game's title in the edition's region, then any region.
 */
async function findFront(editionId, { force = false } = {}) {
  if (hasFront(editionId)) return { found: false, reason: 'Already has a front cover' };
  const tried = store.get('SELECT * FROM cover_lookups WHERE edition_id = ?', editionId);
  if (!force && tried && !tried.found && Date.now() - Date.parse(tried.tried_at + 'Z') < RETRY_AFTER) return { found: false, reason: 'Tried recently' };
  const e = store.get('SELECT e.id, e.region, e.game_id, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', editionId);
  if (!e) throw new Error('Edition not found');
  await ensureIndex();

  const candidates = [];
  for (const d of store.all('SELECT d.redump_name FROM edition_discs x JOIN dumps d ON d.id = x.dump_id WHERE x.edition_id = ? AND d.redump_name IS NOT NULL ORDER BY x.disc_no', editionId)) {
    const exact = thumbName(d.redump_name);
    candidates.push(exact + '.png', exact.replace(/\s*\(Disc \d+\)/i, '') + '.png');
  }
  const m = match(e.title, e.region);
  if (m) candidates.push(m);
  const known = (f) => !!store.get('SELECT 1 x FROM boxart_index WHERE name = ?', f.replace(/\.png$/, ''));

  const scans = require('./scans');
  for (const file of [...new Set(candidates)].filter(known)) {
    const url = `${RAW}/Named_Boxarts/${encodeURIComponent(file)}`;
    try {
      const buf = await get(url, 'buffer');
      const tmp = path.join(config.tmpDir, `boxart-${editionId}-${Date.now()}.png`);
      fs.mkdirSync(config.tmpDir, { recursive: true });
      fs.writeFileSync(tmp, buf);
      try {
        await scans.addImage(editionId, tmp, 'front', null, { source: 'web', remoteUrl: url, noCrop: true });
      } finally {
        fs.rmSync(tmp, { force: true });
      }
      store.run("INSERT OR REPLACE INTO cover_lookups(edition_id, tried_at, found) VALUES(?, datetime('now'), ?)", editionId, file);
      return { found: true, file, gameId: e.game_id };
    } catch (err) {
      if (err.status !== 404) console.warn('[covers]', file, err.message);
    }
  }
  store.run("INSERT OR REPLACE INTO cover_lookups(edition_id, tried_at, found) VALUES(?, datetime('now'), NULL)", editionId);
  return { found: false, reason: 'No box art found' };
}

/** Every edition without a front cover. */
async function findMissing(ctx = { progress() {} }, { force = false } = {}) {
  const eds = store.all("SELECT e.id FROM editions e WHERE NOT EXISTS (SELECT 1 FROM scans s WHERE s.edition_id = e.id AND s.kind = 'front') ORDER BY e.id");
  const out = { checked: eds.length, found: 0 };
  for (const [i, e] of eds.entries()) {
    ctx.progress(i / Math.max(1, eds.length), `Looking for a cover (${i + 1} of ${eds.length})`);
    try {
      if ((await findFront(e.id, { force })).found) out.found++;
    } catch (err) {
      console.warn('[covers]', err.message);
      if (/answered|fetch failed|incomplete/.test(err.message)) break; // offline or rate-limited: try again another time
    }
  }
  return out;
}

function info() {
  return {
    index: JSON.parse(store.setting('boxart_index') || 'null'),
    missing: store.get("SELECT COUNT(*) n FROM editions e WHERE NOT EXISTS (SELECT 1 FROM scans s WHERE s.edition_id = e.id AND s.kind = 'front')").n,
  };
}

module.exports = { norm, parseName, thumbName, match, findFront, findMissing, refreshIndex, ensureIndex, info, RAW };
