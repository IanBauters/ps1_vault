// SBI files for LibCrypt-protected discs. Redump publishes one for every protected PS1 disc it lists,
// named after the disc; the vault keeps the whole set and attaches the right one to each matching rip.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('./config');
const store = require('./db');

const run = promisify(execFile);
const PACK_URL = process.env.SBI_URL || 'http://redump.org/sbi/psx/';
const dir = path.join(config.systemDir, 'sbi');

/** An SBI file starts with "SBI" and a zero byte, then 14-byte records. */
function isSbi(buf) {
  return buf.length >= 4 && buf.subarray(0, 4).toString('latin1') === 'SBI\0' && (buf.length - 4) % 14 === 0;
}

function list() {
  if (!fs.existsSync(dir)) return new Map();
  return new Map(fs.readdirSync(dir).filter((f) => f.endsWith('.sbi')).map((f) => [f.slice(0, -4), path.join(dir, f)]));
}

/** Unpack an SBI pack (zip or 7z, with nested archives) into the vault's set. Returns how many it holds. */
async function loadPack(file) {
  const work = fs.mkdtempSync(path.join(config.tmpDir, 'sbi-'));
  try {
    await run('7z', ['x', '-y', `-o${work}`, file], { maxBuffer: 64 * 1024 * 1024 });
    // unpack archives inside the archive, a few levels deep
    for (let depth = 0; depth < 3; depth++) {
      const inner = walk(work).filter((f) => /\.(zip|7z)$/i.test(f));
      if (!inner.length) break;
      for (const a of inner) {
        await run('7z', ['x', '-y', `-o${path.dirname(a)}`, a], { maxBuffer: 64 * 1024 * 1024 }).catch(() => {});
        fs.rmSync(a, { force: true });
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    let n = 0;
    for (const f of walk(work).filter((x) => x.toLowerCase().endsWith('.sbi'))) {
      const buf = fs.readFileSync(f);
      if (!isSbi(buf)) continue;
      fs.writeFileSync(path.join(dir, path.basename(f)), buf);
      n++;
    }
    if (!n) throw new Error('No SBI files found in that file');
    store.setting('sbi_pack', JSON.stringify({ updated: new Date().toISOString(), files: list().size }));
    return n;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function walk(d) {
  const out = [];
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

async function fetchPack(ctx = { progress() {} }) {
  ctx.progress(0.1, 'Downloading the SBI set from redump.org');
  const r = await require('./net').fetchSecure(PACK_URL, { redirect: 'follow' }, 10 * 60000);
  if (!r.ok) throw new Error(`redump.org answered ${r.status}`);
  fs.mkdirSync(config.tmpDir, { recursive: true });
  const file = path.join(config.tmpDir, `sbi-${Date.now()}.zip`);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  try {
    ctx.progress(0.5, 'Unpacking');
    const n = await loadPack(file);
    ctx.progress(0.8, 'Adding them to your rips');
    const attached = attachAll();
    return { files: n, attached };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Is this Redump disc protected (it has an SBI in the set)? */
const setFile = (redumpName, set = list()) => (redumpName ? set.get(redumpName) || set.get(redumpName.replace(/[\\/:*?"<>|]/g, '_')) || null : null);
const needsSbi = (redumpName, set = list()) => !!setFile(redumpName, set);

/** Put an SBI next to a rip, named like its cue sheet (that's where emulators look for it). */
function attach(dumpId, sbiPath) {
  const d = store.get('SELECT * FROM dumps WHERE id = ?', dumpId);
  if (!d) throw Object.assign(new Error('Rip not found'), { status: 404 });
  const buf = fs.readFileSync(sbiPath);
  if (!isSbi(buf)) throw Object.assign(new Error('That is not an SBI file'), { status: 400 });
  const name = path.basename(d.cue_file, path.extname(d.cue_file)) + '.sbi';
  fs.writeFileSync(path.join(config.mastersDir, d.folder, name), buf);
  store.run('UPDATE dumps SET sbi_file = ? WHERE id = ?', name, dumpId);
  return name;
}

/** Give every matched rip of a protected disc its SBI, if it has none yet. */
function attachAll() {
  const set = list();
  if (!set.size) return 0;
  let n = 0;
  for (const d of store.all('SELECT id, redump_name FROM dumps WHERE sbi_file IS NULL AND redump_name IS NOT NULL')) {
    const f = setFile(d.redump_name, set);
    if (f) {
      try {
        attach(d.id, f);
        n++;
      } catch (e) {
        console.warn('[sbi]', e.message);
      }
    }
  }
  return n;
}

function info() {
  return { pack: JSON.parse(store.setting('sbi_pack') || 'null'), files: list().size };
}

module.exports = { isSbi, loadPack, fetchPack, attach, attachAll, needsSbi, setFile, list, info, PACK_URL };
