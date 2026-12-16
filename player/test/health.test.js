'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Health, decodeThrottled } = require('../lib/health');

const quiet = { log() {}, warn() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'health-'));

test('decodes the firmware power bits', () => {
  assert.strictEqual(decodeThrottled(0x0).low_now, false);
  const d = decodeThrottled(0x50005);
  assert.ok(d.low_now && d.throttled_now && d.low_seen && d.throttled_seen);
  assert.strictEqual(d.raw, '0x50005');
  assert.strictEqual(decodeThrottled(0x10000).low_now, false);
  assert.strictEqual(decodeThrottled(0x10000).low_seen, true);
});

test('a reboot without a clean stop is reported as sudden, and the clock is put back', async () => {
  const dir = tmp();
  const future = Date.now() + 5 * 86400000;
  fs.writeFileSync(path.join(dir, 'health.json'), JSON.stringify({ boot_id: 'old', started: future - 60000, alive: future, clean: false, power: decodeThrottled(0x50005), events: [] }));
  let setTo = null;
  const h = new Health({ dir, bootId: 'new', readPower: async () => decodeThrottled(0), setClock: async (ms) => { setTo = ms; return true; }, log: quiet });
  await h.start();
  h.stop();
  assert.strictEqual(h.previous.ended, 'sudden');
  assert.ok(setTo > future, 'clock set to after the last known time');
  assert.strictEqual(h.summary().previous_end, 'sudden');
  assert.match(fs.readFileSync(path.join(dir, 'health.txt'), 'utf8'), /SUDDENLY/);
});

test('a clean stop is remembered, and the clock is left alone when it is already later', async () => {
  const dir = tmp();
  let setCalls = 0;
  const mk = (boot) => new Health({ dir, bootId: boot, readPower: async () => decodeThrottled(0), setClock: async () => { setCalls++; return true; }, log: quiet });
  const a = await mk('one').start();
  a.stop();
  const b = await mk('two').start();
  b.stop();
  assert.strictEqual(b.previous.ended, 'clean');
  assert.strictEqual(setCalls, 0);
});

test('an app crash in the same boot is told apart from a power cut', async () => {
  const dir = tmp();
  const mk = () => new Health({ dir, bootId: 'same', readPower: async () => decodeThrottled(0), setClock: async () => true, log: quiet });
  const a = await mk().start();
  clearInterval(a.timer); // crashes: no clean stop
  const b = await mk().start();
  b.stop();
  assert.strictEqual(b.previous.ended, 'app restart');
});

test('low voltage is noted once and shows in the summary', async () => {
  const dir = tmp();
  let v = 0;
  const warns = [];
  const h = new Health({ dir, bootId: 'x', readPower: async () => decodeThrottled(v), setClock: async () => true, log: { log() {}, warn: (m) => warns.push(m) } });
  await h.start();
  assert.strictEqual(h.summary().power, 'ok');
  v = 0x50005;
  await h.check();
  await h.check();
  assert.strictEqual(h.summary().power, 'low');
  v = 0x50000;
  await h.check();
  h.stop();
  assert.strictEqual(h.summary().power, 'dipped');
  assert.strictEqual(warns.filter((w) => /low voltage/.test(w)).length, 1);
  assert.ok(h.summary().last_low);
});
