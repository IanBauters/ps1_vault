// Scan handling: classification, cropping, disc cut-outs, booklet pages and PDF/A.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const sharp = require('sharp');
const config = require('./config');
const store = require('./db');

const run = promisify(execFile);
sharp.cache(false);

const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.webp', '.bmp', '.heic'];
const KIND_ORDER = ['front', 'back', 'spine', 'disc', 'disc_bottom', 'inlay', 'booklet_page', 'screenshot', 'other'];

function isImage(f) {
  return IMAGE_EXT.includes(path.extname(f).toLowerCase());
}

/** Guess what a scan shows from its file name. */
function classify(file) {
  const n = path.basename(file, path.extname(file)).toLowerCase().replace(/[_\-.]+/g, ' ');
  const page = (n.match(/(?:page|pagina|p)\s*(\d+)$/) || n.match(/(\d+)$/) || [])[1];
  if (/\b(bottom|underside|onderkant|data side)\b/.test(n)) return { kind: 'disc_bottom' };
  if (/\b(front|cover|voorkant|voor)\b/.test(n)) return { kind: 'front' };
  if (/\b(back|rear|achterkant|achter)\b/.test(n)) return { kind: 'back' };
  if (/\b(spine|rug)\b/.test(n)) return { kind: 'spine' };
  if (/\b(cd|disc|disk|schijf)\b/.test(n)) return { kind: 'disc' };
  if (/\b(inlay|inner|binnen)\b/.test(n)) return { kind: 'inlay' };
  if (/\b(booklet|manual|handleiding|boekje)\b/.test(n)) return { kind: 'booklet_page', page: page ? Number(page) : null };
  return { kind: 'other' };
}

function edDir(editionId) {
  const d = path.join(config.scansDir, String(editionId));
  fs.mkdirSync(path.join(d, 'orig'), { recursive: true });
  return d;
}

function uniqueName(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext).replace(/[^\w\- .()]+/g, '_');
  let candidate = base + ext;
  let i = 2;
  while (fs.existsSync(path.join(dir, candidate))) candidate = `${base} ${i++}${ext}`;
  return candidate;
}

/** Trim a plain scanner background, but only when it clearly is a rough, uncropped scan. */
async function autoCrop(input) {
  const meta = await sharp(input).metadata();
  try {
    const { data, info } = await sharp(input).trim({ threshold: 40 }).toBuffer({ resolveWithObject: true });
    const ratio = (info.width * info.height) / (meta.width * meta.height);
    if (ratio < 0.85 && info.width > 200 && info.height > 200) return { buffer: data, cropped: true };
  } catch {
    /* nothing to trim */
  }
  return { buffer: await sharp(input).toBuffer(), cropped: false };
}

/** Cut a disc scan into a circle with the centre hole removed. */
async function discCutout(input, { tight = false } = {}) {
  let img = sharp(input).rotate();
  if (!tight) {
    try {
      img = sharp(await img.trim({ threshold: 40 }).toBuffer());
    } catch {
      /* already tight */
    }
  }
  const meta = await img.metadata();
  const size = Math.min(meta.width, meta.height, 1600);
  const square = await img.resize(size, size, { fit: 'cover' }).toBuffer();
  const r = size / 2;
  const hole = tight ? r * 0.132 : r * 0.125; // 0.79 cm on a 6.0 cm disc: the hole plus its lit edge
  // ring shape: outer circle minus centre hole (even-odd), everything else transparent
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" fill="#fff" d="M ${r} ${r} m -${r - 1} 0 a ${r - 1} ${r - 1} 0 1 0 ${2 * (r - 1)} 0 a ${r - 1} ${r - 1} 0 1 0 -${2 * (r - 1)} 0 Z M ${r} ${r} m -${hole} 0 a ${hole} ${hole} 0 1 0 ${2 * hole} 0 a ${hole} ${hole} 0 1 0 -${2 * hole} 0 Z"/></svg>`
  );
  return sharp(square).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
}

/** Writes the display image, its thumbnail and (for processed scans) the full-size page; returns the scan row id. */
async function storeDisplay(editionId, { kind, page = null, origName, display, ext, dpi = null, source = 'own', remoteUrl = null, proc = null, full = null }) {
  const dir = edDir(editionId);
  const dmeta = await sharp(display).metadata();
  const { lastInsertRowid } = store.run(
    'INSERT INTO scans(edition_id, kind, page, file, original, width, height, dpi, source, remote_url, proc) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    editionId, kind, page, 'pending', origName, dmeta.width, dmeta.height, dpi, source, remoteUrl, proc ? JSON.stringify(proc) : null
  );
  const id = Number(lastInsertRowid);
  const file = `${id}${ext}`;
  fs.writeFileSync(path.join(dir, file), display);
  await sharp(display).resize({ width: 480, height: 480, fit: 'inside' }).toFormat(ext === '.png' ? 'png' : 'jpeg').toFile(path.join(dir, `${id}_t${ext}`));
  if (full) fs.writeFileSync(path.join(dir, `${id}_full.jpg`), full);
  store.run('UPDATE scans SET file = ? WHERE id = ?', file, id);
  return id;
}

/** Your own scan replaces fetched ones of the same kind, and a PlayStation DataCenter cover replaces a web one. */
function replaceLower(editionId, kind, page, source) {
  const lower = source === 'own' ? ['psxdc', 'web'] : source === 'psxdc' ? ['web'] : [];
  if (lower.length && ['front', 'back', 'inlay', 'disc'].includes(kind)) {
    for (const s of store.all(`SELECT id, page FROM scans WHERE edition_id = ? AND kind = ? AND source IN (${lower.map(() => '?').join(',')})`, editionId, kind, ...lower)) {
      if (kind !== 'disc' || !page || !s.page || s.page === page) deleteScan(s.id);
    }
  }
}

/** Store one image scan for an edition. Returns the scan row id. */
async function addImage(editionId, srcPath, kind, page = null, { source = 'own', remoteUrl = null, noCrop = false } = {}) {
  const dir = edDir(editionId);
  const origName = uniqueName(path.join(dir, 'orig'), path.basename(srcPath));
  fs.copyFileSync(srcPath, path.join(dir, 'orig', origName));
  const meta = await sharp(srcPath).metadata();
  const dpi = meta.density ? Math.round(meta.density) : null;
  let display;
  let ext;
  if (kind === 'disc') {
    display = await discCutout(srcPath);
    ext = '.png';
  } else {
    const rotated = await sharp(srcPath).rotate().toBuffer();
    const { buffer } = noCrop || kind === 'screenshot' ? { buffer: rotated } : await autoCrop(rotated);
    display = await sharp(buffer).resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
    ext = '.jpg';
  }
  const id = await storeDisplay(editionId, { kind, page, origName, display, ext, dpi, source, remoteUrl });
  // the back of your own case carries its barcode: that one becomes the edition's barcode
  if (source === 'own' && ['back', 'inlay'].includes(kind)) await barcodeFromScan(editionId, srcPath);
  replaceLower(editionId, kind, page, source);
  return id;
}

/** Display image, and for pages the full-size image for the PDF, from a processed scan. */
const PDF_DPI = 300; // booklet PDF pages; the originals keep their full resolution

async function imagesFor(kind, buffer, proc, dpi = null) {
  if (kind === 'disc' || kind === 'disc_bottom') return { display: await discCutout(buffer, { tight: true }), ext: '.png', full: null };
  let img = () => sharp(buffer, { limitInputPixels: false });
  const grey = !!proc?.grey;
  const enc = (s, q) => (grey ? s.toColourspace('b-w') : s).jpeg({ quality: q });
  const display = await enc(img().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }), 90).toBuffer();
  let full = null;
  if (kind === 'booklet_page') {
    const m = await img().metadata();
    const f = dpi && dpi > PDF_DPI ? PDF_DPI / dpi : 1;
    full = await enc(f < 1 ? img().resize(Math.round(m.width * f)) : img(), 92).toBuffer();
  }
  return { display, ext: '.jpg', full };
}

/**
 * Stores a scan that the scan processing has straightened, cropped and turned (lib/scanproc.js).
 * Several pages can come from one sheet scan: origCache keeps one stored original per source file.
 */
async function addProcessed(editionId, srcPath, kind, page, buffer, proc, { dpi = null, origCache = new Map() } = {}) {
  const dir = edDir(editionId);
  let origName = origCache.get(srcPath);
  if (!origName) {
    origName = uniqueName(path.join(dir, 'orig'), path.basename(srcPath));
    fs.copyFileSync(srcPath, path.join(dir, 'orig', origName));
    origCache.set(srcPath, origName);
  }
  if (dpi) proc = { ...proc, dpi };
  const { display, ext, full } = await imagesFor(kind, buffer, proc, dpi);
  const id = await storeDisplay(editionId, { kind, page, origName, display, ext, dpi: kind === 'booklet_page' && dpi > PDF_DPI ? PDF_DPI : dpi, proc, full });
  if (['back', 'inlay'].includes(kind)) await barcodeFromScan(editionId, srcPath);
  replaceLower(editionId, kind, page, 'own');
  return id;
}

/**
 * Makes a scan again from its original, with a change from the check screen:
 * { turn: 90 | -90 | 180 } turns a page or cover; { discAngle } sets the disc's angle in degrees.
 */
async function reprocess(scanId, change = {}) {
  const s = store.get('SELECT * FROM scans WHERE id = ?', scanId);
  if (!s || !s.original) throw new Error('This scan has no original to work from');
  const dir = edDir(s.edition_id);
  const orig = path.join(dir, 'orig', s.original);
  if (!isImage(orig)) throw new Error('Only image scans can be turned');
  const proc = s.proc ? JSON.parse(s.proc) : { type: 'plain', turn: 0 };
  const isDisc = s.kind === 'disc' || s.kind === 'disc_bottom';
  if (isDisc && proc.type === 'plain') throw new Error('This disc scan was not processed; upload it again to level it');
  if (change.turn) {
    const t = ((Number(change.turn) % 360) + 360) % 360;
    if (isDisc) proc.discAngle = Number((((proc.discAngle || 0) + t + 540) % 360) - 180);
    else if (proc.half) proc.pageTurn = ((proc.pageTurn || 0) + t) % 360;
    else proc.turn = ((proc.turn || 0) + t) % 360;
  }
  if (change.discAngle !== undefined && isDisc) proc.discAngle = Math.max(-180, Math.min(180, Number(change.discAngle) || 0));
  proc.checked = true;
  const buffer = await require('./scanproc').render(orig, proc);
  await rewrite(s, buffer, proc);
  if (s.kind === 'booklet_page') bookletLater(s.edition_id);
  return { id: s.id, proc };
}

/** Replaces the images of a scan row with a newly processed image, keeping its id, kind and page. */
async function rewrite(s, buffer, proc) {
  const dir = edDir(s.edition_id);
  const { display, ext, full } = await imagesFor(s.kind, buffer, proc, proc.dpi || null);
  for (const f of [s.file, s.file.replace(/(\.\w+)$/, '_t$1'), `${s.id}_full.jpg`]) fs.rmSync(path.join(dir, f), { force: true });
  const file = `${s.id}${ext}`;
  fs.writeFileSync(path.join(dir, file), display);
  await sharp(display).resize({ width: 480, height: 480, fit: 'inside' }).toFormat(ext === '.png' ? 'png' : 'jpeg').toFile(path.join(dir, `${s.id}_t${ext}`));
  if (full) fs.writeFileSync(path.join(dir, `${s.id}_full.jpg`), full);
  const m = await sharp(display).metadata();
  store.run('UPDATE scans SET file = ?, width = ?, height = ?, proc = ? WHERE id = ?', file, m.width, m.height, JSON.stringify(proc), s.id);
}

/**
 * Processes all flatbed scans of an edition again from their originals, with the current scan processing:
 * fronts, backs and discs in place (same kind), and the booklet from its sheets.
 */
async function redoScans(editionId, ctx = { progress() {} }) {
  const sp = require('./scanproc');
  const dir = edDir(editionId);
  const singles = store.all("SELECT * FROM scans WHERE edition_id = ? AND proc IS NOT NULL AND kind != 'booklet_page'", editionId)
    .filter((r) => { const p = JSON.parse(r.proc); return p.type !== 'booklet_sheet' && p.type !== 'plain' && !p.fromBooklet; });
  const out = { scans: 0, pages: 0, skipped: [] };
  for (const [i, s] of singles.entries()) {
    ctx.progress(0.02 + 0.4 * (i / Math.max(singles.length, 1)), `Processing ${s.original} again`);
    const orig = path.join(dir, 'orig', s.original);
    try {
      const det = await sp.detect(orig);
      if (!det) throw new Error('no item found on the scan');
      let type = sp.typeOf(det);
      if (s.kind === 'disc' || s.kind === 'disc_bottom') type = 'disc';
      else if (['front', 'back', 'inlay', 'spine', 'other'].includes(s.kind)) type = type === 'back' || type === 'front' ? type : s.kind === 'back' ? 'back' : 'front';
      let { buffer, proc } = await sp.processSingle(orig, det, type);
      proc.dpi = Math.round(det.dpi);
      // a turn or angle set by hand on the check screen stays
      const before = JSON.parse(s.proc);
      if (before.checked && before.type === proc.type) {
        if (proc.type === 'disc') proc.discAngle = before.discAngle ?? proc.discAngle;
        else proc.turn = before.turn ?? proc.turn;
        proc.checked = true;
        buffer = await sp.render(orig, proc);
      }
      if (s.kind === 'disc_bottom') s.kind = 'disc';
      store.run('UPDATE scans SET kind = ? WHERE id = ?', s.kind, s.id);
      await rewrite(s, buffer, proc);
      out.scans++;
    } catch (e) {
      out.skipped.push(`${s.original} (${e.message})`);
    }
  }
  const hasSheets = store.all("SELECT proc FROM scans WHERE edition_id = ? AND kind = 'booklet_page' AND proc IS NOT NULL", editionId).some((r) => JSON.parse(r.proc).type === 'booklet_sheet');
  if (hasSheets) {
    const r = await redoBooklet(editionId, { progress: (p, m) => ctx.progress(0.45 + 0.55 * p, m) });
    out.pages = r.pages;
    out.warnings = r.warnings;
  }
  return out;
}

/** Reads the barcode on a case scan and gives it to the edition. Never fails the upload. */
async function barcodeFromScan(editionId, file) {
  try {
    const code = await require('./scancode').readBarcode(file);
    if (!code) return null;
    const r = require('./barcodes').addFromScan(editionId, code);
    if (r?.taken) console.log(`[scans] barcode ${code} on this scan already belongs to edition ${r.taken}`);
    return r;
  } catch (e) {
    console.log('[scans] could not read a barcode:', e.message);
    return null;
  }
}

/** Split a booklet PDF into page scans, keeping the PDF itself as the original. */
async function addBookletPdf(editionId, pdfPath) {
  const dir = edDir(editionId);
  const origName = uniqueName(path.join(dir, 'orig'), path.basename(pdfPath));
  fs.copyFileSync(pdfPath, path.join(dir, 'orig', origName));
  // Render at the resolution of the images inside, so nothing is upscaled or thrown away.
  let ppi = 300;
  try {
    const { stdout } = await run('pdfimages', ['-list', pdfPath]);
    const vals = stdout.split('\n').slice(2).map((l) => Number(l.trim().split(/\s+/)[12])).filter((n) => n > 0);
    if (vals.length) ppi = Math.min(600, Math.max(...vals));
  } catch {
    /* fall back to 300 */
  }
  const tmp = fs.mkdtempSync(path.join(config.tmpDir, 'pdf-'));
  try {
    await run('pdftoppm', ['-r', String(ppi), '-png', pdfPath, path.join(tmp, 'p')], { maxBuffer: 1 << 26 });
    const pages = fs.readdirSync(tmp).filter((f) => f.endsWith('.png')).sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));
    const start = (store.get("SELECT MAX(page) AS m FROM scans WHERE edition_id = ? AND kind = 'booklet_page'", editionId).m || 0) + 1;
    for (let i = 0; i < pages.length; i++) {
      const id = await addImage(editionId, path.join(tmp, pages[i]), 'booklet_page', start + i);
      store.run('UPDATE scans SET dpi = ? WHERE id = ?', ppi, id);
    }
    return pages.length;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Minimal PDF writer that embeds JPEG pages as-is. */
function jpegPdf(pages) {
  const objs = [];
  const add = (s) => objs.push(s) && objs.length;
  const catalog = add(null);
  const pagesObj = add(null);
  const kids = [];
  for (const p of pages) {
    const img = add({ stream: p.jpeg, dict: `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /${p.grey ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>` });
    const W = (p.w / p.dpi) * 72;
    const H = (p.h / p.dpi) * 72;
    const content = Buffer.from(`q ${W.toFixed(2)} 0 0 ${H.toFixed(2)} 0 0 cm /Im0 Do Q`);
    const c = add({ stream: content, dict: `<< /Length ${content.length} >>` });
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const chunks = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let pos = chunks[0].length;
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(pos);
    let b;
    if (typeof o === 'string') b = Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
    else b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, 'latin1'), o.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    chunks.push(b);
    pos += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

/** Build booklet.pdf (PDF/A-2b) from the stored booklet pages. Returns the path or null. */
async function buildBookletPdfNow(editionId) {
  const pages = store.all("SELECT * FROM scans WHERE edition_id = ? AND kind = 'booklet_page' ORDER BY page, id", editionId);
  const dir = edDir(editionId);
  const target = path.join(dir, 'booklet.pdf');
  if (!pages.length) {
    fs.rmSync(target, { force: true });
    return null;
  }
  const items = [];
  for (const p of pages) {
    const full = path.join(dir, `${p.id}_full.jpg`);
    if (fs.existsSync(full)) {
      // processed page: already straight, cut out and (for black-and-white pages) grey
      const m = await sharp(full).metadata();
      items.push({ jpeg: fs.readFileSync(full), w: m.width, h: m.height, dpi: p.dpi || 300, grey: m.channels === 1 });
      continue;
    }
    const src = path.join(dir, 'orig', p.original);
    const img = isImage(src) ? sharp(src).rotate() : sharp(path.join(dir, p.file));
    const { data, info } = await img.flatten({ background: '#ffffff' }).toColourspace('srgb').jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
    items.push({ jpeg: data, w: info.width, h: info.height, dpi: p.dpi || 300 });
  }
  const tmp = path.join(config.tmpDir, `booklet-${editionId}-${Date.now()}.pdf`);
  fs.writeFileSync(tmp, jpegPdf(items));
  try {
    await run('gs', ['-q', '-dBATCH', '-dNOPAUSE', '-dSAFER', '-dPDFA=2', '-dPDFACompatibilityPolicy=1', '-sColorConversionStrategy=RGB', '-sDEVICE=pdfwrite', '-dAutoRotatePages=/None', '-dPassThroughJPEGImages=true', `-sOutputFile=${target}`, tmp], { maxBuffer: 1 << 26 });
  } catch (e) {
    // Ghostscript missing or failing: keep a plain PDF rather than nothing.
    console.warn('PDF/A conversion failed, keeping plain PDF:', e.message);
    fs.copyFileSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return target;
}

/**
 * Makes the booklet again from the stored sheet scans: new outline, new split, new page order.
 * Pages that did not come from sheet scans (a PDF, single page images) are left as they are.
 */
async function redoBooklet(editionId, ctx = { progress() {} }) {
  const sp = require('./scanproc');
  const dir = edDir(editionId);
  const rows = store.all("SELECT * FROM scans WHERE edition_id = ? AND proc IS NOT NULL AND (kind = 'booklet_page' OR (kind = 'front' AND json_extract(proc, '$.fromBooklet') = 1))", editionId)
    .filter((r) => JSON.parse(r.proc).type === 'booklet_sheet');
  const originals = [...new Set(rows.filter((r) => r.kind === 'booklet_page').map((r) => r.original))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!originals.length) throw new Error('This edition has no booklet made from sheet scans');
  const hadFront = rows.some((r) => r.kind === 'front');
  const oldIds = rows.map((r) => r.id);
  // The original sheet scans are only read. The new pages refer to the same originals, and the old
  // pages are removed only after every new page is stored: a failure leaves the old booklet as it was.
  const sheets = [];
  const origCache = new Map();
  for (const [i, o] of originals.entries()) {
    ctx.progress(0.02 + 0.1 * (i / originals.length), `Measuring sheet ${i + 1} of ${originals.length}`);
    const file = path.join(dir, 'orig', o);
    if (!fs.existsSync(file)) throw new Error(`The original scan ${o} is missing`);
    const det = await sp.detect(file);
    if (sp.typeOf(det) !== 'booklet_sheet') throw new Error(`${o} does not look like a booklet sheet any more`);
    sheets.push({ file, det });
    origCache.set(file, o);
  }
  const pages = await sp.bookletPages(sheets, (m) => ctx.progress(0.5, m));
  const q = oldIds.map(() => '?').join(',') || 'NULL';
  const offset = store.get(`SELECT MAX(page) AS m FROM scans WHERE edition_id = ? AND kind = 'booklet_page' AND id NOT IN (${q})`, editionId, ...oldIds).m || 0;
  const added = [];
  try {
    for (const [i, p] of pages.entries()) {
      ctx.progress(0.85 + 0.12 * (i / pages.length), `Saving page ${p.page}`);
      const dpi = Math.round(sheets.find((s) => s.file === p.file).det.dpi);
      added.push(await addProcessed(editionId, p.file, 'booklet_page', offset + p.page, p.buffer, p.proc, { dpi, origCache }));
    }
    const first = pages.find((p) => p.page === 1);
    if (hadFront && first) added.push(await addProcessed(editionId, first.file, 'front', null, first.buffer, { ...first.proc, grey: false, fromBooklet: true }, { dpi: Math.round(sheets[0].det.dpi), origCache }));
  } catch (e) {
    for (const id of added) deleteScan(id); // the old pages still refer to the originals: they stay
    throw e;
  }
  for (const id of oldIds) deleteScan(id);
  ctx.progress(0.98, 'Making the booklet PDF');
  await buildBookletPdf(editionId);
  return { pages: pages.length, sheets: sheets.length, warnings: pages.warnings || [] };
}

// ---------- one change at a time ----------
// Changes to one scan run one after the other; the booklet PDF is made in the background,
// a moment after the last change, one edition at a time.
const locks = new Map();
function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const p = prev.catch(() => {}).then(fn);
  const tail = p.catch(() => {});
  locks.set(key, tail);
  tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return p;
}
const pdfTimers = new Map();
function bookletLater(editionId, delay = 1500) {
  clearTimeout(pdfTimers.get(editionId));
  pdfTimers.set(editionId, setTimeout(() => {
    pdfTimers.delete(editionId);
    withLock(`pdf-${editionId}`, () => buildBookletPdfNow(editionId)).catch((e) => console.log(`[scans] booklet PDF for edition ${editionId}: ${e.message}`));
  }, delay));
}
/** Waits until no booklet PDF is planned or being made for this edition (tests, jobs). */
async function bookletSettled(editionId) {
  while (pdfTimers.has(editionId) || locks.has(`pdf-${editionId}`)) await new Promise((r) => setTimeout(r, 50));
}

/** Makes the booklet PDF now, after any build already running for this edition. */
const buildBookletPdf = (editionId) => withLock(`pdf-${editionId}`, () => buildBookletPdfNow(editionId));

function deleteScan(id) {
  const s = store.get('SELECT * FROM scans WHERE id = ?', id);
  if (!s) return;
  const dir = edDir(s.edition_id);
  for (const f of [s.file, s.file.replace(/(\.\w+)$/, '_t$1'), `${s.id}_full.jpg`]) fs.rmSync(path.join(dir, f), { force: true });
  const others = store.get('SELECT COUNT(*) AS n FROM scans WHERE edition_id = ? AND original = ? AND id != ?', s.edition_id, s.original, id).n;
  if (!others && s.original) fs.rmSync(path.join(dir, 'orig', s.original), { force: true });
  store.run('DELETE FROM scans WHERE id = ?', id);
}

module.exports = { withLock, bookletLater, bookletSettled, discCutout, barcodeFromScan, classify, isImage, addImage, addProcessed, reprocess, redoBooklet, redoScans, addBookletPdf, buildBookletPdf, deleteScan, edDir, KIND_ORDER, jpegPdf };
