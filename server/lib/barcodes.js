// Every barcode a release is known by: PAL cases differ per country, so one edition can have several.
'use strict';
const store = require('./db');

store.db.exec(`
CREATE TABLE IF NOT EXISTS edition_barcodes (
  edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  barcode TEXT NOT NULL,
  source TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (edition_id, barcode)
);
CREATE INDEX IF NOT EXISTS edition_barcodes_code ON edition_barcodes(barcode);
`);

/** Digits only; UPC-A and EAN-13 of the same code compare equal without the leading zero. */
const clean = (b) => String(b || '').replace(/\D/g, '');
const key = (b) => clean(b).replace(/^0+/, '');

function forEdition(editionId) {
  const e = store.get('SELECT barcode FROM editions WHERE id = ?', editionId);
  const list = store.all('SELECT barcode FROM edition_barcodes WHERE edition_id = ? ORDER BY created_at', editionId).map((r) => r.barcode);
  return [...new Set([e?.barcode, ...list].map(clean).filter((b) => b.length >= 8))];
}

/** All barcodes per edition, for the collection list. */
function all() {
  const map = new Map();
  for (const e of store.all("SELECT id, barcode FROM editions WHERE barcode IS NOT NULL AND barcode != ''")) map.set(e.id, new Set([clean(e.barcode)]));
  for (const r of store.all('SELECT edition_id, barcode FROM edition_barcodes')) {
    if (!map.has(r.edition_id)) map.set(r.edition_id, new Set());
    map.get(r.edition_id).add(clean(r.barcode));
  }
  return map;
}

/** Which edition has this barcode, if any. */
function find(barcode) {
  const k = key(barcode);
  if (!k) return null;
  const hit = store.all('SELECT edition_id, barcode FROM edition_barcodes').find((r) => key(r.barcode) === k)
    || store.all("SELECT id AS edition_id, barcode FROM editions WHERE barcode IS NOT NULL AND barcode != ''").find((r) => key(r.barcode) === k);
  return hit ? hit.edition_id : null;
}

/** Adds barcodes to an edition; the first one also becomes the edition's main barcode if it had none. */
function add(editionId, codes, source) {
  const list = [].concat(codes).map(clean).filter((b) => b.length >= 8 && b.length <= 14);
  for (const b of list) store.run('INSERT OR IGNORE INTO edition_barcodes(edition_id, barcode, source) VALUES(?,?,?)', editionId, b, source || null);
  if (list.length) store.run("UPDATE editions SET barcode = ? WHERE id = ? AND (barcode IS NULL OR barcode = '')", list[0], editionId);
  return forEdition(editionId);
}

/** Replaces the edition's barcodes (when you edit them by hand in the vault). */
function set(editionId, codes) {
  const list = [...new Set([].concat(codes).map(clean).filter((b) => b.length >= 8 && b.length <= 14))];
  store.tx(() => {
    store.run('DELETE FROM edition_barcodes WHERE edition_id = ?', editionId);
    for (const b of list) store.run('INSERT INTO edition_barcodes(edition_id, barcode, source) VALUES(?,?,?)', editionId, b, 'own');
    store.run('UPDATE editions SET barcode = ? WHERE id = ?', list[0] || null, editionId);
  });
  return list;
}

/** Fills barcodes from PlayStation DataCenter pages the vault already keeps. No network. */
function backfillFromPages() {
  let n = 0;
  const eds = store.all('SELECT id, serial, psxdc_serial FROM editions');
  for (const e of eds) {
    const serial = e.psxdc_serial || e.serial;
    if (!serial) continue;
    const page = store.get('SELECT data FROM psxdc_pages WHERE serial = ? AND data IS NOT NULL', serial);
    if (!page) continue;
    let data;
    try { data = JSON.parse(page.data); } catch { continue; }
    const before = forEdition(e.id).length;
    if (data.barcodes?.length) add(e.id, data.barcodes, 'psxdc');
    n += forEdition(e.id).length - before;
  }
  return n;
}

module.exports = { clean, key, forEdition, all, find, add, set, backfillFromPages };
