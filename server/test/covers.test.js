'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sharp = require('sharp');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'covers-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
process.env.BOXART_MIN_ENTRIES = '1';
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const NAMES = [
  "Disney's Tarzan (Europe).png", "Disney's Tarzan (USA).png", "Disney's Tarzan (USA) (Rerelease).png", 'Disney Tarzan (France).png',
  'Disney-Pixar Toy Story 2 - Buzz Lightyear to the Rescue! (Europe).png', 'Disney-Pixar Toy Story 2 - Buzz Lightyear to the Rescue! (USA).png',
  "Disney's Hercules Action Game (Europe) (Demo).png", 'Walt Disney World Quest - Magical Racing Tour (Europe) (En,Fr,De,Es,It,Nl,Sv,No,Da).png',
  'Lilo _ Stitch (Europe).png',
];
let hits = [];
let server;
test.before(async () => {
  const png = await sharp({ create: { width: 500, height: 500, channels: 3, background: '#3355aa' } }).png().toBuffer();
  server = http.createServer((req, res) => {
    hits.push(decodeURIComponent(req.url));
    if (req.url === '/api/git/trees/master') return res.end(JSON.stringify({ tree: [{ path: 'Named_Boxarts', sha: 'abc', type: 'tree' }, { path: 'Named_Snaps', sha: 'def', type: 'tree' }] }));
    if (req.url === '/api/git/trees/abc') return res.end(JSON.stringify({ tree: NAMES.map((p) => ({ path: p, type: 'blob' })) }));
    const f = decodeURIComponent(req.url.replace('/raw/Named_Boxarts/', ''));
    if (req.url.startsWith('/raw/Named_Boxarts/') && NAMES.includes(f)) return res.end(png);
    res.statusCode = 404;
    res.end('nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.BOXART_API = base + '/api';
  process.env.BOXART_RAW = base + '/raw';
});
test.after(() => server.close());

test('titles match however Disney is written', () => {
  const { norm, parseName, thumbName } = require('../lib/covers');
  assert.equal(norm("Disney's Tarzan"), 'tarzan');
  assert.equal(norm('Disney Tarzan'), 'tarzan');
  assert.equal(norm('Tarzan'), 'tarzan');
  assert.equal(norm('Disney•Pixar: Toy Story 2'), 'toy story 2');
  assert.equal(norm('Lilo & Stitch'), norm('Lilo _ Stitch'));
  assert.equal(norm('Walt Disney World Quest: Magical Racing Tour'), 'walt disney world quest magical racing tour');
  assert.deepEqual(parseName("Disney's Tarzan (USA) (Rerelease).png"), { name: "Disney's Tarzan (USA) (Rerelease)", base: "Disney's Tarzan", region: 'USA', tags: ['Rerelease'] });
  assert.equal(thumbName('Lilo & Stitch (Europe)'), 'Lilo _ Stitch (Europe)');
});

test('finds a front for games without one, in the right region', async () => {
  const store = require('../lib/db');
  const covers = require('../lib/covers');
  const mk = (title, region) => {
    const g = Number(store.run('INSERT INTO games(title) VALUES(?)', title).lastInsertRowid);
    return Number(store.run('INSERT INTO editions(game_id, region) VALUES(?,?)', g, region).lastInsertRowid);
  };
  const tarzanUS = mk('Tarzan', 'USA');
  const tarzanEU = mk("Disney's Tarzan", 'PAL');
  const toy = mk('Toy Story 2', 'Europe');
  const herc = mk("Disney's Hercules Action Game", 'Europe');
  const none = mk('Some Game Nobody Made', 'Europe');
  const own = mk('Lilo & Stitch', 'Europe');
  const scans = require('../lib/scans');
  const ownFile = path.join(tmp, 'own.jpg');
  await sharp({ create: { width: 400, height: 400, channels: 3, background: '#aa3333' } }).jpeg().toFile(ownFile);
  await scans.addImage(own, ownFile, 'front');

  const r = await covers.findMissing();
  assert.equal(r.checked, 5);
  assert.equal(r.found, 3);
  const front = (id) => store.get("SELECT * FROM scans WHERE edition_id = ? AND kind = 'front'", id);
  assert.match(front(tarzanUS).remote_url, /Tarzan%20\(USA\)\.png$/);
  assert.equal(front(tarzanUS).source, 'web');
  assert.match(front(tarzanEU).remote_url, /Tarzan%20\(Europe\)\.png$/);
  assert.match(front(toy).remote_url, /Rescue!%20\(Europe\)\.png$/);
  assert.equal(front(herc), undefined); // only a demo exists
  assert.equal(front(none), undefined);
  assert.equal(front(own).source, 'own');
  assert.ok(!hits.some((h) => h.includes('Lilo')));

  // tried recently: not asked again until forced
  hits = [];
  await covers.findMissing();
  assert.equal(hits.filter((h) => h.startsWith('/raw')).length, 0);

  // your own scan replaces the web one
  await scans.addImage(tarzanUS, ownFile, 'front');
  const fronts = store.all("SELECT source FROM scans WHERE edition_id = ? AND kind = 'front'", tarzanUS);
  assert.deepEqual(fronts.map((f) => f.source), ['own']);
});

test('prefers the exact Redump name of the disc', async () => {
  const store = require('../lib/db');
  const covers = require('../lib/covers');
  const g = Number(store.run('INSERT INTO games(title) VALUES(?)', 'Magical Racing Tour').lastInsertRowid);
  const e = Number(store.run('INSERT INTO editions(game_id) VALUES(?)', g).lastInsertRowid);
  const d = Number(store.run("INSERT INTO dumps(redump_name, folder, cue_file) VALUES(?, 'x', 'x.cue')", 'Walt Disney World Quest - Magical Racing Tour (Europe) (En,Fr,De,Es,It,Nl,Sv,No,Da)').lastInsertRowid);
  store.run('INSERT INTO edition_discs(edition_id, disc_no, dump_id) VALUES(?,?,?)', e, 1, d);
  const r = await covers.findFront(e);
  assert.equal(r.found, true);
  assert.match(r.file, /Magical Racing Tour \(Europe\)/);
});
