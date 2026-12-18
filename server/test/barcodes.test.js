'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sharp = require('sharp');
const bwip = require('bwip-js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

// a stand-in for redump.org: a search with one hit, and that disc's page
const disc = `<table><tr><th>Serial</th><td>SLES-02864, SLES-02864#, SLES-02864-P</td></tr></table>
<table class="gamecomments"><tbody><tr><th>Barcode</th></tr><tr><td>3 307212 806473, 3 307212 811965</td></tr></tbody></table>`;
const site = http.createServer((req, res) => {
  if (req.url.startsWith('/discs/quicksearch/SLES-02864')) return res.end('<tr><td><a href="/disc/6836/">Disney\'s Dinosaur</a></td></tr>');
  if (req.url === '/disc/6836/') return res.end(disc);
  res.statusCode = 404; res.end();
});

let store, barcodes, scans, redumpDisc, editionId;
test.before(async () => {
  await new Promise((r) => site.listen(0, r));
  process.env.REDUMP_SITE = `http://127.0.0.1:${site.address().port}`;
  store = require('../lib/db');
  barcodes = require('../lib/barcodes');
  scans = require('../lib/scans');
  redumpDisc = require('../lib/redumpdisc');
  const g = Number(store.run("INSERT INTO games(title) VALUES('Dinosaur')").lastInsertRowid);
  editionId = Number(store.run("INSERT INTO editions(game_id, region, serial) VALUES(?, 'PAL', 'SLES-02864')", g).lastInsertRowid);
});
test.after(() => site.close());

test('Redump: every barcode on the disc page, by serial', async () => {
  const codes = await redumpDisc.barcodesFor('SLES-02864');
  assert.deepEqual(codes, ['3307212806473', '3307212811965']);
  barcodes.addFromRedump(editionId, codes);
  assert.deepEqual(barcodes.detailed(editionId).map((x) => x.source), ['redump', 'redump']);
});

test('the barcode on your back scan becomes the edition’s own, the others stay as other editions', async () => {
  const code = await bwip.toBuffer({ bcid: 'ean13', text: '3307212806473', scale: 3, height: 12, includetext: true });
  const back = path.join(tmp, 'back.jpg');
  await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#20408a' } })
    .composite([{ input: await sharp(code).rotate(90, { background: '#fff' }).toBuffer(), left: 1750, top: 1000 }]).jpeg().toFile(back);
  await scans.addImage(editionId, back, 'back');
  const d = barcodes.detailed(editionId);
  assert.equal(d[0].barcode, '3307212806473');
  assert.equal(d[0].source, 'scan');
  assert.equal(d[0].known, true);
  assert.equal(store.get('SELECT barcode FROM editions WHERE id = ?', editionId).barcode, '3307212806473');
  assert.ok(d.some((x) => x.barcode === '3307212811965' && x.source === 'redump'));
});

test('a scan barcode nobody lists is kept but not known', () => {
  const g = Number(store.run("INSERT INTO games(title) VALUES('Other')").lastInsertRowid);
  const e = Number(store.run("INSERT INTO editions(game_id, region) VALUES(?, 'PAL')", g).lastInsertRowid);
  const r = barcodes.addFromScan(e, '5012345678900');
  assert.equal(r.known, false);
  // and it is never taken from another edition
  assert.ok(barcodes.addFromScan(e, '3307212806473').taken);
});
