'use strict';
// The whole console against a real vault: fake NFC reader, fake RetroArch, real saves and play time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..', '..', 'server');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps1console-'));
const vaultEnv = { ...process.env, DATA_DIR: path.join(tmp, 'vault'), INBOX_DIR: path.join(tmp, 'inbox'), PORT: '18094', VAULT_PASSWORD: 'pw', PLAYER_DIR: path.join(__dirname, '..') };
const base = 'http://127.0.0.1:18094';
// the power-on intro plays once per boot: the tests choose when, and keep it short
process.env.PS1CONSOLE_INTRO_MARK = path.join(tmp, 'intro-done');
process.env.PS1CONSOLE_INTRO_MS = '200';
fs.writeFileSync(process.env.PS1CONSOLE_INTRO_MARK, 'skip');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000, what = 'condition') => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(50);
  }
};

let server;
let key;
let editionId;
const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return r.headers.get('content-type')?.includes('json') ? r.json() : Buffer.from(await r.arrayBuffer());
};

test.before(async () => {
  // a vault with one ripped game in it
  fs.mkdirSync(path.join(vaultEnv.DATA_DIR, 'tmp'), { recursive: true });
  const prep = `
    process.env.DATA_DIR=${JSON.stringify(vaultEnv.DATA_DIR)}; process.env.INBOX_DIR=${JSON.stringify(vaultEnv.INBOX_DIR)};
    const mk=require(${JSON.stringify(path.join(SERVER, 'test', 'make-fixture'))});
    mk(${JSON.stringify(path.join(tmp, 'rip'))},{name:'Tarzan (Europe)'});
    require(${JSON.stringify(path.join(SERVER, 'lib', 'db'))}).setting('psxdc_auto','0');
    require(${JSON.stringify(path.join(SERVER, 'lib', 'importer'))}).importSource(${JSON.stringify(path.join(tmp, 'rip'))}).then(r=>{console.log(JSON.stringify({ed:r.editionId,key:require(${JSON.stringify(path.join(SERVER, 'lib', 'auth'))}).apiToken()}));});`;
  const out = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', prep], { cwd: SERVER });
    let s = '';
    p.stdout.on('data', (b) => (s += b));
    p.stderr.on('data', (b) => process.stderr.write(b));
    p.on('exit', (c) => (c === 0 ? resolve(s) : reject(new Error('prep failed'))));
  });
  ({ ed: editionId, key } = JSON.parse(out.trim().split('\n').pop()));
  server = spawn(process.execPath, ['index.js'], { cwd: SERVER, env: vaultEnv, stdio: 'ignore' });
  await until(async () => (await fetch(base + '/api/health').catch(() => null))?.ok, 10000, 'the vault');
});
test.after(() => server?.kill());

test('reads frames from a byte stream', () => {
  const { takeFrame, frame } = require('../lib/pn532');
  const f = frame(0x4a, [0x01, 0x00]);
  assert.deepEqual([...f], [0x00, 0x00, 0xff, 0x04, 0xfc, 0xd4, 0x4a, 0x01, 0x00, 0xe1, 0x00]);
  const ack = takeFrame(Buffer.from([0x01, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00]));
  assert.equal(ack.type, 'ack');
  assert.equal(takeFrame(Buffer.from([0x00, 0x00, 0xff, 0x03])), null);
});

test('I2C transport talks through i2ctransfer', async () => {
  const { I2cTransport, PN532 } = require('../lib/pn532');
  const { FakePN532 } = require('./fake-pn532');
  const fake = new FakePN532();
  let outBox = [];
  fake.on('data', (b) => outBox.push(...b));
  const exec = async (cmd, args) => {
    assert.equal(cmd, 'i2ctransfer');
    if (args[2].startsWith('w')) {
      outBox = [];
      await fake.write(Buffer.from(args.slice(3).map((x) => parseInt(x, 16))));
      await wait(15);
      return { stdout: '' };
    }
    const n = Number(args[2].slice(1).split('@')[0]);
    const data = outBox.splice(0, outBox.length >= 6 && n === 7 ? 6 : outBox.length);
    const bytes = [0x01, ...data].slice(0, n);
    while (bytes.length < n) bytes.push(0);
    return { stdout: bytes.map((b) => '0x' + b.toString(16).padStart(2, '0')).join(' ') };
  };
  const r = new PN532(new I2cTransport(1, 0x24, exec));
  const fw = await r.begin();
  assert.equal(fw.version, '1.6');
  fake.uid = '04aabbccddeeff';
  await r.field(true);
  assert.equal(await r.readUid(), '04AABBCCDDEEFF');
});

test('the whole console: tokens, discs, saves, time limits', async () => {
  const { UartTransport, PN532, TagWatcher } = require('../lib/pn532');
  const { FakePN532 } = require('./fake-pn532');
  const { Vault } = require('../lib/vault');
  const { Screen } = require('../lib/screen');
  const { Emulator } = require('../lib/emulator');
  const { Player } = require('../lib/player');

  const fake = new FakePN532();
  const reader = new PN532(new UartTransport(fake));
  await reader.begin();
  const watcher = new TagWatcher(reader, { interval: 30, missesToRemove: 2 });

  const data = path.join(tmp, 'console');
  const paths = { games: path.join(data, 'games'), saves: path.join(data, 'saves'), system: path.join(data, 'system'), retroarch: path.join(data, 'retroarch') };
  const raLog = path.join(tmp, 'ra.log');
  process.env.FAKE_RA_LOG = raLog;
  const screenFile = path.join(tmp, 'screen.png');
  const screen = new Screen(screenFile);
  const shown = [];
  const orig = screen.show.bind(screen);
  screen.show = (sc) => (shown.push(sc.kind), orig(sc));
  // the console has its own key, made in the vault
  const made = await api('POST', '/api/console/keys', { name: 'Test TV' });
  assert.match(made.key, /^pk_/);
  const vault = new Vault({ url: base, key: made.key, device: 'Test TV' });
  const emu = new Emulator({ retroarch: path.join(__dirname, 'fake-retroarch.js'), core: '/nonexistent/core.so', configDir: paths.retroarch, systemDir: paths.system, wrappers: [[]] });
  const quiet = { log() {}, warn() {}, error: console.error };
  const player = new Player({ vault, emulator: emu, screen, paths, version: '0.1.0', log: quiet });
  watcher.on('tag', (u) => player.onTag(u));
  watcher.on('removed', (u) => player.onRemoved(u));
  watcher.start();
  const settle = () => player.queue;

  // vault side: two players, a BIOS
  const dad = await api('POST', '/api/console/players', { name: 'Dad' });
  const kid = await api('POST', '/api/console/players', { name: 'Kid', daily_minutes: 1 });
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.alloc(512 * 1024, 3)]), 'scph5502.bin');
  await fetch(base + '/api/console/bios', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd });
  // an American one too: the European one should be used for this European game
  const us = Buffer.alloc(512 * 1024, 4);
  us.write('System ROM Version 4.5 05/25/00 A', 0x7ff32, 'latin1');
  const fd2 = new FormData();
  fd2.append('files', new Blob([us]), 'scph101.bin');
  fd2.append('files', new Blob([us]), 'copy-of-scph101.bin');
  const up = await (await fetch(base + '/api/console/bios', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd2 })).json();
  assert.equal(up.saved[0].region, 'America');
  assert.equal(up.saved[0].version, '4.5');
  assert.equal(up.saved[1].duplicate, true);
  await player.heartbeat();
  assert.deepEqual(fs.readdirSync(path.join(paths.system, 'bios')).sort(), ['scph101.bin', 'scph5502.bin']);
  assert.equal(player.who, null);

  // a disc nobody knows yet
  fake.uid = '04010203040506';
  await until(() => player.state === 'unknown', 5000, 'unknown disc');
  fake.uid = null;
  await until(() => player.state === 'idle', 5000, 'idle after lifting');
  await api('POST', '/api/console/tags', { uid: '04010203040506', edition_id: editionId });
  await api('POST', '/api/console/tags', { uid: 'DADDAD01', player_id: dad.id });
  await api('POST', '/api/console/tags', { uid: 'C0FFEE01', player_id: kid.id });

  // a disc before anyone tapped a token
  fake.uid = '04010203040506';
  await until(() => player.state === 'who', 5000, 'who is playing');
  fake.uid = null;
  await until(() => player.state === 'idle', 5000, 'idle');

  // Dad taps his token, then puts the disc on: the vault makes the CHD, the console copies it and starts
  fake.uid = 'dadDAD01'.toLowerCase();
  await until(() => player.who === dad.id, 5000, 'dad picked');
  fake.uid = null;
  await wait(150);
  fake.uid = '04010203040506';
  await until(() => player.state === 'playing', 30000, 'the game to start');
  const run1 = JSON.parse(fs.readFileSync(raLog, 'utf8').trim().split('\n').pop());
  assert.match(run1.m3u, /^d\d+\.chd\n$/);
  assert.equal(run1.loadedCard, null);
  assert.ok(run1.bios.includes('scph1001.bin'));
  assert.equal(run1.biosMd5, require('crypto').createHash('md5').update(Buffer.alloc(512 * 1024, 3)).digest('hex'));
  const hb = await api('GET', '/api/console/overview');
  assert.equal(hb.devices[0].status.state, 'playing');
  assert.equal(hb.devices[0].status.player.name, 'Dad');

  // lift the disc: the game quits, the saves go to the vault
  fake.uid = null;
  await until(() => player.state === 'idle', 15000, 'saved and idle');
  await settle();
  const info = await api('GET', `/api/console/saves/${dad.id}/${editionId}`);
  assert.equal(info.card.size, 131072);
  assert.ok(info.state);
  assert.equal((await api('GET', `/api/console/saves/${dad.id}/${editionId}/card`))[0], 1);

  // put it back: Dad's save comes back, and the next save builds on it
  fake.uid = '04010203040506';
  await until(() => player.state === 'playing', 10000, 'second start');
  assert.equal(JSON.parse(fs.readFileSync(raLog, 'utf8').trim().split('\n').pop()).loadedCard, 1);
  fake.uid = null;
  await until(() => player.state === 'idle', 15000, 'idle again');
  await settle();
  assert.equal((await api('GET', `/api/console/saves/${dad.id}/${editionId}/card`))[0], 2);

  // the kid has 1 minute a day and has used 52 seconds of it
  const s = await api('POST', '/api/console/sessions', { player_id: kid.id, edition_id: editionId });
  await api('POST', `/api/console/sessions/${s.session}`, { seconds: 52, end: true });
  fake.uid = 'c0ffee01';
  await until(() => player.who === kid.id, 5000, 'kid picked');
  fake.uid = null;
  await wait(150);
  fake.uid = '04010203040506';
  await until(() => player.state === 'playing', 10000, 'kid playing');
  // a fresh start for the kid: Dad's save is not hers
  assert.equal(JSON.parse(fs.readFileSync(raLog, 'utf8').trim().split('\n').pop()).loadedCard, null);
  await until(() => player.state === 'timesup', 20000, 'time to run out');
  await settle();
  assert.equal((await api('GET', `/api/console/saves/${kid.id}/${editionId}/card`))[0], 1);
  const k = (await api('GET', '/api/console/overview')).players.find((p) => p.id === kid.id);
  assert.equal(k.remaining, 0);

  // lifting the disc and putting it back doesn't help
  fake.uid = null;
  await until(() => player.state === 'idle', 5000, 'idle after time up');
  fake.uid = '04010203040506';
  await until(() => player.state === 'timesup', 5000, 'still no time');
  // a bonus from the phone, and she can play again
  await api('POST', `/api/console/players/${kid.id}/bonus`, { minutes: 10 });
  fake.uid = null;
  await until(() => player.state === 'idle', 5000, 'idle');
  fake.uid = '04010203040506';
  await until(() => player.state === 'playing', 10000, 'playing on bonus time');
  assert.equal(JSON.parse(fs.readFileSync(raLog, 'utf8').trim().split('\n').pop()).loadedCard, 1);
  fake.uid = null;
  await until(() => player.state === 'idle', 15000, 'idle at the end');
  await settle();

  watcher.stop();

  // delete the game in the vault: the console clears it off its card at the next check-in
  const chds = () => fs.readdirSync(paths.games).filter((f) => f.endsWith('.chd'));
  assert.equal(chds().length, 1);
  await api('DELETE', `/api/games/${(await api('GET', '/api/games'))[0].id}`);
  await player.heartbeat();
  assert.equal(chds().length, 0);
  assert.ok(!fs.readdirSync(paths.games).some((f) => f.startsWith(`ed${editionId}.`)));
  assert.ok(!fs.readdirSync(path.join(paths.saves, `p${kid.id}`, 'saves')).length);
  assert.ok(fs.statSync(screenFile).size > 10000);
  for (const kind of ['unknown', 'who', 'hello', 'loading', 'timesup', 'idle']) assert.ok(shown.includes(kind), `showed ${kind}`);
});

test('reads ps1console.txt and keeps the Wi-Fi password off the card', async () => {
  const { Config } = require('../lib/config');
  const dir = path.join(tmp, 'cfg');
  const bootDir = path.join(tmp, 'boot');
  fs.mkdirSync(bootDir, { recursive: true });
  const bootFile = path.join(bootDir, 'ps1console.txt');
  const c = new Config(dir);
  // no file yet: a template is written for you to fill in
  assert.equal((await c.applyBootFile([bootFile])).found, false);
  assert.match(fs.readFileSync(bootFile, 'utf8'), /vault_key=/);
  fs.writeFileSync(bootFile, fs.readFileSync(bootFile, 'utf8').replace('vault_url=', 'vault_url=192.168.1.20:8095').replace('vault_key=', 'vault_key=abc').replace('wifi_name=', 'wifi_name=Home').replace('wifi_password=', 'wifi_password=secret1234'));
  let got;
  const r = await c.applyBootFile([bootFile], { wifi: async (...a) => ((got = a), { ok: true }), hasWifi: async () => false });
  assert.deepEqual(got, ['Home', 'secret1234', 'BE']);
  assert.equal(c.get('vault_url'), 'http://192.168.1.20:8095');
  assert.equal(c.get('console_name'), 'Living room');
  assert.ok(c.ready);
  assert.ok(r.applied.includes('vault_key'));
  assert.doesNotMatch(fs.readFileSync(bootFile, 'utf8'), /secret1234/);
  assert.equal(new Config(dir).get('vault_key'), 'abc');
  // next start: the password is gone, so the saved Wi-Fi is left alone
  got = null;
  await c.applyBootFile([bootFile], { wifi: async (...a) => ((got = a), { ok: true }), hasWifi: async () => true });
  assert.equal(got, null);
});

test('a key from ps1console.txt is used once, and a read-only boot partition is opened to wipe it', async () => {
  const { Config, withBootWritable } = require('../lib/config');
  const dir = path.join(tmp, 'cfg-once');
  const bootDir = path.join(tmp, 'boot-once');
  fs.mkdirSync(bootDir, { recursive: true });
  const bootFile = path.join(bootDir, 'ps1console.txt');
  // a boot partition that could not be written: the key stays in the file
  fs.writeFileSync(bootFile, 'vault_url=http://10.0.0.105:8095\nvault_key=old-key\n');
  const c = new Config(dir);
  await c.applyBootFile([bootFile], { wifi: async () => ({ ok: true }), hasWifi: async () => true });
  assert.equal(c.get('vault_key'), 'old-key');
  // the vault does not know that key: the console pairs and gets a new one
  c.set({ vault_key: 'paired-key' });
  // the wipe failed on the console: the old key is still in the file at the next start
  fs.writeFileSync(bootFile, 'vault_url=http://10.0.0.105:8095\nvault_key=old-key\n');
  // ...but it does not replace the paired key
  const again = new Config(dir);
  const r = await again.applyBootFile([bootFile], { wifi: async () => ({ ok: true }), hasWifi: async () => true });
  assert.equal(again.get('vault_key'), 'paired-key');
  assert.ok(!r.applied.includes('vault_key'));
  // a new key typed in the file later is taken
  fs.writeFileSync(bootFile, 'vault_key=new-key\n');
  await again.applyBootFile([bootFile], { wifi: async () => ({ ok: true }), hasWifi: async () => true });
  assert.equal(again.get('vault_key'), 'new-key');
  // read-only mount: opened for writing, then closed again
  const calls = [];
  const mounts = () => `/dev/mmcblk0p1 ${bootDir} vfat ro,relatime 0 0\n`;
  let ran = false;
  await withBootWritable(bootFile, () => { ran = true; }, { mounts, exec: async (...a) => { calls.push(a.flat().join(' ')); } });
  assert.ok(ran);
  assert.deepEqual(calls, [`mount -o remount,rw ${bootDir}`, 'sync', `mount -o remount,ro ${bootDir}`]);
  // already writable: nothing is remounted
  calls.length = 0;
  await withBootWritable(bootFile, () => {}, { mounts: () => `/dev/x ${bootDir} vfat rw 0 0\n`, exec: async (...a) => { calls.push(a); } });
  assert.equal(calls.length, 0);
});

test('screens render', async () => {
  const { renderPng, wrap } = require('../lib/screen');
  assert.deepEqual(wrap('Walt Disney World Quest: Magical Racing Tour', 30), ['Walt Disney World Quest:', 'Magical Racing Tour']);
  for (const kind of ['idle', 'hello', 'loading', 'timesup', 'who', 'unknown', 'error', 'setup', 'stopped', 'notready', 'wifi', 'boot', 'pair', 'pin', 'offline', 'novault', 'removed']) {
    const png = await renderPng({ kind, player: { name: 'Kid', colour: '#ec4899', remaining: 600 }, title: 'Tarzan', progress: 0.4, uid: '04AA', message: 'x', ssid: 'PS1 Console Setup', password: '12345678', qr: 'WIFI:T:WPA;S:PS1 Console Setup;P:12345678;;' }, 640, 360);
    assert.ok(png.length > 1000, kind);
  }
});

test('the vault hands out the console software', async () => {
  const r = await fetch(base + '/api/console/player.tgz', { headers: { authorization: `Bearer ${key}` } });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  const out = path.join(tmp, 'bundle');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(tmp, 'b.tgz'), buf);
  await new Promise((res) => spawn('tar', ['-xzf', path.join(tmp, 'b.tgz'), '-C', out]).on('exit', res));
  assert.ok(fs.existsSync(path.join(out, 'index.js')));
  assert.ok(fs.existsSync(path.join(out, 'lib', 'player.js')));
  assert.ok(!fs.existsSync(path.join(out, 'node_modules')));
  assert.ok(!fs.existsSync(path.join(out, 'test')));
  const { newer } = require('../index');
  assert.equal(newer('0.2.0', '0.1.9'), true);
  assert.equal(newer('0.1.0', '0.1.0'), false);
  assert.equal(newer('0.1.0', '0.2.0'), false);
});

test('quiet boot line, Wi-Fi list parsing, QR codes', () => {
  const { quietCmdline } = require('../lib/system');
  const once = quietCmdline('console=serial0,115200 console=tty1 root=PARTUUID=1-02 rootwait quiet');
  assert.match(once, /console=tty3/);
  assert.doesNotMatch(once, /console=tty1|serial0/);
  assert.equal(quietCmdline(once), null);
  assert.equal(quietCmdline('something odd'), null);
  const { splitTerse } = require('../lib/network');
  assert.deepEqual(splitTerse('My\\:Net:72:WPA2'), ['My:Net', '72', 'WPA2']);
  const { wifiCode, qrSvg } = require('../lib/qr');
  assert.equal(wifiCode('A;B', '1234'), 'WIFI:T:WPA;S:A\\;B;P:1234;;');
  assert.match(qrSvg('hello', 100), /^<svg/);
});

test('the reader comes back after it resets', async () => {
  const { UartTransport, PN532, TagWatcher } = require('../lib/pn532');
  const { FakePN532 } = require('./fake-pn532');
  const fake = new FakePN532();
  const reader = new PN532(new UartTransport(fake));
  await reader.begin();
  const w = new TagWatcher(reader, { interval: 20, missesToRemove: 2 });
  const seen = [];
  let recovered = false;
  w.on('tag', (u) => seen.push(u));
  w.on('recovered', () => (recovered = true));
  w.on('error', () => {});
  w.start();
  fake.uid = '04aa';
  await until(() => seen.length === 1, 3000, 'first tag');
  fake.uid = null;
  await wait(200);
  fake.asleep = true; // like a power dip
  fake.uid = '04bb';
  await until(() => seen.includes('04BB'), 15000, 'a tag after the reset');
  assert.ok(recovered);
  w.stop();
});

test('a new cover in the vault replaces the one on the console', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-'));
  const fetched = [];
  const vault = { async download(url, dest) { fetched.push(url); fs.writeFileSync(dest, url); return true; } };
  const { Player } = require('../lib/player');
  const p = new Player({ vault, emulator: { on() {} }, screen: {}, paths: { games: dir }, version: '0', log: { log() {}, warn() {} } });
  const ed = { id: 7, cover: '/media/scans/7/web.jpg?v=1' };
  assert.strictEqual(String(await p.coverFor(ed)), ed.cover);
  await p.coverFor(ed);
  assert.strictEqual(fetched.length, 1, 'same picture: not fetched again');
  ed.cover = '/media/scans/7/own.jpg?v=9';
  assert.strictEqual(String(await p.coverFor(ed)), ed.cover);
  assert.strictEqual(fetched.length, 2);
  // the vault can't be reached: keep the picture it had
  const old = ed.cover;
  ed.cover = '/media/scans/7/newer.jpg?v=10';
  vault.download = async () => { throw new Error('offline'); };
  assert.strictEqual(String(await p.coverFor(ed)), old);
});

test('updates: only a copy signed with the right key is accepted', () => {
  const crypto = require('crypto');
  const { verifyUpdate } = require('../index');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = path.join(tmp, 'test-update-key.pem');
  fs.writeFileSync(pem, publicKey.export({ type: 'spki', format: 'pem' }));
  const data = Buffer.from('console software');
  const sig = crypto.sign(null, data, privateKey);
  assert.equal(verifyUpdate(data, sig, pem), true);
  assert.equal(verifyUpdate(Buffer.from('console softwarE'), sig, pem), false, 'changed contents');
  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  assert.equal(verifyUpdate(data, crypto.sign(null, data, other), pem), false, 'someone else’s key');
  assert.equal(verifyUpdate(data, Buffer.alloc(0), pem), false, 'no signature');
  // the key the consoles carry is a real Ed25519 public key
  assert.equal(crypto.createPublicKey(fs.readFileSync(path.join(__dirname, '..', 'lib', 'update-key.pem'))).asymmetricKeyType, 'ed25519');
});

test('an unreachable vault says so, not "fetch failed"', async () => {
  const { Vault } = require('../lib/vault');
  const v = new Vault({ url: 'http://127.0.0.1:9', key: 'pk_x', device: 'x' });
  await assert.rejects(v.heartbeat({}, '0'), (e) => e.code === 'unreachable' && /reach the vault/.test(e.message));
});

test('pairing: the code on the TV, typed in the vault, gives the console its key', async () => {
  const { pairConsole } = require('../index');
  const { Vault } = require('../lib/vault');
  const { Config } = require('../lib/config');
  const cfg = new Config(fs.mkdtempSync(path.join(tmp, 'cfg-')));
  cfg.set({ vault_url: base, console_name: 'Bedroom' });
  const vault = new Vault({ url: base, key: '', device: 'Bedroom' });
  let code = null;
  const screen = { show: async (sc) => { if (sc.kind === 'pair') code = sc.code; } };
  const player = { state: 'idle', heartbeat: async () => {}, showIdle: async () => {} };
  const state = {};
  const pairing = pairConsole({ cfg, vault, player, screen, state });
  await until(() => code, 5000, 'a code on the TV');
  assert.equal(state.pairing, true);
  const ok = await api('POST', '/api/console/pair', { code, name: 'Kids room' });
  assert.equal(ok.name, 'Kids room');
  await pairing;
  assert.match(cfg.get('vault_key'), /^pk_/);
  assert.equal(cfg.get('console_name'), 'Kids room');
  assert.equal(state.pairing, null);
});

test('the settings page: nothing secret, and changes need the code from the TV', async () => {
  const { startSetupServer } = require('../index');
  const { Config } = require('../lib/config');
  const cfg = new Config(fs.mkdtempSync(path.join(tmp, 'cfg-')));
  cfg.set({ vault_url: 'http://192.168.1.20:8095', vault_key: 'pk_secretsecret', console_name: 'Living room' });
  let pin = null;
  const screen = { show: async (sc) => { if (sc.kind === 'pin') pin = sc.code; } };
  const player = { state: 'idle', status: () => ({ state: 'idle' }), showIdle: async () => {}, show: async () => {} };
  const state = { networks: [] };
  process.env.PS1CONSOLE_PORT = '18097';
  const server = startSetupServer({ cfg, player, state, screen });
  const page = 'http://127.0.0.1:18097';
  try {
    await new Promise((r) => setTimeout(r, 200));
    const home = await (await fetch(page + '/')).text();
    assert.ok(!home.includes('pk_secretsecret'), 'the key is never shown');
    assert.ok(!home.includes('name="vault_url"'), 'no settings without the code');
    // a form from anywhere else (another web page) gets nowhere
    const form = { 'content-type': 'application/x-www-form-urlencoded' };
    let r = await fetch(page + '/save', { method: 'POST', headers: form, body: 'vault_url=http://evil.example:1' });
    assert.equal(r.status, 403);
    assert.equal(cfg.get('vault_url'), 'http://192.168.1.20:8095');
    // ask for the code: it appears on the TV
    r = await fetch(page + '/unlock', { method: 'POST', headers: form, body: '' });
    assert.match(await r.text(), /Code on the TV/);
    assert.match(pin, /^\d{6}$/);
    r = await fetch(page + '/unlock', { method: 'POST', headers: form, body: 'code=' + (pin === '000000' ? '111111' : '000000') });
    assert.match(await r.text(), /isn’t the code/);
    r = await fetch(page + '/unlock', { method: 'POST', headers: form, body: 'code=' + pin });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const html = await r.text();
    assert.match(html, /name="vault_url"/);
    assert.ok(!html.includes('pk_secretsecret'));
    const t = /name="t" value="([^"]+)"/.exec(html)[1];
    // the session cookie alone is not enough: the form's token must match
    r = await fetch(page + '/save', { method: 'POST', headers: { ...form, cookie }, body: 'vault_url=http://evil.example:1' });
    assert.equal(r.status, 403);
    // with both: saved, and a new vault means adding the console again
    const exit = process.exit;
    process.exit = () => {};
    try {
      r = await fetch(page + '/save', { method: 'POST', headers: { ...form, cookie }, body: `t=${encodeURIComponent(t)}&vault_url=192.168.1.30:8095&reader=uart` });
      assert.equal(r.status, 200);
      await new Promise((res) => setTimeout(res, 400));
    } finally {
      process.exit = exit;
    }
    assert.equal(cfg.get('vault_url'), 'http://192.168.1.30:8095');
    assert.equal(cfg.get('vault_key'), '');
    // a used form can't be sent again
    r = await fetch(page + '/save', { method: 'POST', headers: { ...form, cookie }, body: `t=${encodeURIComponent(t)}&vault_url=http://evil.example:1` });
    assert.equal(r.status, 403);
  } finally {
    server.close();
  }
});

test('power-on intro: the BIOS plays the Sony diamond once, from a disc of our own', async () => {
  const { Vault } = require('../lib/vault');
  const { Emulator } = require('../lib/emulator');
  const { Player } = require('../lib/player');
  const { build } = require('../lib/introdisc');
  const data = path.join(tmp, 'console-intro');
  const paths = { games: path.join(data, 'games'), saves: path.join(data, 'saves'), system: path.join(data, 'system'), retroarch: path.join(data, 'retroarch') };
  const raLog = path.join(tmp, 'ra-intro.log');
  process.env.FAKE_RA_LOG = raLog;
  const shown = [];
  const screen = { show: (sc) => shown.push(sc.kind), pause() { shown.push('paused'); }, resume() { shown.push('resumed'); } };
  const made = await api('POST', '/api/console/keys', { name: 'Intro TV' });
  const make = () => new Player({
    vault: new Vault({ url: base, key: made.key, device: 'Intro TV' }),
    emulator: new Emulator({ retroarch: path.join(__dirname, 'fake-retroarch.js'), core: '/nonexistent/core.so', configDir: paths.retroarch, systemDir: paths.system, wrappers: [[]] }),
    screen, paths, version: '0.1.0', log: { log() {}, warn() {}, error: console.error },
  });
  const intros = () => (fs.existsSync(raLog) ? fs.readFileSync(raLog, 'utf8').split('\n').filter((l) => l.includes('intro.iso')).length : 0);

  // the disc is a valid ISO 9660 image with our own SYSTEM.CNF and nothing from Sony
  const img = build();
  assert.equal(img.toString('ascii', 16 * 2048 + 1, 16 * 2048 + 6), 'CD001');
  assert.match(img.toString('ascii', 21 * 2048, 21 * 2048 + 26), /^BOOT = cdrom:\\INTRO\.EXE;1/);
  assert.equal(img.toString('ascii', 22 * 2048, 22 * 2048 + 8), 'PS-X EXE');

  fs.rmSync(process.env.PS1CONSOLE_INTRO_MARK, { force: true }); // a fresh power-on
  const p = make();
  await p.heartbeat();
  await until(() => intros() === 1, 10000, 'the intro');
  await until(async () => (await p.queue, p.state === 'idle'), 10000, 'back to idle');
  const opts = fs.readFileSync(path.join(paths.retroarch, 'launch-core-options.cfg'), 'utf8');
  assert.match(opts, /pcsx_rearmed_show_bios_bootlogo = "enabled"/);
  assert.match(fs.readFileSync(path.join(paths.retroarch, 'launch.cfg'), 'utf8'), /savestate_auto_save = "false"/);
  assert.deepEqual(shown.slice(0, 3), ['paused', 'resumed', 'idle']);
  assert.ok(!fs.existsSync(path.join(paths.system, 'intro')), 'nothing of the intro is left behind');

  // once per power-on: another heartbeat, or a restarted console program, plays nothing
  await p.heartbeat();
  const again = make();
  await again.heartbeat();
  await again.queue;
  assert.equal(intros(), 1);

  // switched off in the vault: nothing after the next power-on
  await api('POST', '/api/console/settings', { intro: 'off' });
  fs.rmSync(process.env.PS1CONSOLE_INTRO_MARK, { force: true });
  const off = make();
  await off.heartbeat();
  await off.queue;
  assert.equal(intros(), 1);
  assert.equal((await api('GET', '/api/console/overview')).settings?.intro ?? false, false);
  fs.writeFileSync(process.env.PS1CONSOLE_INTRO_MARK, 'skip');
});
