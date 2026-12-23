// The console's brain: tags come in, games start and stop, saves and play time go back to the vault.
'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { sha1File } = require('./vault');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a steady clock: the Pi's wall clock can jump when the internet time comes in, play time must not
const mono = () => performance.now();

/** Europe, America or Japan, from the edition's region or its serial. */
const INTRO_REST_MS = Number(process.env.PS1CONSOLE_INTRO_MS || 4500);

function gameRegion(e = {}) {
  const r = String(e.region || '').toLowerCase();
  if (/pal|europe|uk|france|germany|spain|italy|netherlands|australia/.test(r)) return 'Europe';
  if (/usa|ntsc-u|america|canada/.test(r)) return 'America';
  if (/japan|ntsc-j|asia/.test(r)) return 'Japan';
  const s = String(e.serial || '').toUpperCase();
  if (/^S[CL]E[SD]/.test(s)) return 'Europe';
  if (/^S[CL]US/.test(s)) return 'America';
  if (/^S[CL][PM][SM]/.test(s)) return 'Japan';
  return 'Europe';
}

class Player extends EventEmitter {
  constructor({ vault, emulator, screen, paths, version = '0.0.0', cacheGb = 0, log = console }) {
    super();
    this.vault = vault;
    this.emu = emulator;
    this.screen = screen;
    this.paths = paths;
    this.version = version;
    this.cacheGb = cacheGb;
    this.log = log;
    this.state = 'idle';
    this.who = null; // the player picked with a token (or the default)
    this.players = [];
    this.settings = { default_player: null, reset_minutes: 10 };
    this.game = null; // { uid, edition, session, startedAt, counted }
    this.disc = null; // uid currently on the reader
    this.lastActivity = mono();
    this.lastTag = null;
    this.message = '';
    this.queue = Promise.resolve();
    for (const d of Object.values(paths)) fs.mkdirSync(d, { recursive: true });
    this.emu.on('exit', (e) => this.serial(() => this.onEmulatorExit(e)));
  }

  /** Run tag events one at a time, in order. */
  serial(fn) {
    this.queue = this.queue.then(fn).catch((e) => this.fail(e));
    return this.queue;
  }

  status() {
    const p = this.who && this.playerById(this.who);
    return {
      state: this.state,
      player: p ? { id: p.id, name: p.name } : null,
      edition: this.game ? { id: this.game.edition.id, title: this.game.edition.title } : null,
      remaining: this.game?.remaining ?? (p ? p.remaining : null),
      progress: this.progress ?? null,
      message: this.message || null,
      last_tag: this.lastTag,
      health: this.health ? this.health() : null,
    };
  }

  playerById(id) {
    return this.players.find((p) => p.id === Number(id)) || null;
  }

  /** Talk to the vault: report how we're doing, pick up players, limits and the BIOS. */
  async heartbeat() {
    const r = await this.vault.heartbeat(this.status(), this.version);
    // an older console gets a key of its own: keep it straight away, the old one stops working
    if (r.device_key && this.onDeviceKey) this.onDeviceKey(r.device_key, r.device_name);
    this.players = r.players || [];
    this.settings = r.settings || this.settings;
    this.vaultPlayer = r.player;
    await this.syncBios(r.bios || [], r.bios_info || []);
    // once after power-on: the Sony diamond and its chime, from the console's own BIOS
    if (!this.introChecked) {
      this.introChecked = true;
      if (this.settings.intro !== false) setImmediate(() => this.serial(() => this.intro()));
    }
    if (r.known && !['playing', 'loading', 'saving'].includes(this.state)) this.cleanUp(r.known);
    await this.flushSaves().catch((e) => this.log.warn('[console] could not send waiting saves:', e.message));
    // back to the default player after a while without a disc
    if (this.state !== 'playing' && this.state !== 'loading' && !this.disc && mono() - this.lastActivity > this.settings.reset_minutes * 60000) {
      const def = this.settings.default_player || null;
      if (this.who !== def) {
        this.who = def;
        if (this.state === 'idle' || this.state === 'timesup') this.showIdle();
      }
    }
    if (this.who && !this.playerById(this.who)) this.who = this.settings.default_player || null;
    if (this.who == null && this.state === 'idle' && !this.disc && this.settings.default_player && !this.started) this.who = this.settings.default_player;
    this.started = true;
    return r;
  }

  /** Keep a copy of every BIOS from the vault; the one that suits each game is put in place when it starts. */
  async syncBios(names, info = []) {
    const store = path.join(this.paths.system, 'bios');
    fs.mkdirSync(store, { recursive: true });
    const have = new Set(fs.readdirSync(store).filter((f) => f.endsWith('.bin')));
    for (const n of names) if (!have.has(n)) await this.vault.download(`/api/console/bios/${encodeURIComponent(n)}`, path.join(store, n));
    for (const n of have) if (!names.includes(n)) fs.rmSync(path.join(store, n), { force: true });
    this.biosInfo = info.length ? info : names.map((name) => ({ name, region: null, version: null }));
  }

  /** The BIOS for a game's region (newest version first), under the name the emulator looks for. */
  placeBios(edition) {
    const dir = this.paths.system;
    for (const f of fs.readdirSync(dir)) if (/^scph.*\.bin$/i.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    const list = (this.biosInfo || []).filter((b) => fs.existsSync(path.join(dir, 'bios', b.name)));
    if (!list.length) return null; // the emulator's built-in BIOS takes over
    const region = gameRegion(edition);
    const ver = (b) => Number(b.version || 0);
    const fit = (b) => (b.region === region ? 2 : b.region ? 0 : 1); // right region, then unknown, then another region
    const pick = [...list].sort((a, b) => fit(b) - fit(a) || ver(b) - ver(a))[0];
    fs.copyFileSync(path.join(dir, 'bios', pick.name), path.join(dir, 'scph1001.bin'));
    return pick.name;
  }

  /**
   * The PlayStation's start-up: the BIOS without a disc plays the Sony diamond with its chime
   * (synthesised live by the console, not a recording). Only once per power-on, and only when the
   * console has a BIOS from the vault and nothing else is going on.
   */
  async intro() {
    const mark = process.env.PS1CONSOLE_INTRO_MARK || '/run/ps1console-intro-done';
    if (fs.existsSync(mark)) return false; // already played since power-on (a software update restarts us)
    try { fs.writeFileSync(mark, new Date().toISOString()); } catch { /* /run is always there on the console */ }
    if (this.disc || this.state !== 'idle' || this.emu.running) return false;
    const bios = this.placeBios({ region: 'PAL' });
    if (!bios) return false; // the emulator's built-in BIOS has no intro
    const tmp = path.join(this.paths.cache || this.paths.system, 'intro');
    fs.mkdirSync(tmp, { recursive: true });
    // the core needs a disc to start the BIOS: a tiny one of our own, with a program that only waits
    const disc = require('./introdisc').ensure(path.join(tmp, 'intro.iso'));
    this.state = 'intro';
    this.screen.pause();
    try {
      await this.emu.start(disc, { saveDir: tmp, stateDir: tmp, coreOptions: require('./emulator').INTRO_CORE_OPTIONS });
      // start() returns four seconds after RetroArch starts; the diamond and chime take about eight
      await new Promise((r) => setTimeout(r, INTRO_REST_MS));
      await this.emu.stop({ timeout: 4000 });
    } catch (e) {
      this.log.warn('[console] no intro:', e.message);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      this.screen.resume();
      if (this.state === 'intro') this.showIdle();
    }
    return true;
  }

  show(sc) {
    const p = this.who && this.playerById(this.who);
    // technical details only for players marked for testing in the vault
    const footer = p?.debug && this.debugInfo ? this.debugInfo() : null;
    return this.screen.show({ player: p || null, footer, ...sc });
  }
  showIdle() {
    this.state = 'idle';
    this.message = '';
    this.progress = null;
    return this.show({ kind: 'idle' });
  }

  fail(e) {
    this.log.error('[console]', e.stack || e.message);
    this.state = 'error';
    this.message = e.message;
    this.show({ kind: 'error', message: e.message, hint: /vault/i.test(e.message) ? 'Check that the NAS is on and the address and key are right' : 'Lift the disc and try again' });
  }

  onTag(uid) {
    this.disc = uid;
    this.lastTag = uid;
    this.lastActivity = mono();
    // the console can be busy with something else (being added to a vault): it says so by returning true
    if (this.interrupt && this.interrupt(uid)) return Promise.resolve();
    return this.serial(() => this.handleTag(uid));
  }
  onRemoved(uid) {
    if (this.disc === uid) this.disc = null;
    this.lastActivity = mono();
    return this.serial(() => this.handleRemoved(uid));
  }

  async handleTag(uid) {
    if (this.disc !== uid) return; // already lifted again
    const r = await this.vault.scan(uid);
    if (r.kind === 'player') {
      this.who = r.player.id;
      const i = this.players.findIndex((p) => p.id === r.player.id);
      if (i >= 0) this.players[i] = r.player;
      else this.players.push(r.player);
      this.state = 'idle';
      return this.show({ kind: 'hello' });
    }
    if (r.kind === 'unknown') {
      this.state = 'unknown';
      return this.show({ kind: 'unknown', uid });
    }
    if (!r.discs?.length) {
      this.state = 'notready';
      return this.show({ kind: 'notready', title: r.edition.title });
    }
    if (!this.who) {
      this.state = 'who';
      return this.show({ kind: 'who' });
    }
    return this.startGame(uid, r);
  }

  async handleRemoved(uid) {
    if (this.game && this.game.uid === uid) return this.stopGame('lifted');
    if (['unknown', 'notready', 'who', 'error', 'stopped'].includes(this.state) || (this.state === 'timesup' && !this.game)) return this.showIdle();
  }

  /** The game's cover, kept on the SD card; fetched again when the vault has a newer picture. */
  async coverFor(ed) {
    if (!ed.cover) return null;
    const f = path.join(this.paths.games, `cover-${ed.id}.img`);
    const src = f.replace(/\.img$/, '.src');
    const had = fs.existsSync(f) ? (fs.existsSync(src) ? fs.readFileSync(src, 'utf8') : '') : null;
    // a new picture in the vault (your own scan, say) has a new address: fetch it again
    if (had !== ed.cover) {
      try {
        if (await this.vault.download(ed.cover, f)) fs.writeFileSync(src, ed.cover);
      } catch {
        /* keep the picture it had */
      }
    }
    try { return fs.readFileSync(f); } catch { return null; }
  }

  async startGame(uid, r) {
    const ed = r.edition;
    const player = this.playerById(this.who);
    this.state = 'loading';
    this.progress = null;
    const cover = await this.coverFor(ed);
    const loading = (line, progress) => {
      this.progress = progress;
      return this.show({ kind: 'loading', title: ed.title, cover, line, progress });
    };
    await loading('Starting…');

    const s = await this.vault.startSession(this.who, ed.id);
    if (!s.allowed) {
      this.state = 'timesup';
      return this.show({ kind: 'timesup' });
    }
    this.game = { uid, edition: ed, session: s.session, remaining: s.remaining, startedAt: null, counted: 0, player: this.who };

    // the vault makes the CHD the first time a game is played on the console
    let discs = r.discs;
    const waitUntil = mono() + (this.chdWaitMs ?? 20 * 60000);
    while (!discs.every((d) => d.ready)) {
      if (discs.some((d) => d.failed)) throw new Error('The vault could not get this game ready. Look at Jobs in the vault.');
      if (mono() > waitUntil) throw new Error('The vault takes too long to get this game ready. Try again later.');
      await loading('Getting it ready for the console, the first time takes a minute…');
      await sleep(3000);
      if (this.disc !== uid) return this.abortLoading();
      discs = (await this.vault.discs(ed.id)).discs;
    }

    // copy the game to the SD card once; after that it starts straight away
    const files = [];
    for (const [i, d] of discs.entries()) {
      const f = path.join(this.paths.games, `d${d.dump_id}.chd`);
      if (!fs.existsSync(f) || fs.statSync(f).size !== d.size) {
        this.freeSpace(d.size);
        await this.vault.download(`/api/console/chd/${d.dump_id}`, f, (p) => {
          const now = mono();
          if (now - (this.lastDraw || 0) > 700) {
            this.lastDraw = now;
            loading(discs.length > 1 ? `Copying disc ${i + 1} of ${discs.length}…` : 'Copying the game to the console…', (i + p) / discs.length);
          }
        });
        if (this.disc !== uid) return this.abortLoading();
      }
      const now = new Date();
      fs.utimesSync(f, now, now); // remember when it was last played, for clearing space later
      if (d.sbi) {
        const sbi = path.join(this.paths.games, `d${d.dump_id}.sbi`);
        if (!fs.existsSync(sbi)) await this.vault.download(`/api/console/sbi/${d.dump_id}`, sbi);
      }
      files.push(path.basename(f));
    }
    const content = path.join(this.paths.games, `ed${ed.id}.m3u`);
    fs.writeFileSync(content, files.join('\n') + '\n');

    // this player's saves for this game
    const dirs = this.saveDirs(this.who);
    const base = `ed${ed.id}`;
    const local = { card: path.join(dirs.saves, `${base}.srm`), state: path.join(dirs.states, `${base}.state.auto`) };
    await this.syncSaves(this.who, ed.id, local);
    this.game.saved = Object.fromEntries(Object.entries(local).map(([k, f]) => [k, fs.existsSync(f) ? sha1File(f) : null]));
    this.game.local = local;
    if (this.disc !== uid) return this.abortLoading();

    this.game.bios = this.placeBios(ed);
    await loading('Here we go!', 1);
    this.screen.pause();
    try {
      await this.emu.start(content, { saveDir: dirs.saves, stateDir: dirs.states });
    } catch (e) {
      this.screen.resume();
      await this.endSession();
      this.game = null;
      throw e;
    }
    this.state = 'playing';
    this.progress = null;
    this.game.startedAt = mono();
    this.armTimers();
    this.heartbeat().catch(() => {});
    if (this.disc !== uid) return this.stopGame('lifted');
  }

  async abortLoading() {
    await this.endSession().catch(() => {});
    this.game = null;
    return this.showIdle();
  }

  saveDirs(playerId) {
    const saves = path.join(this.paths.saves, `p${playerId}`, 'saves');
    const states = path.join(this.paths.saves, `p${playerId}`, 'states');
    fs.mkdirSync(saves, { recursive: true });
    fs.mkdirSync(states, { recursive: true });
    return { saves, states };
  }

  /** Remove games, covers and saves from the SD card that the vault no longer has. */
  cleanUp(known) {
    const dumps = new Set(known.dumps || []);
    const eds = new Set(known.editions || []);
    const players = new Set(known.players || []);
    const removed = [];
    const rm = (f) => {
      fs.rmSync(f, { recursive: true, force: true });
      removed.push(path.basename(f));
    };
    const g = this.paths.games;
    for (const f of fs.existsSync(g) ? fs.readdirSync(g) : []) {
      let m;
      if ((m = f.match(/^d(\d+)\.(chd|sbi)(\.part)?$/)) && !dumps.has(Number(m[1]))) rm(path.join(g, f));
      else if ((m = f.match(/^(?:ed|cover-)(\d+)\.(m3u|img|src)$/)) && !eds.has(Number(m[1]))) rm(path.join(g, f));
    }
    const s = this.paths.saves;
    for (const p of fs.existsSync(s) ? fs.readdirSync(s) : []) {
      const m = p.match(/^p(\d+)$/);
      if (!m) continue;
      if (!players.has(Number(m[1]))) {
        rm(path.join(s, p));
        continue;
      }
      for (const sub of ['saves', 'states']) {
        const d = path.join(s, p, sub);
        for (const f of fs.existsSync(d) ? fs.readdirSync(d) : []) {
          const e = f.match(/^ed(\d+)\./);
          if (e && !eds.has(Number(e[1]))) rm(path.join(d, f));
        }
      }
    }
    if (removed.length) this.log.log('[console] removed what the vault no longer has:', removed.join(', '));
    return removed;
  }

  /** Make room on the SD card by removing the games played longest ago. */
  freeSpace(need) {
    const dir = this.paths.games;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.chd')).map((f) => ({ f, st: fs.statSync(path.join(dir, f)) })).sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
    const used = () => files.reduce((n, x) => n + x.st.size, 0);
    const free = () => {
      try {
        const s = fs.statfsSync(dir);
        return s.bavail * s.bsize;
      } catch {
        return Infinity;
      }
    };
    const limit = this.cacheGb ? this.cacheGb * 1024 ** 3 : Infinity;
    while (files.length && (free() - need < 2 * 1024 ** 3 || used() + need > limit)) {
      const x = files.shift();
      fs.rmSync(path.join(dir, x.f), { force: true });
      fs.rmSync(path.join(dir, x.f.replace(/\.chd$/, '.sbi')), { force: true });
      this.log.log(`[console] removed ${x.f} to make room`);
    }
  }

  armTimers() {
    clearInterval(this.tickTimer);
    clearTimeout(this.limitTimer);
    this.tickTimer = setInterval(() => this.serial(() => this.tick()), 30000);
    this.setLimitTimer();
  }
  setLimitTimer() {
    clearTimeout(this.limitTimer);
    const g = this.game;
    if (!g || g.remaining == null) return;
    const left = g.remaining - this.uncounted();
    if (left <= 120 && !g.warned && left > 0) {
      g.warned = true;
      this.emu.message?.(`${Math.ceil(left / 60)} minute${left > 60 ? 's' : ''} left`).catch(() => {});
    }
    this.limitTimer = setTimeout(() => this.serial(() => this.tick()), Math.max(1000, Math.min(left, left > 120 ? left - 120 : left) * 1000));
  }
  uncounted() {
    const g = this.game;
    return g?.startedAt ? Math.floor((mono() - g.startedAt) / 1000) - g.counted : 0;
  }
  /** Report the play time so far; stop when the time is up. */
  async tick() {
    const g = this.game;
    if (!g || this.state !== 'playing') return;
    const add = this.uncounted();
    try {
      const r = await this.vault.tick(g.session, add);
      g.counted += add;
      g.session = r.session;
      g.remaining = r.remaining;
    } catch (e) {
      // the vault is away: keep counting locally
      if (g.remaining != null) {
        g.remaining = Math.max(0, g.remaining - add);
        g.counted += add;
      }
      this.log.warn('[console] could not report play time:', e.message);
    }
    if (g.remaining != null && g.remaining <= 0) return this.stopGame('timesup');
    this.setLimitTimer();
  }

  async endSession() {
    const g = this.game;
    if (!g?.session) return;
    const add = this.uncounted();
    g.counted += add;
    const r = await this.vault.tick(g.session, add, true);
    return r;
  }

  async stopGame(reason) {
    const g = this.game;
    if (!g) return;
    clearInterval(this.tickTimer);
    clearTimeout(this.limitTimer);
    this.state = 'saving';
    if (this.emu.running) await this.emu.stop();
    this.screen.resume();
    await this.afterGame(g, reason);
  }

  async afterGame(g, reason) {
    let left = null;
    try {
      const r = await this.endSession();
      left = r?.remaining ?? null;
    } catch (e) {
      this.log.warn('[console] could not close the session:', e.message);
    }
    await this.uploadSaves(g);
    this.game = null;
    const p = this.playerById(g.player);
    if (p && left != null) p.remaining = left;
    if (reason === 'timesup' || (left === 0 && p?.daily_minutes != null)) {
      this.state = 'timesup';
      return this.show({ kind: 'timesup' });
    }
    if (reason === 'crashed') {
      this.state = 'stopped';
      return this.show({ kind: 'stopped' });
    }
    return this.showIdle();
  }

  // ---------- saves: the ledger keeps the checksum of each save as the vault last had it ----------
  // A local save that differs from the ledger was made on this console and is not in the vault yet:
  // it is never overwritten or deleted, it is sent again until the vault has it.
  ledgerFile() { return path.join(this.paths.saves, 'synced.json'); }
  ledger() {
    if (!this._ledger) {
      try { this._ledger = JSON.parse(fs.readFileSync(this.ledgerFile(), 'utf8')); } catch { this._ledger = {}; }
    }
    return this._ledger;
  }
  setLedger(key, sum) {
    const l = this.ledger();
    if (sum === undefined) delete l[key]; else l[key] = sum;
    const tmp = this.ledgerFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(l));
    fs.renameSync(tmp, this.ledgerFile());
  }

  /** Before a game: bring the vault's saves to this console, but keep local saves the vault does not have yet. */
  async syncSaves(playerId, editionId, local) {
    const info = await this.vault.saveInfo(playerId, editionId);
    for (const kind of ['card', 'state']) {
      const key = `${playerId}/${editionId}/${kind}`;
      const f = local[kind];
      const have = fs.existsSync(f) ? sha1File(f) : null;
      const remote = info[kind]?.sha1 || null;
      const synced = this.ledger()[key];
      if (have && have === remote) { this.setLedger(key, have); continue; }
      if (have && synced !== undefined && have !== synced) {
        // made here, not in the vault yet: send it now, keep it whatever happens
        await this.sendSave(playerId, editionId, kind, f).catch(() => {});
        continue;
      }
      if (have && synced === undefined) {
        // no ledger yet (older console version): keep a copy before the vault's save replaces it
        fs.copyFileSync(f, `${f}.before-${Date.now()}`);
      }
      if (remote) {
        if (await this.vault.download(`/api/console/saves/${playerId}/${editionId}/${kind}`, f)) this.setLedger(key, remote);
      } else {
        if (have) fs.renameSync(f, `${f}.removed-${Date.now()}`); // deleted in the vault: start fresh, keep the old file
        this.setLedger(key, null);
      }
    }
  }

  async sendSave(playerId, editionId, kind, f) {
    const key = `${playerId}/${editionId}/${kind}`;
    const buf = fs.readFileSync(f);
    const sum = require('crypto').createHash('sha1').update(buf).digest('hex');
    if (this.ledger()[key] === sum) return true;
    await this.vault.putSave(playerId, editionId, kind, buf);
    this.setLedger(key, sum);
    return true;
  }

  async uploadSaves(g) {
    for (const kind of ['card', 'state']) {
      const f = g.local?.[kind];
      if (!f || !fs.existsSync(f)) continue;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await this.sendSave(g.player, g.edition.id, kind, f);
          break;
        } catch (e) {
          this.log.warn(`[console] save upload failed (${kind}), it stays on the console and is sent later:`, e.message);
          await sleep(this.retryMs ?? 2000);
        }
      }
    }
  }

  /** Send every save that is on this console but not in the vault yet (called with each heartbeat). */
  async flushSaves() {
    if (this.state === 'playing' || this.state === 'loading' || this.state === 'saving') return 0;
    let sent = 0;
    for (const [key, synced] of Object.entries(this.ledger())) {
      const [pid, eid, kind] = key.split('/');
      const dirs = this.saveDirs(pid);
      const f = kind === 'card' ? path.join(dirs.saves, `ed${eid}.srm`) : path.join(dirs.states, `ed${eid}.state.auto`);
      if (!fs.existsSync(f) || sha1File(f) === synced) continue;
      try { await this.sendSave(Number(pid), Number(eid), kind, f); sent++; } catch { return sent; }
    }
    return sent;
  }

  /** The emulator stopped without us asking (it crashed, or someone found a way to quit). */
  async onEmulatorExit(e) {
    if (e.requested || !this.game || this.state !== 'playing') return;
    clearInterval(this.tickTimer);
    clearTimeout(this.limitTimer);
    this.screen.resume();
    this.log.warn('[console] the emulator stopped by itself', e, (this.emu.lastLog || '').slice(-2000));
    await this.afterGame(this.game, 'crashed');
  }
}

module.exports = { Player, gameRegion };
