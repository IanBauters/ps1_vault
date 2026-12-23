// What the TV shows while no game runs, drawn straight to the framebuffer (no desktop needed).
'use strict';
const fs = require('fs');
const sharp = require('sharp');

const esc = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const FONT = 'DejaVu Sans, Inter, Helvetica, Arial, sans-serif';
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => v * 8 + 4);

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

/** Build the SVG for one screen, at 1920×1080 (scaled to the TV afterwards). Flat and dark, like the PS1's own menus. */
function svgFor(sc) {
  const W = 1920;
  const H = 1080;
  const M = 140; // keep clear of the TV's edges (overscan)
  const INK = '#eceef3';
  const SUB = '#9298a8';
  const DIM = '#5c6273';
  const ACC = '#6aa6ff';
  const p = sc.player;
  const chip = p
    ? `<g transform="translate(${M} ${M - 40})"><circle cx="30" cy="30" r="30" fill="${esc(p.colour || '#3b82f6')}"/>
        <text x="30" y="41" font-size="30" font-weight="700" text-anchor="middle" fill="#fff" font-family="${FONT}">${esc((p.name || '?')[0].toUpperCase())}</text>
        <text x="80" y="41" font-size="32" fill="${INK}" font-family="${FONT}">${esc(p.name)}${p.remaining != null && sc.kind !== 'timesup' ? `<tspan dx="22" fill="${SUB}">${mins(p.remaining)} left today</tspan>` : ''}</text></g>`
    : '';
  // a disc, drawn flat: grey body, darker data ring, clear hub
  const disc = (cx, cy, r, tint = '#3a3f4c') => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${tint}"/><circle cx="${cx}" cy="${cy}" r="${r * 0.97}" fill="none" stroke="#4a505e" stroke-width="3"/>
    <circle cx="${cx}" cy="${cy}" r="${r * 0.33}" fill="#262a33"/><circle cx="${cx}" cy="${cy}" r="${r * 0.2}" fill="#4a505e"/><circle cx="${cx}" cy="${cy}" r="${r * 0.125}" fill="#050608"/>`;
  const head = (t, y = 660, size = 80) => `<text x="${W / 2}" y="${y}" font-size="${size}" font-weight="700" text-anchor="middle" fill="${INK}" font-family="${FONT}">${esc(t)}</text>`;
  const sub = (t, y = 740, size = 38, fill = SUB) => `<text x="${W / 2}" y="${y}" font-size="${size}" text-anchor="middle" fill="${fill}" font-family="${FONT}">${esc(t)}</text>`;
  let main = '';
  switch (sc.kind) {
    case 'idle':
      main = disc(W / 2, 380, 160) + head(p ? 'Put a disc on' : 'Tap your token') + sub(p ? 'The game starts by itself' : 'Then put a disc on');
      break;
    case 'hello':
      main = `<circle cx="${W / 2}" cy="380" r="140" fill="${esc(p?.colour || '#3b82f6')}"/><text x="${W / 2}" y="428" font-size="140" font-weight="700" text-anchor="middle" fill="#fff" font-family="${FONT}">${esc((p?.name || '?')[0].toUpperCase())}</text>` +
        head(`Hi ${p?.name || ''}!`) + sub(p?.remaining != null ? `${mins(p.remaining)} to play today. Put a disc on.` : 'Put a disc on.');
      break;
    case 'loading': {
      const lines = wrap(sc.title, 22, 3);
      const y0 = 540 - lines.length * 40;
      const x = W / 2 - 40;
      main = (sc.cover ? '' : disc(W / 2 - 370, 540, 230)) +
        lines.map((l, i) => `<text x="${x}" y="${y0 + i * 82}" font-size="66" font-weight="700" fill="${INK}" font-family="${FONT}">${esc(l)}</text>`).join('') +
        `<text x="${x}" y="${y0 + lines.length * 82 + 10}" font-size="36" fill="${SUB}" font-family="${FONT}">${esc(sc.line || 'Starting…')}</text>` +
        (sc.progress != null ? `<rect x="${x}" y="${y0 + lines.length * 82 + 60}" width="700" height="12" rx="6" fill="#1c1f27"/><rect x="${x}" y="${y0 + lines.length * 82 + 60}" width="${Math.max(12, Math.round(700 * Math.min(1, sc.progress)))}" height="12" rx="6" fill="${ACC}"/>` : '');
      break;
    }
    case 'timesup':
      main = `<mask id="moon"><rect width="${W}" height="${H}" fill="#fff"/><circle cx="${W / 2 + 64}" cy="344" r="140" fill="#000"/></mask><circle cx="${W / 2}" cy="380" r="150" fill="#f3d27a" mask="url(#moon)"/>` +
        head(`That's all for today${p ? `, ${p.name}` : ''}`) + sub('Your game is saved. See you tomorrow!');
      break;
    case 'who':
      main = disc(W / 2, 380, 160) + head('Who is playing?') + sub('Lift the disc, tap your token, then put the disc back');
      break;
    case 'unknown':
      main = disc(W / 2, 380, 160, '#2f4a78') + head('A new disc!') + sub('Link it in the vault, under Console') + sub(sc.uid, 800, 28, DIM);
      break;
    case 'notready':
      main = disc(W / 2, 380, 160) + head(sc.title ? 'Not ripped yet' : 'Nothing to play') + sub(sc.title ? `${sc.title} has no disc in the vault yet` : '');
      break;
    case 'notoncard':
      main = disc(W / 2, 380, 160) + head(sc.title || 'Not on the console', 660, 64) + sub(sc.line || '', 740, 34);
      break;
    case 'stopped':
      main = disc(W / 2, 380, 160) + head('Game stopped') + sub('Lift the disc and put it back to play again');
      break;
    case 'error':
      main = head('Something went wrong', 500, 70) + sub(sc.message || '', 580) + (sc.hint ? sub(sc.hint, 640, 32, DIM) : '');
      break;
    case 'wifi':
      // own setup network: join it by scanning the code
      main = `<text x="${M + 20}" y="330" font-size="70" font-weight="700" fill="${INK}" font-family="${FONT}">Connect to Wi-Fi</text>
        <text x="${M + 20}" y="410" font-size="36" fill="${SUB}" font-family="${FONT}">Scan the code with your phone,</text>
        <text x="${M + 20}" y="460" font-size="36" fill="${SUB}" font-family="${FONT}">then pick your home Wi-Fi.</text>
        <text x="${M + 20}" y="560" font-size="30" fill="${DIM}" font-family="${FONT}">Or join the network</text>
        <text x="${M + 20}" y="610" font-size="40" font-weight="700" fill="${INK}" font-family="${FONT}">${esc(sc.ssid || '')}</text>
        <text x="${M + 20}" y="660" font-size="30" fill="${DIM}" font-family="${FONT}">password <tspan fill="${INK}" font-weight="700">${esc(sc.password || '')}</tspan></text>
        <text x="${M + 20}" y="720" font-size="30" fill="${DIM}" font-family="${FONT}">and open <tspan fill="${ACC}">${esc(sc.address || 'http://10.42.0.1')}</tspan></text>
        ${sc.message ? `<text x="${M + 20}" y="820" font-size="30" fill="#f0a060" font-family="${FONT}">${esc(sc.message)}</text>` : ''}
        <rect x="${W - M - 520}" y="250" width="520" height="520" rx="28" fill="#ffffff"/>`;
      break;
    case 'pair': {
      // pairing: the code you type in the vault, digits spaced like the vault shows them
      const code = String(sc.code || '').replace(/(\d{3})(\d{3})/, '$1 $2');
      main = head('Add this console to your vault', 330, 64) +
        sub('In the vault, open Play → Devices and press Add device. Then type:', 420) +
        `<text x="${W / 2}" y="610" font-size="170" font-weight="700" text-anchor="middle" letter-spacing="12" fill="${INK}" font-family="${FONT}">${esc(code)}</text>` +
        sub(sc.vault || '', 720, 32, ACC) + sub(sc.message || 'The code changes every 10 minutes', 790, 30, DIM);
      break;
    }
    case 'pin': {
      const code = String(sc.code || '').replace(/(\d{3})(\d{3})/, '$1 $2');
      main = head('Change the console settings', 360, 64) + sub('Type this code on the settings page:', 440) +
        `<text x="${W / 2}" y="620" font-size="170" font-weight="700" text-anchor="middle" letter-spacing="12" fill="${INK}" font-family="${FONT}">${esc(code)}</text>` +
        sub('Valid for 5 minutes. Put a disc on to go back.', 720, 30, DIM);
      break;
    }
    case 'offline':
      // a calm screen: this fixes itself most of the time
      main = `<g transform="translate(${W / 2} 380)" fill="none" stroke="${SUB}" stroke-width="16" stroke-linecap="round">
        <path d="M-120 -30 A170 170 0 0 1 120 -30"/><path d="M-75 15 A105 105 0 0 1 75 15"/><circle cx="0" cy="60" r="12" fill="${SUB}" stroke="none"/></g>` +
        head(sc.message || 'The Wi-Fi connection is gone') + sub(sc.hint || 'Reconnecting by itself…');
      break;
    case 'novault':
      main = disc(W / 2, 380, 160) + head(sc.message || 'Can’t reach the vault') + sub(sc.hint || 'Check that the NAS is on. The console keeps trying.');
      break;
    case 'removed':
      main = disc(W / 2, 380, 160) + head('The vault doesn’t recognise this console') + sub('Add it again: the next screen shows a new code');
      break;
    case 'boot':
      main = disc(W / 2, H / 2, 120);
      break;
    case 'setup':
    default:
      main = head('Almost ready', 470, 76) + sub('Open this address on your phone or Mac to finish the setup:', 550) +
        `<text x="${W / 2}" y="650" font-size="60" font-weight="700" text-anchor="middle" fill="${ACC}" font-family="${FONT}">${esc(sc.address || 'http://ps1console.local')}</text>` +
        (sc.message ? sub(sc.message, 740, 32, DIM) : '');
  }
  if (sc.offline) main += `<text x="${W / 2}" y="${H - M + 20}" font-size="28" text-anchor="middle" fill="${DIM}" font-family="${FONT}">${esc(sc.offline)}</text>`;
  const foot = sc.footer ? String(sc.footer).split('\n') : [];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="#050608"/>${chip}${main}
    ${foot.map((l, i) => `<text x="${W - M}" y="${H - M + 40 - (foot.length - 1 - i) * 34}" font-size="26" text-anchor="end" fill="${DIM}" font-family="${FONT}">${esc(l)}</text>`).join('')}</svg>`;
}

async function renderPng(sc, width = 1920, height = 1080) {
  const layers = [];
  if (sc.kind === 'loading' && sc.cover) {
    try {
      const cover = await sharp(sc.cover).resize(560, 560, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
      layers.push({ input: cover, left: 1920 / 2 - 40 - 560 - 90, top: 260 });
    } catch {
      /* a broken cover is not worth failing over */
    }
  }
  if (sc.kind === 'wifi' && sc.qr) {
    const { qrSvg } = require('./qr');
    layers.push({ input: Buffer.from(qrSvg(sc.qr, 460)), left: 1920 - 140 - 520 + 30, top: 280 });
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
        if (fb.bpp === 16) {
          // ordered dithering hides the steps of 16-bit colour in covers and dark areas
          const d = BAYER[(y & 3) * 4 + (x & 3)];
          const q = (v, bits) => Math.min(255, v + ((d << (8 - bits)) >> 7)) >> (8 - bits);
          out.writeUInt16LE((q(r, 5) << 11) | (q(g, 6) << 5) | q(b, 5), y * fb.stride + x * 2);
        }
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
    // the start-up picture is kept, so the next boot can show it straight away
    if (sc.kind === 'boot' && this.splashFile) {
      try {
        fs.writeFileSync(this.splashFile, out);
      } catch {
        /* not important */
      }
    }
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
