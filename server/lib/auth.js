// Password from the environment (VAULT_PASSWORD), like Arca's ARCA_PASSWORD.
// Without a password the vault is open to anyone on the network, so keep it on the LAN or Tailscale.
'use strict';
const crypto = require('crypto');
const store = require('./db');

const PASSWORD = process.env.VAULT_PASSWORD || process.env.APP_PASSWORD || '';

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

function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expect = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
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

function authed(req) {
  if (!PASSWORD) return true;
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (bearer && bearer === apiToken()) return true;
  return !!verify(req.cookies?.session);
}

function checkPassword(pw) {
  if (!PASSWORD) return true;
  const a = crypto.createHash('sha256').update(String(pw || '')).digest();
  const b = crypto.createHash('sha256').update(PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function middleware(req, res, next) {
  const open = ['/', '/index.html', '/api/health', '/api/login', '/favicon.svg', '/icons.svg'];
  if (open.includes(req.path) || authed(req)) return next();
  return res.status(401).json({ error: 'Sign in first' });
}

function login(res, days = 30) {
  const token = sign({ exp: Date.now() + days * 864e5 });
  res.cookie('session', token, { httpOnly: true, sameSite: 'lax', maxAge: days * 864e5 });
}

module.exports = { required, authed, checkPassword, middleware, login, apiToken };
