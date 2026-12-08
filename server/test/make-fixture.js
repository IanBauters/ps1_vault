// Builds a tiny synthetic PS1-style disc (data track + audio track, two bins) for tests.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

module.exports = function makeFixture(dir, { serial = 'SLES_027.33', audioSeconds = 3, name = 'Test Game (Europe)' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'src');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'SYSTEM.CNF'), `BOOT = cdrom:\\${serial};1\r\nTCB = 4\r\nEVENT = 10\r\nSTACK = 801FFFF0\r\n`);
  fs.writeFileSync(path.join(src, serial), Buffer.alloc(300000, 7));
  const iso = path.join(dir, 'data.iso');
  execFileSync('genisoimage', ['-quiet', '-o', iso, '-V', 'TEST', src]);
  const cooked = fs.readFileSync(iso);
  const sectors = cooked.length / 2048;
  const raw = Buffer.alloc(sectors * 2352);
  for (let i = 0; i < sectors; i++) {
    const o = i * 2352;
    raw[o] = 0;
    raw.fill(0xff, o + 1, o + 11);
    raw[o + 11] = 0;
    const lba = i + 150;
    const bcd = (v) => Math.floor(v / 10) * 16 + (v % 10);
    raw[o + 12] = bcd(Math.floor(lba / 4500));
    raw[o + 13] = bcd(Math.floor(lba / 75) % 60);
    raw[o + 14] = bcd(lba % 75);
    raw[o + 15] = 2; // mode 2
    raw[o + 18] = 8; // form 1 data subheader
    raw[o + 22] = 8;
    cooked.copy(raw, o + 24, i * 2048, i * 2048 + 2048);
  }
  // pad data track to a few hundred extra sectors so it spans several PBP blocks
  const pad = Buffer.alloc(200 * 2352, 1);
  const track1 = path.join(dir, `${name} (Track 1).bin`);
  fs.writeFileSync(track1, Buffer.concat([raw, pad]));
  const audio = Buffer.alloc(audioSeconds * 75 * 2352);
  for (let i = 0; i < audio.length; i += 2) audio.writeInt16LE(Math.round(Math.sin(i / 40) * 8000), i);
  const track2 = path.join(dir, `${name} (Track 2).bin`);
  fs.writeFileSync(track2, audio);
  const cue = path.join(dir, `${name}.cue`);
  fs.writeFileSync(
    cue,
    `FILE "${path.basename(track1)}" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\nFILE "${path.basename(track2)}" BINARY\r\n  TRACK 02 AUDIO\r\n    INDEX 00 00:00:00\r\n    INDEX 01 00:02:00\r\n`
  );
  fs.rmSync(src, { recursive: true });
  fs.rmSync(iso);
  return { cue, track1, track2 };
};
