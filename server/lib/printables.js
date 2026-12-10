// Things to print for the disc console: the mini disc (STL) and round labels for it (PDF).
'use strict';
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const store = require('./db');
const scans = require('./scans');

// The mini disc: an 80 mm disc (the size of a mini CD) with a pocket for a 25 mm NFC coin underneath, in the centre,
// so the reader finds the tag however the disc is turned. The top stays flat for the label.
const DISC = { diameter: 80, height: 2.4, pocketDiameter: 25.6, pocketDepth: 1.2, chamfer: 0.4 };
const LABEL_MM = DISC.diameter - 1; // 0.5 mm smaller all round, so the edge doesn't lift
const HOLE_RATIO = 15 / 120; // the centre hole of a real PS1 disc

/** Binary STL of a solid of revolution: profile [[r, z], ...] turned around the Z axis. */
function revolveStl(profile, segments = 160, name = 'mini disc') {
  const tris = [];
  const pt = (r, z, i) => {
    const a = ((i % segments) / segments) * Math.PI * 2;
    return [r * Math.cos(a), r * Math.sin(a), z];
  };
  for (let k = 0; k < profile.length; k++) {
    const [r1, z1] = profile[k];
    const [r2, z2] = profile[(k + 1) % profile.length];
    if (r1 === 0 && r2 === 0) continue; // along the axis: no surface
    for (let i = 0; i < segments; i++) {
      const a = pt(r1, z1, i);
      const b = pt(r1, z1, i + 1);
      const c = pt(r2, z2, i + 1);
      const d = pt(r2, z2, i);
      if (r1 !== 0) tris.push([a, b, c]);
      if (r2 !== 0) tris.push([a, c, d]);
    }
  }
  // make the normals point outwards: flip everything if the signed volume comes out negative
  let vol = 0;
  for (const [a, b, c] of tris) vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  if (vol < 0) for (const t of tris) [t[1], t[2]] = [t[2], t[1]];

  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write(`${name}`.padEnd(80, ' ').slice(0, 80), 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  let o = 84;
  for (const [a, b, c] of tris) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n) || 1;
    for (const x of [...n.map((q) => q / len), ...a, ...b, ...c]) {
      buf.writeFloatLE(x, o);
      o += 4;
    }
    buf.writeUInt16LE(0, o);
    o += 2;
  }
  return { stl: buf, volume: Math.abs(vol), triangles: tris.length };
}

function miniDiscStl(opts = {}) {
  const d = { ...DISC, ...opts };
  const R = d.diameter / 2;
  const rp = d.pocketDiameter / 2;
  // cross-section, from the axis at the pocket ceiling, around the outside, back to the axis on top
  const profile = [
    [0, d.pocketDepth],
    [rp, d.pocketDepth],
    [rp, 0],
    [R - d.chamfer, 0],
    [R, d.chamfer],
    [R, d.height],
    [0, d.height],
  ];
  return revolveStl(profile).stl;
}

/** The best picture for an edition's label: own disc scan, then the PlayStation DataCenter one, then the front cover. */
function labelSource(editionId) {
  const pick = (kind) =>
    store.get(`SELECT * FROM scans WHERE edition_id = ? AND kind = ? ORDER BY CASE source WHEN 'own' THEN 0 ELSE 1 END, COALESCE(page, 1), id LIMIT 1`, editionId, kind);
  const s = pick('disc') || pick('front');
  if (!s) return null;
  return { kind: s.kind, file: path.join(scans.edDir(editionId), s.file) };
}

async function labelImage(src, px) {
  const r = px / 2;
  const hole = r * HOLE_RATIO;
  const ring = Buffer.from(
    `<svg width="${px}" height="${px}" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" fill="#fff" d="M ${r} ${r} m -${r} 0 a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 -${2 * r} 0 Z M ${r} ${r} m -${hole} 0 a ${hole} ${hole} 0 1 0 ${2 * hole} 0 a ${hole} ${hole} 0 1 0 -${2 * hole} 0 Z"/></svg>`
  );
  const square = await sharp(src.file).resize(px, px, { fit: 'cover', position: 'centre' }).ensureAlpha().toBuffer();
  return sharp(square).composite([{ input: ring, blend: 'dest-in' }]).png().toBuffer();
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

/** A4 sheets of round labels, 6 per page, as a PDF to print at 100 %. */
async function labelSheet(editionIds) {
  const DPI = 300;
  const mm = (v) => Math.round((v * DPI) / 25.4);
  const W = mm(210);
  const H = mm(297);
  const d = mm(LABEL_MM);
  const cellW = mm(95);
  const cellH = mm(92);
  const left = Math.round((W - 2 * cellW) / 2);
  const top = mm(10);
  const items = [];
  for (const id of editionIds) {
    const e = store.get('SELECT e.id, e.label, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', id);
    if (!e) continue;
    const src = labelSource(id);
    items.push({ e, img: src ? await labelImage(src, d) : null });
  }
  if (!items.length) throw Object.assign(new Error('No games picked'), { status: 400 });

  const pages = [];
  for (let p = 0; p < items.length; p += 6) {
    const comps = [];
    let svg = '';
    items.slice(p, p + 6).forEach((it, i) => {
      const x = left + (i % 2) * cellW + Math.round((cellW - d) / 2);
      const y = top + Math.floor(i / 2) * cellH;
      const cx = x + d / 2;
      const cy = y + d / 2;
      if (it.img) comps.push({ input: it.img, left: x, top: y });
      else svg += `<text x="${cx}" y="${cy}" font-family="DejaVu Sans" font-size="${mm(4)}" text-anchor="middle" fill="#888">No disc or cover scan</text>`;
      // cutting line, and the name underneath so you know which is which
      svg += `<circle cx="${cx}" cy="${cy}" r="${d / 2}" fill="none" stroke="#9a9a9a" stroke-width="2"/>`;
      svg += `<text x="${cx}" y="${y + d + mm(5)}" font-family="DejaVu Sans" font-size="${mm(3)}" text-anchor="middle" fill="#555">${esc(it.e.title)}${it.e.label ? ` · ${esc(it.e.label)}` : ''}</text>`;
    });
    svg += `<text x="${W / 2}" y="${H - mm(6)}" font-family="DejaVu Sans" font-size="${mm(2.6)}" text-anchor="middle" fill="#999">Print at 100 % (actual size). Labels are ${LABEL_MM} mm for the ${DISC.diameter} mm mini disc.</text>`;
    comps.push({ input: Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${svg}</svg>`), left: 0, top: 0 });
    const jpeg = await sharp({ create: { width: W, height: H, channels: 3, background: '#ffffff' } })
      .composite(comps)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 92 })
      .toBuffer();
    pages.push({ jpeg, w: W, h: H, dpi: DPI });
  }
  return scans.jpegPdf(pages);
}

module.exports = { DISC, LABEL_MM, miniDiscStl, revolveStl, labelSheet, labelSource };
