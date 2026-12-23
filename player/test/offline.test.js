'use strict';
// Offline mode: games on the SD card play without the vault; play time and saves go up later.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

process.env.PS1CONSOLE_INTRO_MARK = path.join(os.tmpdir(), `intro-mark-${process.pid}`);
fs.writeFileSync(process.env.PS1CONSOLE_INTRO_MARK, 'skip');
const { Player } = require('../lib/player');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-'));
  const paths = { games: path.join(dir, 'games'), saves: path.join(dir, 'saves'), system: path.join(dir, 'system'), retroarch: path.join(dir, 'ra') };
  const sent = { sessions: [], ticks: [] };
  const down = () => Object.assign(new Error('Can’t reach the vault'), { code: 'unreachable' });
  const vault = {
    up: true,
    keepAll: false,
    async heartbeat() {
      if (!this.up) throw down();
      return {
        players: [{ id: 1, name: 'Lily', daily_minutes: 30, remaining: 600 }],
        settings: { default_player: 1, reset_minutes: 10, intro: false },
        bios: [], bios_info: [], keep_all: this.keepAll,
        offline: { today: today(), tz: 'Europe/Brussels', tags: [{ uid: '04AABBCC', edition_id: 5, player_id: null }, { uid: '04DDEEFF', edition_id: 6, player_id: null }], editions: {
          5: { id: 5, title: 'Tarzan', discs: [{ no: 1, dump_id: 9, size: 4, sbi: false }] },
          6: { id: 6, title: 'Hercules', discs: [{ no: 1, dump_id: 10, size: 4, sbi: false }] },
        } },
      };
    },
    async scan() { if (!this.up) throw down(); throw new Error('not used'); },
    async startSession() { if (!this.up) throw down(); return { allowed: true, session: 1, remaining: 600 }; },
    async tick(session, seconds) { if (!this.up) throw down(); sent.ticks.push({ session, seconds }); return { session, remaining: 0 }; },
    async offlineSessions(list) { if (!this.up) throw down(); sent.sessions.push(...list); return { added: list.length }; },
    async saveInfo() { if (!this.up) throw down(); return {}; },
    async putSave() { if (!this.up) throw down(); },
    async discs() { if (!this.up) throw down(); return { discs: [{ no: 1, dump_id: 10, size: 4, ready: true }] }; },
    async download(url, dest) { if (!this.up) throw down(); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, 'chd!'); return true; },
  };
  const emu = new EventEmitter();
  emu.running = false;
  emu.started = [];
  emu.start = async (content) => { emu.running = true; emu.started.push(content); };
  emu.stop = async () => { emu.running = false; };
  emu.message = async () => {};
  const shown = [];
  const screen = { show: async (sc) => shown.push(sc), pause() {}, resume() {} };
  const player = new Player({ vault, emulator: emu, screen, paths, log: { log() {}, warn() {}, error() {} } });
  player.retryMs = 0;
  return { player, vault, emu, shown, sent, paths };
}

test('a game on the SD card plays without the vault, and its play time is sent later', async () => {
  const { player, vault, emu, shown, sent, paths } = setup();
  await player.heartbeat();
  assert.ok(player.hasCopy());
  fs.writeFileSync(path.join(paths.games, 'd9.chd'), 'chd!'); // played once at home

  vault.up = false;
  await player.heartbeat().catch(() => player.goOffline());
  assert.equal(shown.at(-1).kind, 'idle');
  assert.match(shown.at(-1).offline, /play as usual/);

  // a new start without the vault: the players come from the copy
  const again = new Player({ vault, emulator: emu, screen: { show: async (sc) => shown.push(sc), pause() {}, resume() {} }, paths, log: { log() {}, warn() {}, error() {} } });
  assert.equal(again.who, 1);
  assert.equal(again.remainingOffline(1), 600);

  await player.onTag('04:AA:BB:CC');
  assert.equal(player.state, 'playing');
  assert.equal(emu.started.length, 1);
  assert.equal(player.game.remaining, 600);
  // two minutes later the disc is lifted
  player.game.startedAt -= 120000;
  await player.onRemoved('04:AA:BB:CC');
  assert.equal(player.game, null);
  const rec = player.sessions().find((x) => x.edition_id === 5);
  assert.ok(rec.seconds >= 119 && rec.seconds <= 121, String(rec.seconds));
  assert.ok(Math.abs(player.remainingOffline(1) - 480) <= 1);

  // a game that was never copied to the card
  await player.onTag('04DDEEFF');
  assert.equal(shown.at(-1).kind, 'notoncard');
  assert.match(shown.at(-1).line, /not on the console yet/);
  await player.onRemoved('04DDEEFF');

  // the vault is back: the play time goes up once, and is not counted twice
  vault.up = true;
  await player.heartbeat();
  assert.equal(sent.sessions.length, 1);
  assert.equal(sent.sessions[0].edition_id, 5);
  assert.equal(sent.sessions[0].day, today());
  await player.heartbeat();
  assert.equal(sent.sessions.length, 1);
  assert.equal(player.offline, false);
});

test('the time limit holds without the vault', async () => {
  const { player, vault, paths } = setup();
  await player.heartbeat();
  fs.writeFileSync(path.join(paths.games, 'd9.chd'), 'chd!');
  vault.up = false;
  player.goOffline();
  // 600 s left: play 600 s offline, then nothing is left
  player.sessions().push({ id: 'x', player_id: 1, edition_id: 5, day: today(), seconds: 600 });
  assert.equal(player.remainingOffline(1), 0);
  await player.onTag('04AABBCC');
  assert.equal(player.state, 'timesup');
});

test('the last minutes of a game are kept when the vault goes away during it', async () => {
  const { player, vault, sent, paths } = setup();
  await player.heartbeat();
  fs.writeFileSync(path.join(paths.games, 'd9.chd'), 'chd!');
  // online start (scan from the vault, here faked through the copy)
  vault.scan = async () => ({ ...player.resolveOffline('04AABBCC'), offline: false });
  await player.onTag('04AABBCC');
  assert.equal(player.state, 'playing');
  assert.equal(player.game.session, 1);
  vault.up = false;
  player.game.startedAt -= 90000;
  await player.onRemoved('04AABBCC');
  vault.up = true;
  await player.heartbeat();
  const t = sent.ticks.find((x) => x.session === 1);
  assert.ok(t && t.seconds >= 89, JSON.stringify(sent.ticks));
});

test('Copy all games copies every game with a disc', async () => {
  const { player, vault, paths } = setup();
  vault.keepAll = true;
  await player.heartbeat();
  await player.queue; // the copy runs after the heartbeat, while nobody plays
  for (let i = 0; i < 50 && !fs.existsSync(path.join(paths.games, 'd10.chd')); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fs.existsSync(path.join(paths.games, 'd10.chd')));
  assert.equal(player.status().offline.on_card, 1, 'the vault only offered disc 10 in this fake');
});
