// QR codes for the Wi-Fi setup screen.
'use strict';
const qrcode = require('./vendor/qrcode');

/** The text a phone camera understands as "join this Wi-Fi network". */
function wifiCode(ssid, password) {
  const e = (s) => String(s).replace(/([\;,:"])/g, '\\$1');
  return `WIFI:T:${password ? 'WPA' : 'nopass'};S:${e(ssid)};${password ? `P:${e(password)};` : ''};`;
}

/** A QR code as an SVG of the given size (black on white). */
function qrSvg(text, size = 400) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const quiet = 2;
  const cell = size / (n + quiet * 2);
  let rects = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) rects += `<rect x="${((c + quiet) * cell).toFixed(2)}" y="${((r + quiet) * cell).toFixed(2)}" width="${(cell + 0.6).toFixed(2)}" height="${(cell + 0.6).toFixed(2)}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

module.exports = { wifiCode, qrSvg };
