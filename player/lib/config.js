// Settings: kept in the data folder, and filled in from ps1console.txt on the SD card's boot partition.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const crypto = require('crypto');

const run = promisify(execFile);

const DATA = process.env.PS1CONSOLE_DATA || '/var/lib/ps1console';
const BOOT_FILES = ['/boot/firmware/ps1console.txt', '/boot/ps1console.txt'];

const DEFAULTS = {
  vault_url: '',
  vault_key: '',
  console_name: os.hostname() || 'Console',
  reader: 'uart', // uart (the PN532's default) or i2c
  serial: '/dev/serial0',
  i2c_bus: 1,
  retroarch: 'retroarch',
  core: '/opt/ps1console/cores/pcsx_rearmed_libretro.so',
  assets: '/opt/ps1console/retroarch',
  cache_gb: 0, // 0: keep as many games as fit, leaving 2 GB free
  setup_port: 80,
  boot_key_used: '', // fingerprint of the last key taken from ps1console.txt: it is never taken twice
};

const TEMPLATE = `# PS1 Vault console settings.
# Fill this in on your Mac or PC before the first start, then put the card in the Pi.
# The Wi-Fi password and key are removed from this file once the console has used them.

# Your vault, as you open it in the browser, for example http://192.168.1.20:8095
vault_url=

# Console key: leave empty. The TV then shows a code: type it in the vault under
# Play → Devices, Add device. (Or make a key in the vault and paste it here; it is removed
# from this file once the console has it.)
vault_key=

# What this console is called in the vault.
console_name=Living room

# Wi-Fi. Leave empty if the Pi is on a network cable.
wifi_name=
wifi_password=
wifi_country=BE

# How the NFC reader is connected: uart (the PN532's default) or i2c.
reader=uart
`;

/** The boot partition is read-only on the console: open it for a moment to write, then close it again. */
async function withBootWritable(file, fn, { mounts = () => fs.readFileSync('/proc/mounts', 'utf8'), exec = run } = {}) {
  const dir = path.dirname(file);
  let reopened = false;
  // Look at the mount itself: a write check on a read-only partition fails, and would skip the reopen.
  let ro = false;
  try {
    ro = mounts().split('\n').some((l) => l.split(' ')[1] === dir && /(^|,)ro(,|$)/.test(l.split(' ')[3] || ''));
  } catch {
    /* no /proc/mounts: not a Linux console (tests) */
  }
  if (ro) {
    try {
      await exec('mount', ['-o', 'remount,rw', dir]);
      reopened = true;
    } catch (e) {
      console.warn('[config] could not open the boot partition for writing:', e.message);
    }
  }
  try {
    return fn();
  } finally {
    if (reopened) {
      await exec('sync').catch(() => {});
      await exec('mount', ['-o', 'remount,ro', dir]).catch(() => {});
    }
  }
}

/** A short fingerprint of a key, so the console can remember it used a key without keeping it twice. */
const fingerprint = (k) => crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 16);

function parse(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*([a-z_]+)\s*=\s*(.*?)\s*$/i);
    if (m && !line.trim().startsWith('#')) out[m[1].toLowerCase()] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

class Config {
  constructor(dir = DATA) {
    this.dir = dir;
    this.file = path.join(dir, 'config.json');
    fs.mkdirSync(dir, { recursive: true });
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      /* first start */
    }
    this.v = { ...DEFAULTS, ...saved };
  }
  get(k) {
    return this.v[k];
  }
  set(obj) {
    for (const [k, val] of Object.entries(obj)) if (k in DEFAULTS && val !== undefined) this.v[k] = val;
    fs.writeFileSync(this.file, JSON.stringify(this.v, null, 2));
    return this.v;
  }
  get ready() {
    return !!(this.v.vault_url && this.v.vault_key);
  }
  paths() {
    const d = this.dir;
    return {
      games: path.join(d, 'games'),
      saves: path.join(d, 'saves'),
      system: path.join(d, 'system'),
      retroarch: path.join(d, 'retroarch'),
    };
  }

  /** Read ps1console.txt from the boot partition, apply Wi-Fi, and remember the rest. */
  async applyBootFile(files = BOOT_FILES, { wifi = applyWifi, hasWifi = wifiSaved } = {}) {
    const f = files.find((x) => fs.existsSync(x));
    if (!f) {
      const dir = files.map(path.dirname).find((d) => fs.existsSync(d));
      if (dir) {
        await withBootWritable(files[0], () => {
          try {
            fs.writeFileSync(path.join(dir, path.basename(files[0])), TEMPLATE);
          } catch {
            /* read-only boot partition */
          }
        });
      }
      return { found: false };
    }
    const text = fs.readFileSync(f, 'utf8');
    const v = parse(text);
    const changes = {};
    for (const k of ['vault_url', 'vault_key', 'console_name', 'reader']) if (v[k]) changes[k] = v[k];
    if (/^[A-Za-z]{2}$/.test(v.wifi_country || '')) changes.wifi_country = v.wifi_country.toUpperCase();
    if (changes.vault_url && !/^https?:\/\//.test(changes.vault_url)) changes.vault_url = 'http://' + changes.vault_url;
    if (changes.reader && !['uart', 'i2c'].includes(changes.reader)) delete changes.reader;
    // another vault: the key of the old one is no use there, so the console gets added again
    if (changes.vault_url && this.v.vault_url && changes.vault_url !== this.v.vault_url && !changes.vault_key) changes.vault_key = '';
    // a key from the file is used once: if it could not be wiped from the file, it must not
    // replace the key the console got later by pairing
    if (changes.vault_key) {
      const fp = fingerprint(changes.vault_key);
      if (fp === this.v.boot_key_used) delete changes.vault_key;
      else changes.boot_key_used = fp;
    }
    this.set(changes);
    // like the Wi-Fi password, the key is taken out of the file once the console has it
    if (v.vault_key) {
      await withBootWritable(f, () => {
        try {
          const now = fs.readFileSync(f, 'utf8');
          fs.writeFileSync(f, now.replace(/^(\s*vault_key\s*=).*$/m, '$1'));
        } catch {
          /* leave it */
        }
      });
    }
    let wifiResult = null;
    // the password is wiped from the file after the first use, so only (re)apply Wi-Fi when there's
    // a password to use, or for an open network that isn't set up yet
    if (v.wifi_name && (v.wifi_password || !(await hasWifi()))) {
      wifiResult = await wifi(v.wifi_name, v.wifi_password || '', v.wifi_country || 'BE').catch((e) => ({ ok: false, error: e.message }));
      if (wifiResult.ok && v.wifi_password) {
        await withBootWritable(f, () => {
          try {
            fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^(\s*wifi_password\s*=).*$/m, '$1'));
          } catch {
            /* leave it */
          }
        });
      }
    }
    return { found: true, file: f, applied: Object.keys(changes).filter((k) => k !== 'boot_key_used'), wifi: wifiResult };
  }
}

async function wifiSaved() {
  try {
    const { stdout } = await run('nmcli', ['-t', '-f', 'NAME', 'connection', 'show']);
    return stdout.split('\n').includes('ps1console-wifi');
  } catch {
    return false;
  }
}

async function applyWifi(ssid, password, country) {
  // NetworkManager may still be starting this early in the boot
  for (let i = 0; i < 30; i++) {
    try {
      await run('nmcli', ['general', 'status']);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  // the Wi-Fi country, without writing system files (the system is read-only)
  await run('iw', ['reg', 'set', country]).catch(() => {});
  await run('rfkill', ['unblock', 'wifi']).catch(() => {});
  await run('nmcli', ['radio', 'wifi', 'on']).catch(() => {});
  await run('nmcli', ['connection', 'delete', 'ps1console-wifi']).catch(() => {});
  // power saving off: the Pi 3's Wi-Fi drops out with it on
  const args = ['connection', 'add', 'type', 'wifi', 'con-name', 'ps1console-wifi', 'ifname', '*', 'ssid', ssid, 'connection.autoconnect', 'yes', '802-11-wireless.powersave', '2'];
  if (password) args.push('wifi-sec.key-mgmt', 'wpa-psk', 'wifi-sec.psk', password);
  await run('nmcli', args);
  console.log(`[console] Wi-Fi "${ssid}" saved`);
  await run('nmcli', ['connection', 'up', 'ps1console-wifi']).catch((e) => console.warn('[console] Wi-Fi not up yet:', (e.stderr || e.message).trim()));
  return { ok: true };
}

module.exports = { Config, parse, DEFAULTS, TEMPLATE, DATA, applyWifi, withBootWritable, fingerprint };
