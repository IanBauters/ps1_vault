// What the TV shows while no game runs, drawn straight to the framebuffer (no desktop needed).
'use strict';
const fs = require('fs');
const sharp = require('sharp');

const esc = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const FONT = 'DejaVu Sans, Inter, Helvetica, Arial, sans-serif';

function fbInfo(fb = 'fb0') {
  try {
    const sys = `/sys/class/graphics/${fb}`;
    const [w, h] = fs.readFileSync(`${sys}/virtual_size`, 'utf8').trim().split(',').map(Number);
    const bpp = Number(fs.readFileSync(`${sys}/bits_per_pixel`, 'utf8').trim());
    let stride = w * (bpp / 8);
    try {
      stride = Number(fs.readFileSync(`${sys}/stride`, 'utf8').trim()) || stride;
    } catch {
      /* older kernels */
    }
    return { w, h, bpp, stride, dev: `/dev/${fb}` };
  } catch {
    return null;
  }
}

/** Wrap a title over at most `lines` lines of about `chars` characters. */
function wrap(text, chars, lines = 2) {
  const words = String(text).split(/\s+/);
  const out = [''];
  for (const w of words) {
    const cur = out[out.length - 1];
    if ((cur + ' ' + w).trim().length > chars && cur) {
      if (out.length === lines) {
        out[out.length - 1] = cur.replace(/\s*\S*$/, '') + '…';
        return out;
      }
      out.push(w);
    } else out[out.length - 1] = (cur + ' ' + w).trim();
  }
  return out;
}

const mins = (s) => (s == null ? '' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(0, Math.round(s / 60))} min`);

/** Build the SVG for one screen, at 1920×1080 (scaled to the TV afterwards). */
function svgFor(sc) {
  const W = 1920;
  const H = 1080;
  const p = sc.player;
  const chip = p
    ? `<g transform="translate(96 84)"><circle cx="34" cy="34" r="34" fill="${esc(p.colour || '#3b82f6')}"/>
        <text x="34" y="46" font-size="32" font-weight="700" text-anchor="middle" fill="#fff" font-family="${FONT}">${esc((p.name || '?')[0].toUpperCase())}</text>
        <text x="90" y="46" font-size="34" fill="#e5ecff" font-family="${FONT}">${esc(p.name)}${p.remaining != null && sc.kind !== 'timesup' ? `  ·  ${mins(p.remaining)} left today` : ''}</text></g>`
    : '';
  const disc = (cx, cy, r, colour = 'rgba(255,255,255,.10)') => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${colour}"/><circle cx="${cx}" cy="${cy}" r="${r * 0.125}" fill="#0b1430"/>`;
  let main = '';
  const head = (t, y = 560, size = 84) => `<text x="${W / 2}" y="${y}" font-size="${size}" font-weight="700" text-anchor="middle" fill="#fff" font-family="${FONT}">${esc(t)}</text>`;
  const sub = (t, y = 650, size = 40, fill = '#aab8e0') => `<text x="${W / 2}" y="${y}" font-size="${size}" text-anchor="middle" fill="${fill}" font-family="${FONT}">${esc(t)}</text>`;
  switch (sc.kind) {
    case 'idle':
      main = disc(W / 2, 360, 170) + head(p ? 'Put a disc on' : 'Tap your token', 660) + sub(p ? 'The game starts by itself' : 'Then put a disc on', 740);
      break;
    case 'hello':
      main = `<circle cx="${W / 2}" cy="360" r="150" fill="${esc(p?.colour || '#3b82f6')}"/><text x="${W / 2}" y="410" font-size="150" font-weight="700" text-anchor="middle" fill="#fff" font-family="${FONT}">${esc((p?.name || '?')[0].toUpperCase())}</text>` +
        head(`Hi ${p?.name || ''}!`, 660) + sub(p?.remaining != null ? `${mins(p.remaining)} to play today. Put a disc on.` : 'Put a disc on.', 740);
      break;
    case 'loading': {
      const lines = wrap(sc.title, 22, 3);
      const y0 = 540 - lines.length * 40;
      main = (sc.cover ? '' : disc(W / 2 - 370, 550, 240, 'rgba(255,255,255,.12)')) +
        lines.map((l, i) => `<text x="${W / 2 - 40}" y="${y0 + i * 82}" font-size="66" font-weight="700" fill="#fff" font-family="${FONT}">${esc(l)}</text>`).join('') +
        `<text x="${W / 2 - 40}" y="${y0 + lines.length * 82 + 10}" font-size="38" fill="#aab8e0" font-family="${FONT}">${esc(sc.line || 'Starting…')}</text>` +
        (sc.progress != null ? `<rect x="${W / 2 - 40}" y="${y0 + lines.length * 82 + 60}" width="720" height="16" rx="8" fill="rgba(255,255,255,.15)"/><rect x="${W / 2 - 40}" y="${y0 + lines.length * 82 + 60}" width="${Math.round(720 * Math.min(1, sc.progress))}" height="16" rx="8" fill="#409cff"/>` : '');
      break;
    }
    case 'timesup':
      main = `<mask id="moon"><rect width="${W}" height="${H}" fill="#fff"/><circle cx="${W / 2 + 70}" cy="300" r="150" fill="#000"/></mask><circle cx="${W / 2}" cy="340" r="160" fill="#ffd66b" mask="url(#moon)"/>` + head(`That's all for today${p ? `, ${p.name}` : ''}`, 600) + sub('Your game is saved. See you tomorrow!', 690);
      break;
    case 'who':
      main = disc(W / 2, 360, 170) + head('Who is playing?', 660) + sub('Lift the disc, tap your token, then put the disc back', 740);
      break;
    case 'unknown':
      main = disc(W / 2, 360, 170, 'rgba(64,156,255,.35)') + head('A new disc!', 660) + sub('Link it in the vault: Console → Discs', 740) + sub(sc.uid, 810, 30, '#6f80b0');
      break;
    case 'notready':
      main = disc(W / 2, 360, 170) + head(sc.title ? 'Not ripped yet' : 'Nothing to play', 660) + sub(sc.title ? `${sc.title} has no disc in the vault yet` : '', 740);
      break;
    case 'stopped':
      main = disc(W / 2, 360, 170) + head('Game stopped', 660) + sub('Lift the disc and put it back to play again', 740);
      break;
    case 'error':
      main = head('Something went wrong', 520, 72) + sub(sc.message || '', 610) + (sc.hint ? sub(sc.hint, 680, 34, '#6f80b0') : '');
      break;
    case 'setup':
    default:
      main = head('Almost ready', 460, 84) + sub('Open this address on your phone or Mac to finish the setup:', 560) +
        `<text x="${W / 2}" y="660" font-size="64" font-weight="700" text-anchor="middle" fill="#409cff" font-family="${FONT}">${esc(sc.address || 'http://ps1console.local')}</text>` +
        (sc.message ? sub(sc.message, 760, 34, '#6f80b0') : '');
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><radialGradient id="bg" cx="50%" cy="0%" r="110%"><stop offset="0" stop-color="#1d3b8f"/><stop offset=".55" stop-color="#0f1d48"/><stop offset="1" stop-color="#0b1430"/></radialGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#bg)"/>${chip}${main}
    ${sc.footer ? `<text x="${W - 96}" y="${H - 70}" font-size="28" text-anchor="end" fill="#5d6e9e" font-family="${FONT}">${esc(sc.footer)}</text>` : ''}</svg>`;
}

async function renderPng(sc, width = 1920, height = 1080) {
  const layers = [];
  if (sc.kind === 'loading' && sc.cover) {
    try {
      const cover = await sharp(sc.cover).resize(560, 560, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
      layers.push({ input: cover, left: 1920 / 2 - 40 - 560 - 90, top: 270 });
    } catch {
      /* a broken cover is not worth failing over */
    }
  }
  let img = sharp(Buffer.from(svgFor(sc)));
  if (layers.length) img = sharp(await img.png().toBuffer()).composite(layers);
  const full = await img.png().toBuffer();
  return width === 1920 && height === 1080 ? full : sharp(full).resize(width, height, { fit: 'cover' }).png().toBuffer();
}

class Screen {
  /** target: 'fb' for the TV, or a file path (tests, and the setup page preview). */
  constructor(target = 'fb') {
    this.target = target;
    this.last = null;
    this.busy = Promise.resolve();
  }
  show(sc) {
    this.last = sc;
    this.busy = this.busy.then(() => this.draw(sc)).catch((e) => console.error('[screen]', e.message));
    return this.busy;
  }
  async draw(sc) {
    if (this.paused) return;
    if (this.target !== 'fb') {
      fs.writeFileSync(this.target, await renderPng(sc));
      return;
    }
    const fb = fbInfo();
    if (!fb) return;
    const png = await renderPng(sc, fb.w, fb.h);
    const { data } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const out = Buffer.alloc(fb.stride * fb.h);
    for (let y = 0; y < fb.h; y++) {
      for (let x = 0; x < fb.w; x++) {
        const i = (y * fb.w + x) * 3;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (fb.bpp === 16) out.writeUInt16LE(((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3), y * fb.stride + x * 2);
        else {
          const o = y * fb.stride + x * 4;
          out[o] = b;
          out[o + 1] = g;
          out[o + 2] = r;
          out[o + 3] = 255;
        }
      }
    }
    fs.writeFileSync(fb.dev, out);
  }
  /** While the emulator owns the TV. */
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
    if (this.last) return this.show(this.last);
  }
}

module.exports = { Screen, svgFor, renderPng, fbInfo, wrap };
