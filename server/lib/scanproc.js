// Flatbed scan processing: finds the item on the glass, straightens and crops it,
// tells what it is (front, back, booklet sheet, disc, disc bottom), turns it upright,
// and for discs finds the PlayStation logo block to level the print.
// The original file is never changed: everything here makes new images from it.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const sharp = require('sharp');

const run = promisify(execFile);
const WORK_DPI = 150; // detection runs at this resolution
const OCR_LANGS = process.env.SCAN_OCR_LANGS || 'eng+nld';

let cvPromise;
/** OpenCV (WebAssembly build), loaded once. */
function opencv() {
  if (!cvPromise) {
    cvPromise = (async () => {
      let cv = require('@techstark/opencv-js');
      if (cv instanceof Promise) cv = await cv;
      else if (!cv.Mat) await new Promise((r) => (cv.onRuntimeInitialized = r));
      return cv;
    })();
  }
  return cvPromise;
}

/** Reads an image upright (EXIF) as raw pixels. */
async function load(input) {
  const img = sharp(input, { limitInputPixels: false });
  const meta = await img.metadata();
  const buf = meta.orientation > 1 ? await img.rotate().png({ compressionLevel: 1 }).toBuffer() : input;
  const m = meta.orientation > 1 ? await sharp(buf).metadata() : meta;
  const dpi = m.density && m.density >= 100 && m.density <= 2400 ? m.density : 600;
  return { input: buf, width: m.width, height: m.height, dpi };
}

/** Normalises a rotated rectangle so its angle is in (-45, 45]; w runs along that angle. */
function normRect(cv, r) {
  const pts = cv.RotatedRect.points(r);
  const d1 = { x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y };
  const d2 = { x: pts[2].x - pts[1].x, y: pts[2].y - pts[1].y };
  const len1 = Math.hypot(d1.x, d1.y);
  const len2 = Math.hypot(d2.x, d2.y);
  let a = (Math.atan2(d1.y, d1.x) * 180) / Math.PI;
  let k = Math.round(a / 90);
  a -= k * 90;
  // when the first edge had to turn by an odd number of quarter turns, it is the height
  const firstIsWidth = Math.abs(k) % 2 === 0;
  return {
    cx: r.center.x,
    cy: r.center.y,
    w: firstIsWidth ? len1 : len2,
    h: firstIsWidth ? len2 : len1,
    angle: a,
  };
}

/**
 * Finds the item on the glass. Dust, hairs and the thin line along the glass edge are ignored:
 * only shapes larger than 2 cm by 1 cm count. Returns sizes in cm and a rectangle in full-size pixels.
 */
async function detect(input) {
  const cv = await opencv();
  const src = await load(input);
  const s = WORK_DPI / src.dpi;
  const w = Math.max(1, Math.round(src.width * s));
  const h = Math.max(1, Math.round(src.height * s));
  const rgb = await sharp(src.input, { limitInputPixels: false }).resize(w, h).removeAlpha().toColourspace('srgb').raw().toBuffer();
  src.rgb = rgb;
  const { data } = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const pxcm = WORK_DPI / 2.54;
  const mats = [];
  const keep = (m) => (mats.push(m), m);
  try {
    const grey = keep(cv.matFromArray(h, w, cv.CV_8UC1, data));
    const blurred = keep(new cv.Mat());
    cv.GaussianBlur(grey, blurred, new cv.Size(5, 5), 0);
    const edges = keep(new cv.Mat());
    cv.Canny(blurred, edges, 10, 30);
    cv.dilate(edges, edges, keep(cv.Mat.ones(5, 5, cv.CV_8U)));
    cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, keep(cv.Mat.ones(21, 21, cv.CV_8U)));
    // Thin lines (the edge of the glass, a shadow, a hair) that touch the item must not stretch its outline:
    // measure once without them; keep that unless it leaves too little (an item that is only an outline)
    const opened = keep(new cv.Mat());
    cv.morphologyEx(edges, opened, cv.MORPH_OPEN, keep(cv.Mat.ones(13, 13, cv.CV_8U)));
    const full = unionShape(cv, edges, w, h, pxcm, keep);
    if (!full) return null;
    const thin = unionShape(cv, opened, w, h, pxcm, keep);
    const use = thin && thin.area >= 0.5 * full.area ? thin : full;
    const rr = use.rect;
    const hull = use.hull;
    const roundness = use.roundness;
    // how dark the inside is: the data side of a disc is dark, a printed label is not
    const hullMask = keep(cv.Mat.zeros(h, w, cv.CV_8UC1));
    const hv = keep(new cv.MatVector());
    hv.push_back(hull);
    cv.fillPoly(hullMask, hv, new cv.Scalar(255));
    let inside = 0;
    let light = 0;
    let sum = 0;
    const gd = grey.data;
    const hm = hullMask.data;
    for (let i = 0; i < gd.length; i++) {
      if (!hm[i]) continue;
      inside++;
      sum += gd[i];
      if (gd[i] > 170) light++;
    }
    // Booklet paper is cream on a white lid: its edge hardly shows in brightness, but clearly in yellowness.
    const paper = paperRect(cv, src, w, h, keep);
    if (paper && typeOf({ cm: { w: paper.w / pxcm, h: paper.h / pxcm }, roundness: 0 }) === 'booklet_sheet') {
      return {
        dpi: src.dpi,
        width: src.width,
        height: src.height,
        rect: { cx: paper.cx / s, cy: paper.cy / s, w: paper.w / s, h: paper.h / s, angle: paper.angle },
        cm: { w: +(paper.w / pxcm).toFixed(2), h: +(paper.h / pxcm).toFixed(2) },
        roundness: +roundness.toFixed(3),
        mean: 255,
        lightShare: 1,
        by: 'paper',
      };
    }
    const wcm = rr.w / pxcm;
    const hcm = rr.h / pxcm;
    return {
      by: 'edges',
      dpi: src.dpi,
      width: src.width,
      height: src.height,
      rect: { cx: rr.cx / s, cy: rr.cy / s, w: rr.w / s, h: rr.h / s, angle: rr.angle },
      cm: { w: +wcm.toFixed(2), h: +hcm.toFixed(2) },
      roundness: +roundness.toFixed(3),
      mean: inside ? sum / inside : 255,
      lightShare: inside ? light / inside : 1,
    };
  } finally {
    for (const m of mats) m.delete();
  }
}

/**
 * The outline of cream paper by its yellowness (b* in Lab): the largest yellowish area.
 * Returns a rectangle in working pixels, or null.
 */
function paperRect(cv, src, w, h, keep) {
  if (!src.rgb) return null;
  const rgb = keep(cv.matFromArray(h, w, cv.CV_8UC3, src.rgb));
  const lab = keep(new cv.Mat());
  cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
  const ch = keep(new cv.MatVector());
  cv.split(lab, ch);
  const b = ch.get(2);
  keep(b);
  const bb = keep(new cv.Mat());
  cv.GaussianBlur(b, bb, new cv.Size(9, 9), 0);
  const m = keep(new cv.Mat());
  cv.threshold(bb, m, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  cv.morphologyEx(m, m, cv.MORPH_OPEN, keep(cv.Mat.ones(9, 9, cv.CV_8U)));
  cv.morphologyEx(m, m, cv.MORPH_CLOSE, keep(cv.Mat.ones(25, 25, cv.CV_8U)));
  const cs = keep(new cv.MatVector());
  const hier = keep(new cv.Mat());
  cv.findContours(m, cs, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best = null;
  let bestArea = 0;
  for (let i = 0; i < cs.size(); i++) {
    const c = cs.get(i);
    const a = cv.contourArea(c);
    if (a > bestArea) {
      if (best) best.delete();
      best = c;
      bestArea = a;
    } else c.delete();
  }
  if (!best) return null;
  keep(best);
  const hull = keep(new cv.Mat());
  cv.convexHull(best, hull, false, true);
  const r = normRect(cv, cv.minAreaRect(hull));
  // the paper must fill its rectangle: a blob of yellow artwork does not
  return cv.contourArea(hull) / (r.w * r.h) > 0.95 ? r : null;
}

/** The outline of all shapes larger than 2 × 1 cm in a mask: rotated rectangle, hull, area and roundness. */
function unionShape(cv, mask, w, h, pxcm, keep) {
  const labels = keep(new cv.Mat());
  const stats = keep(new cv.Mat());
  const cents = keep(new cv.Mat());
  const n = cv.connectedComponentsWithStats(mask, labels, stats, cents, 8, cv.CV_32S);
  const good = new Set();
  for (let i = 1; i < n; i++) {
    const bw = stats.intAt(i, cv.CC_STAT_WIDTH);
    const bh = stats.intAt(i, cv.CC_STAT_HEIGHT);
    if (Math.max(bw, bh) > 2 * pxcm && Math.min(bw, bh) > 1 * pxcm) good.add(i);
  }
  if (!good.size) return null;
  const m = keep(cv.Mat.zeros(h, w, cv.CV_8UC1));
  const ld = labels.data32S;
  const md = m.data;
  for (let i = 0; i < ld.length; i++) if (good.has(ld[i])) md[i] = 255;
  const contours = keep(new cv.MatVector());
  const hier = keep(new cv.Mat());
  cv.findContours(m, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  const all = [];
  for (let i = 0; i < contours.size(); i++) {
    const c = contours.get(i);
    for (let j = 0; j < c.data32S.length; j++) all.push(c.data32S[j]);
    c.delete();
  }
  const pts = keep(cv.matFromArray(all.length / 2, 1, cv.CV_32SC2, all));
  const rect = normRect(cv, cv.minAreaRect(pts));
  const hull = keep(new cv.Mat());
  cv.convexHull(pts, hull, false, true);
  const area = cv.contourArea(hull);
  const per = cv.arcLength(hull, true);
  return { rect, hull, area, roundness: per ? (4 * Math.PI * area) / (per * per) : 0 };
}

/** What the item is, from its shape and size. */
function typeOf(d) {
  if (!d) return 'other';
  const long = Math.max(d.cm.w, d.cm.h);
  const short = Math.min(d.cm.w, d.cm.h);
  // a round item is always the printed side: the vault does not guess disc bottoms (set one by hand if needed)
  if (d.roundness > 0.9 && long > 10.5 && long < 13) return 'disc';
  if (long > 20.5 && long < 26 && short > 10.5 && short < 13.5) return 'booklet_sheet';
  if (long > 14.5 && long < 17.8 && short > 11 && short < 13.8) return 'back';
  if (long > 10.5 && long < 13.4 && short > 10.5 && long / short < 1.12) return 'front';
  return 'other';
}

/**
 * Cuts a rotated rectangle out of the full-size image as a straight image.
 * angle: degrees the item lies turned clockwise. turn: extra quarter turns (0, 90, 180, 270), clockwise.
 */
async function cutStraight(input, rect, { turn = 0, inset = null, size = null } = {}) {
  const src = await load(input);
  // detection runs at 150 dpi, so trim 0.3 mm to keep the glass out of the edges
  const refine = inset === null;
  if (inset === null) inset = Math.round(src.dpi * 0.012);
  const phi = -rect.angle; // sharp turns clockwise; undo the item's own turn
  const rad = (phi * Math.PI) / 180;
  const c = Math.cos(rad);
  const sn = Math.sin(rad);
  const rw = Math.round(size ? size.w : rect.w) - 2 * inset;
  const rh = Math.round(size ? size.h : rect.h) - 2 * inset;
  const rotated = Math.abs(phi) > 0.01
    ? await sharp(src.input, { limitInputPixels: false }).rotate(phi, { background: '#ffffff' }).raw().toBuffer({ resolveWithObject: true })
    : await sharp(src.input, { limitInputPixels: false }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { info } = rotated;
  // where the item's centre lands on the turned canvas (turned about the canvas centre)
  const dx = rect.cx - src.width / 2;
  const dy = rect.cy - src.height / 2;
  const nx = c * dx - sn * dy + info.width / 2;
  const ny = sn * dx + c * dy + info.height / 2;
  // an item that runs off the glass: pad with white so its centre stays in the middle
  const x0 = Math.round(nx - rw / 2);
  const y0 = Math.round(ny - rh / 2);
  const padL = Math.max(0, -x0);
  const padT = Math.max(0, -y0);
  const padR = Math.max(0, x0 + rw - info.width);
  const padB = Math.max(0, y0 + rh - info.height);
  const left = Math.max(0, x0);
  const top = Math.max(0, y0);
  const ew = Math.min(rw - padL - padR, info.width - left);
  const eh = Math.min(rh - padT - padB, info.height - top);
  let out = sharp(rotated.data, { raw: { width: info.width, height: info.height, channels: info.channels }, limitInputPixels: false }).extract({ left, top, width: ew, height: eh });
  if (padL || padT || padR || padB) {
    out = sharp(await out.png({ compressionLevel: 1 }).toBuffer(), { limitInputPixels: false }).extend({ left: padL, top: padT, right: padR, bottom: padB, background: '#ffffff' });
  }
  if (refine) out = sharp(await trimLid(await out.png({ compressionLevel: 1 }).toBuffer(), src.dpi), { limitInputPixels: false });
  if (turn % 360) out = sharp(await out.png({ compressionLevel: 1 }).toBuffer(), { limitInputPixels: false }).rotate(turn % 360);
  return out.png({ compressionLevel: 1 }).toBuffer();
}

/**
 * Removes a sliver of scanner lid along the edges, at full resolution: lines that are almost white,
 * clearly brighter than the item 2 mm further in. At most 0.8 mm per side, so a white print stays.
 */
async function trimLid(buf, dpi) {
  const { data, info } = await sharp(buf, { limitInputPixels: false }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const max = Math.round((dpi / 25.4) * 0.8);
  const ref = Math.round((dpi / 25.4) * 2);
  if (W < 4 * ref || H < 4 * ref) return buf;
  // share of lid-white pixels on one line, leaving out the corners
  const whiteShare = (horizontal, k) => {
    const n = horizontal ? W : H;
    const a = Math.round(n * 0.05);
    const b = n - a;
    let white = 0;
    for (let i = a; i < b; i++) if ((horizontal ? data[k * W + i] : data[i * W + k]) > 200) white++;
    return white / (b - a);
  };
  const cut = (horizontal, from, step) => {
    const inner = whiteShare(horizontal, from + step * ref);
    let last = 0;
    for (let k = 0; k < max; k++) if (whiteShare(horizontal, from + step * k) > Math.max(0.03, inner + 0.03)) last = k + 1;
    return last;
  };
  const top = cut(true, 0, 1);
  const bottom = cut(true, H - 1, -1);
  const left = cut(false, 0, 1);
  const right = cut(false, W - 1, -1);
  if (!top && !bottom && !left && !right) return buf;
  return sharp(buf, { limitInputPixels: false }).extract({ left, top, width: W - left - right, height: H - top - bottom }).png({ compressionLevel: 1 }).toBuffer();
}

/** Runs tesseract on an image buffer. Returns the recognised words with their confidence. */
async function ocrWords(buf, { psm = 3, digits = false, maxSide = 1800 } = {}) {
  const tmp = path.join(os.tmpdir(), `ocr-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
  await sharp(buf, { limitInputPixels: false }).resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true }).greyscale().png({ compressionLevel: 1 }).toFile(tmp);
  try {
    const args = [tmp, 'stdout', '--psm', String(psm), '-l', digits ? 'eng' : OCR_LANGS];
    if (digits) args.push('-c', 'tessedit_char_whitelist=0123456789');
    args.push('tsv');
    const { stdout } = await run('tesseract', args, { maxBuffer: 1 << 24, timeout: 120000 });
    const words = [];
    for (const line of stdout.split('\n').slice(1)) {
      const f = line.split('\t');
      if (f.length < 12 || !f[11].trim()) continue;
      words.push({ text: f[11].trim(), conf: Number(f[10]), left: Number(f[6]), top: Number(f[7]), width: Number(f[8]), height: Number(f[9]) });
    }
    return words;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

let ocrChecked = null;
/** True when tesseract is installed. */
async function hasOcr() {
  if (ocrChecked === null) {
    try {
      await run('tesseract', ['--version']);
      ocrChecked = true;
    } catch {
      ocrChecked = false;
    }
  }
  return ocrChecked;
}

/** How much readable text an image has: the count of real words recognised with good confidence. */
async function textScore(buf, opts) {
  const words = await ocrWords(buf, opts);
  return words.filter((w) => w.conf >= 70 && /[A-Za-zÀ-ÿ]{3,}/.test(w.text)).length;
}

/** Picks the quarter turn (clockwise degrees) that makes the text upright. */
async function uprightTurn(buf, candidates = [0, 90, 180, 270]) {
  if (!(await hasOcr())) return { turn: candidates[0], score: 0, sure: false };
  const small = await sharp(buf, { limitInputPixels: false }).resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 1 }).toBuffer();
  const scores = [];
  for (const t of candidates) {
    const b = t ? await sharp(small).rotate(t).toBuffer() : small;
    scores.push({ turn: t, score: await textScore(b) });
  }
  scores.sort((a, b) => b.score - a.score);
  const sure = scores[0].score >= 3 && scores[0].score >= 2 * (scores[1]?.score || 0);
  return { turn: scores[0].turn, score: scores[0].score, sure, scores };
}

/** Reads the page number in the corners and the bottom/top centre of a booklet page. */
async function pageNumbers(buf, maxPage) {
  const meta = await sharp(buf).metadata();
  const W = meta.width;
  const H = meta.height;
  const band = Math.round(H * 0.12);
  const found = new Map();
  for (const top of [H - band, 0]) {
    const strip = await sharp(buf).extract({ left: 0, top, width: W, height: band }).toBuffer();
    const words = await ocrWords(strip, { psm: 11, digits: true, maxSide: 2400 });
    for (const w of words) {
      if (!/^\d{1,2}$/.test(w.text) || w.conf < 50) continue;
      const n = Number(w.text);
      if (n < 1 || n > maxPage) continue;
      found.set(n, Math.max(found.get(n) || 0, w.conf));
    }
  }
  return [...found.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

/** Chroma check: true when a page has no real colour, so it can be kept in grey. */
async function isMonochrome(buf) {
  const { data, info } = await sharp(buf, { limitInputPixels: false }).resize({ width: 600, height: 600, fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += info.channels) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    hist[Math.max(r, g, b) - Math.min(r, g, b)]++;
  }
  const total = data.length / info.channels;
  let acc = 0;
  for (let c = 0; c < 256; c++) {
    acc += hist[c];
    if (acc >= total * 0.99) return c <= 25;
  }
  return false;
}

// ---------- discs ----------

/** Finds filled squares of 1.2–2.6 cm (the PlayStation logo block). Returns rectangles in the given image's pixels. */
async function logoSquares(buf, dpi) {
  const cv = await opencv();
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const pxcm = dpi / 2.54;
  const out = [];
  const mats = [];
  const keep = (m) => (mats.push(m), m);
  try {
    const grey = keep(cv.matFromArray(info.height, info.width, cv.CV_8UC1, data));
    for (const inv of [true, false]) {
      const th = keep(new cv.Mat());
      cv.threshold(grey, th, 0, 255, (inv ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY) + cv.THRESH_OTSU);
      const cs = keep(new cv.MatVector());
      const hier = keep(new cv.Mat());
      cv.findContours(th, cs, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < cs.size(); i++) {
        const c = cs.get(i);
        const rr = normRect(cv, cv.minAreaRect(c));
        const ok = Math.min(rr.w, rr.h) > 1.2 * pxcm && Math.max(rr.w, rr.h) < 2.6 * pxcm && Math.max(rr.w, rr.h) / Math.min(rr.w, rr.h) < 1.12 && cv.contourArea(c) / (rr.w * rr.h) > 0.85;
        c.delete();
        if (ok) out.push(rr);
      }
    }
  } finally {
    for (const m of mats) m.delete();
  }
  return out;
}

/**
 * Angle (clockwise degrees) to turn a straight, square disc image so its print is level.
 * First the PlayStation logo block; if there is none, the angle where the most text reads.
 */
async function discAngle(buf, dpi) {
  if (!(await hasOcr())) return { angle: 0, method: 'none', sure: false };
  const meta = await sharp(buf).metadata();
  const s = WORK_DPI / dpi;
  const small = await sharp(buf).resize(Math.round(meta.width * s), Math.round(meta.height * s)).png({ compressionLevel: 1 }).toBuffer();
  const sm = await sharp(small).metadata();
  const r = Math.min(sm.width, sm.height) / 2;
  // only squares on the printed ring count: not the hub, not outside the disc
  const squares = (await logoSquares(small, WORK_DPI)).filter((q) => {
    const d = Math.hypot(q.cx - sm.width / 2, q.cy - sm.height / 2);
    return d > r * 0.3 && d < r * 0.95;
  });
  for (const q of squares) {
    // refine on the full-size image around the square
    const half = Math.round((Math.max(q.w, q.h) / s) * 0.85);
    const fx = Math.round(q.cx / s);
    const fy = Math.round(q.cy / s);
    const box = { left: Math.max(0, fx - half), top: Math.max(0, fy - half) };
    box.width = Math.min(meta.width - box.left, 2 * half);
    box.height = Math.min(meta.height - box.top, 2 * half);
    const crop = await sharp(buf).extract(box).png({ compressionLevel: 1 }).toBuffer();
    const fine = (await logoSquares(crop, dpi)).sort((a, b) => Math.hypot(a.cx - half, a.cy - half) - Math.hypot(b.cx - half, b.cy - half))[0];
    const base = fine ? fine.angle : q.angle;
    // Which side is up: in the logo block the large symbol sits above the small "PlayStation" word,
    // so the marks inside the block lean towards the top. Turn the block level and see where they lean.
    const side = Math.round((fine ? Math.min(fine.w, fine.h) : Math.min(q.w, q.h) / s));
    const level = await sharp(crop).rotate(-base, { background: '#ffffff' }).toBuffer({ resolveWithObject: true });
    const inner = Math.round(side * 0.8);
    const lx = Math.round((level.info.width - inner) / 2);
    const ly = Math.round((level.info.height - inner) / 2);
    const lean = await markLean(await sharp(level.data).extract({ left: Math.max(0, lx), top: Math.max(0, ly), width: Math.min(inner, level.info.width), height: Math.min(inner, level.info.height) }).toBuffer());
    if (lean && Math.max(Math.abs(lean.dx), Math.abs(lean.dy)) > 0.03) {
      let k;
      if (Math.abs(lean.dy) >= Math.abs(lean.dx)) k = lean.dy < 0 ? 0 : 180;
      else k = lean.dx < 0 ? 90 : 270;
      return { angle: norm180(-base + k), method: 'logo', sure: true };
    }
    // no clear lean: read the text around the block at each quarter turn
    const ctx = Math.round((Math.max(q.w, q.h) / s) * 1.5);
    const cbox = { left: Math.max(0, fx - ctx), top: Math.max(0, fy - ctx) };
    cbox.width = Math.min(meta.width - cbox.left, 2 * ctx);
    cbox.height = Math.min(meta.height - cbox.top, 2 * ctx);
    const area = await sharp(buf).extract(cbox).png({ compressionLevel: 1 }).toBuffer();
    let best = null;
    for (const k of [0, 90, 180, 270]) {
      const a = -base + k;
      const b = await sharp(area).rotate(a, { background: '#ffffff' }).toBuffer();
      const words = await ocrWords(b, { psm: 11, maxSide: 1400 });
      const hits = words.filter((w) => /playstation|^pal$|^s[cl][eu][sd]|^sces|^sles/i.test(w.text) && w.conf >= 40).length;
      if (!best || hits > best.hits) best = { hits, angle: a };
    }
    if (best && best.hits > 0) return { angle: norm180(best.angle), method: 'logo', sure: true };
  }
  // no logo block: search the turn where most text reads
  const score = async (a) => textScore(await sharp(small).rotate(a, { background: '#ffffff' }).toBuffer(), { psm: 11, maxSide: 1400 });
  let best = { a: 0, s: -1 };
  for (let a = 0; a < 360; a += 30) {
    const v = await score(a);
    if (v > best.s) best = { a, s: v };
  }
  for (const step of [6, 2, 1]) {
    const centre = best.a;
    for (const d of [-2 * step, -step, step, 2 * step]) {
      const v = await score(centre + d);
      if (v > best.s) best = { a: centre + d, s: v };
    }
  }
  if (best.s < 3) return { angle: 0, method: 'none', sure: false };
  return { angle: norm180(best.a), method: 'text', sure: best.s >= 6 };
}

/**
 * Inside a level logo block: the centre of the marks (the colour that is not the block's fill),
 * relative to the middle, as a fraction of the size. Negative dy: the marks lean to the top.
 */
async function markLean(buf) {
  const { data, info } = await sharp(buf).greyscale().resize(200, 200, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const hist = new Array(256).fill(0);
  for (const v of data) hist[v]++;
  // Otsu threshold
  const total = data.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  let dark = 0;
  for (const v of data) if (v <= thr) dark++;
  const marksAreLight = dark > total / 2; // a black block with white marks
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const v = data[y * info.width + x];
      if (marksAreLight ? v > thr : v <= thr) {
        n++;
        sx += x;
        sy += y;
      }
    }
  }
  if (n < total * 0.03) return null;
  return { dx: sx / n / info.width - 0.5, dy: sy / n / info.height - 0.5 };
}

function norm180(a) {
  let x = ((a % 360) + 360) % 360;
  if (x > 180) x -= 360;
  return +x.toFixed(2);
}

/**
 * The centre of a disc from its centre hole: a bright round blob of 1.2–1.8 cm on the dark hub.
 * The outline of the item is not used: a shadow, a line or a cut-off edge moves it, the hole does not.
 * Returns { x, y } in full-size pixels, or null.
 */
async function findHub(input, rect) {
  const cv = await opencv();
  const src = await load(input);
  const pxcm = src.dpi / 2.54;
  // look within 3 cm of the outline's centre, at the working resolution
  const half = Math.round(3 * pxcm);
  const left = Math.max(0, Math.round(rect.cx - half));
  const top = Math.max(0, Math.round(rect.cy - half));
  const width = Math.min(src.width - left, 2 * half);
  const height = Math.min(src.height - top, 2 * half);
  if (width < pxcm || height < pxcm) return null;
  const s = WORK_DPI / src.dpi;
  const w = Math.max(1, Math.round(width * s));
  const h = Math.max(1, Math.round(height * s));
  const { data } = await sharp(src.input, { limitInputPixels: false }).extract({ left, top, width, height }).resize(w, h).greyscale().raw().toBuffer({ resolveWithObject: true });
  const wpx = WORK_DPI / 2.54;
  const mats = [];
  const keep = (m) => (mats.push(m), m);
  try {
    const grey = keep(cv.matFromArray(h, w, cv.CV_8UC1, data));
    const g = keep(new cv.Mat());
    cv.GaussianBlur(grey, g, new cv.Size(5, 5), 0);
    const bin = keep(new cv.Mat());
    cv.threshold(g, bin, 200, 255, cv.THRESH_BINARY);
    const labels = keep(new cv.Mat());
    const stats = keep(new cv.Mat());
    const cents = keep(new cv.Mat());
    const n = cv.connectedComponentsWithStats(bin, labels, stats, cents, 8, cv.CV_32S);
    let best = null;
    let near = null;
    const gd = g.data;
    for (let i = 1; i < n; i++) {
      const bw = stats.intAt(i, cv.CC_STAT_WIDTH);
      const bh = stats.intAt(i, cv.CC_STAT_HEIGHT);
      const area = stats.intAt(i, cv.CC_STAT_AREA);
      const d = (bw + bh) / 2 / wpx;
      if (d < 1.2 || d > 1.8 || bw / bh < 0.8 || bw / bh > 1.25 || area / (bw * bh) < 0.7) continue;
      const cx = cents.doubleAt(i, 0);
      const cy = cents.doubleAt(i, 1);
      // the hub around the hole is dark: count dark pixels on a ring 1.0–1.6 cm from the centre
      let dark = 0;
      let all = 0;
      for (let a = 0; a < 360; a += 3) {
        for (let r = 1.0; r <= 1.6; r += 0.1) {
          const x = Math.round(cx + Math.cos((a * Math.PI) / 180) * r * wpx);
          const y = Math.round(cy + Math.sin((a * Math.PI) / 180) * r * wpx);
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          all++;
          if (gd[y * w + x] < 110) dark++;
        }
      }
      const share = all ? dark / all : 0;
      if (share > 0.3 && (!best || share > best.share)) best = { cx, cy, share };
      // a light or clear hub: a round hole close to the outline's centre will do
      const off = Math.hypot(cx - (rect.cx - left) * s, cy - (rect.cy - top) * s) / wpx;
      if (off < 0.6 && (!near || off < near.off)) near = { cx, cy, share, off };
    }
    if (!best) best = near;
    if (!best) return null;
    const coarse = { x: left + best.cx / s, y: top + best.cy / s };
    const fine = await refineHole(src, coarse, pxcm).catch(() => null);
    return { ...(fine || coarse), sure: best.share };
  } finally {
    for (const m of mats) m.delete();
  }
}

/** The centre of the hole at full resolution: the centroid of the bright area that holds the coarse centre. */
async function refineHole(src, c, pxcm) {
  const half = Math.round(1.2 * pxcm);
  const left = Math.max(0, Math.round(c.x - half));
  const top = Math.max(0, Math.round(c.y - half));
  const width = Math.min(src.width - left, 2 * half);
  const height = Math.min(src.height - top, 2 * half);
  const { data } = await sharp(src.input, { limitInputPixels: false }).extract({ left, top, width, height }).greyscale().blur(1).raw().toBuffer({ resolveWithObject: true });
  const sx = Math.round(c.x - left);
  const sy = Math.round(c.y - top);
  if (data[sy * width + sx] < 200) return null;
  const seen = new Uint8Array(width * height);
  const stack = [sy * width + sx];
  seen[stack[0]] = 1;
  let n = 0;
  let mx = 0;
  let my = 0;
  while (stack.length) {
    const i = stack.pop();
    const x = i % width;
    const y = (i - x) / width;
    n++; mx += x; my += y;
    for (const j of [i - 1, i + 1, i - width, i + width]) {
      if (j < 0 || j >= data.length || seen[j]) continue;
      if ((j % width === 0 && x === width - 1) || (x === 0 && j === i - 1)) continue;
      seen[j] = 1;
      if (data[j] >= 200) stack.push(j);
    }
  }
  const d = 2 * Math.sqrt(n / Math.PI) / pxcm;
  if (d < 1.2 || d > 1.8) return null; // ran into a light hub: keep the coarse centre
  return { x: left + mx / n, y: top + my / n };
}

/** The disc radius used for the cut-out: 6.0 cm (measured 6.0 cm from the hole on real discs). */
const DISC_RADIUS_CM = 6.0;

/** Turns a square disc image about its centre, keeping the size. */
async function turnDisc(buf, angle) {
  if (!angle) return buf;
  const meta = await sharp(buf).metadata();
  const turned = await sharp(buf).rotate(angle, { background: '#ffffff' }).toBuffer({ resolveWithObject: true });
  const left = Math.round((turned.info.width - meta.width) / 2);
  const top = Math.round((turned.info.height - meta.height) / 2);
  return sharp(turned.data).extract({ left, top, width: meta.width, height: meta.height }).png({ compressionLevel: 1 }).toBuffer();
}

// ---------- booklet sheets ----------

/** Pages on a saddle-stitched booklet sheet side: the left page is even, and left + right = total + 1. */
function pairFor(total, known) {
  // known: { left: [numbers], right: [numbers] } in order of confidence
  for (const l of known.left) if (l % 2 === 0 && l <= total) return { left: l, right: total + 1 - l };
  for (const r of known.right) if (r % 2 === 1 && r <= total) return { left: total + 1 - r, right: r };
  return null;
}

/** The pair a side gets when nothing could be read: sheet by sheet, outside then inside. */
function pairByOrder(total, i) {
  const j = Math.floor(i / 2);
  return i % 2 === 0 ? { left: total - 2 * j, right: 2 * j + 1 } : { left: 2 * j + 2, right: total - 1 - 2 * j };
}

/**
 * Processes all booklet sheet scans of one booklet together.
 * sheets: [{ file, det }] in scan order. Returns pages [{ page, buffer, grey, proc }].
 */
async function bookletPages(sheets, log = () => {}) {
  const total = sheets.length * 2;
  const sides = [];
  const warnings = [];
  for (const [i, sh] of sheets.entries()) {
    log(`Booklet sheet ${i + 1} of ${sheets.length}`);
    // lay the sheet landscape first, then let the text decide between that and upside down
    const portrait = sh.det.rect.h > sh.det.rect.w;
    const base = portrait ? 90 : 0;
    const straight = await cutStraight(sh.file, sh.det.rect);
    const lay = base ? await sharp(straight, { limitInputPixels: false }).rotate(base).png({ compressionLevel: 1 }).toBuffer() : straight;
    const up = await uprightTurn(lay, [0, 180]);
    const turn = (base + up.turn) % 360;
    const img = up.turn ? await sharp(lay, { limitInputPixels: false }).rotate(180).png({ compressionLevel: 1 }).toBuffer() : lay;
    const meta = await sharp(img).metadata();
    const halfW = Math.floor(meta.width / 2);
    const left = await sharp(img).extract({ left: 0, top: 0, width: halfW, height: meta.height }).png({ compressionLevel: 1 }).toBuffer();
    const right = await sharp(img).extract({ left: halfW, top: 0, width: meta.width - halfW, height: meta.height }).png({ compressionLevel: 1 }).toBuffer();
    // read numbers up to twice the expected count: a number above the count means sheets are missing
    const read = (await hasOcr()) ? { left: await pageNumbers(left, total * 2), right: await pageNumbers(right, total * 2) } : { left: [], right: [] };
    const tooHigh = [...read.left, ...read.right].filter((n) => n > total);
    if (tooHigh.length) warnings.push(`Page ${Math.max(...tooHigh)} was read, but ${sheets.length} sheet${sheets.length === 1 ? '' : 's'} hold only ${total} pages: a sheet may be missing. Check the page order.`);
    const known = { left: read.left.filter((n) => n <= total), right: read.right.filter((n) => n <= total) };
    sides.push({ i, sh, turn, left, right, pair: pairFor(total, known), sure: up.sure });
  }
  // sides without readable numbers take the pairs nobody claimed, in scan order
  const taken = new Set();
  for (const s of sides) {
    if (s.pair && !taken.has(s.pair.right)) taken.add(s.pair.right);
    else s.pair = null;
    s.numbered = !!s.pair;
  }
  const free = [];
  for (let i = 0; i < sides.length; i++) {
    const p = pairByOrder(total, i);
    if (!taken.has(p.right)) free.push(p);
  }
  const guessed = sides.filter((s) => !s.pair).length;
  for (const s of sides) if (!s.pair) s.pair = free.shift() || pairByOrder(total, s.i);
  if (guessed) warnings.push(`On ${guessed} of ${sides.length} sheet sides no page number could be read: their pages are put in scan order. Check the page order.`);
  const pages = [];
  for (const s of sides) {
    for (const [half, buf, page] of [['left', s.left, s.pair.left], ['right', s.right, s.pair.right]]) {
      const grey = await isMonochrome(buf);
      pages.push({ page, buffer: buf, grey, file: s.sh.file, proc: { type: 'booklet_sheet', rect: s.sh.det.rect, turn: s.turn, half, grey, sure: s.sure && !!s.numbered } });
    }
  }
  pages.sort((a, b) => a.page - b.page);
  pages.warnings = warnings;
  return pages;
}

/**
 * Makes the display image for one processed scan from its original and its settings.
 * Used on import and again when someone turns or adjusts a scan on the check screen.
 */
async function render(file, proc) {
  if (proc.type === 'plain') {
    const src = await load(file);
    const img = sharp(src.input, { limitInputPixels: false });
    return (proc.turn ? img.rotate(proc.turn) : img).png({ compressionLevel: 1 }).toBuffer();
  }
  if (proc.type === 'disc' || proc.type === 'disc_bottom') {
    if (proc.centre) {
      // a square of the disc's real size around the centre hole
      const src = await load(file);
      const d = Math.round(2 * DISC_RADIUS_CM * (src.dpi / 2.54));
      const square = await cutStraight(file, { cx: proc.centre.x, cy: proc.centre.y, w: d, h: d, angle: 0 }, { inset: 0, size: { w: d, h: d } });
      return turnDisc(square, proc.discAngle || 0);
    }
    const d = Math.round(Math.max(proc.rect.w, proc.rect.h));
    const square = await cutStraight(file, { ...proc.rect, angle: 0 }, { inset: 0, size: { w: d, h: d } });
    return turnDisc(square, proc.discAngle || 0);
  }
  let buf = await cutStraight(file, proc.rect, { turn: proc.turn || 0 });
  if (proc.half) {
    const meta = await sharp(buf).metadata();
    const halfW = Math.floor(meta.width / 2);
    buf = await sharp(buf).extract(proc.half === 'left' ? { left: 0, top: 0, width: halfW, height: meta.height } : { left: halfW, top: 0, width: meta.width - halfW, height: meta.height }).png({ compressionLevel: 1 }).toBuffer();
    if (proc.pageTurn) buf = await sharp(buf).rotate(proc.pageTurn).png({ compressionLevel: 1 }).toBuffer();
  }
  return buf;
}

/** Share of dark pixels in a band along each edge (2–9 % in from the edge). */
async function edgeDarkness(buf) {
  const { data, info } = await sharp(buf, { limitInputPixels: false }).resize(400, 400, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const b0 = Math.round(W * 0.02);
  const b1 = Math.round(W * 0.09);
  const share = (f) => {
    let d = 0;
    let n = 0;
    for (let a = Math.round(H * 0.05); a < H * 0.95; a++) {
      for (let b = b0; b < b1; b++) {
        const [x, y] = f(a, b);
        n++;
        if (data[y * W + x] < 70) d++;
      }
    }
    return d / n;
  };
  return { left: share((a, b) => [b, a]), right: share((a, b) => [W - 1 - b, a]), top: share((a, b) => [a, b]), bottom: share((a, b) => [a, H - 1 - b]) };
}

/**
 * Front covers: the black PlayStation band. PAL fronts have it along the bottom, US fronts as a spine on the left;
 * both carry the word PlayStation. Returns the clockwise turn, or null when there is no clear band.
 */
async function frontTurnByBand(buf) {
  if (!(await hasOcr())) return null;
  const dark = await edgeDarkness(buf);
  const edges = Object.entries(dark).sort((a, b) => b[1] - a[1]);
  if (edges[0][1] < 0.6 || edges[0][1] - edges[1][1] < 0.2) return null;
  const toBottom = { bottom: 0, left: 270, top: 180, right: 90 }[edges[0][0]];
  const reads = async (turn, where) => {
    const img = await sharp(buf, { limitInputPixels: false }).rotate(turn).png({ compressionLevel: 1 }).toBuffer();
    const m = await sharp(img).metadata();
    const h = Math.round(m.height * 0.16);
    const band = await sharp(img).extract({ left: 0, top: where === 'bottom' ? m.height - h : 0, width: m.width, height: h }).toBuffer();
    const words = await ocrWords(band, { psm: 11, maxSide: 2000 });
    return words.some((w) => /play\s*station/i.test(w.text) && w.conf >= 40);
  };
  if (await reads(toBottom, 'bottom')) return { turn: toBottom, layout: 'band at the bottom (PAL)' };
  const flipped = (toBottom + 180) % 360;
  if (await reads(flipped, 'top')) return { turn: (flipped + 270) % 360, layout: 'spine on the left (US)' };
  return null;
}

/** Full processing of one single-item scan (not booklet sheets). */
async function processSingle(file, det, type, log = () => {}) {
  if (type === 'disc' || type === 'disc_bottom') {
    const proc = { type, rect: det.rect, discAngle: 0 };
    const hub = await findHub(file, det.rect).catch(() => null);
    if (hub) proc.centre = { x: +hub.x.toFixed(1), y: +hub.y.toFixed(1) };
    if (type === 'disc') {
      log('Levelling the disc print');
      const square = await render(file, proc);
      const a = await discAngle(square, det.dpi);
      proc.discAngle = a.angle;
      proc.method = a.method;
      proc.sure = a.sure;
    }
    return { buffer: await render(file, proc), proc };
  }
  // front: square; back: lies landscape when upright
  const portrait = det.rect.h > det.rect.w;
  let candidates = [0, 90, 180, 270];
  if (type === 'back') candidates = portrait ? [90, 270] : [0, 180];
  const straight = await cutStraight(file, det.rect);
  const band = type === 'front' ? await frontTurnByBand(straight) : null;
  const up = band ? { turn: band.turn, sure: true } : await uprightTurn(straight, candidates);
  const proc = { type, rect: det.rect, turn: up.turn, sure: up.sure, method: band ? 'band' : 'text' };
  const buffer = up.turn ? await sharp(straight, { limitInputPixels: false }).rotate(up.turn).png({ compressionLevel: 1 }).toBuffer() : straight;
  return { buffer, proc };
}

/** Serial in a scan file name, such as SLES03191-0001.png → SLES-03191. */
function serialFromName(name) {
  const m = path.basename(name).toUpperCase().match(/\b(S[CL][EUP][SM]|SLPS|SCPS|SLPM|SIPS|PAPX|SLKA|LSP)[ _.-]?(\d{3})\.?(\d{2})(?!\d)/);
  return m ? `${m[1]}-${m[2]}${m[3]}` : null;
}

module.exports = { findHub, DISC_RADIUS_CM, detect, typeOf, cutStraight, render, processSingle, bookletPages, discAngle, uprightTurn, isMonochrome, pairFor, pairByOrder, serialFromName, hasOcr, opencv };
