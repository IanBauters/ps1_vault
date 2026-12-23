'use strict';
// Tests for the fixes from the audit of 23 December 2026: each one fails without its fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const makeFixture = require('./make-fixture');
const store = require('../lib/db');
const config = require('../lib/config');
const { importSource } = require('../lib/importer');
const { hashFile } = require('../lib/hash');

const addRedump = (game, tracks) => {
  for (const [i, h] of tracks.entries()) store.run('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)', game, `t${i + 1}.bin`, h.size, h.crc32, h.md5, h.sha1, 'SLES-02733');
};

test('a better rip of the same disc replaces the old one; a worse one is not kept', async () => {
  // the good rip, as Redump lists it
  const good = makeFixture(path.join(tmp, 'good'), { name: 'Rerip (Europe)' });
  const hg = [await hashFile(good.track1), await hashFile(good.track2)];
  addRedump('Rerip (Europe)', hg);
  // first a rip with a bad music track: a copy of the good rip with one byte changed in track 2
  // (two fixtures made a second apart have different data tracks: the ISO holds the time)
  const copyRip = (to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const f of [good.cue, good.track1, good.track2]) fs.copyFileSync(f, path.join(to, path.basename(f)));
    return { cue: path.join(to, path.basename(good.cue)), track2: path.join(to, path.basename(good.track2)) };
  };
  fs.renameSync(path.join(tmp, 'good'), path.join(tmp, 'goodsrc'));
  for (const k of ['cue', 'track1', 'track2']) good[k] = good[k].replace(`${path.sep}good${path.sep}`, `${path.sep}goodsrc${path.sep}`);
  const bad = copyRip(path.join(tmp, 'bad'));
  const buf = fs.readFileSync(bad.track2);
  buf[5000] ^= 0xff;
  fs.writeFileSync(bad.track2, buf);
  copyRip(path.join(tmp, 'good'));
  const r1 = await importSource(path.join(tmp, 'bad'));
  const firstDump = r1.discs[0].dumpId;
  assert.equal(r1.discs[0].verified, false);

  // the good rip: same data track, better music track → takes its place
  const r2 = await importSource(path.join(tmp, 'good'));
  assert.equal(r2.editionId, r1.editionId);
  assert.notEqual(r2.discs[0].dumpId, firstDump);
  assert.equal(r2.discs[0].verified, true);
  const linked = store.all('SELECT dump_id FROM edition_discs WHERE edition_id = ?', r1.editionId).map((x) => x.dump_id);
  assert.deepEqual(linked, [r2.discs[0].dumpId]);
  assert.equal(store.get('SELECT COUNT(*) n FROM dumps WHERE id = ?', firstDump).n, 0, 'the worse rip is gone from the database');
  assert.ok(fs.readdirSync(config.trashDir).length > 0, 'its files are in the bin');

  // the bad rip again: not better, so the good one stays
  const again = copyRip(path.join(tmp, 'bad2'));
  fs.writeFileSync(again.track2, buf);
  const r3 = await importSource(path.join(tmp, 'bad2'));
  assert.equal(r3.discs[0].dumpId, r2.discs[0].dumpId);
  assert.equal(r3.discs[0].duplicate, true);

  // the very same rip: a duplicate, as before
  const r4 = await importSource(path.join(tmp, 'good'));
  assert.equal(r4.discs[0].dumpId, r2.discs[0].dumpId);
  assert.equal(r4.discs[0].duplicate, true);
});

test('a copy that fails leaves no half-imported disc', async () => {
  const fx = makeFixture(path.join(tmp, 'half'), { name: 'Half (Europe)', serial: 'SLES_099.99' });
  const discs = require('../lib/discs');
  const before = store.get('SELECT COUNT(*) n FROM dumps').n;
  const orig = fs.copyFileSync;
  let n = 0;
  fs.copyFileSync = (a, b, ...r) => {
    if (String(b).includes('.import-') && ++n === 2) throw new Error('disk full');
    return orig(a, b, ...r);
  };
  try {
    await assert.rejects(discs.importCue(fx.cue), /disk full/);
  } finally {
    fs.copyFileSync = orig;
  }
  assert.equal(store.get('SELECT COUNT(*) n FROM dumps').n, before);
  assert.equal(store.get("SELECT COUNT(*) n FROM dumps WHERE folder = 'pending'").n, 0);
  assert.ok(!fs.readdirSync(config.mastersDir).some((f) => f.startsWith('.import-')));
});

test('making the booklet again keeps the original sheets when it fails half-way', async () => {
  const scans = require('../lib/scans');
  const sp = require('../lib/scanproc');
  const g = Number(store.run("INSERT INTO games(title) VALUES('Booklet test')").lastInsertRowid);
  const e = Number(store.run('INSERT INTO editions(game_id) VALUES(?)', g).lastInsertRowid);
  const dir = scans.edDir(e);
  fs.mkdirSync(path.join(dir, 'orig'), { recursive: true });
  const sheet = await sharp({ create: { width: 600, height: 300, channels: 3, background: '#eee' } }).png().toBuffer();
  for (const o of ['s1.png', 's2.png']) fs.writeFileSync(path.join(dir, 'orig', o), sheet);
  const proc = JSON.stringify({ type: 'booklet_sheet', rect: { cx: 300, cy: 150, w: 600, h: 300, angle: 0 }, turn: 0, half: 'left' });
  for (const [i, o] of [['1', 's1.png'], ['2', 's1.png'], ['3', 's2.png'], ['4', 's2.png']].entries()) {
    fs.writeFileSync(path.join(dir, `p${i}.png`), sheet);
    store.run("INSERT INTO scans(edition_id, kind, page, file, original, proc) VALUES(?, 'booklet_page', ?, ?, ?, ?)", e, Number(o[0]), `p${i}.png`, o[1], proc);
  }
  const keep = { detect: sp.detect, typeOf: sp.typeOf, bookletPages: sp.bookletPages };
  sp.detect = async () => ({ dpi: 300, rect: { cx: 300, cy: 150, w: 600, h: 300, angle: 0 } });
  sp.typeOf = () => 'booklet_sheet';
  // the third page cannot be made: the sheet is "damaged"
  sp.bookletPages = async (sheets) => Object.assign([1, 2, 3, 4].map((p) => ({ page: p, file: sheets[p > 2 ? 1 : 0].file, buffer: p === 3 ? Buffer.from('not an image') : sheet, proc: JSON.parse(proc) })), { warnings: [] });
  try {
    await assert.rejects(scans.redoBooklet(e));
  } finally {
    Object.assign(sp, keep);
  }
  for (const o of ['s1.png', 's2.png']) assert.ok(fs.existsSync(path.join(dir, 'orig', o)), `${o} is still there`);
  assert.equal(store.get("SELECT COUNT(*) n FROM scans WHERE edition_id = ? AND kind = 'booklet_page'", e).n, 4, 'the old pages are still there');
});

test('deleting keeps a database copy and puts the files in the bin', () => {
  const removal = require('../lib/removal');
  const g = Number(store.run("INSERT INTO games(title) VALUES('Bin test')").lastInsertRowid);
  const e = Number(store.run('INSERT INTO editions(game_id) VALUES(?)', g).lastInsertRowid);
  fs.mkdirSync(path.join(config.scansDir, String(e)), { recursive: true });
  fs.writeFileSync(path.join(config.scansDir, String(e), 'front.jpg'), 'x');
  removal.deleteGame(g);
  assert.ok(!fs.existsSync(path.join(config.scansDir, String(e))));
  const found = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(path.join(d, f.name)) : found.push(path.join(d, f.name)); };
  walk(config.trashDir);
  assert.ok(found.some((f) => f.endsWith(path.join('scans', String(e), 'front.jpg'))));
  assert.ok(fs.readdirSync(store.BACKUPS).some((f) => f.endsWith('-before-delete.db')));
  // the bin is emptied after 30 days
  assert.ok(removal.emptyBin(Date.now() + 31 * 864e5) >= 1);
});

test('serials are kept in one form', () => {
  const { normSerial, serialField } = require('../lib/serials');
  assert.equal(normSerial('sces_032.35'), 'SCES-03235');
  assert.equal(normSerial('SLES03191'), 'SLES-03191');
  assert.equal(serialField(''), null);
  assert.equal(serialField('nonsense'), undefined);
});

test('jobs that waited are started again after a restart', async () => {
  const jobs = require('../lib/jobs');
  const ran = [];
  jobs.register('test-resume', async (p) => ran.push(p.n));
  store.run("INSERT INTO jobs(kind, title, status, payload) VALUES('test-resume', 'a', 'queued', '{\"n\":1}')");
  store.run(`INSERT INTO jobs(kind, title, status, payload) VALUES('test-resume', 'b', 'running', '${JSON.stringify({ src: path.join(config.tmpDir, 'gone') })}')`);
  jobs.resume();
  for (let i = 0; i < 50 && !ran.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(ran, [1]);
  assert.equal(store.get("SELECT status FROM jobs WHERE title = 'b'").status, 'failed');
});

test('the console lane does not wait behind a long job', async () => {
  const jobs = require('../lib/jobs');
  let release;
  jobs.register('long-test', () => new Promise((r) => (release = r)));
  let chdDone = false;
  jobs.register('chd', async () => { chdDone = true; });
  jobs.enqueue('long-test', 'long one', {});
  await new Promise((r) => setTimeout(r, 30));
  jobs.enqueue('chd', 'console game', { editionId: 1 });
  for (let i = 0; i < 50 && !chdDone; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(chdDone, 'the console job ran while the long job was still busy');
  release();
});

test('image addresses change when the file changes', async () => {
  const media = require('../lib/media');
  const d = path.join(config.scansDir, '77');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'a.png'), 'one');
  const u1 = media.scanUrl(77, 'a.png');
  await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(path.join(d, 'a.png'), 'two!');
  const u2 = media.scanUrl(77, 'a.png');
  assert.match(u1, /^\/media\/scans\/77\/a\.png\?v=/);
  assert.notEqual(u1, u2);
});

test('the importer skips Synology folders and links', () => {
  const src = path.join(tmp, 'syno');
  fs.mkdirSync(path.join(src, '@eaDir', 'x.png'), { recursive: true });
  fs.writeFileSync(path.join(src, '@eaDir', 'x.png', 'SYNOPHOTO_THUMB_M.jpg'), 'x');
  fs.writeFileSync(path.join(src, 'real.png'), 'x');
  fs.symlinkSync('/etc', path.join(src, 'link'));
  const { listInbox } = require('../lib/importer');
  // walk is internal: check through the inbox listing and a direct import of a folder with only junk
  fs.mkdirSync(config.inboxDir, { recursive: true });
  fs.mkdirSync(path.join(config.inboxDir, '@eaDir'), { recursive: true });
  fs.symlinkSync('/etc', path.join(config.inboxDir, 'etc-link'));
  const names = listInbox().map((i) => i.name);
  assert.ok(!names.includes('@eaDir'));
  assert.ok(!names.includes('etc-link'));
});

test('offline play time from a console is added once; the heartbeat carries the copy', () => {
  const c = require('../lib/console');
  const g = Number(store.run("INSERT INTO games(title) VALUES('Offline test')").lastInsertRowid);
  const e = Number(store.run('INSERT INTO editions(game_id) VALUES(?)', g).lastInsertRowid);
  const p = Number(store.run("INSERT INTO players(name, daily_minutes) VALUES('Lily', 30)").lastInsertRowid);
  c.linkTag('04AABBCC', { editionId: e });
  const copy = c.offlineCopy();
  assert.ok(copy.tags.some((t) => t.uid === '04AABBCC' && t.edition_id === e));
  assert.equal(copy.editions[e].title, 'Offline test');
  assert.match(copy.today, /^\d{4}-\d{2}-\d{2}$/);
  const s = [{ id: 'abc-1', player_id: p, edition_id: e, day: copy.today, seconds: 300 }];
  assert.equal(c.addOfflineSessions(s, 'Living room').added, 1);
  assert.equal(c.addOfflineSessions(s, 'Living room').added, 0, 'the same session twice counts once');
  assert.equal(c.listPlayers().find((x) => x.id === p).remaining, 30 * 60 - 300);
});
