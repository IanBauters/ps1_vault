// Redump DAT import, matching and name parsing.
'use strict';
const fs = require('fs');

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function attrs(tag) {
  const out = {};
  const re = /(\w+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = decodeEntities(m[2]);
  return out;
}

/** Parse a Logiqx-style Redump DAT. Returns [{ game, serial, roms: [{name,size,crc,md5,sha1}] }] */
function parseDat(text) {
  const games = [];
  const gameRe = /<game\b([^>]*)>([\s\S]*?)<\/game>/g;
  let g;
  while ((g = gameRe.exec(text))) {
    const ga = attrs(g[1]);
    const body = g[2];
    const serial = (body.match(/<serial>([^<]*)<\/serial>/) || [])[1];
    const roms = [];
    const romRe = /<rom\b([^>]*)\/?>/g;
    let r;
    while ((r = romRe.exec(body))) {
      const a = attrs(r[1]);
      roms.push({ name: a.name, size: Number(a.size || 0), crc: (a.crc || '').toLowerCase(), md5: (a.md5 || '').toLowerCase(), sha1: (a.sha1 || '').toLowerCase() });
    }
    games.push({ game: ga.name, serial: serial ? decodeEntities(serial) : null, roms });
  }
  return games;
}

const REGIONS = ['Europe', 'USA', 'Japan', 'Germany', 'France', 'Netherlands', 'Belgium', 'Spain', 'Italy', 'UK', 'Australia', 'Sweden', 'Scandinavia', 'Asia', 'Korea', 'World', 'Canada', 'Brazil', 'Portugal', 'Denmark', 'Norway', 'Finland', 'Austria', 'Switzerland', 'Greece', 'Poland', 'Russia'];

/** Split a Redump name into title, regions, languages, disc number and extra tags. */
function parseName(name) {
  const tags = [];
  let title = name;
  const re = /\s*\(([^()]*)\)\s*$/;
  let m;
  while ((m = title.match(re))) {
    tags.unshift(m[1]);
    title = title.slice(0, m.index);
  }
  const out = { title: title.trim(), regions: [], languages: [], disc: null, extra: [] };
  for (const t of tags) {
    const parts = t.split(',').map((x) => x.trim());
    if (parts.every((p) => REGIONS.includes(p))) out.regions.push(...parts);
    else if (parts.every((p) => /^[A-Z][a-z]$/.test(p))) out.languages.push(...parts);
    else if (/^Disc \d+$/i.test(t)) out.disc = Number(t.replace(/\D/g, ''));
    else out.extra.push(t);
  }
  return out;
}

/** Display title: Redump uses " - " where the box uses ": ". */
function displayTitle(title) {
  return title.replace(/ - /, ': ');
}

function regionLabel(regions) {
  if (!regions.length) return '';
  if (regions.some((r) => ['USA', 'Canada'].includes(r))) return 'NTSC-U';
  if (regions.some((r) => ['Japan', 'Asia', 'Korea'].includes(r))) return 'NTSC-J';
  return 'PAL';
}

function loadDatFile(file) {
  return parseDat(fs.readFileSync(file, 'utf8'));
}

module.exports = { parseDat, parseName, displayTitle, regionLabel, loadDatFile };
