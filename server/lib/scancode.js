// Reads the barcode printed on a case scan (the back insert), offline.
'use strict';
const fs = require('fs');
const sharp = require('sharp');

let ready = null;
function reader() {
  if (!ready) {
    const zx = require('zxing-wasm/reader');
    const wasm = fs.readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
    zx.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) }, fireImmediately: true });
    ready = zx;
  }
  return ready;
}

/** The EAN/UPC barcode on an image, or null. Tries the whole picture, then each half bigger. */
async function readBarcode(file) {
  const zx = reader();
  const base = sharp(file, { limitInputPixels: false }).rotate();
  const meta = await base.metadata();
  const tries = [null];
  const w = meta.autoOrient?.width || meta.width;
  const h = meta.autoOrient?.height || meta.height;
  if (w && h) for (const r of [[0, 0, w / 2, h], [w / 2, 0, w / 2, h], [0, h / 2, w, h / 2], [0, 0, w, h / 2]]) tries.push(r.map(Math.floor));
  for (const r of tries) {
    let img = sharp(file, { limitInputPixels: false }).rotate();
    if (r) img = img.extract({ left: r[0], top: r[1], width: Math.max(1, r[2]), height: Math.max(1, r[3]) });
    const { data, info } = await img.resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const found = await zx.readBarcodes({ data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height, colorSpace: 'srgb' },
      { formats: ['EAN13', 'UPCA', 'EAN8'], tryHarder: true, tryRotate: true, maxNumberOfSymbols: 1 });
    const hit = found.find((x) => x.isValid && /^\d{8,14}$/.test(x.text));
    if (hit) return hit.text;
  }
  return null;
}

module.exports = { readBarcode };
