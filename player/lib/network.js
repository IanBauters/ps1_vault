// Wi-Fi: is the console online, which networks can it see, and its own setup network when it can't get on one.
'use strict';
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const run = promisify(execFile);
const HOTSPOT = 'ps1console-setup';
const HOTSPOT_IP = '10.42.0.1';
const DNSMASQ_DIR = '/etc/NetworkManager/dnsmasq-shared.d';

/** An address on a real network (not the console's own setup network). */
function onlineAddress() {
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (name === 'lo') continue;
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && a.address !== HOTSPOT_IP && !a.address.startsWith('169.254.')) return a.address;
  }
  return null;
}

async function wifiDevice() {
  try {
    const { stdout } = await run('nmcli', ['-t', '-f', 'DEVICE,TYPE', 'device']);
    const line = stdout.split('\n').find((l) => l.split(':')[1] === 'wifi');
    return line ? line.split(':')[0] : null;
  } catch {
    return null;
  }
}

/** Split nmcli's terse output, where colons inside values are escaped as \: */
function splitTerse(line) {
  const out = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) cur += line[++i];
    else if (line[i] === ':') {
      out.push(cur);
      cur = '';
    } else cur += line[i];
  }
  out.push(cur);
  return out;
}

/** Networks in range, strongest first, one entry per name. */
async function scan() {
  try {
    const { stdout } = await run('nmcli', ['-t', '-f', 'SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', 'yes'], { timeout: 20000 });
    const seen = new Map();
    for (const line of stdout.split('\n').filter(Boolean)) {
      const [ssid, signal, security] = splitTerse(line);
      if (!ssid) continue;
      const s = { ssid, signal: Number(signal) || 0, secure: !!security && security !== '--' };
      if (!seen.has(ssid) || seen.get(ssid).signal < s.signal) seen.set(ssid, s);
    }
    return [...seen.values()].sort((a, b) => b.signal - a.signal);
  } catch {
    return [];
  }
}

/** The console's own network: phones join it to tell the console which Wi-Fi to use. */
async function startHotspot(ssid = 'PS1 Console Setup') {
  const dev = await wifiDevice();
  if (!dev) throw new Error('No Wi-Fi on this console');
  // every web address leads to the console, so phones open the setup page by themselves
  try {
    fs.mkdirSync(DNSMASQ_DIR, { recursive: true });
    fs.writeFileSync(`${DNSMASQ_DIR}/ps1console.conf`, `address=/#/${HOTSPOT_IP}\n`);
  } catch {
    /* not root: the page is still at the address */
  }
  const password = String(crypto.randomInt(10000000, 99999999));
  await run('nmcli', ['connection', 'delete', HOTSPOT]).catch(() => {});
  await run('nmcli', ['device', 'wifi', 'hotspot', 'ifname', dev, 'con-name', HOTSPOT, 'ssid', ssid, 'password', password]);
  return { ssid, password, address: `http://${HOTSPOT_IP}` };
}

async function stopHotspot() {
  await run('nmcli', ['connection', 'down', HOTSPOT]).catch(() => {});
  await run('nmcli', ['connection', 'delete', HOTSPOT]).catch(() => {});
}

/** Wait until the console is on a network, or give up. */
async function waitOnline(ms) {
  const end = Date.now() + ms;
  for (;;) {
    const a = onlineAddress();
    if (a) return a;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Power saving off on the saved Wi-Fi and on the chip itself: the Pi 3's Wi-Fi drops out with it on. */
async function powerSaveOff() {
  await run('nmcli', ['connection', 'modify', 'ps1console-wifi', '802-11-wireless.powersave', '2']).catch(() => {});
  const dev = await wifiDevice();
  if (dev) await run('iw', ['dev', dev, 'set', 'power_save', 'off']).catch(() => {});
}

/** Ask NetworkManager to bring the saved Wi-Fi back up. */
async function reconnect() {
  try {
    await run('nmcli', ['radio', 'wifi', 'on']).catch(() => {});
    await run('nmcli', ['connection', 'up', 'ps1console-wifi'], { timeout: 45000 });
    return true;
  } catch (e) {
    console.warn('[console] Wi-Fi reconnect:', String(e.stderr || e.message).trim().split('\n').pop());
    return false;
  }
}

module.exports = { onlineAddress, scan, startHotspot, stopHotspot, waitOnline, splitTerse, powerSaveOff, reconnect, HOTSPOT_IP };
