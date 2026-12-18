// Barcodes from redump.org disc pages, looked up by serial. Pages are read once and remembered.
'use strict';
const store = require('./db');

const SITE = (process.env.REDUMP_SITE || 'http://redump.org').replace(/\/$/, '');

store.db.exec(`
CREATE TABLE IF NOT EXISTS redump_lookups (
  serial TEXT PRIMARY KEY,
  discs TEXT,
  barcodes TEXT,
  looked_at TEXT DEFAULT (datetime('now'))
);`);

const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Barcodes and serials from one disc page's HTML. */
function parseDiscPage(html) {
  const bc = html.match(/<th>Barcode<\/th><\/tr><tr><td>([\s\S]*?)<\/td>/i);
  const se = html.match(/<th>Serial<\/th><td>([\s\S]*?)<\/td>/i);
  return {
    barcodes: bc ? text(bc[1]).split(/[,;\/]+/).map((b) => b.replace(/\D/g, '')).filter((b) => b.length >= 8 && b.length <= 14) : [],
    serials: se ? text(se[1]).split(/,\s*/).map(norm) : [],
  };
}

async function get(url) {
  const r = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'PS1Vault' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`redump.org answered ${r.status}`);
  return { url: r.url, html: await r.text() };
}

/** All barcodes Redump lists for a serial (every disc page of it). Cached per serial. */
async function barcodesFor(serial, { force = false } = {}) {
  const key = norm(serial);
  if (!key) return [];
  const had = store.get('SELECT barcodes FROM redump_lookups WHERE serial = ?', key);
  if (had && !force) return JSON.parse(had.barcodes || '[]');
  const q = await get(`${SITE}/discs/quicksearch/${encodeURIComponent(serial)}/`);
  const pages = [];
  if (/<th>Barcode<\/th>/i.test(q.html)) pages.push(q.html); // a single hit can open the disc page itself
  else {
    const ids = [...new Set([...q.html.matchAll(/href="\/disc\/(\d+)\/"/g)].map((m) => m[1]))].slice(0, 6);
    for (const id of ids) {
      pages.push((await get(`${SITE}/disc/${id}/`)).html);
      await new Promise((r) => setTimeout(r, 400)); // be gentle with redump.org
    }
  }
  const codes = new Set();
  for (const p of pages) {
    const d = parseDiscPage(p);
    if (!d.serials.some((s) => s.startsWith(key))) continue; // a search hit for another serial
    for (const b of d.barcodes) codes.add(b);
  }
  const list = [...codes];
  store.run('INSERT OR REPLACE INTO redump_lookups(serial, discs, barcodes, looked_at) VALUES(?,?,?,datetime(\'now\'))', key, String(pages.length), JSON.stringify(list));
  return list;
}

const lookedUp = (serial) => !!store.get('SELECT 1 x FROM redump_lookups WHERE serial = ?', norm(serial));

module.exports = { barcodesFor, parseDiscPage, lookedUp };
