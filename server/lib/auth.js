// Password from the environment (VAULT_PASSWORD), like Arca's ARCA_PASSWORD.
// Without a password the vault is open to anyone on the network, so keep it on the LAN or Tailscale.
'use strict';
const crypto = require('crypto');
const store = require('./db');
require('./console'); // the devices table
const keys = require('./keys');

const PASSWORD = process.env.VAULT_PASSWORD || process.env.APP_PASSWORD || '';
// No password, the shipped example or a short one: the web interface answers only on the home network.
// Device keys (console, Mac, phone) are long random secrets and keep working from anywhere.
const WEAK = !PASSWORD || PASSWORD.trim().toLowerCase() === 'change-me' || PASSWORD.length < 8;

function privateAddress(ip) {
  let a = String(ip || '').trim().toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1' || a === 'localhost') return true;
  if (/^(fc|fd)[0-9a-f]{2}:/.test(a) || a.startsWith('fe80:')) return true;
  const m = a.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [x, y] = [+m[1], +m[2]];
  return x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127);
}
/** The request comes from the home network: the socket address and every forwarded address are private. */
function fromHome(req) {
  if (!privateAddress(req.socket?.remoteAddress)) return false;
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  const real = req.headers['x-real-ip'] ? [String(req.headers['x-real-ip']).trim()] : [];
  return [...fwd, ...real].every(privateAddress);
}
// A reverse proxy you put in front of the vault: TRUSTED_PROXY=10.0.0.105 (comma-separated).
const TRUSTED = String(process.env.TRUSTED_PROXY || '').split(',').map((x) => x.trim().replace(/^::ffff:/, '')).filter(Boolean);
/**
 * The address used for lockouts and pairing limits: the real network address. A forwarded address counts only
 * from a proxy named in TRUSTED_PROXY, and then the last one, which that proxy added itself.
 */
function clientAddress(req) {
  const sock = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  if (TRUSTED.includes(sock)) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (fwd.length) return fwd[fwd.length - 1];
  }
  return sock;
}

// ---------- host names: a website that points its own name at the NAS (DNS rebinding) gets nothing ----------
const HOSTS = String(process.env.VAULT_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
/** IP addresses, plain names (nas), local names (.local, .lan, .home.arpa), Tailscale names (.ts.net) and VAULT_HOSTS. */
function knownHost(hostHeader) {
  let h = String(hostHeader || '').trim().toLowerCase();
  if (!h) return true; // HTTP/1.0 without a host: not a browser
  if (h.startsWith('[')) return true; // an IPv6 address
  h = h.replace(/:\d+$/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (!h.includes('.') || h === 'localhost') return true;
  if (/\.(local|lan|home\.arpa|internal|ts\.net)$/.test(h)) return true;
  return HOSTS.some((x) => h === x || h.endsWith('.' + x.replace(/^\*\./, '')));
}

/** A browser request from another site: its Origin is not this vault, or the browser says it is cross-site. */
function foreignOrigin(req) {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try {
      const o = new URL(origin).host.toLowerCase();
      // behind a reverse proxy the Host can differ: a name you put in VAULT_HOSTS is this vault too
      if (HOSTS.includes(o) || HOSTS.includes(o.replace(/:\d+$/, ''))) return false;
      return o !== String(req.headers.host || '').toLowerCase();
    } catch {
      return true;
    }
  }
  if (origin === 'null') return true;
  const site = req.headers['sec-fetch-site'];
  return !!site && !['same-origin', 'none'].includes(site);
}

function secret() {
  let s = process.env.VAULT_SECRET || store.setting('session_secret');
  if (!s) s = store.setting('session_secret', crypto.randomBytes(32).toString('hex'));
  return s;
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

// ---------- sessions: kept in the database, so logout and a new password end them ----------
store.db.exec(`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created_at TEXT DEFAULT (datetime('now')), expires INTEGER NOT NULL)`);
// a new password ends every session
const pwPrint = crypto.createHash('sha256').update(`pw:${PASSWORD}`).digest('hex');
if (store.setting('password_print') !== pwPrint) {
  store.run('DELETE FROM sessions');
  store.setting('password_print', pwPrint);
}
const sessionId = (token) => verify(token)?.sid || null;
function endSession(token) {
  const sid = sessionId(token);
  if (sid) store.run('DELETE FROM sessions WHERE id = ?', sid);
}
function endAllSessions() {
  return store.run('DELETE FROM sessions').changes;
}

function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expect = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!(p.exp > Date.now())) return null;
    // only sessions the vault still has (tokens from before 0.10.8 have no session id: sign in again)
    if (!p.sid || !store.get('SELECT 1 x FROM sessions WHERE id = ? AND expires > ?', p.sid, Date.now())) return null;
    return p;
  } catch {
    return null;
  }
}

function apiToken() {
  let t = store.setting('api_token');
  if (!t) t = store.setting('api_token', crypto.randomBytes(24).toString('base64url'));
  return t;
}

const required = () => !!PASSWORD;
const weak = () => WEAK;

const bearerOf = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();

function sameToken(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/** Full access: your password (a session) or the vault's own API token. */
function authed(req) {
  if (!PASSWORD) return !keys.isDeviceKey(bearerOf(req));
  const bearer = bearerOf(req);
  if (bearer && !keys.isDeviceKey(bearer) && sameToken(bearer, apiToken())) return true;
  return !!verify(req.cookies?.session);
}

/** The request carries the vault's API token (not a console key). */
const usesApiToken = (req) => { const b = bearerOf(req); return !!b && !keys.isDeviceKey(b) && sameToken(b, apiToken()); };

/** A new API token, e.g. after the old one was used as a console key. */
function rotateApiToken() {
  return store.setting('api_token', crypto.randomBytes(24).toString('base64url'));
}

// What each kind of key may do. A console: play, saves, BIOS, covers and its updates.
// The Mac app: upload rips, follow their import, name them, fetch a game to burn.
// The phone app: read the collection and its covers, and keep the wanted list.
const SCANS = ['GET', /^\/media\/scans\/\d+\/[^/]+$/];
const ROUTES = {
  console: [
    ['POST', /^\/api\/console\/heartbeat$/],
    ['POST', /^\/api\/console\/scan$/],
    ['GET', /^\/api\/console\/editions\/\d+$/],
    ['GET', /^\/api\/console\/chd\/\d+$/],
    ['GET', /^\/api\/console\/sbi\/\d+$/],
    ['POST', /^\/api\/console\/sessions(\/\d+|\/offline)?$/],
    ['GET', /^\/api\/console\/saves\/\d+\/\d+(\/[a-z]+)?$/],
    ['PUT', /^\/api\/console\/saves\/\d+\/\d+\/[a-z]+$/],
    ['GET', /^\/api\/console\/bios(\/[^/]+)?$/],
    ['GET', /^\/api\/console\/player\.(tgz|sig)$/],
    SCANS,
  ],
  mac: [
    ['GET', /^\/api\/app\/hello$/],
    ['POST', /^\/api\/upload$/],
    ['GET', /^\/api\/jobs\/\d+$/],
    ['GET', /^\/api\/ripper\/serial\/[\w.-]+$/],
    ['GET', /^\/api\/collection$/],
    ['GET', /^\/download\/edition\/\d+\/bincue$/],
    SCANS,
  ],
  phone: [
    ['GET', /^\/api\/app\/hello$/],
    ['GET', /^\/api\/collection$/],
    ['GET', /^\/api\/phone\/search$/],
    ['POST', /^\/api\/phone\/wanted$/],
    ['POST', /^\/api\/phone\/barcode$/],
    ['DELETE', /^\/api\/phone\/wanted\/\d+$/],
    ['GET', /^\/api\/phone\/manual\/\d+$/],
    SCANS,
  ],
};
const deviceRoute = (req, kind = 'console') => (ROUTES[kind] || []).some(([m, re]) => (req.method === m || (m === 'GET' && req.method === 'HEAD')) && re.test(req.path));

// ---------- wrong passwords: a growing pause per address ----------
const fails = new Map();
function lockedFor(ip) {
  const f = fails.get(ip);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}
function failed(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  f.n++;
  // five tries free, then 30 s, 1 min, 2 min … up to 15 min
  if (f.n >= 5) f.until = Date.now() + Math.min(15 * 60, 30 * 2 ** (f.n - 5)) * 1000;
  fails.set(ip, f);
  // a full table drops addresses that are not locked, never a locked one
  if (fails.size > 1000) {
    const now = Date.now();
    for (const [k, v] of fails) { if (v.until <= now && k !== ip) { fails.delete(k); if (fails.size <= 1000) break; } }
  }
}
const succeeded = (ip) => fails.delete(ip);

function checkPassword(pw) {
  if (!PASSWORD) return true;
  return sameToken(String(pw || ''), PASSWORD);
}

// ---------- pairing: anyone may ask, but only a few times ----------
const asks = new Map();
function pairAllowed(ip) {
  const now = Date.now();
  const list = (asks.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (list.length >= 10) return false;
  list.push(now);
  asks.set(ip, list);
  if (asks.size > 1000) {
    for (const [k, v] of asks) { if (k !== ip && v.every((t) => now - t >= 10 * 60 * 1000)) asks.delete(k); }
  }
  return true;
}

const OPEN = ['/', '/index.html', '/api/health', '/api/login', '/favicon.svg', '/icons.svg', '/api/pair/start'];

function middleware(req, res, next) {
  const bearerFirst = bearerOf(req);
  const device = keys.isDeviceKey(bearerFirst);
  if (!device && !knownHost(req.headers.host)) {
    return res.status(421).json({ error: 'The vault does not answer to this host name. Add it to VAULT_HOSTS in the install task.' });
  }
  // a page of another site (another app on the NAS, say) may not press buttons with your session
  if (!device && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && foreignOrigin(req)) {
    return res.status(403).json({ error: 'This request comes from another site' });
  }
  if (WEAK && !keys.isDeviceKey(bearerFirst) && !fromHome(req) && req.path !== '/api/health') {
    return res.status(403).json({ error: 'This vault has no strong password, so it only opens on your home network. Set VAULT_PASSWORD (8 characters or more) in the install task.' });
  }
  if (OPEN.includes(req.path) || /^\/api\/pair\/[\w-]+$/.test(req.path)) return next();
  const bearer = bearerOf(req);
  if (keys.isDeviceKey(bearer)) {
    const dev = keys.check(bearer, req.ip);
    if (!dev) return res.status(401).json({ error: 'This device was removed from the vault', code: 'revoked' });
    if (!deviceRoute(req, dev.kind)) return res.status(403).json({ error: dev.kind === 'console' ? 'A console key can’t do that' : 'This app’s key can’t do that' });
    req.device = dev;
    return next();
  }
  if (authed(req)) return next();
  return res.status(401).json({ error: 'Sign in first' });
}

function login(res, days = 30) {
  const exp = Date.now() + days * 864e5;
  const sid = crypto.randomBytes(18).toString('base64url');
  store.run('DELETE FROM sessions WHERE expires < ?', Date.now());
  store.run('INSERT INTO sessions(id, expires) VALUES(?, ?)', sid, exp);
  const token = sign({ sid, exp });
  res.cookie('session', token, { httpOnly: true, sameSite: 'lax', maxAge: days * 864e5 });
}

module.exports = { weak, fromHome, clientAddress, knownHost, foreignOrigin, endSession, endAllSessions, privateAddress, required, authed, checkPassword, middleware, login, apiToken, rotateApiToken, lockedFor, failed, succeeded, pairAllowed, deviceRoute, usesApiToken };
