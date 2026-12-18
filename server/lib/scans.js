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
async function discCutout(input) {
  let img = sharp(input).rotate();
  try {
    img = sharp(await img.trim({ threshold: 40 }).toBuffer());
  } catch {
    /* already tight */
  }
  const meta = await img.metadata();
  const size = Math.min(meta.width, meta.height, 1600);
  const square = await img.resize(size, size, { fit: 'cover' }).toBuffer();
  const r = size / 2;
  const hole = r * 0.125;
  // ring shape: outer circle minus centre hole (even-odd), everything else transparent
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" fill="#fff" d="M ${r} ${r} m -${r - 1} 0 a ${r - 1} ${r - 1} 0 1 0 ${2 * (r - 1)} 0 a ${r - 1} ${r - 1} 0 1 0 -${2 * (r - 1)} 0 Z M ${r} ${r} m -${hole} 0 a ${hole} ${hole} 0 1 0 ${2 * hole} 0 a ${hole} ${hole} 0 1 0 -${2 * hole} 0 Z"/></svg>`
  );
  return sharp(square).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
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
  const dmeta = await sharp(display).metadata();
  const { lastInsertRowid } = store.run(
    'INSERT INTO scans(edition_id, kind, page, file, original, width, height, dpi, source, remote_url) VALUES(?,?,?,?,?,?,?,?,?,?)',
    editionId, kind, page, 'pending', origName, dmeta.width, dmeta.height, dpi, source, remoteUrl
  );
  const id = Number(lastInsertRowid);
  const file = `${id}${ext}`;
  fs.writeFileSync(path.join(dir, file), display);
  await sharp(display).resize({ width: 480, height: 480, fit: 'inside' }).toFormat(ext === '.png' ? 'png' : 'jpeg').toFile(path.join(dir, `${id}_t${ext}`));
  store.run('UPDATE scans SET file = ? WHERE id = ?', file, id);
  // the back of your own case carries its barcode: that one becomes the edition's barcode
  if (source === 'own' && ['back', 'inlay'].includes(kind)) await barcodeFromScan(editionId, srcPath);
  // Your own scan replaces fetched ones of the same kind, and a PlayStation DataCenter cover replaces a web one.
  const lower = source === 'own' ? ['psxdc', 'web'] : source === 'psxdc' ? ['web'] : [];
  if (lower.length && ['front', 'back', 'inlay', 'disc'].includes(kind)) {
    for (const s of store.all(`SELECT id, page FROM scans WHERE edition_id = ? AND kind = ? AND source IN (${lower.map(() => '?').join(',')})`, editionId, kind, ...lower)) {
      if (kind !== 'disc' || !page || !s.page || s.page === page) deleteScan(s.id);
    }
  }
  return id;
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
    const img = add({ stream: p.jpeg, dict: `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>` });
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
async function buildBookletPdf(editionId) {
  const pages = store.all("SELECT * FROM scans WHERE edition_id = ? AND kind = 'booklet_page' ORDER BY page, id", editionId);
  const dir = edDir(editionId);
  const target = path.join(dir, 'booklet.pdf');
  if (!pages.length) {
    fs.rmSync(target, { force: true });
    return null;
  }
  const items = [];
  for (const p of pages) {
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

function deleteScan(id) {
  const s = store.get('SELECT * FROM scans WHERE id = ?', id);
  if (!s) return;
  const dir = edDir(s.edition_id);
  for (const f of [s.file, s.file.replace(/(\.\w+)$/, '_t$1')]) fs.rmSync(path.join(dir, f), { force: true });
  const others = store.get('SELECT COUNT(*) AS n FROM scans WHERE edition_id = ? AND original = ? AND id != ?', s.edition_id, s.original, id).n;
  if (!others && s.original) fs.rmSync(path.join(dir, 'orig', s.original), { force: true });
  store.run('DELETE FROM scans WHERE id = ?', id);
}

module.exports = { barcodeFromScan, classify, isImage, addImage, addBookletPdf, buildBookletPdf, deleteScan, edDir, KIND_ORDER, jpegPdf };
