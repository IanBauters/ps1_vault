'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const { ZipArchive } = require('archiver'); // archiver 8: classes instead of a factory
const config = require('./lib/config');
const store = require('./lib/db');
const auth = require('./lib/auth');
const keys = require('./lib/keys');
const jobs = require('./lib/jobs');
const discs = require('./lib/discs');
const scans = require('./lib/scans');
const manuals = require('./lib/manuals');
const importer = require('./lib/importer');
const settings = require('./lib/settings');
const psxdc = require('./lib/psxdc');
const redumpLib = require('./lib/redump');
const barcodes = require('./lib/barcodes');
const redumpDisc = require('./lib/redumpdisc');
const covers = require('./lib/covers');
const sbi = require('./lib/sbi');
const consoleLib = require('./lib/console');
const printables = require('./lib/printables');
const media = require('./lib/media');

for (const d of [config.mastersDir, config.scansDir, config.cacheDir, config.systemDir, config.tmpDir, config.inboxDir]) fs.mkdirSync(d, { recursive: true });
// leftovers from an interrupted run
for (const f of fs.readdirSync(config.tmpDir)) fs.rmSync(path.join(config.tmpDir, f), { recursive: true, force: true });
for (const f of fs.readdirSync(config.mastersDir)) if (f.startsWith('.import-')) fs.rmSync(path.join(config.mastersDir, f), { recursive: true, force: true });

const app = express();
app.disable('x-powered-by');
// the page may not be shown inside another site (clickjacking), and browsers must not guess file types
app.use((req, res, next) => {
  res.set('X-Frame-Options', 'DENY');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(auth.middleware);
const upload = multer({ dest: config.tmpDir, preservePath: true, limits: { fileSize: 4 * 1024 ** 3 } });

/** Browsers send file names in UTF-8, multer reads them as Latin-1: é and ë come out garbled. */
function fixName(name) {
  const s = String(name || '');
  if (!/[\u0080-\u00ff]/.test(s)) return s;
  const u = Buffer.from(s, 'latin1').toString('utf8');
  return u.includes('\ufffd') ? s : u;
}
/** A path inside an upload (folder/sub/file.png) without anything that leaves the upload folder. */
function safeRel(name) {
  const parts = fixName(name).split(/[\\/]+/).filter((p) => p && p !== '.' && p !== '..' && !p.startsWith('.'));
  return parts.map((p) => p.replace(/[\x00-\x1f]/g, '_').slice(0, 200)).join(path.sep);
}
/** Puts uploaded files under their own paths in dir. Same names in different folders stay apart. */
function placeUploads(files, dir) {
  for (const f of files) {
    let rel = safeRel(f.originalname) || 'file';
    let dest = path.join(dir, rel);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, rel.replace(/(\.\w+)?$/, `-${n}$1`));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(f.path, dest);
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const id = (req) => Number(req.params.id);

// ---------- jobs ----------
jobs.register('import', async ({ src, inboxName, editionId, cleanup }, ctx) => {
  try {
    const rep = await importer.importSource(src, ctx, { editionId });
    rep.sbiAdded = sbi.attachAll(); // LibCrypt discs get their SBI from the set
    if (inboxName && rep.skipped.length === 0) importer.archiveInboxItem(inboxName);
    if (rep.editionId && psxdc.info().auto) queueLookup(rep.editionId);
    return rep;
  } finally {
    if (cleanup) for (const c of [].concat(cleanup)) fs.rmSync(c, { recursive: true, force: true });
  }
});
jobs.register('pbp', ({ editionId }, ctx) => discs.buildPbp(editionId, ctx).then(() => ({ editionId })));
jobs.register('chd', async ({ editionId }, ctx) => {
  const list = store.all('SELECT dump_id FROM edition_discs WHERE edition_id = ? ORDER BY disc_no', editionId);
  for (const [i, d] of list.entries()) await discs.buildChd(d.dump_id, { progress: (p, m) => ctx.progress((i + p) / list.length, m) });
  return { editionId };
});
jobs.register('verify', async (_, ctx) => {
  const all = store.all('SELECT id FROM dumps');
  const bad = [];
  for (const [i, d] of all.entries()) {
    ctx.progress(i / all.length, `Checking disc ${i + 1} of ${all.length}`);
    const r = await discs.verifyDump(d.id);
    if (!r.ok) bad.push({ dumpId: d.id, problems: r.problems });
  }
  store.setting('last_verify', JSON.stringify({ at: new Date().toISOString(), checked: all.length, bad }));
  return { checked: all.length, bad };
});
/** Barcodes Redump lists for this edition's serial. */
async function redumpBarcodes(editionId, force = false) {
  const e = store.get('SELECT id, serial FROM editions WHERE id = ?', editionId);
  if (!e?.serial) return [];
  const codes = await redumpDisc.barcodesFor(e.serial, { force });
  if (codes.length) barcodes.addFromRedump(editionId, codes);
  return codes;
}
const align = require('./lib/align');
jobs.register('align', ({ dumpId }, ctx) => align.alignDump(dumpId, ctx));
jobs.register('booklet-again', ({ editionId }, ctx) => scans.redoBooklet(editionId, ctx));
jobs.register('scans-again', ({ editionId }, ctx) => scans.redoScans(editionId, ctx));
jobs.register('align-all', async (_, ctx) => {
  const ds = store.all('SELECT id FROM dumps WHERE verified = 0');
  const out = [];
  for (const [i, d] of ds.entries()) {
    ctx.progress(i / ds.length, `Lining up disc ${i + 1} of ${ds.length} with Redump`);
    try { out.push({ dumpId: d.id, ...(await align.alignDump(d.id)) }); } catch (e) { out.push({ dumpId: d.id, error: e.message }); }
  }
  return { discs: ds.length, improved: out.filter((r) => r.changed).length, verified: out.filter((r) => r.verified).length };
});
app.post('/api/dumps/:id/align', (req, res) => {
  if (!store.get('SELECT 1 x FROM dumps WHERE id = ?', id(req))) return res.status(404).json({ error: 'No such disc' });
  res.json({ job: jobs.enqueue('align', `Line up disc ${id(req)} with Redump`, { dumpId: id(req) }) });
});
jobs.register('redump-barcodes', async (_, ctx) => {
  const eds = store.all("SELECT id, serial FROM editions WHERE serial IS NOT NULL AND serial != ''").filter((e) => !redumpDisc.lookedUp(e.serial));
  let added = 0;
  for (const [i, e] of eds.entries()) {
    ctx.progress(i / eds.length, `Barcodes from redump.org: ${e.serial}`);
    try { added += (await redumpBarcodes(e.id)).length; } catch (err) { ctx.log(`${e.serial}: ${err.message}`); }
  }
  return { editions: eds.length, barcodes: added };
});
jobs.register('scan-barcodes', async (_, ctx) => {
  const rows = store.all("SELECT s.id, s.edition_id, s.file, s.original FROM scans s WHERE s.kind IN ('back','inlay') AND s.source = 'own' ORDER BY s.id");
  let found = 0;
  for (const [i, s] of rows.entries()) {
    ctx.progress(i / rows.length, 'Reading barcodes on your scans');
    const dir = scans.edDir(s.edition_id);
    const file = s.original && fs.existsSync(path.join(dir, 'orig', s.original)) ? path.join(dir, 'orig', s.original) : path.join(dir, s.file);
    if (/\.(jpe?g|png|tiff?|webp)$/i.test(file) && (await scans.barcodeFromScan(s.edition_id, file))?.barcode) found++;
  }
  return { scans: rows.length, found };
});

function queueLookup(editionId, force = false) {
  const e = store.get('SELECT e.id, e.label, e.region, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', editionId);
  if (!e) return null;
  return jobs.enqueue('psxdc', `PlayStation DataCenter: ${e.title} (${[e.region, e.label].filter(Boolean).join(' · ')})`, { editionId, force });
}
jobs.register('psxdc', async ({ editionId, force }, ctx) => {
  const r = await psxdc.lookupEdition(editionId, ctx, { force });
  await redumpBarcodes(editionId, force).catch((e) => console.log('[redump] barcodes:', e.message));
  // no front cover from PlayStation DataCenter (or no serial): look for box art on the web
  const ed = store.get('SELECT id FROM editions WHERE id = ?', editionId);
  if (ed) {
    ctx.progress(0.95, 'Looking for a cover');
    const c = await covers.findFront(editionId, { force }).catch((e) => ({ found: false, reason: e.message }));
    if (c.found) r.images = (r.images || 0) + 1;
    if (!r.found && c.found) return { ...r, found: true, title: null, cover: true, gameId: c.gameId };
  }
  return r;
});
jobs.register('covers-missing', (args, ctx) => covers.findMissing(ctx, args || {}));
jobs.register('psxdc-index', (_, ctx) => psxdc.refreshIndex(ctx).then((n) => ({ entries: n })));
jobs.register('psxdc-all', async ({ force }, ctx) => {
  const eds = store.all(`SELECT DISTINCT e.id FROM editions e LEFT JOIN edition_discs x ON x.edition_id = e.id LEFT JOIN dumps d ON d.id = x.dump_id
    WHERE e.serial IS NOT NULL OR d.serial IS NOT NULL ORDER BY e.id`);
  const out = { found: 0, missing: 0, images: 0 };
  for (const [i, e] of eds.entries()) {
    try {
      const r = await psxdc.lookupEdition(e.id, { progress: (p, m) => ctx.progress((i + p) / eds.length, m) }, { force });
      if (r.found) { out.found++; out.images += r.images; } else out.missing++;
    } catch (err) {
      out.missing++;
      console.warn('[psxdc]', err.message);
    }
  }
  return out;
});
jobs.register('redump-fetch', async (_, ctx) => {
  const r = await settings.fetchRedump(ctx);
  r.sbiAdded = sbi.attachAll();
  // the SBI set for LibCrypt discs comes from the same place
  try {
    r.sbi = await sbi.fetchPack({ progress: (p, m) => ctx.progress(0.9 + p / 10, m) });
  } catch (e) {
    r.sbiError = e.message;
  }
  return r;
});
jobs.register('sbi-fetch', (_, ctx) => sbi.fetchPack(ctx));
jobs.register('sbi-file', ({ file }, ctx) => sbi.loadPack(file).then((files) => ({ files, attached: sbi.attachAll() })).finally(() => fs.rmSync(file, { force: true })));
jobs.register('redump-file', ({ file }, ctx) => settings.loadRedump(file, ctx).then((r) => ({ ...r, sbiAdded: sbi.attachAll() })).finally(() => fs.rmSync(file, { force: true })));

// ---------- auth ----------
const VERSION = require('./package.json').version;
const BUILD = { commit: process.env.VAULT_COMMIT || '', date: process.env.VAULT_BUILD_DATE || '' };
app.get('/api/health', (req, res) => {
  const blocked = auth.weak() && !auth.fromHome(req);
  const authenticated = !blocked && auth.authed(req);
  // version and name only for someone who is signed in
  res.json({ ok: true, app: 'ps1-vault', auth_required: auth.required(), authenticated, weak_password: auth.weak(), blocked, ...(authenticated ? { name: config.appName, version: VERSION } : {}) });
});
app.post('/api/login', (req, res) => {
  const ip = auth.clientAddress(req);
  const wait = auth.lockedFor(ip);
  if (wait) return res.status(429).json({ error: `Too many wrong passwords. Try again in ${wait > 90 ? Math.ceil(wait / 60) + ' minutes' : wait + ' seconds'}.` });
  if (!auth.checkPassword(req.body?.password)) {
    auth.failed(ip);
    return res.status(401).json({ error: 'That password isn’t right' });
  }
  auth.succeeded(ip);
  auth.login(res);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  auth.endSession(req.cookies?.session);
  res.clearCookie('session');
  res.json({ ok: true });
});
// every browser that is signed in is signed out (the API token and device keys stay)
app.post('/api/logout-all', (req, res) => {
  const n = auth.endAllSessions();
  res.clearCookie('session');
  res.json({ ok: true, ended: n });
});

app.get('/api/stats', (req, res) => {
  let disk = null;
  try {
    const st = fs.statfsSync(config.dataDir);
    disk = { total: st.blocks * st.bsize, free: st.bavail * st.bsize };
  } catch {
    /* not available */
  }
  const lastVerify = JSON.parse(store.setting('last_verify') || 'null');
  const verifyJob = store.get("SELECT * FROM jobs WHERE kind = 'verify' AND status IN ('queued','running') ORDER BY id DESC LIMIT 1");
  res.json({
    games: store.get('SELECT COUNT(*) n FROM games').n,
    editions: store.get('SELECT COUNT(*) n FROM editions').n,
    wanted: store.get('SELECT COUNT(*) n FROM editions WHERE owned = 0').n,
    discs: store.get('SELECT COUNT(*) n FROM dumps').n,
    verified: store.get('SELECT COUNT(*) n FROM dumps WHERE verified = 1').n,
    scans: store.get('SELECT COUNT(*) n FROM scans').n,
    size: store.get('SELECT COALESCE(SUM(total_size),0) n FROM dumps').n,
    franchises: store.all('SELECT franchise, COUNT(*) n FROM games GROUP BY franchise'),
    recent: store.all(`SELECT d.id, d.redump_name, d.verified, d.created_at, g.id AS game_id, g.title, e.region, e.label, e.id AS edition_id
      FROM dumps d JOIN edition_discs x ON x.dump_id = d.id JOIN editions e ON e.id = x.edition_id JOIN games g ON g.id = e.game_id
      GROUP BY d.id ORDER BY d.id DESC LIMIT 5`).map((r) => ({ ...r, cover: coverFor([r.edition_id]) })),
    last_verify: lastVerify,
    verify_running: verifyJob ? { progress: verifyJob.progress, message: verifyJob.message } : null,
    disk,
  });
});

// ---------- library ----------
function coverFor(editionIds) {
  if (!editionIds.length) return null;
  const s = store.get(`SELECT edition_id, file FROM scans WHERE kind = 'front' AND edition_id IN (${editionIds.map(() => '?').join(',')}) ORDER BY CASE source WHEN 'own' THEN 0 WHEN 'psxdc' THEN 1 ELSE 2 END, edition_id, id LIMIT 1`, ...editionIds);
  return s ? media.scanUrl(s.edition_id, s.file, { thumb: true }) : null;
}

app.get('/api/games', (req, res) => {
  const { q: term, franchise, region, wanted, state } = req.query;
  let games = store.all('SELECT * FROM games ORDER BY title COLLATE NOCASE');
  if (franchise) games = games.filter((g) => g.franchise === franchise);
  if (term) {
    const t = String(term).toLowerCase();
    const bySerial = new Set(store.all('SELECT game_id, serial, barcode FROM editions').filter((e) => [e.serial, e.barcode].some((x) => String(x || '').toLowerCase().includes(t))).map((e) => e.game_id));
    for (const r of store.all('SELECT e.game_id, b.barcode FROM edition_barcodes b JOIN editions e ON e.id = b.edition_id')) if (r.barcode.includes(t)) bySerial.add(r.game_id);
    games = games.filter((g) => bySerial.has(g.id) || [g.title, g.developer, g.publisher].some((x) => String(x || '').toLowerCase().includes(t)));
  }
  // three queries for the whole list, not three per game
  const edsOf = new Map();
  for (const e of store.all('SELECT id, game_id, label, region, owned FROM editions ORDER BY id')) {
    if (!edsOf.has(e.game_id)) edsOf.set(e.game_id, []);
    edsOf.get(e.game_id).push(e);
  }
  const discsOf = new Map();
  for (const r of store.all('SELECT ed.edition_id, d.verified FROM edition_discs ed JOIN dumps d ON d.id = ed.dump_id')) {
    if (!discsOf.has(r.edition_id)) discsOf.set(r.edition_id, []);
    discsOf.get(r.edition_id).push(r);
  }
  const fronts = new Map();
  for (const s of store.all("SELECT edition_id, file, source, id FROM scans WHERE kind = 'front' ORDER BY CASE COALESCE(source, 'own') WHEN 'own' THEN 0 WHEN 'psxdc' THEN 1 ELSE 2 END, id")) {
    if (!fronts.has(s.edition_id)) fronts.set(s.edition_id, s);
  }
  const coverOf = (ids) => {
    const rank = (x) => ({ own: 0, psxdc: 1 })[x.source || 'own'] ?? 2;
    const pick = ids.map((i) => fronts.get(i)).filter(Boolean).sort((a, b) => rank(a) - rank(b) || a.edition_id - b.edition_id || a.id - b.id)[0];
    return pick ? media.scanUrl(pick.edition_id, pick.file, { thumb: true }) : null;
  };
  res.json(
    games.map((g) => {
      const eds = edsOf.get(g.id) || [];
      const ids = eds.map((e) => e.id);
      const discRows = ids.flatMap((i) => discsOf.get(i) || []);
      return {
        id: g.id,
        title: g.title,
        franchise: g.franchise,
        year: g.year,
        editions: eds.length,
        owned: eds.some((e) => e.owned),
        discs: discRows.length,
        verified: discRows.length > 0 && discRows.every((d) => d.verified),
        cover: coverOf(ids),
        regions: [...new Set(eds.map((e) => e.region).filter(Boolean))],
        created_at: g.created_at,
      };
    })
      .filter((g) => (!region || g.regions.includes(region)) && (!wanted || !g.owned))
      // quick filters: owned games whose rips aren't verified yet, or that have no rip at all
      .filter((g) => !state || (state === 'unverified' ? g.owned && g.discs > 0 && !g.verified : state === 'unripped' ? g.owned && g.discs === 0 : true))
  );
});

function psxdcFor(e, discRows) {
  const serial = e.psxdc_serial || e.serial || discRows[0]?.serial;
  if (!serial) return null;
  const row = store.get('SELECT * FROM psxdc_pages WHERE serial = ?', serial);
  if (!row) return { serial, status: 'pending' };
  if (!row.data) return { serial, status: 'missing', error: row.error, fetched: row.fetched_at };
  const d = JSON.parse(row.data);
  delete d.covers;
  delete d.screens;
  return { serial, status: 'found', fetched: row.fetched_at, ...d };
}

/** What the scan processing did, for the check screen. */
function scanProcSummary(s) {
  if (!s.proc) return null;
  const p = JSON.parse(s.proc);
  return { type: p.type, sure: !!p.sure, checked: !!p.checked, method: p.method || null, discAngle: p.discAngle ?? null, grey: !!p.grey, fromBooklet: !!p.fromBooklet };
}

function editionDetail(e) {
  const discRows = store.all('SELECT ed.disc_no, d.* FROM edition_discs ed JOIN dumps d ON d.id = ed.dump_id WHERE ed.edition_id = ? ORDER BY ed.disc_no', e.id);
  const scanRows = store.all('SELECT * FROM scans WHERE edition_id = ? ORDER BY page, id', e.id);
  const sbiSet = sbi.list();
  const sharedWith = (dumpId) => store.all('SELECT e.id, e.label FROM edition_discs x JOIN editions e ON e.id = x.edition_id WHERE x.dump_id = ? AND x.edition_id != ?', dumpId, e.id);
  const chdReady = discRows.length > 0 && discRows.every((d) => fs.existsSync(path.join(config.cacheDir, 'chd', `${d.id}.chd`)));
  const pbpReady = fs.existsSync(path.join(config.cacheDir, 'pbp')) && fs.readdirSync(path.join(config.cacheDir, 'pbp')).some((f) => f.startsWith(`ed${e.id}-`) && f.endsWith('.pbp') && f.includes(`-${discRows.map((d) => d.id).join('-')}-`));
  return {
    ...e,
    discs: discRows.map((d) => ({
      no: d.disc_no,
      dumpId: d.id,
      redumpName: d.redump_name,
      verified: !!d.verified,
      serial: d.serial,
      size: d.total_size,
      sbi: !!d.sbi_file,
      libcrypt: !!d.sbi_file || sbi.needsSbi(d.redump_name, sbiSet),
      tracks: store.all('SELECT number, type, file, size, crc32, md5, sha1, matched FROM tracks WHERE dump_id = ? ORDER BY number', d.id),
      sharedWith: sharedWith(d.id),
    })),
    scans: scanRows.map((s) => ({
      id: s.id,
      kind: s.kind,
      page: s.page,
      url: media.scanUrl(e.id, s.file),
      thumb: media.scanUrl(e.id, s.file, { thumb: true }),
      proc: scanProcSummary(s),
      original: s.original ? `/media/scans/${e.id}/orig/${encodeURIComponent(s.original)}` : null,
      width: s.width,
      height: s.height,
      dpi: s.dpi,
      source: s.source || 'own',
    })),
    booklet: fs.existsSync(path.join(config.scansDir, String(e.id), 'booklet.pdf')) ? media.scanUrl(e.id, 'booklet.pdf') : null,
    manual: manuals.info(e.id),
    psxdc: psxdcFor(e, discRows),
    downloads: { chdReady, pbpReady, loader: Object.values(settings.loaderStatus()).every((l) => l.present) },
  };
}

app.get('/api/games/:id', (req, res) => {
  const g = store.get('SELECT * FROM games WHERE id = ?', id(req));
  if (!g) return res.status(404).json({ error: 'Not found' });
  const eds = store.all('SELECT * FROM editions WHERE game_id = ? ORDER BY id', g.id).map(editionDetail).map((e) => ({ ...e, barcodes: barcodes.forEdition(e.id), barcodeInfo: barcodes.detailed(e.id) }));
  res.json({ ...g, editions: eds });
});

const GAME_FIELDS = ['title', 'franchise', 'year', 'publisher', 'developer', 'genre', 'notes'];
const EDITION_FIELDS = ['label', 'region', 'languages', 'serial', 'barcode', 'owned', 'cond_disc', 'cond_case', 'cond_booklet', 'case_origin', 'notes', 'game_id'];
// the longest text each field takes: a title also goes to the TV, the phone and file names
const MAX_LEN = { title: 200, franchise: 60, publisher: 100, developer: 100, genre: 100, label: 100, region: 40, languages: 100, barcode: 32, notes: 5000, case_origin: 40, cond_disc: 40, cond_case: 40, cond_booklet: 40 };
function tooLong(body) {
  for (const [k, max] of Object.entries(MAX_LEN)) {
    const v = body?.[k];
    if (typeof v === 'string' && v.length > max) return `The ${k.replace('_', ' ')} is too long (${max} characters at most)`;
  }
  return null;
}
function patch(table, fields, rowId, body) {
  const long = tooLong(body);
  if (long) throw Object.assign(new Error(long), { status: 400 });
  const keys = Object.keys(body || {}).filter((k) => fields.includes(k));
  if (!keys.length) return;
  store.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => (body[k] === '' ? null : body[k])), rowId);
}

const { normSerial, serialField } = require('./lib/serials');
const SERIAL_ERROR = 'A serial has 4 letters and 5 digits, for example SCES-03235';

// Add game: everything the vault can find for a serial (your vault, Redump, PlayStation DataCenter)
app.get('/api/lookup/serial/:serial', wrap(async (req, res) => {
  const serial = normSerial(req.params.serial);
  if (!serial) return res.status(400).json({ error: SERIAL_ERROR });
  const key = serial.replace('-', '');
  const own = store.get("SELECT e.id AS editionId, e.game_id AS gameId, e.owned, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE replace(upper(e.serial), '-', '') = ?", key);
  const out = { serial, found: false, existing: own ? { ...own, owned: !!own.owned } : null, sources: [] };
  const rd = store.all('SELECT DISTINCT game, serial FROM redump').find((r) => String(r.serial || '').split(',').some((x) => x.toUpperCase().replace(/[^A-Z0-9]/g, '') === key));
  if (rd) {
    const info = redumpLib.parseName(rd.game);
    Object.assign(out, { found: true, title: redumpLib.displayTitle(info.title), region: redumpLib.regionLabel(info.regions), languages: info.languages.join(', ') || null });
    out.sources.push('Redump');
  }
  const px = store.get('SELECT * FROM psxdc_index WHERE serial = ?', serial);
  if (px) {
    out.found = true;
    out.title = out.title || px.title;
    out.region = out.region || px.region || null;
    out.sources.push('PlayStation DataCenter');
    try {
      const d = await psxdc.pageFor(serial);
      if (d) Object.assign(out, { title: d.commonTitle || d.title || out.title, year: d.year || null, genre: d.genre || null, developer: d.developer || null, publisher: d.publisher || null, languages: out.languages || (d.languages || []).join?.(', ') || null });
    } catch {
      /* offline: the list is enough for the title */
    }
  }
  if (out.title) out.franchise = importer.guessFranchise(out.title);
  res.json(out);
}));

app.post('/api/games', (req, res) => {
  const title = (req.body?.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Give the game a title' });
  const long = tooLong(req.body);
  if (long) return res.status(400).json({ error: long });
  const serial = normSerial(req.body?.serial);
  if (req.body?.serial && !serial) return res.status(400).json({ error: SERIAL_ERROR });
  if (serial) {
    const have = store.get("SELECT game_id FROM editions WHERE replace(upper(serial), '-', '') = ?", serial.replace('-', ''));
    if (have) return res.status(409).json({ error: 'This serial is already in your vault', id: have.game_id });
  }
  // a known title gets the new edition, instead of a second game with the same name
  const same = store.get('SELECT id FROM games WHERE lower(title) = lower(?)', title);
  const gameId = same ? same.id : Number(store.run('INSERT INTO games(title, franchise) VALUES(?, ?)', title, req.body.franchise || 'Disney').lastInsertRowid);
  if (!same) patch('games', GAME_FIELDS.filter((f) => f !== 'title'), gameId, req.body);
  const { lastInsertRowid } = store.run("INSERT INTO editions(game_id, label, region, languages, serial, owned) VALUES(?, 'Original', ?, ?, ?, ?)",
    gameId, req.body.region || 'PAL', req.body.languages || null, serial, req.body.wanted ? 0 : 1);
  if (serial && psxdc.info().auto) queueLookup(Number(lastInsertRowid)); // cover and details
  res.json({ id: gameId, editionId: Number(lastInsertRowid) });
});
app.patch('/api/games/:id', (req, res) => {
  if (!store.get('SELECT 1 x FROM games WHERE id = ?', id(req))) return res.status(404).json({ error: 'Not found' });
  if ('title' in (req.body || {}) && !String(req.body.title || '').trim()) return res.status(400).json({ error: 'A game needs a title' });
  if ('year' in (req.body || {}) && req.body.year !== '' && req.body.year !== null && !/^\d{4}$/.test(String(req.body.year))) return res.status(400).json({ error: 'A year has 4 digits' });
  patch('games', GAME_FIELDS, id(req), req.body);
  if (req.body?.title) store.run('UPDATE games SET title_locked = 1 WHERE id = ?', id(req));
  res.json({ ok: true });
});
const removal = require('./lib/removal');
app.get('/api/games/:id/impact', (req, res) => res.json(removal.gameImpact(id(req))));
app.delete('/api/games/:id', (req, res) => res.json({ ok: true, ...removal.deleteGame(id(req)) }));
app.post('/api/games/:id/merge', (req, res) => {
  const into = Number(req.body?.into);
  if (!into || into === id(req) || !store.get('SELECT 1 x FROM games WHERE id = ?', into)) return res.status(400).json({ error: 'Pick another game to merge into' });
  store.tx(() => {
    store.run('UPDATE editions SET game_id = ? WHERE game_id = ?', into, id(req));
    store.run('DELETE FROM games WHERE id = ?', id(req));
  });
  res.json({ id: into });
});

app.post('/api/games/:id/editions', (req, res) => {
  const b = req.body || {};
  if (!store.get('SELECT 1 x FROM games WHERE id = ?', id(req))) return res.status(404).json({ error: 'Not found' });
  const long = tooLong(b);
  if (long) return res.status(400).json({ error: long });
  const serial = serialField(b.serial);
  if (serial === undefined) return res.status(400).json({ error: SERIAL_ERROR });
  b.serial = serial;
  const { lastInsertRowid } = store.run('INSERT INTO editions(game_id, label, region, serial, languages, owned) VALUES(?, ?, ?, ?, ?, ?)', id(req), b.label || 'Platinum', b.region || 'PAL', b.serial || null, b.languages || null, b.owned === 0 || b.owned === false ? 0 : 1);
  const newId = Number(lastInsertRowid);
  if (psxdc.info().auto) queueLookup(newId);
  res.json({ id: newId });
});
app.patch('/api/editions/:id', (req, res) => {
  const before = store.get('SELECT serial FROM editions WHERE id = ?', id(req));
  if (!before) return res.status(404).json({ error: 'Not found' });
  const body = { ...(req.body || {}) };
  if ('serial' in body) {
    body.serial = serialField(body.serial);
    if (body.serial === undefined) return res.status(400).json({ error: SERIAL_ERROR });
  }
  if ('game_id' in body && !store.get('SELECT 1 x FROM games WHERE id = ?', Number(body.game_id))) return res.status(400).json({ error: 'That game is not in the vault' });
  req.body = body;
  patch('editions', EDITION_FIELDS, id(req), body);
  if (req.body?.serial && req.body.serial !== before?.serial && psxdc.info().auto) queueLookup(id(req));
  res.json({ ok: true });
});
app.get('/api/editions/:id/impact', (req, res) => res.json(removal.editionImpact(id(req)) || { error: 'Not found' }));
app.delete('/api/editions/:id', (req, res) => res.json({ ok: true, ...removal.deleteEdition(id(req)) }));
// Share the discs of another edition (identical Platinum pressings).
app.post('/api/editions/:id/share-discs', (req, res) => {
  const from = Number(req.body?.from);
  if (!store.get('SELECT 1 x FROM editions WHERE id = ?', id(req))) return res.status(404).json({ error: 'Not found' });
  if (from === id(req)) return res.status(400).json({ error: 'Pick another edition' });
  const rows = store.all('SELECT disc_no, dump_id FROM edition_discs WHERE edition_id = ?', from);
  if (!rows.length) return res.status(400).json({ error: 'That edition has no discs' });
  for (const r of rows) store.run('INSERT INTO edition_discs(edition_id, disc_no, dump_id) VALUES(?,?,?) ON CONFLICT(edition_id, disc_no) DO UPDATE SET dump_id = excluded.dump_id', id(req), r.disc_no, r.dump_id);
  res.json({ ok: true });
});
app.delete('/api/editions/:id/discs/:no', (req, res) => {
  store.run('DELETE FROM edition_discs WHERE edition_id = ? AND disc_no = ?', id(req), Number(req.params.no));
  res.json({ ok: true, note: 'The rip stays in the vault; it is only unlinked from this edition.' });
});

// ---------- scans ----------
app.post('/api/editions/:id/upload', upload.array('files', 200), (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: 'No files received' });
  if (!store.get('SELECT 1 x FROM editions WHERE id = ?', id(req))) return res.status(404).json({ error: 'Not found' });
  const dir = fs.mkdtempSync(path.join(config.tmpDir, 'up-'));
  placeUploads(req.files, dir);
  const ed = store.get('SELECT g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', id(req));
  const jobId = jobs.enqueue('import', `Upload to ${ed?.title || 'edition'} (${Date.now()})`, { src: dir, editionId: id(req), cleanup: dir });
  res.json({ jobId });
});
const SCAN_KINDS = scans.KIND_ORDER;
app.patch('/api/scans/:id', wrap(async (req, res) => {
  const s = store.get('SELECT * FROM scans WHERE id = ?', id(req));
  if (!s) return res.status(404).json({ error: 'Not found' });
  const kind = req.body?.kind || s.kind;
  if (!SCAN_KINDS.includes(kind)) return res.status(400).json({ error: `A scan is one of: ${SCAN_KINDS.join(', ')}` });
  let page = req.body?.page !== undefined ? req.body.page : s.page;
  if (page === '' || page === null) page = null;
  else if (!Number.isInteger(Number(page)) || Number(page) < 0 || Number(page) > 999) return res.status(400).json({ error: 'A page is a whole number from 0 to 999' });
  else page = Number(page);
  await scans.withLock(`scan-${s.id}`, async () => {
    if (kind !== s.kind && (kind === 'disc' || s.kind === 'disc') && s.original && !(s.proc && kind.startsWith('disc') && s.kind.startsWith('disc'))) {
      // made again from the original so the disc cut-out is made (or undone): the new scan first, then the old one goes
      const orig = path.join(scans.edDir(s.edition_id), 'orig', s.original);
      const tmp = fs.mkdtempSync(path.join(config.tmpDir, 're-'));
      try {
        const copy = path.join(tmp, s.original);
        fs.copyFileSync(orig, copy);
        await scans.addImage(s.edition_id, copy, kind, page);
        scans.deleteScan(s.id);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    } else {
      store.run('UPDATE scans SET kind = ?, page = ? WHERE id = ?', kind, page, s.id);
    }
  });
  if (kind === 'booklet_page' || s.kind === 'booklet_page') scans.bookletLater(s.edition_id);
  res.json({ ok: true });
}));
app.delete('/api/scans/:id', wrap(async (req, res) => {
  const s = store.get('SELECT * FROM scans WHERE id = ?', id(req));
  if (!s) return res.json({ ok: true });
  await scans.withLock(`scan-${s.id}`, async () => scans.deleteScan(s.id));
  if (s.kind === 'booklet_page') scans.bookletLater(s.edition_id);
  res.json({ ok: true });
}));

// the check screen: turn a scan, level a disc, put booklet pages in order
app.post('/api/scans/:id/turn', wrap(async (req, res) => {
  const s = store.get('SELECT id FROM scans WHERE id = ?', id(req));
  if (!s) return res.status(404).json({ error: 'Not found' });
  const change = {};
  if (req.body?.turn !== undefined) change.turn = Number(req.body.turn);
  if (req.body?.discAngle !== undefined) change.discAngle = Number(req.body.discAngle);
  if (!Object.keys(change).length || Object.values(change).some((v) => !Number.isFinite(v))) return res.status(400).json({ error: 'Give turn or discAngle' });
  try {
    res.json(await scans.withLock(`scan-${s.id}`, () => scans.reprocess(s.id, change)));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));
app.post('/api/editions/:id/scans/again', (req, res) => {
  const ed = store.get('SELECT g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', id(req));
  if (!ed) return res.status(404).json({ error: 'Not found' });
  res.json({ jobId: jobs.enqueue('scans-again', `Scans again: ${ed.title} (${id(req)})`, { editionId: id(req) }) });
});
app.post('/api/editions/:id/booklet/again', (req, res) => {
  const ed = store.get('SELECT g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', id(req));
  if (!ed) return res.status(404).json({ error: 'Not found' });
  res.json({ jobId: jobs.enqueue('booklet-again', `Booklet again: ${ed.title} (${id(req)})`, { editionId: id(req) }) });
});
app.post('/api/editions/:id/booklet/order', wrap(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : null;
  const pages = store.all("SELECT id FROM scans WHERE edition_id = ? AND kind = 'booklet_page'", id(req)).map((r) => r.id);
  if (!ids || ids.length !== pages.length || !ids.every((x) => pages.includes(x))) return res.status(400).json({ error: 'Send every booklet page of this edition once' });
  store.tx(() => ids.forEach((sid, i) => store.run('UPDATE scans SET page = ? WHERE id = ?', i + 1, sid)));
  scans.bookletLater(id(req), 0);
  res.json({ ok: true });
}));

// ---------- manual in ASD-STE100 (kept in the vault only, never in the source) ----------
app.get('/api/editions/:id/manual', (req, res) => {
  const m = manuals.get(id(req));
  if (!m) return res.status(404).json({ error: 'No manual text for this edition' });
  res.json(m);
});
app.put('/api/editions/:id/manual', (req, res) => {
  if (!store.get('SELECT id FROM editions WHERE id = ?', id(req))) return res.status(404).json({ error: 'Not found' });
  try {
    res.json(manuals.save(id(req), req.body?.text));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.delete('/api/editions/:id/manual', (req, res) => {
  manuals.remove(id(req));
  res.json({ ok: true });
});
app.get('/api/phone/manual/:id', (req, res) => {
  const out = manuals.forPhone(id(req));
  if (!out) return res.status(404).json({ error: 'No booklet for this edition' });
  res.json(out);
});

app.get('/media/scans/:ed/:file', (req, res) => sendInside(res, req.params.ed, '', req.params.file));
app.get('/media/scans/:ed/orig/:file', (req, res) => sendInside(res, req.params.ed, 'orig', req.params.file, true));

function sendInside(res, ed, sub, file, download = false) {
  // only an edition number and a plain file name: nothing like ../ gets through
  if (!/^\d+$/.test(ed) || !file || file !== path.basename(file) || file.startsWith('.')) return res.status(404).end();
  const dir = path.join(config.scansDir, ed, sub);
  const full = path.resolve(dir, file);
  if (!full.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(full)) return res.status(404).end();
  if (download) res.attachment(path.basename(full));
  res.sendFile(full, { maxAge: '7d' });
}

// ---------- downloads ----------
function editionWithDiscs(editionId) {
  const e = store.get('SELECT e.*, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', editionId);
  const list = store.all('SELECT ed.disc_no, d.* FROM edition_discs ed JOIN dumps d ON d.id = ed.dump_id WHERE ed.edition_id = ? ORDER BY ed.disc_no', editionId);
  return { e, list };
}

function zipResponse(res, name) {
  res.attachment(name);
  const z = new ZipArchive({ store: true });
  z.on('error', (err) => res.destroy(err));
  z.pipe(res);
  return z;
}

app.get('/download/edition/:id/bincue', (req, res) => {
  const { e, list } = editionWithDiscs(id(req));
  if (!e || !list.length) return res.status(404).json({ error: 'No ripped discs' });
  const base = discs.safeName(list[0].redump_name?.replace(/\s*\(Disc \d+\)/, '') || e.title);
  // every disc folder is checked before the download starts: a missing folder is an error, not a broken zip
  const folders = list.map((d) => ({ d, folder: discs.dumpPaths(d.id).folder }));
  const missing = folders.find((x) => !fs.existsSync(x.folder));
  if (missing) return res.status(409).json({ error: `The files of disc ${missing.d.disc_no} are missing in the vault. Use "Verify all discs" on the overview.` });
  const z = zipResponse(res, `${base}.zip`);
  for (const { d, folder } of folders) {
    const sub = list.length > 1 ? `Disc ${d.disc_no}/` : '';
    for (const f of fs.readdirSync(folder)) if (fs.statSync(path.join(folder, f)).isFile()) z.file(path.join(folder, f), { name: sub + f });
  }
  z.finalize();
});

app.post('/api/editions/:id/build/:kind', (req, res) => {
  const kind = req.params.kind;
  if (!['pbp', 'chd'].includes(kind)) return res.status(400).json({ error: 'Unknown format' });
  const { e, list } = editionWithDiscs(id(req));
  if (!e || !list.length) return res.status(400).json({ error: 'This edition has no ripped discs yet' });
  const jobId = jobs.enqueue(kind, `${kind === 'pbp' ? 'PSP file' : 'DuckStation file'}: ${e.title} (${e.label || ''})`, { editionId: e.id });
  res.json({ jobId });
});

app.get('/download/edition/:id/psp', (req, res) => {
  const { e, list } = editionWithDiscs(id(req));
  if (!e || !list.length) return res.status(404).end();
  const dir = path.join(config.cacheDir, 'pbp');
  const key = `ed${e.id}-${list.map((d) => d.id).join('-')}-`;
  const file = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.startsWith(key) && f.endsWith('.pbp'));
  if (!file) return res.status(409).json({ error: 'Make the PSP file first' });
  const folder = (list[0].serial || e.serial || 'GAME').replace('-', '');
  const z = zipResponse(res, `${folder} - ${discs.safeName(e.title)} (PSP).zip`);
  z.file(path.join(dir, file), { name: `${folder}/EBOOT.PBP` });
  z.finalize();
});

app.get('/download/edition/:id/duckstation', (req, res) => {
  const { e, list } = editionWithDiscs(id(req));
  if (!e || !list.length) return res.status(404).end();
  const chds = list.map((d) => ({ d, f: path.join(config.cacheDir, 'chd', `${d.id}.chd`) }));
  if (!chds.every((c) => fs.existsSync(c.f))) return res.status(409).json({ error: 'Make the DuckStation file first' });
  const base = discs.safeName(e.title);
  const sbis = chds.filter((c) => c.d.sbi_file);
  if (chds.length === 1 && !sbis.length) {
    return res.download(chds[0].f, `${base}.chd`);
  }
  const z = zipResponse(res, `${base} (DuckStation).zip`);
  const names = [];
  for (const c of chds) {
    const n = chds.length > 1 ? `${base} (Disc ${c.d.disc_no})` : base;
    z.file(c.f, { name: `${n}.chd` });
    names.push(`${n}.chd`);
    if (c.d.sbi_file) z.file(path.join(config.mastersDir, c.d.folder, c.d.sbi_file), { name: `${n}.sbi` });
  }
  if (chds.length > 1) z.append(names.join('\n') + '\n', { name: `${base}.m3u` });
  z.finalize();
});

// ---------- import ----------
app.get('/api/inbox', (req, res) => res.json({ path: config.inboxDir, items: importer.listInbox() }));
app.post('/api/inbox/import', (req, res) => {
  const listed = new Set(importer.listInbox().map((i) => i.name));
  const names = (Array.isArray(req.body?.names) ? req.body.names : [...listed]).filter((n) => listed.has(n));
  const ids = names.filter((n) => fs.existsSync(path.join(config.inboxDir, n))).map((n) => jobs.enqueue('import', `Import ${n}`, { src: path.join(config.inboxDir, n), inboxName: n }));
  res.json({ jobs: ids });
});
app.post('/api/upload', upload.array('files', 500), (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: 'No files received' });
  // One archive per job; loose files together form one set.
  const archives = req.files.filter((f) => /\.(zip|7z|rar)$/i.test(f.originalname));
  const loose = req.files.filter((f) => !archives.includes(f));
  const ids = [];
  for (const a of archives) {
    const dir = fs.mkdtempSync(path.join(config.tmpDir, 'up-'));
    const name = path.basename(safeRel(a.originalname)) || 'upload.zip';
    const p = path.join(dir, name);
    fs.renameSync(a.path, p);
    ids.push(jobs.enqueue('import', `Import ${name}`, { src: p, cleanup: dir }));
  }
  if (loose.length) {
    const first = safeRel(loose[0].originalname).split(path.sep);
    const set = path.basename(safeRel(req.body?.name || '') || (first.length > 1 ? first[0] : path.basename(first[0], path.extname(first[0])))) || 'Upload';
    const dir = fs.mkdtempSync(path.join(config.tmpDir, 'up-'));
    const target = path.join(dir, set);
    fs.mkdirSync(target);
    // a folder upload sends paths that start with the folder name: drop it, the set is that folder
    for (const f of loose) {
      const parts = safeRel(f.originalname).split(path.sep);
      if (parts.length > 1 && parts[0] === set) f.originalname = parts.slice(1).join('/');
    }
    placeUploads(loose, target);
    ids.push(jobs.enqueue('import', `Import ${set} (${Date.now()})`, { src: target, cleanup: dir }));
  }
  res.json({ jobs: ids });
});

app.get('/api/jobs/:id', (req, res) => {
  const j = store.get('SELECT id, kind, title, status, progress, message, result, updated_at FROM jobs WHERE id = ?', id(req));
  if (!j) return res.status(404).json({ error: 'No such job' });
  res.json({ ...j, result: j.result ? JSON.parse(j.result) : null });
});

app.get('/api/jobs', (req, res) => {
  res.json(store.all("SELECT * FROM jobs WHERE status IN ('queued','running') OR updated_at > datetime('now', '-1 day') ORDER BY id DESC LIMIT 50").map((j) => ({ ...j, result: j.result ? JSON.parse(j.result) : null })));
});

// ---------- settings ----------
app.get('/api/settings', (req, res) => {
  res.json({
    appName: config.appName,
    version: VERSION,
    build: BUILD,
    data_dir: config.dataDir,
    inbox_dir: config.inboxDir,
    auth_required: auth.required(),
    weak_password: auth.weak(),
    redump: JSON.parse(store.setting('redump_info') || 'null'),
    redumpRows: store.get('SELECT COUNT(*) n FROM redump').n,
    loader: settings.loaderStatus(),
    apiToken: auth.apiToken(),
    psxdc: psxdc.info(),
    covers: covers.info(),
    sbi: sbi.info(),
  });
});
app.get('/api/settings/backup', (req, res) => {
  const f = store.backup('download');
  res.download(f, `ps1-vault-${new Date().toISOString().slice(0, 10)}.db`);
});
app.post('/api/settings/redump/fetch', (req, res) => res.json({ jobId: jobs.enqueue('redump-fetch', 'Update the Redump list') }));
app.post('/api/settings/redump/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  const p = req.file.path + path.extname(req.file.originalname);
  fs.renameSync(req.file.path, p);
  res.json({ jobId: jobs.enqueue('redump-file', `Load Redump list ${path.basename(safeRel(req.file.originalname))}`, { file: p }) });
});
app.post('/api/settings/loader', upload.array('files', 5), (req, res) => {
  try {
    const saved = [];
    for (const f of req.files || []) {
      saved.push(...settings.saveLoader(f.path, path.basename(safeRel(f.originalname))));
      fs.rmSync(f.path, { force: true });
    }
    res.json({ saved, loader: settings.loaderStatus() });
  } catch (e) {
    for (const f of req.files || []) fs.rmSync(f.path, { force: true });
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/editions/:id/psxdc', (req, res) => {
  const jobId = queueLookup(id(req), true);
  if (!jobId) return res.status(404).json({ error: 'Edition not found' });
  res.json({ jobId });
});
app.post('/api/psxdc/lookup-all', (req, res) => res.json({ jobId: jobs.enqueue('psxdc-all', 'Look up all games on PlayStation DataCenter', { force: !!req.body?.force }) }));
app.post('/api/psxdc/index', (req, res) => res.json({ jobId: jobs.enqueue('psxdc-index', 'Update the PlayStation DataCenter lists') }));
app.post('/api/psxdc/settings', (req, res) => {
  if (typeof req.body?.auto === 'boolean') store.setting('psxdc_auto', req.body.auto ? '1' : '0');
  res.json(psxdc.info());
});
app.post('/api/covers/missing', (req, res) => res.json({ jobId: jobs.enqueue('covers-missing', 'Find covers for games without one', { force: true }) }));
app.get('/api/psxdc/search', (req, res) => res.json(psxdc.search(req.query.q)));
app.post('/api/settings/verify', (req, res) => res.json({ jobId: jobs.enqueue('verify', 'Check all discs') }));

// ---------- disc console ----------
const rawBody = express.raw({ type: () => true, limit: '64mb' });
const send = (fn) => async (req, res, next) => {
  try {
    const r = await fn(req, res);
    if (r !== undefined && !res.headersSent) res.json(r);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
};
function chdJobFor(editionId) {
  const { e, list } = editionWithDiscs(editionId);
  if (!e || !list.length) return null;
  return jobs.enqueue('chd', `DuckStation file: ${e.title} (${e.label || ''})`, { editionId: e.id });
}

app.get('/api/console/overview', send(() => ({
  players: consoleLib.listPlayers(),
  settings: consoleLib.settings(),
  tags: consoleLib.listTags(),
  devices: consoleLib.listDevices(),
  keys: keys.list().filter((k) => k.kind === 'console'),
  sessions: consoleLib.recentSessions(),
  saves: consoleLib.listSaves(),
  bios: consoleLib.listBios(),
  player: playerBundleInfo(),
  today: consoleLib.today(),
  editions: store.all(`SELECT e.id, e.label, e.region, g.title, (SELECT COUNT(*) FROM edition_discs d WHERE d.edition_id = e.id) discs,
    (SELECT uid FROM tags t WHERE t.edition_id = e.id LIMIT 1) tag FROM editions e JOIN games g ON g.id = e.game_id ORDER BY g.title, e.id`),
})));
app.post('/api/console/players', send((req) => consoleLib.createPlayer(req.body || {})));
app.patch('/api/console/players/:id', send((req) => consoleLib.updatePlayer(id(req), req.body || {})));
app.delete('/api/console/players/:id', send((req) => (consoleLib.deletePlayer(id(req)), { ok: true })));
app.post('/api/console/players/:id/bonus', send((req) => consoleLib.addBonus(id(req), req.body?.minutes)));
app.post('/api/console/settings', send((req) => consoleLib.saveSettings(req.body || {})));
app.post('/api/console/tags', send((req) => {
  const uid = consoleLib.linkTag(req.body?.uid, { editionId: Number(req.body?.edition_id) || null, playerId: Number(req.body?.player_id) || null });
  if (req.body?.edition_id) chdJobFor(Number(req.body.edition_id)); // get the game ready for the console straight away
  return { uid };
}));
app.delete('/api/console/tags/:uid', send((req) => (consoleLib.unlinkTag(req.params.uid), { ok: true })));
app.patch('/api/console/devices/:name', send((req) => {
  if (typeof req.body?.keep_all !== 'boolean') throw Object.assign(new Error('Send keep_all: true or false'), { status: 400 });
  return consoleLib.setKeepAll(req.params.name, req.body.keep_all);
}));
app.delete('/api/console/devices/:name', send((req) => (consoleLib.deleteDevice(req.params.name), { ok: true })));

// ---------- console keys and pairing ----------
// the console asks; the TV shows the code; you type it in the vault
app.post('/api/pair/start', send((req) => {
  if (!auth.pairAllowed(auth.clientAddress(req))) throw Object.assign(new Error('Too many requests, wait a few minutes'), { status: 429 });
  return keys.startPairing(req.body?.name, req.body?.kind, auth.clientAddress(req));
}));
app.get('/api/console/pair/:code', send((req) => keys.previewPairing(req.params.code)));
app.get('/api/pair/:id', send((req) => keys.pollPairing(req.params.id, String(req.query.secret || ''))));
app.post('/api/console/pair', send((req) => keys.approvePairing(req.body?.code, req.body?.name)));
app.get('/api/console/keys', send((req) => keys.list().filter((k) => !req.query.kind || k.kind === req.query.kind)));
app.post('/api/console/keys', send((req) => keys.create(req.body?.name)));
app.patch('/api/console/keys/:id', send((req) => keys.rename(id(req), req.body?.name)));
app.post('/api/console/keys/:id/renew', send((req) => keys.renew(id(req))));
app.delete('/api/console/keys/:id', send((req) => keys.revoke(id(req))));

// Called by the console itself, with its own key.
app.post('/api/console/heartbeat', send((req) => {
  const b = req.body || {};
  let issued = null;
  if (!req.device && !auth.usesApiToken(req)) throw Object.assign(new Error('Add this console in the vault first'), { status: 401 });
  // consoles before 0.4 can't keep a key of their own: they carry on with the API token until they've updated
  const [major, minor] = String(b.version || '0.0').split('.').map(Number);
  const canTakeKey = major > 0 || minor >= 4;
  if (!req.device && !canTakeKey) {
    // an old console may not report under the name of a console that has its own key
    const taken = keys.list().some((k) => k.name === String(b.device || 'console').slice(0, 60));
    consoleLib.heartbeat(taken ? `${String(b.device || 'console').slice(0, 50)} (old)` : b.device, { ip: auth.clientAddress(req), version: b.version, status: b.status });
    return { ...consoleLib.consoleState(), player: playerBundleInfo() };
  }
  if (!req.device) {
    // an older console that still uses the vault's API token: give it a key of its own,
    // and replace the API token, which was readable on the console
    const made = keys.create(b.device || 'Console');
    auth.rotateApiToken();
    req.device = { id: made.id, name: made.name };
    issued = made.key;
    console.log(`[console] ${made.name} now has its own key; the API token was replaced`);
  }
  consoleLib.heartbeat(req.device.name, { ip: auth.clientAddress(req), version: b.version, status: b.status });
  // a console that keeps all games: the vault makes their CHD files ready
  const keepAll = consoleLib.keepAll(req.device.name);
  if (keepAll) for (const e of consoleLib.taggedEditions()) if (!consoleLib.discsFor(e).every((d) => d.ready)) chdJobFor(e);
  return { ...consoleLib.consoleState(), player: playerBundleInfo(), device_name: req.device.name, keep_all: keepAll, ...(issued ? { device_key: issued } : {}) };
}));
app.post('/api/console/scan', send((req) => {
  const r = consoleLib.resolveTag(req.body?.uid, req.device?.name || req.body?.device);
  if (r.kind === 'game' && r.discs.length && !r.discs.every((d) => d.ready)) r.jobId = chdJobFor(r.edition.id);
  return r;
}));
app.get('/api/console/editions/:id', send((req) => ({ discs: consoleLib.discsFor(id(req)) })));
app.get('/api/console/chd/:dumpId', (req, res) => {
  const f = path.join(config.cacheDir, 'chd', `${Number(req.params.dumpId)}.chd`);
  if (!fs.existsSync(f)) return res.status(404).json({ error: 'Not ready yet' });
  res.sendFile(f);
});
app.post('/api/dumps/:id/sbi', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file received' });
    res.json({ file: sbi.attach(id(req), req.file.path) });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  } finally {
    if (req.file) fs.rmSync(req.file.path, { force: true });
  }
});
app.post('/api/sbi/pack', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  res.json({ jobId: jobs.enqueue('sbi-file', 'Load the SBI set', { file: req.file.path }) });
});
app.post('/api/sbi/fetch', (req, res) => res.json({ jobId: jobs.enqueue('sbi-fetch', 'Download the SBI set from redump.org', {}) }));
app.get('/api/console/sbi/:dumpId', (req, res) => {
  const d = store.get('SELECT folder, sbi_file FROM dumps WHERE id = ?', Number(req.params.dumpId));
  if (!d?.sbi_file) return res.status(404).json({ error: 'No SBI file' });
  res.sendFile(path.join(config.mastersDir, d.folder, d.sbi_file));
});
app.post('/api/console/sessions', send((req) => consoleLib.startSession({ playerId: Number(req.body?.player_id), editionId: Number(req.body?.edition_id) || null, device: req.device?.name || req.body?.device })));
app.post('/api/console/sessions/offline', send((req) => consoleLib.addOfflineSessions(req.body?.sessions, req.device?.name || req.body?.device)));
app.post('/api/console/sessions/:id', send((req) => consoleLib.tickSession(id(req), req.body?.seconds, { end: !!req.body?.end })));
app.get('/api/console/saves/:player/:edition', send((req) => consoleLib.saveInfo(Number(req.params.player), Number(req.params.edition))));
app.get('/api/console/saves/:player/:edition/:kind', send((req, res) => {
  const f = consoleLib.savePath(Number(req.params.player), Number(req.params.edition), req.params.kind);
  if (!fs.existsSync(f)) return res.status(404).json({ error: 'No save yet' });
  res.sendFile(f);
}));
app.put('/api/console/saves/:player/:edition/:kind', rawBody, send((req) => consoleLib.putSave(Number(req.params.player), Number(req.params.edition), req.params.kind, req.body, req.device?.name || req.query.device)));
app.delete('/api/console/saves/:player/:edition/:kind', send((req) => (consoleLib.deleteSave(Number(req.params.player), Number(req.params.edition), req.params.kind), { ok: true })));
app.get('/api/console/bios', send(() => consoleLib.listBios()));
app.post('/api/console/bios', upload.array('files', 100), send(async (req) => {
  try {
    const saved = [];
    const skipped = [];
    const tryOne = (file, name) => {
      try {
        saved.push(consoleLib.saveBios(file, name));
      } catch (e) {
        skipped.push({ name, error: e.message });
      }
    };
    for (const f of req.files || []) {
      // zips and 7z archives are opened here, so you don't have to unpack them first
      const head = fs.readFileSync(f.path).subarray(0, 6);
      const archive = head.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1')) || head.equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]));
      if (!archive) {
        tryOne(f.path, path.basename(safeRel(f.originalname)));
        continue;
      }
      if (f.size > 64 * 1024 * 1024) {
        skipped.push({ name: path.basename(safeRel(f.originalname)), error: 'This archive is too large for BIOS files (64 MB at most)' });
        continue;
      }
      const dir = fs.mkdtempSync(path.join(config.tmpDir, 'bios-'));
      try {
        await require('util').promisify(require('child_process').execFile)('7z', ['x', '-y', `-o${dir}`, f.path], { timeout: 60000, maxBuffer: 1024 * 1024 });
        const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
        const inside = walk(dir).filter((x) => !path.basename(x).startsWith('.') && !x.includes('__MACOSX'));
        if (!inside.length) skipped.push({ name: path.basename(safeRel(f.originalname)), error: 'The archive is empty' });
        for (const x of inside) tryOne(x, path.basename(x));
      } catch {
        skipped.push({ name: path.basename(safeRel(f.originalname)), error: 'Could not open this archive' });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (!saved.length && skipped.length) throw Object.assign(new Error(skipped[0].error), { status: 400 });
    return { saved, skipped, bios: consoleLib.listBios() };
  } finally {
    for (const f of req.files || []) fs.rmSync(f.path, { force: true });
  }
}));
app.get('/api/console/bios/:name', (req, res) => {
  const f = consoleLib.biosFile(req.params.name);
  if (!f) return res.status(404).json({ error: 'No such BIOS' });
  res.sendFile(f);
});
app.delete('/api/console/bios/:name', send((req) => (consoleLib.deleteBios(req.params.name), { ok: true })));
app.get('/download/console/mini-disc.stl', (req, res) => {
  res.attachment(`Mini disc ${printables.DISC.diameter} mm.stl`).type('model/stl').send(printables.miniDiscStl());
});
app.get('/download/console/labels.pdf', wrap(async (req, res) => {
  const ids = String(req.query.ed || '').split(',').map(Number).filter(Boolean);
  try {
    const pdf = await printables.labelSheet(ids);
    res.attachment('Disc labels.pdf').type('application/pdf').send(pdf);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    throw e;
  }
}));

// The console's own software ships inside this image, so a vault update also updates the console.
// The image build packs and signs it (player.tgz + player.sig); consoles only install a signed one.
const PLAYER_DIR = process.env.PLAYER_DIR || path.join(__dirname, '..', 'player');
const PLAYER_TGZ = process.env.PLAYER_TGZ || '/player.tgz';
function playerBundleInfo() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PLAYER_DIR, 'package.json'), 'utf8'));
    return { version: pkg.version, available: true, signed: fs.existsSync(PLAYER_TGZ + '.sig') };
  } catch {
    return { version: null, available: false, signed: false };
  }
}
app.get('/api/console/player.tgz', (req, res) => {
  if (!playerBundleInfo().available) return res.status(404).json({ error: 'No console software in this build' });
  if (fs.existsSync(PLAYER_TGZ)) return res.type('application/gzip').sendFile(PLAYER_TGZ);
  res.type('application/gzip');
  const p = require('child_process').spawn('tar', ['-czf', '-', '--exclude=node_modules', '--exclude=test', '-C', PLAYER_DIR, '.']);
  p.stdout.pipe(res);
  p.on('error', () => res.destroy());
});
app.get('/api/console/player.sig', (req, res) => {
  if (!fs.existsSync(PLAYER_TGZ + '.sig')) return res.status(404).json({ error: 'This build has no signed console software' });
  res.type('text/plain').sendFile(PLAYER_TGZ + '.sig');
});

// Compact list for the phone and Mac apps.
app.get('/api/collection', (req, res) => {
  const rows = store.all(`SELECT e.id, e.game_id, g.title, g.franchise, g.developer, g.year, e.label, e.region, e.languages, e.serial, e.barcode, e.owned,
      e.cond_disc, e.cond_case, e.cond_booklet, e.case_origin,
      (SELECT COUNT(*) FROM edition_discs x WHERE x.edition_id = e.id) AS discs,
      (SELECT COUNT(*) FROM edition_discs x JOIN dumps d ON d.id = x.dump_id WHERE x.edition_id = e.id AND d.verified = 1) AS verified_discs,
      (SELECT COUNT(*) FROM scans s WHERE s.edition_id = e.id AND s.kind = 'booklet_page') AS booklet_pages,
      (SELECT updated_at FROM manuals m WHERE m.edition_id = e.id) AS manual_updated
    FROM editions e JOIN games g ON g.id = e.game_id ORDER BY g.title`);
  const codes = barcodes.all();
  res.json({
    updated: new Date().toISOString(),
    editions: rows.map((r) => ({ ...r, owned: !!r.owned, verified: r.discs > 0 && r.verified_discs === r.discs, cover: consoleLib.coverUrl(r.id), barcodes: [...(codes.get(r.id) || [])] })),
  });
});

// ---------- the apps (Mac, phone) ----------
app.get('/api/app/hello', (req, res) => res.json({ ok: true, name: req.device?.name || null, kind: req.device?.kind || 'admin', vault: config.appName, version: VERSION }));

// The Mac app names a fresh rip after the game: from your vault, else from PlayStation DataCenter's list.
app.get('/api/ripper/serial/:serial', (req, res) => {
  const serial = normSerial(req.params.serial) || String(req.params.serial).toUpperCase();
  const ed = store.get("SELECT e.id, e.region, e.owned, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE replace(upper(e.serial), '-', '') = ? ORDER BY e.owned DESC, e.id", serial.replace('-', ''));
  if (ed) return res.json({ serial, title: ed.title, region: ed.region, inVault: true, editionId: ed.id });
  const px = store.get('SELECT * FROM psxdc_index WHERE serial = ? LIMIT 1', serial);
  res.json({ serial, title: px?.title || null, region: px?.region || null, inVault: false });
});

// The phone: look a game up by title or serial, also games not in the vault yet
app.get('/api/phone/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const serialQ = /^[a-z]{4}[-_ ]?\d{3}\.?\d{2}$/i.test(q);
  const rows = serialQ
    ? store.all('SELECT * FROM psxdc_index WHERE replace(serial, \'-\', \'\') = ? LIMIT 5', q.toUpperCase().replace(/[-_ .]/g, ''))
    : psxdc.search(q, 30);
  res.json(rows.map((r) => {
    const ed = store.get("SELECT id, owned FROM editions WHERE replace(upper(serial), '-', '') = ? ORDER BY owned DESC, id", String(r.serial).toUpperCase().replace('-', ''));
    return { serial: r.serial, title: r.title, region: r.region || null, editionId: ed?.id || null, owned: ed ? !!ed.owned : false, wanted: ed ? !ed.owned : false };
  }));
});

// The phone's heart: put a release on the wanted list…
app.post('/api/phone/wanted', (req, res) => {
  const serial = normSerial(req.body?.serial) || String(req.body?.serial || '').trim().toUpperCase();
  const title = String(req.body?.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Which game?' });
  if (serial) {
    const have = store.get("SELECT id, owned FROM editions WHERE replace(upper(serial), '-', '') = ? ORDER BY owned DESC, id", serial.replace('-', ''));
    if (have) return res.json({ editionId: have.id, owned: !!have.owned, wanted: !have.owned });
  }
  const franchise = importer.guessFranchise(title);
  const game = store.get('SELECT id FROM games WHERE lower(title) = lower(?)', title);
  const gameId = game ? game.id : Number(store.run('INSERT INTO games(title, franchise) VALUES(?, ?)', title, franchise).lastInsertRowid);
  const r = store.run("INSERT INTO editions(game_id, label, region, serial, owned) VALUES(?, 'Original', ?, ?, 0)", gameId, req.body?.region || null, serial || null);
  const editionId = Number(r.lastInsertRowid);
  if (psxdc.info().auto && serial) queueLookup(editionId); // cover and details, when online
  res.json({ editionId, owned: false, wanted: true });
});
// "I have this": the phone teaches the vault a case's barcode
app.post('/api/phone/barcode', (req, res) => {
  const editionId = Number(req.body?.editionId);
  const code = barcodes.clean(req.body?.barcode);
  if (!store.get('SELECT 1 x FROM editions WHERE id = ?', editionId)) return res.status(404).json({ error: 'No such edition' });
  if (code.length < 8 || code.length > 14) return res.status(400).json({ error: 'That isn’t a barcode' });
  const other = barcodes.find(code);
  if (other && other !== editionId) {
    const o = store.get('SELECT g.title, e.region, e.label FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', other);
    return res.status(409).json({ error: `That barcode already belongs to ${o.title} (${[o.region, o.label].filter(Boolean).join(' ')})` });
  }
  res.json({ ok: true, barcodes: barcodes.add(editionId, code, 'phone') });
});

// barcodes by hand, on the game page
app.get('/api/editions/:id/barcodes', (req, res) => res.json(barcodes.forEdition(id(req))));
app.put('/api/editions/:id/barcodes', (req, res) => {
  const list = [].concat(req.body?.barcodes || []);
  for (const b of list) {
    const other = barcodes.find(b);
    if (other && other !== id(req)) return res.status(409).json({ error: `${barcodes.clean(b)} already belongs to another edition` });
  }
  res.json({ barcodes: barcodes.set(id(req), list) });
});

// …and take it off again (only a wanted entry: nothing you own, nothing with files)
app.delete('/api/phone/wanted/:id', (req, res) => {
  const e = store.get('SELECT owned FROM editions WHERE id = ?', id(req));
  if (!e) return res.json({ ok: true });
  if (e.owned) return res.status(409).json({ error: 'That one is in your collection' });
  if (store.get('SELECT 1 x FROM edition_discs WHERE edition_id = ?', id(req))) return res.status(409).json({ error: 'That edition has files in the vault' });
  res.json({ ok: true, ...removal.deleteEdition(id(req)) });
});

// ---------- front end ----------
const PAGE = () => fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8').replace(/__APP_NAME__/g, config.appName.replace(/[<>&"]/g, ''));
app.get(['/', '/index.html'], (req, res) => res.type('html').set('Cache-Control', 'no-cache').send(PAGE()));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
// no route for this address; the header tells tests apart from a "not found" of a route itself
app.use('/api', (req, res) => res.status(404).set('X-No-Route', '1').json({ error: 'Not found' }));

app.use((err, req, res, _next) => {
  // a request problem (bad JSON, a file too large) says what was wrong; anything else stays in the log
  const status = err.status || err.statusCode || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  if (res.headersSent) return res.end();
  // the vault's own messages are plain sentences; system errors carry paths, codes or database words
  const internal = !err.message || err.code || err instanceof TypeError || err instanceof RangeError || /[\\/]|sqlite|constraint|undefined|null|E[A-Z]{3,}/i.test(err.message);
  const msg = status < 500 || !internal ? err.message : `Something went wrong (${new Date().toISOString().slice(11, 19)}). The vault log has the details.`;
  res.status(status).json({ error: msg });
});

// a copy of the database every day (the newest 14 are kept), and the bin emptied after 30 days
const daily = () => {
  try { store.backup('daily'); } catch (e) { console.log('[vault] daily database copy failed:', e.message); }
  try { require('./lib/removal').emptyBin(); } catch (e) { console.log('[vault] emptying the bin failed:', e.message); }
};
setTimeout(daily, 5 * 60 * 1000).unref();
setInterval(daily, 24 * 3600 * 1000).unref();

jobs.resume();
app.listen(config.port, () => {
  console.log(`[vault] v${VERSION} on :${config.port}  data=${config.dataDir}  inbox=${config.inboxDir}`);
  if (auth.weak()) console.log('[vault] VAULT_PASSWORD is not set, is change-me or is shorter than 8 characters. The web interface only opens on your home network. Consoles and apps keep working everywhere.');
  // games without a front cover get one from the web, a minute after start and then once a day
  const missingCovers = () => {
    if (psxdc.info().auto && covers.info().missing) jobs.enqueue('covers-missing', 'Find covers for games without one', {});
  };
  setTimeout(missingCovers, 60 * 1000).unref();
  // once: every barcode from PlayStation DataCenter pages already kept, and a lookup for editions never looked up
  if (store.setting('barcodes_v1') !== 'done') {
    const n = barcodes.backfillFromPages();
    let queued = 0;
    if (psxdc.info().auto) {
      for (const e of store.all("SELECT e.id FROM editions e WHERE e.serial IS NOT NULL AND e.serial != '' AND NOT EXISTS (SELECT 1 FROM psxdc_pages p WHERE p.serial = COALESCE(e.psxdc_serial, e.serial))")) { queueLookup(e.id); queued++; }
    }
    store.setting('barcodes_v1', 'done');
    console.log(`[vault] barcodes: ${n} added from kept pages, ${queued} editions queued for a lookup`);
  }
  // once: barcodes from redump.org for every edition, and from the backs of your own scans
  if (store.setting('barcodes_v2') !== 'done') {
    jobs.enqueue('scan-barcodes', 'Read barcodes on your case scans', {});
    if (psxdc.info().auto) jobs.enqueue('redump-barcodes', 'Barcodes from redump.org', {});
    store.setting('barcodes_v2', 'done');
  }
  // once: line up the music of rips that are in Redump but not bit-perfect
  if (store.setting('align_v1') !== 'done') {
    jobs.enqueue('align-all', 'Line up music with Redump', {});
    store.setting('align_v1', 'done');
  }
  // once: per-track Redump matches, counted against the disc's own Redump entry only
  if (store.setting('track_match_v2') !== 'done') {
    const n = settings.rematchAll();
    store.setting('track_match_v2', 'done');
    console.log(`[vault] tracks re-checked against Redump (${n} discs changed)`);
  }
  // the SBI set for LibCrypt discs, once
  setTimeout(() => {
    if (!sbi.info().files) jobs.enqueue('sbi-fetch', 'Download the SBI set from redump.org', {});
  }, 30 * 1000).unref();
  setInterval(missingCovers, 24 * 3600 * 1000).unref();
});
