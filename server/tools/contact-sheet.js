#!/usr/bin/env node
// Contact sheet of scan processing: every scan processed as an import does it, on one image,
// so a person can look at all cut-outs before a build is called done.
// Use: node tools/contact-sheet.js out.jpg scan1.png scan2.png …  (or a folder)
'use strict';
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const sp = require('../lib/scanproc');
const { discCutout } = require('../lib/scans');

async function main() {
  const [out, ...args] = process.argv.slice(2);
  if (!out || !args.length) {
    console.log('Use: node tools/contact-sheet.js out.jpg <scans or folders>');
    process.exit(1);
  }
  const files = args.flatMap((a) => (fs.statSync(a).isDirectory() ? fs.readdirSync(a).filter((f) => /\.(png|jpe?g|tiff?)$/i.test(f)).sort().map((f) => path.join(a, f)) : [a]));
  const tiles = [];
  const sheets = [];
  const frame = (b) => sharp(b).extend({ top: 6, bottom: 6, left: 6, right: 6, background: '#ff00ff' }).png().toBuffer();
  for (const f of files) {
    const det = await sp.detect(f);
    const t = sp.typeOf(det);
    if (t === 'booklet_sheet') { sheets.push({ file: f, det }); continue; }
    if (t === 'other') { tiles.push({ b: await frame(await sharp(f).resize(800).png().toBuffer()), label: `${path.basename(f)}: NOT RECOGNISED` }); continue; }
    let { buffer, proc } = await sp.processSingle(f, det, t);
    if (t === 'disc') buffer = await sharp(await discCutout(buffer, { tight: true })).flatten({ background: '#ff00ff' }).png().toBuffer();
    else buffer = await frame(buffer);
    tiles.push({ b: buffer, label: `${path.basename(f)} ${t}${proc.centre ? ' (hole)' : t === 'disc' ? ' (outline)' : ''}${proc.sure === false ? ' ?' : ''}` });
  }
  if (sheets.length) {
    const pages = await sp.bookletPages(sheets);
    for (const w of pages.warnings || []) console.log('WARNING:', w);
    for (const p of pages) tiles.push({ b: await frame(p.buffer), label: `page ${p.page}${p.proc.sure ? '' : ' ?'}` });
  }
  const T = 360;
  const cols = 6;
  const rows = Math.ceil(tiles.length / cols);
  const comp = [];
  for (const [i, t] of tiles.entries()) {
    const img = await sharp(t.b).resize(T - 10, T - 30, { fit: 'contain', background: '#333' }).png().toBuffer();
    const label = Buffer.from(`<svg width="${T}" height="24"><text x="4" y="17" font-size="14" fill="#fff" font-family="DejaVu Sans">${t.label.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text></svg>`);
    comp.push({ input: img, left: (i % cols) * T + 5, top: Math.floor(i / cols) * T + 25 }, { input: label, left: (i % cols) * T, top: Math.floor(i / cols) * T });
  }
  await sharp({ create: { width: cols * T, height: rows * T, channels: 3, background: '#222' } }).composite(comp).jpeg({ quality: 85 }).toFile(out);
  console.log(`${tiles.length} images in ${out}. Magenta is outside the cut-out: no white may show next to it.`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
