'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'console-'));
const env = { ...process.env, DATA_DIR: path.join(tmp, 'data'), INBOX_DIR: path.join(tmp, 'inbox'), PORT: '18093', VAULT_PASSWORD: 'pw', PSXDC_BASE: 'http://127.0.0.1:1/' };
Object.assign(process.env, { DATA_DIR: env.DATA_DIR, INBOX_DIR: env.INBOX_DIR });
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const base = 'http://127.0.0.1:18093';
let server;
let token;
const api = async (method, url, body, raw) => {
  const r = await fetch(base + url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(raw ? {} : { 'content-type': 'application/json' }) },
    body: raw ? body : body && JSON.stringify(body),
  });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test.before(async () => {
  // a ripped game to put on a disc
  const makeFixture = require('./make-fixture');
  const src = path.join(tmp, 'src', 'Rip');
  makeFixture(src, { name: 'Console Test (Europe)' });
  const { importSource } = require('../lib/importer');
  const rep = await importSource(src);
  const scans = require('../lib/scans');
  const disc = path.join(tmp, 'disc.png');
  await sharp({ create: { width: 900, height: 900, channels: 3, background: '#cc3333' } }).png().toFile(disc);
  await scans.addImage(rep.editionId, disc, 'disc');
  const store = require('../lib/db');
  store.setting('psxdc_auto', '0');
  token = require('../lib/auth').apiToken();
  test.editionId = rep.editionId;

  server = spawn(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base + '/api/health')).ok) break;
    } catch {
      /* not up yet */
    }
    await wait(100);
  }
});
test.after(() => server?.kill());

test('refuses the console API without the token', async () => {
  const r = await fetch(base + '/api/console/overview');
  assert.equal(r.status, 401);
});

test('players, daily limit and bonus time', async () => {
  const dad = await api('POST', '/api/console/players', { name: 'Ian' });
  assert.equal(dad.status, 200);
  assert.equal(dad.body.remaining, null);
  const kid = await api('POST', '/api/console/players', { name: 'Kid', daily_minutes: 30, colour: '#ff00aa' });
  assert.equal(kid.body.remaining, 1800);
  test.kid = kid.body.id;
  test.dad = dad.body.id;

  const bad = await api('PATCH', `/api/console/players/${kid.body.id}`, { daily_minutes: 5000 });
  assert.equal(bad.status, 400);

  const s = await api('POST', '/api/console/sessions', { player_id: kid.body.id, edition_id: test.editionId, device: 'tv' });
  assert.equal(s.body.allowed, true);
  let t = await api('POST', `/api/console/sessions/${s.body.session}`, { seconds: 1700 });
  assert.equal(t.body.remaining, 100);
  t = await api('POST', `/api/console/sessions/${s.body.session}`, { seconds: 200, end: true });
  assert.equal(t.body.remaining, 0);
  const no = await api('POST', '/api/console/sessions', { player_id: kid.body.id, edition_id: test.editionId });
  assert.equal(no.body.allowed, false);

  const b = await api('POST', `/api/console/players/${kid.body.id}/bonus`, { minutes: 15 });
  assert.equal(b.body.bonus_today, 15);
  assert.equal(b.body.remaining, 15 * 60 - 100); // 100 s over the limit were played already
  const back = await api('POST', `/api/console/players/${kid.body.id}/bonus`, { minutes: -60 });
  assert.equal(back.body.bonus_today, 0);
});

test('tags: unknown, linked to a game (builds the CHD), linked to a player', async () => {
  const u = await api('POST', '/api/console/scan', { uid: '04:a1:b2:c3:d4:e5:f6', device: 'tv' });
  assert.equal(u.body.kind, 'unknown');
  assert.equal(u.body.uid, '04A1B2C3D4E5F6');
  let ov = await api('GET', '/api/console/overview');
  assert.equal(ov.body.tags.unknown[0].uid, '04A1B2C3D4E5F6');

  await api('POST', '/api/console/tags', { uid: '04A1B2C3D4E5F6', edition_id: test.editionId });
  ov = await api('GET', '/api/console/overview');
  assert.equal(ov.body.tags.unknown.length, 0);
  assert.equal(ov.body.tags.games[0].edition_id, test.editionId);

  let g;
  for (let i = 0; i < 100; i++) {
    g = await api('POST', '/api/console/scan', { uid: '04A1B2C3D4E5F6', device: 'tv' });
    if (g.body.discs.every((d) => d.ready)) break;
    await wait(200);
  }
  assert.equal(g.body.kind, 'game');
  assert.equal(g.body.edition.title, 'Rip');
  assert.ok(g.body.discs[0].ready);
  const chd = await api('GET', `/api/console/chd/${g.body.discs[0].dump_id}`);
  assert.equal(chd.status, 200);
  assert.equal(chd.body.subarray(0, 8).toString(), 'MComprHD');

  await api('POST', '/api/console/tags', { uid: 'AABBCCDD', player_id: test.kid });
  const p = await api('POST', '/api/console/scan', { uid: 'aabbccdd' });
  assert.equal(p.body.kind, 'player');
  assert.equal(p.body.player.name, 'Kid');
  // a second token for the same player replaces the first
  await api('POST', '/api/console/tags', { uid: '11223344', player_id: test.kid });
  assert.equal((await api('POST', '/api/console/scan', { uid: 'AABBCCDD' })).body.kind, 'unknown');
});

test('saves go up and come back down, keeping the previous one', async () => {
  const card = Buffer.alloc(128 * 1024, 7);
  const put = await api('PUT', `/api/console/saves/${test.dad}/${test.editionId}/card?device=tv`, card, true);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  await api('PUT', `/api/console/saves/${test.dad}/${test.editionId}/card`, Buffer.alloc(128 * 1024, 8), true);
  const info = await api('GET', `/api/console/saves/${test.dad}/${test.editionId}`);
  assert.equal(info.body.card.size, 128 * 1024);
  const got = await api('GET', `/api/console/saves/${test.dad}/${test.editionId}/card`);
  assert.equal(got.body[0], 8);
  const none = await api('GET', `/api/console/saves/${test.kid}/${test.editionId}/state`);
  assert.equal(none.status, 404);
  const bad = await api('PUT', `/api/console/saves/${test.dad}/${test.editionId}/oops`, card, true);
  assert.equal(bad.status, 400);
});

test('BIOS upload checks the size', async () => {
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.alloc(512 * 1024, 1)]), 'SCPH5502.BIN');
  const ok = await api('POST', '/api/console/bios', fd, true);
  assert.equal(ok.body.saved[0].name, 'scph5502.bin');
  const fd2 = new FormData();
  fd2.append('files', new Blob([Buffer.alloc(1000)]), 'notabios.bin');
  const bad = await api('POST', '/api/console/bios', fd2, true);
  assert.equal(bad.status, 400);
  // a zip with a BIOS (and a note) inside
  const zdir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-'));
  fs.writeFileSync(path.join(zdir, 'Sony PlayStation SCPH-1002 BIOS v2.0 (1995-05-10)(Sony)(EU).bin'), Buffer.alloc(512 * 1024, 9));
  fs.writeFileSync(path.join(zdir, 'readme.txt'), 'hi');
  require('child_process').execFileSync('7z', ['a', path.join(zdir, 'b.zip'), path.join(zdir, '*.bin'), path.join(zdir, 'readme.txt')], { stdio: 'ignore' });
  const fd3 = new FormData();
  fd3.append('files', new Blob([fs.readFileSync(path.join(zdir, 'b.zip'))]), 'bios.zip');
  const z = await api('POST', '/api/console/bios', fd3, true);
  assert.equal(z.body.saved.length, 1);
  assert.equal(z.body.skipped.length, 1);
  await api('DELETE', '/api/console/bios/' + encodeURIComponent(z.body.saved[0].name));
  const made = await api('POST', '/api/console/keys', { name: 'tv' });
  const hbr = await fetch(base + '/api/console/heartbeat', { method: 'POST', headers: { authorization: `Bearer ${made.body.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ device: 'pretend', version: '0.1.0', status: { state: 'idle' } }) });
  const hb = { body: await hbr.json() };
  assert.equal(hb.body.device_name, 'tv', 'the key decides the name, not the console');
  assert.deepEqual(hb.body.bios, ['scph5502.bin']);
  assert.equal(hb.body.players.length, 2);
  const ov = await api('GET', '/api/console/overview');
  assert.equal(ov.body.devices[0].name, 'tv');
  assert.equal(ov.body.devices[0].online, true);
});

test('mini disc STL is a closed solid of the right size', async () => {
  const r = await api('GET', '/download/console/mini-disc.stl');
  const stl = r.body;
  const n = stl.readUInt32LE(80);
  assert.equal(stl.length, 84 + n * 50);
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  const edges = new Map();
  const key = (o) => [0, 1, 2].map((k) => stl.readFloatLE(o + k * 4).toFixed(3).replace(/^-(0\.0+)$/, '$1')).join(',');
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50 + 12;
    const v = [0, 1, 2].map((j) => key(o + j * 12));
    for (let j = 0; j < 3; j++) {
      const p = v[j].split(',').map(Number);
      min = min.map((m, k) => Math.min(m, p[k]));
      max = max.map((m, k) => Math.max(m, p[k]));
      const e = [v[j], v[(j + 1) % 3]].sort().join('|');
      edges.set(e, (edges.get(e) || 0) + 1);
    }
  }
  assert.ok(Math.abs(max[0] - min[0] - 80) < 0.01);
  assert.ok(Math.abs(max[2] - min[2] - 2.4) < 0.01);
  // watertight: every edge is shared by exactly two triangles
  assert.ok([...edges.values()].every((c) => c === 2));
});

test('label sheet is an A4 PDF', async () => {
  const r = await api('GET', `/download/console/labels.pdf?ed=${test.editionId},${test.editionId}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.subarray(0, 5).toString(), '%PDF-');
  assert.match(r.body.toString('latin1'), /MediaBox \[0 0 595\.\d+ 841\.\d+\]/);
  const none = await api('GET', '/download/console/labels.pdf?ed=');
  assert.equal(none.status, 400);
});

const as = (key) => async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};

test('a console key only opens what a console needs', async () => {
  const made = await api('POST', '/api/console/keys', { name: 'Attic' });
  assert.match(made.body.key, /^pk_/);
  const dev = as(made.body.key);
  assert.equal((await dev('POST', '/api/console/heartbeat', { version: '0.1.0', status: {} })).status, 200);
  assert.equal((await dev('GET', `/api/console/editions/${test.editionId}`)).status, 200);
  assert.equal((await dev('GET', '/api/console/bios')).status, 200);
  for (const [m, u] of [['GET', '/api/games'], ['DELETE', `/api/games/1`], ['GET', '/api/settings'], ['GET', '/api/console/overview'], ['GET', '/api/console/keys'], ['DELETE', `/api/console/saves/1/1/srm`], ['POST', '/api/console/keys']]) {
    assert.equal((await dev(m, u)).status, 403, `${m} ${u}`);
  }
  // the vault keeps no readable copy
  const list = await api('GET', '/api/console/keys');
  assert.ok(!JSON.stringify(list.body).includes(made.body.key));
  // a new key: the old one stops working
  const renewed = await api('POST', `/api/console/keys/${made.body.id}/renew`);
  const gone = await dev('POST', '/api/console/heartbeat', { status: {} });
  assert.equal(gone.status, 401);
  assert.equal(gone.body.code, 'revoked');
  assert.equal((await as(renewed.body.key)('POST', '/api/console/heartbeat', { status: {} })).status, 200);
  await api('DELETE', `/api/console/keys/${made.body.id}`);
  assert.equal((await as(renewed.body.key)('POST', '/api/console/heartbeat', { status: {} })).status, 401);
});

test('pairing: the TV’s code, typed in the vault, gives the console its key once', async () => {
  const anon = as('');
  const start = await anon('POST', '/api/pair/start', { name: 'Living room' });
  assert.equal(start.status, 200);
  assert.match(start.body.code, /^\d{6}$/);
  const poll = () => anon('GET', `/api/pair/${start.body.id}?secret=${start.body.secret}`);
  assert.equal((await poll()).body.status, 'waiting');
  assert.equal((await anon('GET', `/api/pair/${start.body.id}?secret=wrong`)).status, 403);
  assert.equal((await api('POST', '/api/console/pair', { code: '000000' === start.body.code ? '111111' : '000000' })).status, 404);
  const ok = await api('POST', '/api/console/pair', { code: start.body.code.slice(0, 3) + ' ' + start.body.code.slice(3) });
  assert.equal(ok.body.name, 'Living room');
  const done = await poll();
  assert.equal(done.body.status, 'done');
  assert.equal((await as(done.body.key)('POST', '/api/console/heartbeat', { status: {} })).status, 200);
  assert.equal((await poll()).body.status, 'expired', 'the key is handed out only once');
  // approving needs your password, not a console key
  assert.equal((await as(done.body.key)('POST', '/api/console/pair', { code: '123456' })).status, 403);
});

test('an older console using the API token gets its own key, and the token is replaced', async () => {
  const before = token;
  // a 0.3 console can't keep a key yet: it keeps working until it has updated itself
  const old = await api('POST', '/api/console/heartbeat', { device: 'Old Pi', version: '0.3.2', status: {} });
  assert.equal(old.status, 200);
  assert.equal(old.body.device_key, undefined);
  assert.equal((await api('GET', '/api/games')).status, 200);
  const r = await api('POST', '/api/console/heartbeat', { device: 'Old Pi', version: '0.4.0', status: {} });
  assert.match(r.body.device_key, /^pk_/);
  assert.equal(r.body.device_name, 'Old Pi');
  assert.equal((await api('GET', '/api/games')).status, 401, 'the old token no longer works');
  token = require('../lib/auth').apiToken();
  assert.notEqual(token, before);
  assert.equal((await api('GET', '/api/games')).status, 200);
});

test('wrong passwords: a pause after five tries', async () => {
  const login = (password) => fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
  for (let i = 0; i < 5; i++) assert.equal((await login('nope')).status, 401);
  assert.equal((await login('pw')).status, 429, 'even the right password waits');
});

test('scan addresses can’t leave the scans folder', async () => {
  for (const u of ['/media/scans/%2e%2e/vault.db', '/media/scans/..%2fdata/vault.db', '/media/scans/1/%2e%2e%2f%2e%2e%2fvault.db', '/media/scans/x/vault.db']) {
    assert.equal((await api('GET', u)).status, 404, u);
  }
});

test('the bin/cue download is a working zip', async () => {
  const r = await api('GET', `/download/edition/${test.editionId}/bincue`);
  assert.equal(r.status, 200);
  assert.equal(r.body.subarray(0, 2).toString(), 'PK');
  const f = path.join(tmp, 'dl.zip');
  fs.writeFileSync(f, r.body);
  const out = require('child_process').execFileSync('7z', ['l', f]).toString();
  assert.match(out, /\.cue/);
  assert.match(out, /\.bin/);
});

test('app keys: the Mac and phone apps only get what they need', async () => {
  // pair a phone the same way as a console: the app asks, you type its code
  const anon = as('');
  const start = await anon('POST', '/api/pair/start', { name: 'Pixel', kind: 'phone' });
  const ok = await api('POST', '/api/console/pair', { code: start.body.code });
  assert.equal(ok.body.kind, 'phone');
  const phoneKey = (await anon('GET', `/api/pair/${start.body.id}?secret=${start.body.secret}`)).body.key;
  const phone = as(phoneKey);
  assert.equal((await phone('GET', '/api/app/hello')).body.kind, 'phone');
  const col = await phone('GET', '/api/collection');
  assert.equal(col.status, 200);
  assert.ok(Array.isArray(col.body.editions));
  assert.ok('verified' in col.body.editions[0] && 'cover' in col.body.editions[0]);
  for (const [m, u] of [['POST', '/api/console/heartbeat'], ['POST', '/api/upload'], ['GET', '/api/games'], ['GET', `/download/edition/${test.editionId}/bincue`], ['GET', '/api/settings']]) {
    assert.equal((await phone(m, u)).status, 403, `phone ${m} ${u}`);
  }
  // the heart: a wanted release goes on the list and can come off again
  const w = await phone('POST', '/api/phone/wanted', { serial: 'SLES-99998', title: 'Test Wanted Game', region: 'PAL' });
  assert.equal(w.status, 200);
  assert.equal(w.body.wanted, true);
  const again = await phone('POST', '/api/phone/wanted', { serial: 'SLES-99998', title: 'Test Wanted Game' });
  assert.equal(again.body.editionId, w.body.editionId, 'no duplicates');
  assert.ok((await phone('GET', '/api/collection')).body.editions.some((e) => e.serial === 'SLES-99998' && !e.owned));
  assert.equal((await phone('DELETE', `/api/phone/wanted/${w.body.editionId}`)).status, 200);
  // something you own can't be taken off from the phone
  assert.equal((await phone('DELETE', `/api/phone/wanted/${test.editionId}`)).status, 409);

  // the Mac app
  const mac = await api('POST', '/api/console/keys', { name: 'MacBook' });
  assert.equal(mac.body.kind, 'console', 'keys made in the vault are console keys unless said otherwise');
  const s2 = await anon('POST', '/api/pair/start', { name: 'MacBook Pro', kind: 'mac' });
  await api('POST', '/api/console/pair', { code: s2.body.code });
  const macKey = (await anon('GET', `/api/pair/${s2.body.id}?secret=${s2.body.secret}`)).body.key;
  const m = as(macKey);
  assert.equal((await m('GET', '/api/app/hello')).body.kind, 'mac');
  assert.equal((await m('GET', '/api/collection')).status, 200);
  assert.equal((await m('GET', `/download/edition/${test.editionId}/bincue`)).status, 200);
  const named = await m('GET', '/api/ripper/serial/SLES_123.45');
  assert.equal(named.status, 200);
  assert.equal(named.body.serial, 'SLES-12345');
  for (const [mm, u] of [['POST', '/api/phone/wanted'], ['DELETE', '/api/games/1'], ['POST', '/api/console/heartbeat'], ['GET', '/api/settings']]) {
    assert.equal((await m(mm, u)).status, 403, `mac ${mm} ${u}`);
  }
  // app keys show under Settings, not among the consoles
  const ov = await api('GET', '/api/console/overview');
  assert.ok(!ov.body.keys.some((k) => k.kind !== 'console'));
});

test('barcodes: several per edition, taught by the phone, never stolen from another edition', async () => {
  const anon = as('');
  const start = await anon('POST', '/api/pair/start', { name: 'Pixel', kind: 'phone' });
  await api('POST', '/api/console/pair', { code: start.body.code });
  const phone = as((await anon('GET', `/api/pair/${start.body.id}?secret=${start.body.secret}`)).body.key);
  const ed = test.editionId;
  let r = await phone('POST', '/api/phone/barcode', { editionId: ed, barcode: '7 11719 82672 3' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.barcodes, ['711719826723']);
  // a second country's barcode on the same edition
  r = await phone('POST', '/api/phone/barcode', { editionId: ed, barcode: '0711719826730' });
  assert.equal(r.body.barcodes.length, 2);
  const col = await phone('GET', '/api/collection');
  assert.ok(col.body.editions.find((e) => e.id === ed).barcodes.includes('711719826723'));
  // the same code (UPC vs EAN, leading zero) can't go on another edition
  const other = await api('POST', `/api/games`, { title: 'Barcode Other Game' });
  const otherEd = (await api('GET', `/api/games/${other.body.id}`)).body.editions[0].id;
  r = await phone('POST', '/api/phone/barcode', { editionId: otherEd, barcode: '0711719826723' });
  assert.equal(r.status, 409);
  assert.equal((await phone('POST', '/api/phone/barcode', { editionId: otherEd, barcode: '12' })).status, 400);
  // by hand in the vault: replace the list
  r = await api('PUT', `/api/editions/${ed}/barcodes`, { barcodes: ['5017783123456', 'nonsense'] });
  assert.deepEqual(r.body.barcodes, ['5017783123456']);
  const g = await api('GET', `/api/games/${test.gameId || other.body.id}`);
  assert.equal(g.status, 200);
  // the library search finds a game by any of its barcodes
  const found = await api('GET', '/api/games?q=5017783123456');
  assert.ok(found.body.length >= 1);
  // phones can't edit the list wholesale
  assert.equal((await phone('PUT', `/api/editions/${ed}/barcodes`, { barcodes: [] })).status, 403);
});

test('a job can be followed to the end, and a failure says why', async () => {
  const store = require('../lib/db');
  const done = Number(store.run("INSERT INTO jobs(kind, title, status, progress, message, result) VALUES('import','t','done',1,'',?)", JSON.stringify({ gameId: 1 })).lastInsertRowid);
  const failed = Number(store.run("INSERT INTO jobs(kind, title, status, progress, message) VALUES('import','t','failed',0,'Missing file for a.cue: a.bin')").lastInsertRowid);
  token = require('../lib/auth').apiToken();
  const a = await api('GET', `/api/jobs/${done}`);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.status, 'done');
  assert.deepEqual(a.body.result, { gameId: 1 });
  const b = await api('GET', `/api/jobs/${failed}`);
  assert.equal(b.body.status, 'failed');
  assert.match(b.body.message, /Missing file/);
});

test('Add game by serial: lookup fills in the game, and a serial is added only once', async () => {
  const store = require('../lib/db');
  store.run("INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES('Disney''s The Little Mermaid II (Europe) (En,Fr,De,Es,It,Nl)', 'x.bin', 1, '0', '0', '0', 'SCES-03235')");
  store.run("INSERT OR REPLACE INTO psxdc_index(serial, region, title, langs, url) VALUES('SCES-03235', 'PAL', 'Little Mermaid II', 'E F G S I Du', 'x.html')");
  store.run("INSERT OR REPLACE INTO psxdc_pages(serial, url, data, fetched_at) VALUES('SCES-03235', 'x.html', ?, datetime('now'))",
    JSON.stringify({ title: 'Disney\'s The Little Mermaid II', commonTitle: 'Disney\'s The Little Mermaid II', year: 2000, genre: 'Action', developer: 'Blitz Games', publisher: 'Sony', languages: ['English'] }));
  const bad = await api('GET', '/api/lookup/serial/HELLO');
  assert.equal(bad.status, 400);
  const look = await api('GET', '/api/lookup/serial/sces_032.35');
  assert.equal(look.status, 200);
  assert.equal(look.body.serial, 'SCES-03235');
  assert.equal(look.body.found, true);
  assert.equal(look.body.title, 'Disney\'s The Little Mermaid II');
  assert.equal(look.body.region, 'PAL');
  assert.equal(look.body.year, 2000);
  assert.deepEqual(look.body.sources, ['Redump', 'PlayStation DataCenter']);
  assert.equal(look.body.existing, null);
  const add = await api('POST', '/api/games', { title: look.body.title, serial: 'SCES03235', year: 2000, developer: 'Blitz Games', franchise: 'Disney', wanted: true, region: look.body.region, languages: look.body.languages });
  assert.equal(add.status, 200);
  const ed = store.get('SELECT e.*, g.developer, g.year FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', add.body.editionId);
  assert.equal(ed.serial, 'SCES-03235');
  assert.equal(ed.owned, 0);
  assert.equal(ed.developer, 'Blitz Games');
  assert.equal(ed.year, 2000);
  const again = await api('GET', '/api/lookup/serial/SCES-03235');
  assert.equal(again.body.existing.gameId, add.body.id);
  const twice = await api('POST', '/api/games', { title: 'Something', serial: 'SCES-03235' });
  assert.equal(twice.status, 409);
  const unknown = await api('GET', '/api/lookup/serial/SLES-99999');
  assert.equal(unknown.body.found, false);
});
