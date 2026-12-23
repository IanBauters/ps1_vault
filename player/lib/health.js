// Keeps the Pi's clock across restarts, watches its power, and remembers how the previous start ended.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const THROTTLE_SYSFS = '/sys/devices/platform/soc/soc:firmware/get_throttled';

/** What the Pi's firmware says about its power and temperature (the get_throttled bits). */
function decodeThrottled(v) {
  if (v == null || Number.isNaN(v)) return null;
  return {
    raw: '0x' + v.toString(16),
    low_now: !!(v & 0x1),
    capped_now: !!(v & 0x2),
    throttled_now: !!(v & 0x4),
    hot_now: !!(v & 0x8),
    low_seen: !!(v & 0x10000),
    capped_seen: !!(v & 0x20000),
    throttled_seen: !!(v & 0x40000),
    hot_seen: !!(v & 0x80000),
  };
}

function readThrottled({ sysfs = THROTTLE_SYSFS, vcgencmd = 'vcgencmd' } = {}) {
  return new Promise((resolve) => {
    try {
      const t = fs.readFileSync(sysfs, 'utf8').trim();
      if (t) return resolve(decodeThrottled(parseInt(t, 16)));
    } catch { /* not there: ask the firmware tool */ }
    execFile(vcgencmd, ['get_throttled'], { timeout: 3000 }, (err, out) => {
      const m = !err && /0x([0-9a-f]+)/i.exec(String(out));
      resolve(m ? decodeThrottled(parseInt(m[1], 16)) : null);
    });
  });
}

const fmt = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'unknown');

class Health {
  /**
   * dir: on the data partition, so it survives a restart.
   * setClock(ms): sets the system clock (needs root); replaceable in tests.
   */
  constructor({ dir, bootId, readPower = readThrottled, setClock, log = console } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'health.json');
    this.text = path.join(dir, 'health.txt');
    this.bootId = bootId ?? Health.bootId();
    this.readPower = readPower;
    this.setClock = setClock || Health.setSystemClock;
    this.log = log;
    this.power = null;
    this.events = [];
    this.previous = null;
    this.timer = null;
  }

  static bootId() {
    try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { return 'unknown'; }
  }

  static setSystemClock(ms) {
    return new Promise((resolve) => execFile('date', ['-u', '-s', '@' + Math.ceil(ms / 1000)], { timeout: 5000 }, (e) => resolve(!e)));
  }

  load() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; }
  }

  /** Call first thing: puts the clock right and works out how the previous start ended. */
  async start() {
    fs.mkdirSync(this.dir, { recursive: true });
    const prev = this.load();
    this.clock = { restored: false };
    // no clock battery: after a restart the Pi's clock is behind until the internet time comes in
    if (prev?.alive && Date.now() < prev.alive) {
      const ok = await this.setClock(prev.alive + 1000);
      this.clock = { restored: ok, to: prev.alive };
      if (ok) this.log.log(`[clock] set to the last known time, ${fmt(prev.alive)}, until the internet time comes in`);
    }
    if (prev) {
      const sameBoot = prev.boot_id === this.bootId;
      this.previous = {
        started: prev.started,
        alive: prev.alive,
        ended: prev.clean ? 'clean' : sameBoot ? 'app restart' : 'sudden',
        power: prev.power || null,
        events: prev.events || [],
      };
      if (this.previous.ended === 'sudden') {
        const low = prev.power?.low_seen || (prev.events || []).some((e) => e.what === 'low');
        this.log.warn(`[power] the previous start ended suddenly around ${fmt(prev.alive)}: a power cut or a freeze${low ? ', after low voltage was seen' : ''}`);
      } else if (this.previous.ended === 'app restart') {
        this.log.warn(`[console] the console app stopped unexpectedly around ${fmt(prev.alive)} and was restarted`);
      }
    }
    this.started = Date.now();
    // an app restart in the same boot keeps the power history of this boot
    if (prev && prev.boot_id === this.bootId) this.events = prev.events || [];
    await this.check();
    this.save(false);
    // the power state is read every 10 s, but written to the SD card only when it changed,
    // and otherwise every 5 minutes (that is how close the "ended suddenly" time is)
    this.lastSaved = Date.now();
    this.timer = setInterval(() => this.check().then((changed) => {
      if (changed || Date.now() - this.lastSaved >= 5 * 60000) this.save(false);
    }).catch(() => {}), 10000);
    this.timer.unref?.();
    return this;
  }

  /** Reads the firmware's power state and notes changes. */
  async check() {
    const p = await this.readPower();
    if (!p) return false;
    const was = this.power;
    this.power = p;
    const changed = !was || was.raw !== p.raw;
    const note = (what, msg) => {
      this.events.push({ at: Date.now(), what });
      if (this.events.length > 30) this.events.splice(0, this.events.length - 30);
      this.log.warn(msg);
    };
    if (p.low_now && !was?.low_now) note('low', `[power] low voltage right now (${p.raw}): the power supply or cable can't keep up`);
    else if (p.low_seen && !was?.low_seen && !p.low_now) note('low', `[power] low voltage happened since the start (${p.raw})`);
    if (p.hot_now && !was?.hot_now) note('hot', `[power] the Pi is hot and slowing down (${p.raw})`);
    return changed;
  }

  /** What the vault and the TV show. */
  summary() {
    const p = this.power;
    return {
      power: p ? (p.low_now ? 'low' : p.low_seen ? 'dipped' : p.hot_now ? 'hot' : 'ok') : 'unknown',
      throttled: p?.raw || null,
      last_low: [...this.events].reverse().find((e) => e.what === 'low')?.at || null,
      previous_end: this.previous?.ended || null,
      previous_alive: this.previous?.alive || null,
    };
  }

  save(clean) {
    this.lastSaved = Date.now();
    const data = { boot_id: this.bootId, started: this.started, alive: Date.now(), clean, power: this.power, events: this.events };
    try {
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(data));
      fs.renameSync(this.file + '.tmp', this.file);
      fs.writeFileSync(this.text, this.report(data));
    } catch { /* the data partition is gone: nothing to keep */ }
  }

  report(d) {
    const s = this.summary();
    const words = { ok: 'fine', dipped: 'LOW VOLTAGE was seen since the start', low: 'LOW VOLTAGE right now', hot: 'too hot, slowing down', unknown: 'unknown' };
    const prev = this.previous;
    return [
      `Console health, ${fmt(Date.now())}`,
      `Running since: ${fmt(d.started)}`,
      `Power: ${words[s.power]}${s.throttled ? ` (firmware code ${s.throttled})` : ''}`,
      `Previous start: ${prev ? `${fmt(prev.started)} to ${fmt(prev.alive)}, ended ${prev.ended === 'sudden' ? 'SUDDENLY (power cut or freeze)' : prev.ended === 'app restart' ? 'with an app restart' : 'cleanly'}${prev.power?.low_seen ? ', low voltage was seen' : ''}` : 'none recorded'}`,
      `Clock: ${this.clock?.restored ? `set back to the last known time at start (${fmt(this.clock.to)})` : 'not changed at start'}`,
      'Power events this start:',
      ...(this.events.length ? this.events.map((e) => `  ${fmt(e.at)}  ${e.what === 'low' ? 'low voltage' : 'too hot'}`) : ['  none']),
      '',
    ].join('\n');
  }

  /** On a normal stop, so the next start knows it wasn't a power cut. */
  stop() {
    clearInterval(this.timer);
    this.save(true);
  }
}

module.exports = { Health, decodeThrottled, readThrottled };
