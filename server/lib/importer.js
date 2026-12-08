// Imports a folder or archive: disc rips (cue/bin, chd), .sbi files and scans.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('./config');
const store = require('./db');
const discs = require('./discs');
const scans = require('./scans');

const { parseName, displayTitle } = require('./redump');

const run = promisify(execFile);
const ARCHIVES = ['.zip', '.7z', '.rar'];

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === '__MACOSX') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** "54eaa0fd-Magical_Racing_Tour.zip" → "Magical Racing Tour" */
function nameFromSource(src) {
  return path
    .basename(src, path.extname(src))
    .replace(/^[0-9a-f]{8}-/i, '')
    .replace(/[_.]+/g, ' ')
    .replace(/\s*\((Disc \d+|Track \d+)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Folder or file name as a game title: drops Redump-style tags like (Europe) (En,Fr). */
function titleFromSource(src) {
  const n = nameFromSource(src);
  return n ? displayTitle(parseName(n).title) || n : '';
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
const STOP = new Set(['the', 'a', 'of', 'and', 'de', 'het', 'een', 'disney', 's', 'pal', 'europe']);

/** Find a game whose title contains all significant words of `name`. */
function findGameByName(name) {
  const words = norm(name).filter((w) => !STOP.has(w));
  if (!words.length) return null;
  const hits = store.all('SELECT id, title FROM games').filter((g) => {
    const t = new Set(norm(g.title));
    return words.every((w) => t.has(w));
  });
  return hits.length === 1 ? hits[0] : null;
}

const PIXAR = ['toy story', 'bug s life', 'monsters', 'finding nemo', 'incredibles', 'cars', 'ratatouille', 'wall e', 'up'];
function guessFranchise(title) {
  const t = norm(title).join(' ');
  if (t.includes('star wars') || t.includes('episode i') || t.includes('jedi') || t.includes('rebel assault')) return 'Star Wars';
  if (PIXAR.some((p) => (' ' + t + ' ').includes(` ${p} `))) return 'Pixar';
  return 'Disney';
}

function findOrCreateGame(title) {
  const exact = store.all('SELECT id, title FROM games').find((g) => norm(g.title).join(' ') === norm(title).join(' '));
  if (exact) return exact.id;
  const { lastInsertRowid } = store.run('INSERT INTO games(title, franchise) VALUES(?, ?)', title, guessFranchise(title));
  return Number(lastInsertRowid);
}

function createEdition(gameId, info) {
  const label = (info.extra || []).filter((x) => !/^(v\d|Rev )/i.test(x)).join(', ') || 'Original';
  const { lastInsertRowid } = store.run(
    'INSERT INTO editions(game_id, label, region, languages, serial) VALUES(?,?,?,?,?)',
    gameId, label, info.region || null, (info.languages || []).join(', ') || null, info.serial || null
  );
  return Number(lastInsertRowid);
}

async function extractArchive(file, ctx) {
  fs.mkdirSync(config.tmpDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(config.tmpDir, 'import-'));
  ctx.progress(0.01, `Unpacking ${path.basename(file)}`);
  await run('7z', ['x', '-y', `-o${dir}`, file], { maxBuffer: 1 << 26 });
  return dir;
}

/**
 * Import one source (folder, archive or single file).
 * Everything inside one source is treated as one edition.
 * opts.editionId: attach to this edition instead of guessing.
 */
async function importSource(src, ctx = { progress() {}, log() {} }, opts = {}) {
  const report = { source: path.basename(src), discs: [], scans: 0, booklet: 0, skipped: [], editionId: null, gameId: null };
  const temps = [];
  try {
    let root = src;
    let files;
    if (fs.statSync(src).isDirectory()) files = walk(src);
    else if (ARCHIVES.includes(path.extname(src).toLowerCase())) {
      root = await extractArchive(src, ctx);
      temps.push(root);
      files = walk(root);
    } else files = [src];

    // Nested archives (e.g. a zip of zips) are unpacked once.
    for (const f of files.filter((x) => ARCHIVES.includes(path.extname(x).toLowerCase()))) {
      const d = await extractArchive(f, ctx);
      temps.push(d);
      files.push(...walk(d));
    }
    files = files.filter((x) => !ARCHIVES.includes(path.extname(x).toLowerCase()));

    const ext = (f) => path.extname(f).toLowerCase();
    let cues = files.filter((f) => ext(f) === '.cue');
    const bins = files.filter((f) => ext(f) === '.bin');
    const usedBins = new Set();
    for (const c of cues) {
      try {
        const { parseCue } = require('./cue');
        for (const f of parseCue(c).files) usedBins.add(path.resolve(f.path));
      } catch {
        /* reported later */
      }
    }
    // Loose bins without a cue get a simple single-track cue.
    for (const b of bins.filter((x) => !usedBins.has(path.resolve(x)))) {
      if (fs.statSync(b).size % 2352 !== 0) {
        report.skipped.push(`${path.basename(b)} (not a raw 2352-byte image)`);
        continue;
      }
      const tmpDir = fs.mkdtempSync(path.join(config.tmpDir, 'cue-'));
      temps.push(tmpDir);
      const target = path.join(tmpDir, path.basename(b));
      fs.symlinkSync(path.resolve(b), target);
      const c = path.join(tmpDir, path.basename(b, '.bin') + '.cue');
      fs.writeFileSync(c, `FILE "${path.basename(b)}" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n`);
      cues.push(c);
    }
    for (const chd of files.filter((f) => ext(f) === '.chd')) {
      const d = fs.mkdtempSync(path.join(config.tmpDir, 'chd-'));
      temps.push(d);
      ctx.progress(0.02, `Unpacking ${path.basename(chd)}`);
      cues.push(await discs.chdToCue(chd, d));
    }
    for (const f of files.filter((x) => ['.iso', '.img', '.pbp', '.ecm', '.mds', '.ccd'].includes(ext(x)))) {
      report.skipped.push(`${path.basename(f)} (format not supported yet, use BIN/CUE or CHD)`);
    }

    // Order discs by "(Disc N)" in the name.
    const discNo = (f) => Number((path.basename(f).match(/\(Disc (\d+)\)/i) || [])[1] || 0);
    cues.sort((a, b) => discNo(a) - discNo(b) || a.localeCompare(b));

    const sbis = files.filter((f) => ext(f) === '.sbi');
    const imported = [];
    for (const [i, c] of cues.entries()) {
      const sub = { progress: (p, m) => ctx.progress(0.05 + ((i + p) / Math.max(cues.length, 1)) * 0.6, m), log: ctx.log };
      const base = path.basename(c, '.cue').toLowerCase();
      const sbi = sbis.find((s) => path.basename(s, '.sbi').toLowerCase() === base) || (cues.length === 1 ? sbis[0] : null);
      try {
        const r = await discs.importCue(c, sub, { sbi });
        imported.push(r);
        report.discs.push({ dumpId: r.dumpId, title: r.title, disc: r.disc, verified: r.verified, duplicate: r.duplicate, serial: r.serial });
      } catch (e) {
        report.skipped.push(`${path.basename(c)} (${e.message})`);
      }
    }

    // Work out which edition this all belongs to.
    let editionId = opts.editionId || null;
    if (!editionId && imported.length) {
      for (const r of imported) {
        const row = store.get('SELECT edition_id FROM edition_discs WHERE dump_id = ?', r.dumpId);
        if (row) {
          editionId = row.edition_id;
          break;
        }
      }
      const first = imported[0];
      if (!editionId && first.serial) {
        const row = store.get('SELECT e.id FROM editions e WHERE e.serial = ? ORDER BY e.id LIMIT 1', first.serial);
        if (row) editionId = row.id;
      }
      if (!editionId) {
        const title = first.redumpName ? first.title : titleFromSource(src) || first.title;
        editionId = createEdition(findOrCreateGame(title), first);
      }
    }
    if (editionId && imported.length) {
      imported.forEach((r, i) => {
        const no = r.disc && imported.length > 1 ? r.disc : imported.length > 1 ? i + 1 : r.disc || 1;
        store.run('INSERT INTO edition_discs(edition_id, disc_no, dump_id) VALUES(?,?,?) ON CONFLICT(edition_id, disc_no) DO UPDATE SET dump_id = excluded.dump_id', editionId, no, r.dumpId);
      });
      const ed = store.get('SELECT * FROM editions WHERE id = ?', editionId);
      if (!ed.serial && imported[0].serial) store.run('UPDATE editions SET serial = ? WHERE id = ?', imported[0].serial, editionId);
    }

    // Scans.
    const images = files.filter((f) => scans.isImage(f));
    const pdfs = files.filter((f) => ext(f) === '.pdf');
    if ((images.length || pdfs.length) && !editionId) {
      const name = titleFromSource(src);
      const game = findGameByName(name);
      if (game) {
        const eds = store.all('SELECT id FROM editions WHERE game_id = ?', game.id);
        editionId = eds.length === 1 ? eds[0].id : null;
        if (!editionId) editionId = createEdition(game.id, { extra: ['Unsorted scans'] });
      } else {
        editionId = createEdition(findOrCreateGame(name || 'Unknown game'), {});
      }
    }
    const items = images.map((f) => ({ f, ...scans.classify(f) }));
    // Numbered images in a "booklet" folder are booklet pages.
    for (const it of items) if (it.kind === 'other' && /booklet|manual|handleiding/i.test(path.dirname(path.relative(root, it.f)))) {
      it.kind = 'booklet_page';
      it.page = Number((path.basename(it.f).match(/(\d+)/) || [])[1] || 0) || null;
    }
    items.sort((a, b) => (a.page || 0) - (b.page || 0) || a.f.localeCompare(b.f, undefined, { numeric: true }));
    let n = 0;
    const totalScans = items.length + pdfs.length;
    for (const it of items) {
      ctx.progress(0.7 + (n++ / Math.max(totalScans, 1)) * 0.28, `Processing ${path.basename(it.f)}`);
      try {
        await scans.addImage(editionId, it.f, it.kind, it.page);
        if (it.kind === 'booklet_page') report.booklet++;
        else report.scans++;
      } catch (e) {
        report.skipped.push(`${path.basename(it.f)} (${e.message})`);
      }
    }
    for (const pdf of pdfs) {
      ctx.progress(0.7 + (n++ / Math.max(totalScans, 1)) * 0.28, `Splitting ${path.basename(pdf)}`);
      try {
        report.booklet += await scans.addBookletPdf(editionId, pdf);
      } catch (e) {
        report.skipped.push(`${path.basename(pdf)} (${e.message})`);
      }
    }
    if (report.booklet) {
      ctx.progress(0.99, 'Making the booklet PDF');
      await scans.buildBookletPdf(editionId);
    }
    report.editionId = editionId;
    report.gameId = editionId ? store.get('SELECT game_id FROM editions WHERE id = ?', editionId).game_id : null;
    return report;
  } finally {
    for (const t of temps) fs.rmSync(t, { recursive: true, force: true });
  }
}

/** Things waiting in the inbox folder (top level only). */
function listInbox() {
  fs.mkdirSync(config.inboxDir, { recursive: true });
  return fs
    .readdirSync(config.inboxDir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.') && !e.name.startsWith('_') && e.name !== '@eaDir' && e.name !== '#recycle')
    .map((e) => {
      const p = path.join(config.inboxDir, e.name);
      const st = fs.statSync(p);
      let size = st.size;
      if (e.isDirectory()) size = walk(p).reduce((s, f) => s + fs.statSync(f).size, 0);
      return { name: e.name, dir: e.isDirectory(), size, modified: st.mtime };
    });
}

/** After a successful import, move the source to inbox/_imported so it isn't imported twice. */
function archiveInboxItem(name) {
  const src = path.join(config.inboxDir, name);
  const doneDir = path.join(config.inboxDir, '_imported');
  fs.mkdirSync(doneDir, { recursive: true });
  let target = path.join(doneDir, name);
  if (fs.existsSync(target)) target = path.join(doneDir, `${Date.now()}-${name}`);
  fs.renameSync(src, target);
}

module.exports = { importSource, listInbox, archiveInboxItem, nameFromSource, findGameByName };
