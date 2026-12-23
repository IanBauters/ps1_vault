'use strict';
// Saves made on the console are never lost when the vault cannot be reached.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Player } = require('../lib/player');

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saves-'));
  const paths = { games: path.join(dir, 'games'), saves: path.join(dir, 'saves'), system: path.join(dir, 'system'), retroarch: path.join(dir, 'ra') };
  const remote = {}; // key -> Buffer
  const vault = {
    up: true,
    async saveInfo(p, e) {
      if (!this.up) throw new Error('fetch failed');
      const o = {};
      for (const k of ['card', 'state']) if (remote[`${p}/${e}/${k}`]) o[k] = { sha1: sha1(remote[`${p}/${e}/${k}`]) };
      return o;
    },
    async putSave(p, e, k, buf) { if (!this.up) throw new Error('fetch failed'); remote[`${p}/${e}/${k}`] = Buffer.from(buf); },
    async download(url, dest) {
      if (!this.up) throw new Error('fetch failed');
      const [, , , , p, e, k] = url.split('/');
      const b = remote[`${p}/${e}/${k}`];
      if (!b) return false;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, b);
      return true;
    },
  };
  const emu = new EventEmitter();
  const player = new Player({ vault, emulator: emu, screen: { show() {}, pause() {}, resume() {} }, paths, log: { log() {}, warn() {} } });
  player.retryMs = 0;
  const dirs = player.saveDirs(1);
  fs.mkdirSync(dirs.saves, { recursive: true });
  fs.mkdirSync(dirs.states, { recursive: true });
  const local = { card: path.join(dirs.saves, 'ed7.srm'), state: path.join(dirs.states, 'ed7.state.auto') };
  return { player, vault, remote, local, paths };
}

test('a save that could not be sent is kept, and sent later, never overwritten by the older vault save', async () => {
  const { player, vault, remote, local } = setup();
  remote['1/7/card'] = Buffer.from('old');
  await player.syncSaves(1, 7, local);
  assert.equal(fs.readFileSync(local.card, 'utf8'), 'old');

  // play: the card changes, then Wi-Fi is gone while the save is sent
  fs.writeFileSync(local.card, 'new');
  vault.up = false;
  player.retryMs = 0;
  await player.uploadSaves({ player: 1, edition: { id: 7 }, local });
  assert.equal(remote['1/7/card'].toString(), 'old');

  // the next start with the vault back: the newer local save wins and goes up
  vault.up = true;
  await player.syncSaves(1, 7, local);
  assert.equal(fs.readFileSync(local.card, 'utf8'), 'new');
  assert.equal(remote['1/7/card'].toString(), 'new');
});

test('a waiting save is sent with the next heartbeat', async () => {
  const { player, vault, remote, local } = setup();
  remote['1/7/card'] = Buffer.from('old');
  await player.syncSaves(1, 7, local);
  fs.writeFileSync(local.card, 'new');
  vault.up = false;
  await player.uploadSaves({ player: 1, edition: { id: 7 }, local });
  vault.up = true;
  assert.equal(await player.flushSaves(), 1);
  assert.equal(remote['1/7/card'].toString(), 'new');
});

test('a local save the vault has no copy of is not deleted when it was never sent', async () => {
  const { player, vault, remote, local } = setup();
  await player.syncSaves(1, 7, local); // nothing anywhere
  fs.writeFileSync(local.card, 'first save');
  vault.up = false;
  await player.uploadSaves({ player: 1, edition: { id: 7 }, local });
  vault.up = true;
  await player.syncSaves(1, 7, local);
  assert.equal(fs.readFileSync(local.card, 'utf8'), 'first save');
  assert.equal(remote['1/7/card'].toString(), 'first save');
});

test('a save deleted in the vault is set aside on the console, not destroyed', async () => {
  const { player, remote, local } = setup();
  remote['1/7/card'] = Buffer.from('x');
  await player.syncSaves(1, 7, local);
  delete remote['1/7/card'];
  await player.syncSaves(1, 7, local);
  assert.ok(!fs.existsSync(local.card));
  assert.ok(fs.readdirSync(path.dirname(local.card)).some((f) => f.startsWith('ed7.srm.removed-')));
});
