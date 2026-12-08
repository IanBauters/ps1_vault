'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sharp = require('sharp');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'psxdc-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
process.env.PSXDC_DELAY_MS = '0';
process.env.PSXDC_MIN_ENTRIES = '1';
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f));
const requests = [];
let server;
let base;

test.before(async () => {
  const jpg = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#3366aa' } }).jpeg().toBuffer();
  const shot = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#000000' } }).jpeg().toBuffer();
  server = http.createServer((req, res) => {
    requests.push(req.url);
    const u = req.url;
    if (u === '/plist.html') return res.end(fx('psxdc-plist.html'));
    if (u === '/ulist.html' || u === '/jlist.html') return res.end('<html><body><table></table></body></html>');
    if (u === '/games/P/D/SCES-02185.html') return res.end(fx('psxdc-tarzan.html'));
    if (u.startsWith('/images/screens/')) return res.end(shot);
    if (u.startsWith('/images/hires/') && u.endsWith('.jpg')) return res.end(jpg);
    if (u.startsWith('/images/covers/')) return res.end(jpg);
    res.statusCode = 404;
    res.end('nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  process.env.PSXDC_BASE = base;
});
test.after(() => server.close());

test('parses a game page', () => {
  const { parseGame } = require('../lib/psxdc');
  const d = parseGame(new TextDecoder('windows-1252').decode(fx('psxdc-tarzan.html')), 'games/P/D/SCES-02185.html');
  assert.equal(d.title, "Disney's Tarzan");
  assert.deepEqual(d.serials, ['SCES-02185']);
  assert.equal(d.region, 'PAL');
  assert.equal(d.genre, 'Action / Platformer');
  assert.equal(d.developer, 'Eurocom Developments Ltd.');
  assert.equal(d.year, 1999);
  assert.deepEqual(d.languages, ['Dutch']);
  assert.equal(d.languageNote, 'Menus and gameplay are in Dutch.');
  assert.equal(d.players, '1 Player');
  assert.equal(d.memoryBlocks, '1 Block');
  assert.equal(d.vibration, 'Yes');
  assert.match(d.description, /^In this adaptation/);
  assert.match(d.description, /• Third person perspective/);
  assert.equal(d.screens.length, 3);
  assert.deepEqual(d.covers.map((c) => `${c.serial}-${c.type}-${c.variant}`), ['SCES-02185-F-P', 'SCES-02185-B-P', 'SCES-01431-A-ALL', 'SCES-02185-D-P']);
  assert.ok(d.covers[0].url.endsWith('/images/hires/P/D/SCES-02185/SCES-02185-F-P.jpg'));
  assert.deepEqual(d.others.map((o) => `${o.region}:${o.serial}`), ['NTSC-J:SLPM-86383', 'NTSC-U:SCUS-94456', 'NTSC-U:SLUS-07013CE', 'PAL:SCES-01431', 'PAL:SCES-01519']);
  assert.deepEqual(d.barcodes, []);
});

test('parses a region list, including multi-disc serials', () => {
  const { parseList } = require('../lib/psxdc');
  const rows = parseList(fx('psxdc-plist.html').toString('latin1'), 'P');
  assert.deepEqual(rows.map((r) => r.serial), ['SCES-02153', 'SCES-12153', 'SCES-02185', 'SCES-01431']);
  assert.equal(rows[0].title, 'A SANGRE FRÍA');
  assert.equal(rows[2].url, 'games/P/D/SCES-02185.html');
  assert.equal(rows[2].region, 'PAL');
});

test('looks up an edition, fills empty fields and fetches covers and screenshots', async () => {
  const store = require('../lib/db');
  const psxdc = require('../lib/psxdc');
  const g = Number(store.run("INSERT INTO games(title, franchise) VALUES('SCES 02185', 'Disney')").lastInsertRowid);
  const e = Number(store.run("INSERT INTO editions(game_id, label, serial) VALUES(?, 'Original', 'SCES-02185')", g).lastInsertRowid);
  const r = await psxdc.lookupEdition(e);
  assert.equal(r.found, true);
  assert.equal(r.renamed, true);
  const game = store.get('SELECT * FROM games WHERE id = ?', g);
  assert.equal(game.title, "Disney's Tarzan");
  assert.equal(game.developer, 'Eurocom Developments Ltd.');
  assert.equal(game.year, 1999);
  assert.equal(game.genre, 'Action / Platformer');
  const ed = store.get('SELECT * FROM editions WHERE id = ?', e);
  assert.equal(ed.region, 'PAL');
  assert.equal(ed.languages, 'Dutch');
  const kinds = store.all("SELECT kind, COUNT(*) n FROM scans WHERE edition_id = ? AND source = 'psxdc' GROUP BY kind ORDER BY kind", e).map((x) => `${x.kind}:${x.n}`);
  assert.deepEqual(kinds, ['back:1', 'disc:1', 'front:1', 'screenshot:3']);
  // lists are read once, then cached; a second lookup fetches nothing new
  const before = requests.length;
  const again = await psxdc.lookupEdition(e);
  assert.equal(again.images, 0);
  assert.equal(requests.length, before);
  // a title the user typed is never overwritten
  store.run("UPDATE games SET title = 'My Tarzan', title_locked = 1 WHERE id = ?", g);
  await psxdc.lookupEdition(e, undefined, { force: true });
  assert.equal(store.get('SELECT title FROM games WHERE id = ?', g).title, 'My Tarzan');
});

test('your own scan replaces the PlayStation DataCenter one', async () => {
  const store = require('../lib/db');
  const scans = require('../lib/scans');
  const e = store.get("SELECT edition_id FROM scans WHERE kind = 'front' AND source = 'psxdc'").edition_id;
  const own = path.join(tmp, 'front.jpg');
  await sharp({ create: { width: 500, height: 500, channels: 3, background: '#aa3333' } }).jpeg().toFile(own);
  await scans.addImage(e, own, 'front');
  const fronts = store.all("SELECT source FROM scans WHERE edition_id = ? AND kind = 'front'", e).map((x) => x.source);
  assert.deepEqual(fronts, ['own']);
});

test('a serial that is not listed is remembered as missing', async () => {
  const psxdc = require('../lib/psxdc');
  assert.equal(await psxdc.pageFor('SLES-99999'), null);
});
