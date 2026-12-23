// PlayStation DataCenter (psxdatacenter.com): game info, covers and screenshots by serial.
// The site asks that its content is credited; the vault labels everything it fetched from here.
// Fetching is polite: one request at a time with a pause, and every page is cached.
'use strict';
const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');
const config = require('./config');
const store = require('./db');

const BASE = (process.env.PSXDC_BASE || 'https://psxdatacenter.com/').replace(/\/?$/, '/');
const LISTS = { P: 'plist.html', U: 'ulist.html', J: 'jlist.html' };
const REGION = { P: 'PAL', U: 'NTSC-U', J: 'NTSC-J' };
const DELAY = Number(process.env.PSXDC_DELAY_MS ?? 1500);
const INDEX_MAX_AGE = 7 * 864e5;
const UA = 'PS1Vault/1.0 (personal collection manager; credits PlayStation DataCenter)';

store.db.exec(`
CREATE TABLE IF NOT EXISTS psxdc_index (serial TEXT PRIMARY KEY, region TEXT, title TEXT, langs TEXT, url TEXT);
CREATE TABLE IF NOT EXISTS psxdc_pages (serial TEXT PRIMARY KEY, url TEXT, data TEXT, fetched_at TEXT, error TEXT);
`);

let last = 0;
let chain = Promise.resolve();
/** All requests go through here: strictly one at a time, with a pause between them. */
function politeFetch(url, as = 'text') {
  const run = async () => {
    const wait = last + DELAY - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (!r.ok) {
        const e = new Error(`PlayStation DataCenter answered ${r.status} for ${url.replace(BASE, '')}`);
        e.status = r.status;
        throw e;
      }
      const buf = Buffer.from(await r.arrayBuffer());
      // a page is a few hundred KB; anything far larger is not a real page and is not parsed
      if (as !== 'buffer' && buf.length > 4 * 1024 * 1024) throw new Error(`PlayStation DataCenter sent an unusually large page for ${url.replace(BASE, '')}`);
      if (buf.length > 40 * 1024 * 1024) throw new Error('PlayStation DataCenter sent a file larger than 40 MB');
      return as === 'buffer' ? buf : new TextDecoder('windows-1252').decode(buf);
    } finally {
      last = Date.now();
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

const clean = (s) => String(s || '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
const SERIAL_RE = /[A-Z]{4}-\d{5}[A-Z]{0,2}/g;
const serialsIn = (s) => [...new Set(String(s || '').match(SERIAL_RE) || [])];

/** Parse one of the region lists (plist/ulist/jlist). */
function parseList(html, region) {
  const $ = cheerio.load(html);
  const out = [];
  $('tr').each((_, tr) => {
    const c2 = $(tr).find('td.col2');
    const a = $(tr).find('td.col1 a');
    if (!c2.length || !a.length) return;
    const href = a.attr('href');
    const serials = serialsIn(c2.html().replace(/<br\s*\/?>/gi, ' '));
    const title = clean($(tr).find('td.col3').text()).replace(/\s*-?\s*\[\s*\d+\s*DISCS?\s*\]\s*$/i, '');
    const langs = clean($(tr).find('td.col4').text());
    for (const s of serials) out.push({ serial: s, region: REGION[region], title, langs, url: href });
  });
  return out;
}

async function refreshIndex(ctx = { progress() {} }) {
  const rows = [];
  let i = 0;
  for (const [region, file] of Object.entries(LISTS)) {
    ctx.progress(i++ / 3, `Reading the ${REGION[region]} list`);
    rows.push(...parseList(await politeFetch(BASE + file), region));
  }
  if (rows.length < Number(process.env.PSXDC_MIN_ENTRIES ?? 100)) throw new Error('The PlayStation DataCenter lists look empty; nothing was changed');
  store.tx(() => {
    store.run('DELETE FROM psxdc_index');
    const ins = store.db.prepare('INSERT OR REPLACE INTO psxdc_index(serial, region, title, langs, url) VALUES(?,?,?,?,?)');
    for (const r of rows) ins.run(r.serial, r.region, r.title, r.langs, r.url);
  });
  store.setting('psxdc_index', JSON.stringify({ updated: new Date().toISOString(), entries: rows.length }));
  return rows.length;
}

async function ensureIndex(ctx) {
  const info = JSON.parse(store.setting('psxdc_index') || 'null');
  if (!info || Date.now() - new Date(info.updated) > INDEX_MAX_AGE) await refreshIndex(ctx);
}

/** Absolute URL for a link found on a game page. */
function absolute(href, pageUrl) {
  return new URL(href, BASE + pageUrl).href;
}

/** Image code from a hi-res file name: SCES-02185-F-P.html → { serial, type: 'F', variant: 'P' } */
function imageCode(href) {
  const m = path.basename(href).match(/^([A-Z]{4}-\d{5}[A-Z]{0,2})-([FBIDA])-([A-Z0-9]+)\.html?$/i);
  return m ? { serial: m[1].toUpperCase(), type: m[2].toUpperCase(), variant: m[3].toUpperCase() } : null;
}

/** Parse a game page into plain data. */
function parseGame(html, pageUrl) {
  const $ = cheerio.load(html);
  const label = (text) => {
    let val = null;
    $('td').each((_, td) => {
      if (val !== null) return;
      const t = clean($(td).text());
      if (t.toLowerCase() === text.toLowerCase() || t.toLowerCase().startsWith(text.toLowerCase() + ' (')) {
        const next = $(td).nextAll('td').first();
        if (next.length) val = clean(next.text());
      }
    });
    return val || null;
  };
  // The page is a set of sections, each opened by a header image (images/headers/<name>.jpg).
  const section = (name) => {
    const img = $(`img[src*="headers/${name}"]`).first();
    if (!img.length) return null;
    let el = img.closest('table');
    while (el.length && !el.nextAll().length) el = el.parent();
    return el.parent();
  };
  const official = label('Official Title');
  const common = label('Common Title');
  const serials = serialsIn(label('Serial Number(s)'));
  const date = label('Date Released');
  const genre = label('Genre / Style');
  const langSec = section('lang');
  const languages = langSec ? langSec.find('td').map((_, td) => clean($(td).text())).get().filter((t) => t && t.length < 30) : [];
  const langNote = langSec ? clean(langSec.find('font').last().text()) : '';
  const descSec = section('gamedes');
  let description = '';
  if (descSec) {
    const td = descSec.find('table').last().find('td').first();
    const h = (td.html() || '').replace(/<br\s*\/?>/gi, '\n').replace(/<li>/gi, '\n• ').replace(/<\/(p|li|ul)>/gi, '\n');
    description = cheerio.load(`<div>${h}</div>`)('div').text().replace(/ /g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').replace(/^\s+|\s+$/g, '');
  }
  const barcodeCell = label('Barcode Number(s)');
  const barcodes = barcodeCell ? [...new Set(barcodeCell.replace(/\s/g, '').match(/\d{12,13}/g) || [])] : [];
  const screens = $('img[src*="images/screens/"]').map((_, img) => absolute($(img).attr('src'), pageUrl)).get();
  const covers = [];
  $('a[href*="images/hires/"]').each((_, a) => {
    const href = $(a).attr('href');
    const code = imageCode(href);
    if (!code) return;
    covers.push({ ...code, page: absolute(href, pageUrl), url: absolute(href.replace(/\.html?$/i, '.jpg'), pageUrl) });
  });
  const smallCover = $('img[src*="images/covers/"]').first().attr('src');
  // Other regional releases: "Title [SERIAL]" items after an "NTSC-J:", "NTSC-U:" or "PAL:" heading.
  const others = [];
  const orr = section('orr');
  if (orr) {
    let region = null;
    orr.find('font, li').each((_, el) => {
      const t = clean($(el).text());
      const head = t.match(/^(NTSC-J|NTSC-U|PAL)\s*:?$/i);
      if (head) region = head[1].toUpperCase();
      else if (el.tagName === 'li') {
        const m = t.match(/^(.*?)\s*\[([A-Z]{4}-\d{5}[A-Z]{0,2})\]/);
        if (m) others.push({ region, title: m[1].trim(), serial: m[2] });
      }
    });
  }
  return {
    url: BASE + pageUrl,
    title: official || common,
    commonTitle: common,
    serials,
    region: label('Region'),
    genre,
    developer: label('Developer'),
    publisher: label('Publisher'),
    released: date,
    year: date && /\b(19|20)\d\d\b/.test(date) ? Number(date.match(/\b(19|20)\d\d\b/)[0]) : null,
    languages,
    languageNote: langNote,
    players: label('Number Of Players'),
    memoryBlocks: label('Number Of Memory Card Blocks'),
    vibration: label('Vibration Function Compatible'),
    multitap: label('Multi-Tap Function Compatible'),
    controllers: label('Compatible Controllers Tested'),
    barcodes,
    description,
    screens,
    covers,
    smallCover: smallCover ? absolute(smallCover, pageUrl) : null,
    others,
  };
}

/** Page data for a serial: from the cache, or fetched. */
async function pageFor(serial, ctx = { progress() {} }, { force = false } = {}) {
  serial = serial.toUpperCase();
  const cached = store.get('SELECT * FROM psxdc_pages WHERE serial = ?', serial);
  if (cached?.data && !force) return JSON.parse(cached.data);
  await ensureIndex(ctx);
  const hit = store.get('SELECT * FROM psxdc_index WHERE serial = ?', serial);
  if (!hit) {
    store.run('INSERT OR REPLACE INTO psxdc_pages(serial, url, data, fetched_at, error) VALUES(?,?,?,datetime(\'now\'),?)', serial, null, null, 'Not listed on PlayStation DataCenter');
    return null;
  }
  ctx.progress(0.3, `Reading ${hit.title}`);
  const data = parseGame(await politeFetch(BASE + hit.url), hit.url);
  data.listTitle = hit.title;
  data.listLangs = hit.langs;
  // a page covers several serials (multi-disc, or shared pages): cache under each
  for (const s of new Set([serial, ...data.serials.filter((x) => store.get('SELECT 1 x FROM psxdc_index WHERE serial = ? AND url = ?', x, hit.url))])) {
    store.run('INSERT OR REPLACE INTO psxdc_pages(serial, url, data, fetched_at, error) VALUES(?,?,?,datetime(\'now\'),NULL)', s, hit.url, JSON.stringify(data));
  }
  return data;
}

const isPlatinum = (label) => /platinum/i.test(label || '');

/** Pick the covers that fit an edition: matching variant first (Platinum or regular), else the other one. */
function pickCovers(data, edition, discSerials) {
  const want = isPlatinum(edition.label) ? 'P' : 'ALL';
  const pick = (type, serials) => {
    const list = data.covers.filter((c) => c.type === type && (!serials || serials.includes(c.serial)));
    return list.find((c) => c.variant === want) || list.find((c) => c.variant === 'ALL' || c.variant === 'P') || null;
  };
  const out = [];
  const front = pick('F');
  if (front) out.push({ kind: 'front', ...front });
  else if (data.smallCover) out.push({ kind: 'front', url: data.smallCover, small: true });
  const back = pick('B');
  if (back) out.push({ kind: 'back', ...back });
  const inside = pick('I');
  if (inside) out.push({ kind: 'inlay', ...inside });
  const serials = discSerials.length ? discSerials : data.serials;
  serials.forEach((s, i) => {
    const d = pick('D', [s]) || (i === 0 ? pick('D') : null);
    if (d) out.push({ kind: 'disc', page: i + 1, ...d });
  });
  return out;
}

/**
 * Look an edition up and store what was found. Never overwrites what the user typed.
 * Returns a short report.
 */
async function lookupEdition(editionId, ctx = { progress() {} }, { force = false, images = true } = {}) {
  const scans = require('./scans');
  const ed = store.get('SELECT e.*, g.title AS game_title, g.title_locked, g.developer, g.publisher, g.year, g.genre FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', editionId);
  if (!ed) throw new Error('Edition not found');
  const discSerials = store.all('SELECT d.serial FROM edition_discs x JOIN dumps d ON d.id = x.dump_id WHERE x.edition_id = ? ORDER BY x.disc_no', editionId).map((r) => r.serial).filter(Boolean);
  const serial = ed.serial || discSerials[0];
  if (!serial) return { found: false, reason: 'No serial yet' };
  ctx.progress(0.05, 'Looking it up on PlayStation DataCenter');
  const data = await pageFor(serial, ctx, { force });
  if (!data) return { found: false, reason: `${serial} isn't listed on PlayStation DataCenter` };

  // Game fields: only fill what's empty, and rename only games named after a folder.
  const verified = store.get('SELECT 1 x FROM edition_discs x JOIN dumps d ON d.id = x.dump_id JOIN editions e ON e.id = x.edition_id WHERE e.game_id = ? AND d.verified = 1', ed.game_id);
  const set = {};
  if (!ed.title_locked && !verified && data.title && data.title !== ed.game_title) set.title = data.title;
  if (!ed.developer && data.developer) set.developer = data.developer;
  if (!ed.publisher && data.publisher) set.publisher = data.publisher;
  if (!ed.year && data.year) set.year = data.year;
  if (!ed.genre && data.genre) set.genre = data.genre;
  const keys = Object.keys(set);
  if (keys.length) store.run(`UPDATE games SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => set[k]), ed.game_id);
  if (set.title) {
    // another game may already carry that name (e.g. a second edition imported separately): merge into it
    const twin = store.get('SELECT id FROM games WHERE id != ? AND lower(title) = lower(?)', ed.game_id, set.title);
    if (twin) {
      store.run('UPDATE editions SET game_id = ? WHERE game_id = ?', twin.id, ed.game_id);
      store.run('DELETE FROM games WHERE id = ?', ed.game_id);
      ed.game_id = twin.id;
    }
  }
  const eset = {};
  if (!ed.serial) eset.serial = serial;
  if (!ed.region && data.region) eset.region = data.region;
  if (!ed.languages && data.languages.length) eset.languages = data.languages.join(', ');
  // every barcode the page lists: PAL cases differ per country
  if (data.barcodes.length) require('./barcodes').add(editionId, data.barcodes, 'psxdc');
  const ekeys = Object.keys(eset);
  if (ekeys.length) store.run(`UPDATE editions SET ${ekeys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...ekeys.map((k) => eset[k]), editionId);
  store.run('UPDATE editions SET psxdc_serial = ? WHERE id = ?', serial, editionId);

  let added = 0;
  if (images) {
    const have = new Set(store.all('SELECT remote_url FROM scans WHERE edition_id = ? AND remote_url IS NOT NULL', editionId).map((r) => r.remote_url));
    const ownKinds = new Set(store.all("SELECT DISTINCT kind FROM scans WHERE edition_id = ? AND source = 'own'", editionId).map((r) => r.kind));
    // screenshots are the same for every edition of a game: fetch them once per game
    const gameShots = new Set(store.all("SELECT s.remote_url FROM scans s JOIN editions e ON e.id = s.edition_id WHERE e.game_id = ? AND s.kind = 'screenshot'", ed.game_id).map((r) => r.remote_url));
    const wanted = [
      ...pickCovers(data, ed, discSerials).filter((c) => !ownKinds.has(c.kind)),
      ...data.screens.filter((u) => !gameShots.has(u)).map((u, i) => ({ kind: 'screenshot', url: u, page: i + 1, noCrop: true })),
    ].filter((c) => !have.has(c.url));
    const tmp = fs.mkdtempSync(path.join(config.tmpDir, 'psxdc-'));
    try {
      for (const [i, c] of wanted.entries()) {
        ctx.progress(0.4 + (0.6 * i) / wanted.length, c.kind === 'screenshot' ? `Screenshot ${c.page} of ${data.screens.length}` : `Fetching the ${c.kind === 'inlay' ? 'inside cover' : c.kind}`);
        try {
          const buf = await politeFetch(c.url, 'buffer');
          const file = path.join(tmp, `${c.kind}-${i}${path.extname(new URL(c.url).pathname) || '.jpg'}`);
          fs.writeFileSync(file, buf);
          await scans.addImage(editionId, file, c.kind, c.kind === 'disc' || c.kind === 'screenshot' ? c.page : null, { source: 'psxdc', remoteUrl: c.url, noCrop: c.noCrop || c.kind !== 'disc' });
          added++;
        } catch (e) {
          if (e.status !== 404) console.warn('[psxdc]', c.url, e.message);
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return { found: true, serial, title: data.title, renamed: !!set.title, filled: [...keys.filter((k) => k !== 'title'), ...ekeys], images: added, gameId: ed.game_id };
}

function info() {
  return {
    index: JSON.parse(store.setting('psxdc_index') || 'null'),
    pages: store.get('SELECT COUNT(*) n FROM psxdc_pages WHERE data IS NOT NULL').n,
    auto: store.setting('psxdc_auto') !== '0',
    base: BASE,
  };
}

/** Search the index by title (for adding games and the checklist). */
function search(q, limit = 40) {
  const words = String(q || '').toUpperCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rows = store.all(`SELECT * FROM psxdc_index WHERE ${words.map(() => 'title LIKE ?').join(' AND ')} ORDER BY region, title LIMIT ?`, ...words.map((w) => `%${w}%`), limit);
  return rows;
}

module.exports = { parseList, parseGame, refreshIndex, ensureIndex, pageFor, lookupEdition, pickCovers, info, search, BASE };
