'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-scan-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const store = require('../lib/db');
const sp = require('../lib/scanproc');
const { importSource } = require('../lib/importer');

const DPI = 300;
const cm = (x) => Math.round((x * DPI) / 2.54);

/** A flatbed scan at 300 dpi: white glass with one item on it, turned by `angle` degrees clockwise. */
async function flatbed(file, shape, angle, { fill = '#3a6ea5', at = [8, 10] } = {}) {
  const W = cm(21);
  const H = cm(29.7);
  const [x, y] = at.map(cm);
  let item;
  if (shape.circle) {
    const r = cm(shape.circle / 2);
    item = `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/><circle cx="${x}" cy="${y}" r="${cm(0.75)}" fill="#ffffff"/>`;
  } else {
    const w = cm(shape.w);
    const h = cm(shape.h);
    item = `<g transform="rotate(${angle} ${x} ${y})"><rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" fill="${fill}"/>` +
      `<rect x="${x - w / 2 + cm(1)}" y="${y - h / 2 + cm(1)}" width="${cm(2)}" height="${cm(1)}" fill="#ffffff"/></g>`;
  }
  // a hair and a speck of dust, which must not count
  const dirt = `<line x1="${cm(18)}" y1="${cm(26)}" x2="${cm(19.5)}" y2="${cm(27)}" stroke="#222" stroke-width="2"/><circle cx="${cm(2)}" cy="${cm(27)}" r="4" fill="#333"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fbfbfa"/>${item}${dirt}</svg>`;
  await sharp(Buffer.from(svg)).withMetadata({ density: DPI }).png().toFile(file);
  return file;
}

test('finds the serial in scan file names', () => {
  assert.strictEqual(sp.serialFromName('/x/SLES03191-0001.png'), 'SLES-03191');
  assert.strictEqual(sp.serialFromName('SCES_008.96 back.jpg'), 'SCES-00896');
  assert.strictEqual(sp.serialFromName('SLUS-00297 disc.tif'), 'SLUS-00297');
  assert.strictEqual(sp.serialFromName('scan 0001.png'), null);
});

test('booklet sheet sides get their page pairs', () => {
  // 32 pages: the left page is even, left + right = 33
  assert.deepStrictEqual(sp.pairFor(32, { left: [], right: [31] }), { left: 2, right: 31 });
  assert.deepStrictEqual(sp.pairFor(32, { left: [16], right: [] }), { left: 16, right: 17 });
  assert.deepStrictEqual(sp.pairFor(32, { left: [3], right: [] }), null); // odd on the left: misread
  // nothing read: sheet by sheet, outside then inside
  assert.deepStrictEqual(sp.pairByOrder(32, 0), { left: 32, right: 1 });
  assert.deepStrictEqual(sp.pairByOrder(32, 1), { left: 2, right: 31 });
  assert.deepStrictEqual(sp.pairByOrder(32, 2), { left: 30, right: 3 });
  assert.deepStrictEqual(sp.pairByOrder(32, 3), { left: 4, right: 29 });
});

test('detects, measures and straightens items on the glass, ignoring dust and hairs', async () => {
  const dir = path.join(tmp, 'det');
  fs.mkdirSync(dir);
  const front = await flatbed(path.join(dir, 'a.png'), { w: 12, h: 12 }, 1.5);
  const d = await sp.detect(front);
  assert.strictEqual(sp.typeOf(d), 'front');
  assert.ok(Math.abs(d.cm.w - 12) < 0.25 && Math.abs(d.cm.h - 12) < 0.25, JSON.stringify(d.cm));
  assert.ok(Math.abs(d.rect.angle - 1.5) < 0.3, `angle ${d.rect.angle}`);
  // straightened: the cut is the item only, with its edges level
  const buf = await sp.cutStraight(front, d.rect);
  const m = await sharp(buf).metadata();
  assert.ok(Math.abs(m.width - cm(12)) < 12 && Math.abs(m.height - cm(12)) < 12, `${m.width}x${m.height}`);
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => data[(y * info.width + x) * info.channels + 2];
  for (const [x, y] of [[3, 3], [info.width - 4, 3], [3, info.height - 4], [info.width - 4, info.height - 4]]) assert.ok(px(x, y) > 120 && px(x, y) < 200, 'no white corners left');

  const sheet = await flatbed(path.join(dir, 'b.png'), { w: 12, h: 24 }, -0.8, { at: [9, 14] });
  assert.strictEqual(sp.typeOf(await sp.detect(sheet)), 'booklet_sheet');
  const back = await flatbed(path.join(dir, 'c.png'), { w: 16.5, h: 12.4 }, 0.4, { at: [10.5, 10] });
  assert.strictEqual(sp.typeOf(await sp.detect(back)), 'back');
  const disc = await flatbed(path.join(dir, 'd.png'), { circle: 12 }, 0, { fill: '#e8e4da' });
  assert.strictEqual(sp.typeOf(await sp.detect(disc)), 'disc');
  const bottom = await flatbed(path.join(dir, 'e.png'), { circle: 12 }, 0, { fill: '#0c0c0e' });
  // the vault never guesses a disc bottom: a round scan is the printed side
  assert.strictEqual(sp.typeOf(await sp.detect(bottom)), 'disc');
});

test('a thin line that touches the item does not stretch the outline', async () => {
  const dir = path.join(tmp, 'line');
  fs.mkdirSync(dir);
  const W = cm(21);
  const H = cm(29.7);
  const [x, y] = [cm(9.6), cm(10)];
  const w = cm(16.5);
  const h = cm(12.4);
  // a back insert near the corner, with a thin dark line (the edge of the glass, a shadow) running into it
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fbfbfb"/>
    <defs><pattern id="print" width="24" height="24" patternUnits="userSpaceOnUse"><rect width="24" height="24" fill="#2a4a9a"/><rect width="12" height="12" fill="#e8c840"/></pattern></defs>
    <g transform="rotate(-0.5 ${x} ${y})"><rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" fill="url(#print)"/></g>
    <line x1="${cm(1.3)}" y1="${cm(0.3)}" x2="${cm(1.3)}" y2="${cm(18)}" stroke="#555" stroke-width="3"/>
    <line x1="${cm(1.3)}" y1="${cm(0.3)}" x2="${cm(15)}" y2="${cm(0.3)}" stroke="#555" stroke-width="3"/></svg>`;
  const f = path.join(dir, 'back.png');
  await sharp(Buffer.from(svg)).withMetadata({ density: DPI }).png().toFile(f);
  const d = await sp.detect(f);
  assert.strictEqual(sp.typeOf(d), 'back');
  const long = Math.max(d.cm.w, d.cm.h);
  const short = Math.min(d.cm.w, d.cm.h);
  assert.ok(Math.abs(long - 16.5) < 0.2 && Math.abs(short - 12.4) < 0.2, JSON.stringify(d.cm));
});

test('a cream booklet sheet is measured by its paper, not by its print', async () => {
  const dir = path.join(tmp, 'paper');
  fs.mkdirSync(dir);
  const W = cm(21);
  const H = cm(29.7);
  const [x, y] = [cm(10), cm(14)];
  const w = cm(12);
  const h = cm(24);
  // cream paper, faint against the white lid; the print stops 1.5 cm before the edges
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fbfbfb"/>
    <g transform="rotate(0.8 ${x} ${y})"><rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" fill="#f2ead6"/>
    <rect x="${x - w / 2 + cm(1.5)}" y="${y - h / 2 + cm(1.5)}" width="${w - cm(3)}" height="${h - cm(3)}" fill="none" stroke="#333" stroke-width="6"/></g>
    <line x1="${cm(19)}" y1="${cm(27)}" x2="${cm(20)}" y2="${cm(28.5)}" stroke="#222" stroke-width="2"/></svg>`;
  const f = path.join(dir, 'sheet.png');
  await sharp(Buffer.from(svg)).withMetadata({ density: DPI }).png().toFile(f);
  const d = await sp.detect(f);
  assert.strictEqual(d.by, 'paper');
  assert.strictEqual(sp.typeOf(d), 'booklet_sheet');
  const long = Math.max(d.cm.w, d.cm.h);
  const short = Math.min(d.cm.w, d.cm.h);
  assert.ok(Math.abs(long - 24) < 0.2 && Math.abs(short - 12) < 0.2, JSON.stringify(d.cm));
  assert.ok(Math.abs(d.rect.angle - 0.8) < 0.3 || Math.abs(Math.abs(d.rect.angle) - 0.8) < 0.3, `angle ${d.rect.angle}`);
});

test('a scan set named by serial goes to that edition, keeps originals and can be turned', async () => {
  const { lastInsertRowid: gid } = store.run("INSERT INTO games(title, franchise) VALUES('Test Game', 'Disney')");
  const { lastInsertRowid: eid } = store.run("INSERT INTO editions(game_id, label, serial, owned) VALUES(?, 'Original', 'SLES-01234', 1)", gid);
  const dir = path.join(tmp, 'set', 'my scans');
  fs.mkdirSync(dir, { recursive: true });
  await flatbed(path.join(dir, 'SLES01234-0001.png'), { w: 12, h: 12 }, -1.2);
  await flatbed(path.join(dir, 'SLES01234-0002.png'), { circle: 12 }, 0, { fill: '#0c0c0e' });
  const report = await importSource(dir);
  assert.strictEqual(report.editionId, Number(eid), JSON.stringify(report));
  const rows = store.all('SELECT * FROM scans WHERE edition_id = ? ORDER BY id', eid);
  assert.deepStrictEqual(rows.map((r) => r.kind), ['front', 'disc']);
  const edDir = path.join(process.env.DATA_DIR, 'scans', String(eid));
  for (const r of rows) {
    assert.ok(fs.existsSync(path.join(edDir, 'orig', r.original)), 'original kept');
    assert.ok(JSON.parse(r.proc).rect, 'processing settings stored');
  }
  const scans = require('../lib/scans');
  const before = await sharp(path.join(edDir, rows[0].file)).metadata();
  await scans.reprocess(rows[0].id, { turn: 90 });
  const after = store.get('SELECT * FROM scans WHERE id = ?', rows[0].id);
  assert.strictEqual(JSON.parse(after.proc).turn % 360, (JSON.parse(rows[0].proc).turn + 90) % 360);
  assert.ok(fs.existsSync(path.join(edDir, after.file)));
  assert.ok(Math.abs(after.width - before.height) <= 2);
});

// Optional: a real scan set from the Epson V39 (SCANSET_DIR=/path/to/SLES 03191).
test('real scan set: every scan is recognised and the booklet comes out in reading order', { skip: !process.env.SCANSET_DIR }, async () => {
  const { lastInsertRowid: gid } = store.run("INSERT INTO games(title, franchise) VALUES('Real Set', 'Disney')");
  const { lastInsertRowid: eid } = store.run("INSERT INTO editions(game_id, label, serial, owned) VALUES(?, 'Original', ?, 1)", gid, sp.serialFromName(fs.readdirSync(process.env.SCANSET_DIR).find((f) => f.endsWith('.png'))));
  const report = await importSource(process.env.SCANSET_DIR);
  assert.strictEqual(report.editionId, Number(eid));
  const pages = store.all("SELECT page FROM scans WHERE edition_id = ? AND kind = 'booklet_page' ORDER BY page", eid).map((r) => r.page);
  assert.deepStrictEqual(pages, Array.from({ length: pages.length }, (_, i) => i + 1));
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, 'scans', String(eid), 'booklet.pdf')));
  // and once more from the stored originals, all scans
  const all = await require('../lib/scans').redoScans(Number(eid));
  assert.deepStrictEqual(all.skipped, []);
  const again = { pages: all.pages };
  assert.strictEqual(again.pages, pages.length);
  const pages2 = store.all("SELECT page, original FROM scans WHERE edition_id = ? AND kind = 'booklet_page' ORDER BY page", eid);
  assert.deepStrictEqual(pages2.map((r) => r.page), pages);
  for (const r of pages2) assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, 'scans', String(eid), 'orig', r.original)), 'original kept');
});
