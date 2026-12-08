'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const makeFixture = require('./make-fixture');
const { parseCue, mergeBins, absoluteTracks, mergedCueText } = require('../lib/cue');
const { readSystemCnf } = require('../lib/iso');
const { writePbp, buildToc } = require('../lib/pbp/writer');
const { readPbp, extractDisc } = require('../lib/pbp/reader');

const sha1 = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

test('cue, serial, merge and PBP round trip', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbp-'));
  const fx = makeFixture(dir);
  const cue = parseCue(fx.cue);
  assert.equal(cue.files.length, 2);
  assert.equal(readSystemCnf(fx.track1).serial, 'SLES-02733');

  const merged = path.join(dir, 'merged.bin');
  await mergeBins(cue, merged);
  const mergedCuePath = path.join(dir, 'merged.cue');
  fs.writeFileSync(mergedCuePath, mergedCueText(cue, 'merged.bin'));
  const mcue = parseCue(mergedCuePath);
  const { tracks } = absoluteTracks(mcue);
  assert.equal(tracks.length, 2);
  assert.equal(tracks[1].type, 'AUDIO');
  const t1Frames = fs.statSync(fx.track1).size / 2352;
  assert.equal(tracks[1].indexes[1], t1Frames + 150);

  const toc = buildToc(tracks, fs.statSync(merged).size);
  assert.equal(toc.length, 50);
  assert.equal(toc[0], 0x41);
  assert.equal(toc[40], 0x01);

  const fake = (n) => Buffer.alloc(n, 0xaa);
  const out = path.join(dir, 'EBOOT.PBP');
  writePbp(out, {
    discs: [{ cue: mcue, bin: merged, gameId: 'SLES02733', title: 'Test Game' }],
    title: 'Test Game',
    gameId: 'SLES02733',
    res: { icon0: fake(100), pic1: fake(200), dataPsp: fake(19002), boot: fake(300), pgd: fake(4976) },
  });
  const info = readPbp(out);
  assert.equal(info.sfo.DISC_ID, 'SLES02733');
  assert.equal(info.sfo.TITLE, 'Test Game');
  assert.equal(info.sfo.CATEGORY, 'ME');
  assert.equal(info.discs.length, 1);
  const fd = fs.openSync(out, 'r');
  const back = path.join(dir, 'back.bin');
  const meta = extractDisc(fd, info.discs[0], back);
  fs.closeSync(fd);
  assert.equal(meta.gameId, 'SLES02733');
  assert.equal(meta.title, 'Test Game');
  const orig = fs.readFileSync(merged);
  const got = fs.readFileSync(back).subarray(0, orig.length);
  assert.ok(orig.equals(got), 'extracted disc matches the original');
  // PSAR must start on a 64 KiB boundary and STARTDAT must follow the disc
  assert.equal(info.offsets[7] % 0x10000, 0);
  assert.ok(fs.readFileSync(out).includes(Buffer.from('STARTDAT')));
});

test('multi-disc PBP round trip', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbpm-'));
  const discs = [];
  for (const n of [1, 2]) {
    const fx = makeFixture(path.join(dir, `d${n}`), { serial: n === 1 ? 'SLES_123.45' : 'SLES_223.45', name: `Game (Disc ${n})` });
    const cue = parseCue(fx.cue);
    const bin = path.join(dir, `d${n}.bin`);
    await mergeBins(cue, bin);
    const cp = path.join(dir, `d${n}.cue`);
    fs.writeFileSync(cp, mergedCueText(cue, `d${n}.bin`));
    discs.push({ cue: parseCue(cp), bin, gameId: n === 1 ? 'SLES12345' : 'SLES22345', title: 'Game' });
  }
  const out = path.join(dir, 'EBOOT.PBP');
  const fake = (n) => Buffer.alloc(n, 0xbb);
  writePbp(out, { discs, title: 'Game', gameId: 'SLES12345', res: { icon0: fake(10), dataPsp: fake(100), boot: fake(10), pgd: fake(10) } });
  const info = readPbp(out);
  assert.equal(info.discs.length, 2);
  const fd = fs.openSync(out, 'r');
  for (let i = 0; i < 2; i++) {
    const b = path.join(dir, `back${i}.bin`);
    const meta = extractDisc(fd, info.discs[i], b);
    assert.equal(meta.gameId, discs[i].gameId);
    const orig = fs.readFileSync(discs[i].bin);
    assert.ok(orig.equals(fs.readFileSync(b).subarray(0, orig.length)));
  }
  fs.closeSync(fd);
});
