'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'align-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const makeFixture = require('./make-fixture');
const store = require('../lib/db');
const { importSource } = require('../lib/importer');
const { hashFile } = require('../lib/hash');

const SECTOR = 2352;
/** Music: 2 s of silence (the pre-gap), then a tone that never repeats, then a little silence. */
function music(seconds, seed) {
  const b = Buffer.alloc(seconds * 75 * SECTOR);
  for (let i = 150 * SECTOR; i < b.length - 6000; i += 2) b.writeInt16LE(Math.round(Math.sin((i * (seed + 1)) / 97 + Math.sin(i / 3001)) * 9000), i);
  return b;
}
/** What a drive that reads `k` samples early gives for a track: the same music, moved. */
const early = (disc, start, len, k) => disc.subarray(start - k * 4, start - k * 4 + len);

test('music that slips by a different amount on every track is lined up, bit-perfect', async () => {
  const dir = path.join(tmp, 'src', 'Slip Game (Europe)');
  const fx = makeFixture(dir, { name: 'Slip Game (Europe)', serial: 'SLES_099.99' });
  const data = fs.readFileSync(fx.track1);
  const a2 = music(4, 1);
  const a3 = music(3, 2);
  // the true disc, as Redump has it
  const truth = Buffer.concat([data, a2, a3, Buffer.alloc(40000)]);
  const roms = [data, a2, a3].map((b, i) => ({ name: `Slip Game (Europe) (Track ${i + 1}).bin`, buf: b }));
  const crc = require('zlib').crc32;
  const crypto = require('crypto');
  for (const r of roms) store.run('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)', 'Slip Game (Europe)', r.name, r.buf.length, (crc(r.buf) >>> 0).toString(16).padStart(8, '0'), crypto.createHash('md5').update(r.buf).digest('hex'), crypto.createHash('sha1').update(r.buf).digest('hex'), 'SLES-09999');
  store.run("INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES('Slip Game (Europe)', 'Slip Game (Europe).cue', 1, '0', '0', '0', 'SLES-09999')");

  // our rip: the drive is 20 samples off on track 2 and 789 on track 3
  const s2 = data.length;
  const s3 = s2 + a2.length;
  const t2 = Buffer.from(early(truth, s2, a2.length, 20));
  const t3 = Buffer.from(early(truth, s3, a3.length, 789));
  fs.writeFileSync(fx.track2, t2);
  const track3 = path.join(dir, 'Slip Game (Europe) (Track 3).bin');
  fs.writeFileSync(track3, t3);
  fs.appendFileSync(fx.cue, `FILE "${path.basename(track3)}" BINARY\r\n  TRACK 03 AUDIO\r\n    INDEX 00 00:00:00\r\n    INDEX 01 00:02:00\r\n`);

  const rep = await importSource(dir);
  const dump = store.get('SELECT * FROM dumps WHERE id = ?', rep.discs[0].dumpId);
  assert.equal(dump.redump_name, 'Slip Game (Europe)');
  assert.equal(dump.verified, 1, JSON.stringify(store.all('SELECT number, matched FROM tracks WHERE dump_id = ?', dump.id)));
  const folder = path.join(require('../lib/config').mastersDir, dump.folder);
  assert.equal((await hashFile(path.join(folder, path.basename(track3)))).sha1, crypto.createHash('sha1').update(a3).digest('hex'));
  assert.ok(!fs.existsSync(path.join(folder, 'unaligned')), 'bit-perfect: no need to keep the old files');
  assert.match(fs.readFileSync(path.join(folder, dump.cue_file), 'latin1'), /TRACK 03 AUDIO\r\n    INDEX 00 00:00:00\r\n    INDEX 01 00:02:00/);
});

test('music that was misread stays marked as differing', async () => {
  const dir = path.join(tmp, 'src', 'Scratched (Europe)');
  const fx = makeFixture(dir, { name: 'Scratched (Europe)', serial: 'SLES_088.88', audioSeconds: 4 });
  const data = fs.readFileSync(fx.track1);
  const good = fs.readFileSync(fx.track2);
  const crc = require('zlib').crc32;
  const add = (rom, b) => store.run('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)', 'Scratched (Europe)', rom, b.length, (crc(b) >>> 0).toString(16).padStart(8, '0'), '', require('crypto').createHash('sha1').update(b).digest('hex'), 'SLES-08888');
  add('s (Track 1).bin', data);
  add('s (Track 2).bin', good);
  const bad = Buffer.from(good);
  bad.writeInt16LE(1234, 300000); // a misread sample
  fs.writeFileSync(fx.track2, bad);
  const rep = await importSource(dir);
  const dump = store.get('SELECT * FROM dumps WHERE id = ?', rep.discs[0].dumpId);
  assert.equal(dump.verified, 0);
  assert.deepEqual(store.all('SELECT matched FROM tracks WHERE dump_id = ? ORDER BY number', dump.id).map((t) => t.matched), [1, 0]);
  const r = await require('../lib/align').alignDump(dump.id);
  assert.equal(r.changed, false);
  assert.match(r.reason, /misread/);
});

test('a rip that matched nothing is found by its serial, and its music lined up', async () => {
  const dir = path.join(tmp, 'src', 'Serial Game (Europe)');
  const fx = makeFixture(dir, { name: 'Serial Game (Europe)', serial: 'SLES_077.77' });
  const data = fs.readFileSync(fx.track1);
  const a2 = music(4, 5);
  const truth = Buffer.concat([data, a2, Buffer.alloc(40000)]);
  const theirData = Buffer.from(data);
  theirData[theirData.length - 10] ^= 0xff; // their data track differs a little, like another pressing
  const crc = require('zlib').crc32;
  const sha = (b) => require('crypto').createHash('sha1').update(b).digest('hex');
  for (const [rom, b] of [['g (Track 1).bin', theirData], ['g (Track 2).bin', a2]]) store.run('INSERT INTO redump(game, rom, size, crc, md5, sha1, serial) VALUES(?,?,?,?,?,?,?)', 'Serial Game (Europe)', rom, b.length, (crc(b) >>> 0).toString(16).padStart(8, '0'), '', sha(b), 'SLES-07777');
  fs.writeFileSync(fx.track2, early(truth, data.length, a2.length, 669));
  const rep = await importSource(dir);
  const dump = store.get('SELECT * FROM dumps WHERE id = ?', rep.discs[0].dumpId);
  assert.equal(dump.redump_name, 'Serial Game (Europe)');
  assert.equal(dump.verified, 0);
  assert.deepEqual(store.all('SELECT matched FROM tracks WHERE dump_id = ? ORDER BY number', dump.id).map((t) => t.matched), [0, 1]);
  assert.ok(fs.existsSync(path.join(require('../lib/config').mastersDir, dump.folder, 'unaligned')), 'not bit-perfect: the original files are kept');
});
