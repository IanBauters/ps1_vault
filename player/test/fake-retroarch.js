#!/usr/bin/env node
// Stands in for RetroArch: reads the save folders from the config, "plays", and writes saves on QUIT.
'use strict';
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const args = process.argv.slice(2);
const cfg = (f) => Object.fromEntries(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { const m = l.match(/^(\S+) = "(.*)"$/); return [m[1], m[2]]; }));
const base = cfg(args[args.indexOf('--config') + 1]);
const launch = cfg(args[args.indexOf('--appendconfig') + 1]);
const content = args[args.length - 1];
const name = path.basename(content).replace(/\.\w+$/, '');
const card = path.join(launch.savefile_directory, name + '.srm');
const state = path.join(launch.savestate_directory, name + '.state.auto');
const loadedCard = fs.existsSync(card) ? fs.readFileSync(card) : null;
fs.appendFileSync(process.env.FAKE_RA_LOG, JSON.stringify({ content, m3u: fs.readFileSync(content, 'utf8'), loadedCard: loadedCard && loadedCard[0], bios: fs.readdirSync(base.system_directory), biosMd5: fs.existsSync(path.join(base.system_directory, 'scph1001.bin')) ? require('crypto').createHash('md5').update(fs.readFileSync(path.join(base.system_directory, 'scph1001.bin'))).digest('hex') : null }) + '\n');
const sock = dgram.createSocket('udp4');
sock.bind(Number(base.network_cmd_port), '127.0.0.1');
const quit = () => {
  const n = loadedCard ? loadedCard[0] + 1 : 1;
  fs.writeFileSync(card, Buffer.alloc(131072, n));
  fs.writeFileSync(state, Buffer.from('STATE' + n));
  process.exit(0);
};
sock.on('message', (m) => { if (String(m).startsWith('QUIT')) quit(); });
process.on('SIGTERM', quit);
setInterval(() => {}, 1000);
