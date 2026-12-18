'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const makeFixture = require('./make-fixture');
const store = require('../lib/db');
const { importSource } = require('../lib/importer');
const { parseDat } = require('../lib/redump');
const discs = require('../lib/discs');
const { hashFile } = require('../lib/hash');

test('imports a rip, matches Redump, groups by serial and builds CHD', async () => {
  const src = path.join(tmp, 'src', 'Some Rip');
  const fx = makeFixture(src, { name: 'Test Racing Tour (Europe) (En,De)' });
  // fake Redump DAT entry for this rip
  const h1 = await hashFile(fx.track1);
  const h2 = await hashFile(fx.track2);
  const dat = `<?xml version="1.0"?><datafile><game name="Walt Disney World Quest - Test Racing Tour (Europe) (En,Fr,De)"><category>Games</category><serial>SLES-02733</serial>
  <rom name="a (Track 1).bin" size="${h1.size}" crc="${h1.crc32}" md5="${h1.md5}" sha1="${h1.sha1}"/>
  <rom name="a (Track 2).bin" size="${h2.size}" crc="${h2.crc32}" md5="${h2.md5}" sha1="${h2.sha1}"/>
  <rom name="a.cue" size="1" crc="0" md5="0" sha1="0000"/></game></datafile>`;
  for (const g of parseDat(dat)) for (const r of g.roms) store.run('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)', g.game, r.name, r.size, r.crc, r.md5, r.sha1, g.serial);
  fs.writeFileSync(path.join(src, 'Test Racing Tour (Europe) (En,De).sbi'), Buffer.from('SBI\0'));

  const rep = await importSource(src);
  assert.equal(rep.discs.length, 1, JSON.stringify(rep));
  assert.equal(rep.discs[0].serial, 'SLES-02733');
  const game = store.get('SELECT * FROM games WHERE id = ?', rep.gameId);
  assert.equal(game.title, 'Walt Disney World Quest: Test Racing Tour');
  const ed = store.get('SELECT * FROM editions WHERE id = ?', rep.editionId);
  assert.equal(ed.region, 'PAL');
  assert.equal(ed.languages, 'En, Fr, De');
  const dump = store.get('SELECT * FROM dumps');
  assert.equal(dump.sbi_file, 'Test Racing Tour (Europe) (En,De).sbi');
  // the cue lists 3 roms in the DAT but a cue's sha1 never matches; tracks are what count
  assert.equal(store.get('SELECT COUNT(*) n FROM tracks WHERE matched = 1').n, 2);

  // re-import is recognised as the same disc
  const again = await importSource(src);
  assert.equal(again.discs[0].duplicate, true);
  assert.equal(again.editionId, rep.editionId);

  const chd = await discs.buildChd(dump.id);
  assert.ok(fs.statSync(chd).size > 0);
  const v = await discs.verifyDump(dump.id);
  assert.ok(v.ok);
});

test('imports a scan-only zip and attaches it to the matching game', async () => {
  const zip = '/mnt/user-data/uploads/54eaa0fd-Magical_Racing_Tour.zip';
  if (!fs.existsSync(zip)) return;
  // rename the existing test game so the zip name matches it
  store.run("UPDATE games SET title = 'Walt Disney World Quest: Magical Racing Tour'");
  const rep = await importSource(zip);
  assert.equal(rep.scans, 3, JSON.stringify(rep));
  assert.equal(rep.booklet, 32);
  const ed = store.get('SELECT * FROM editions WHERE id = ?', rep.editionId);
  assert.equal(ed.game_id, store.get('SELECT id FROM games').id);
  const kinds = store.all('SELECT kind, COUNT(*) n FROM scans GROUP BY kind').map((r) => `${r.kind}:${r.n}`).sort();
  assert.deepEqual(kinds, ['back:1', 'booklet_page:32', 'disc:1', 'front:1']);
  const pdf = path.join(process.env.DATA_DIR, 'scans', String(rep.editionId), 'booklet.pdf');
  assert.ok(fs.existsSync(pdf));
  const info = execFileSync('pdfinfo', [pdf]).toString();
  assert.match(info, /Pages:\s+32/);
  fs.copyFileSync(pdf, path.join(tmp, 'booklet-check.pdf'));
  console.log('TMP', tmp);
});

test('only tracks that really match Redump are marked; music off by an offset is not', async () => {
  const src = path.join(tmp, 'src', 'Offset Rip');
  const fx = makeFixture(src, { name: 'Offset Game (Europe)', serial: 'SLES_028.64', audioSeconds: 4 });
  const h1 = await hashFile(fx.track1);
  const h2 = await hashFile(fx.track2);
  // Redump has the same data track but a different music track (as a rip at the wrong read offset gives)
  store.run('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)', 'Offset Game (Europe)', 'o (Track 1).bin', h1.size, h1.crc32, h1.md5, h1.sha1, 'SLES-02864');
  store.run('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)', 'Offset Game (Europe)', 'o (Track 2).bin', h2.size, '0', '0', 'e674b300b0ea2659994817ccb6acee97066f987f', 'SLES-02864');
  const rep = await importSource(src);
  const dump = store.get('SELECT * FROM dumps WHERE id = ?', rep.discs[0].dumpId);
  assert.equal(dump.redump_name, 'Offset Game (Europe)');
  assert.equal(dump.verified, 0);
  const t = store.all('SELECT number, matched FROM tracks WHERE dump_id = ? ORDER BY number', dump.id);
  assert.deepEqual(t.map((x) => x.matched), [1, 0]);
  // a later re-check keeps it that way
  require('../lib/settings').rematchAll();
  assert.deepEqual(store.all('SELECT matched FROM tracks WHERE dump_id = ? ORDER BY number', dump.id).map((x) => x.matched), [1, 0]);
});
