// Talking to the vault on the NAS.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

class Vault {
  constructor({ url, key, device }) {
    this.base = String(url || '').replace(/\/+$/, '');
    this.key = key;
    this.device = device;
  }
  get configured() {
    return !!(this.base && this.key);
  }
  async req(method, p, { json, body, raw = false, timeout = 15000 } = {}) {
    if (!this.configured) throw new Error('The vault address or key is not set');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetch(this.base + p, {
        method,
        signal: ctrl.signal,
        headers: { authorization: `Bearer ${this.key}`, ...(json ? { 'content-type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : body,
      });
      if (raw) {
        if (r.status === 401) throw await refused(r);
        return r;
      }
      const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
      if (r.status === 401) throw Object.assign(new Error(data?.code === 'revoked' ? 'The vault doesn’t recognise this console’s key' : 'The vault doesn’t know this console'), { code: data?.code === 'revoked' ? 'revoked' : 'unpaired', status: 401 });
      if (!r.ok) throw Object.assign(new Error(data?.error || `Vault answered ${r.status}`), { status: r.status });
      return data;
    } catch (e) {
      // fetch's own "fetch failed": no connection to the vault at all
      if (e.name === 'AbortError' || (e instanceof TypeError && /fetch failed/i.test(e.message)) || ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNRESET'].includes(e.cause?.code)) {
        throw Object.assign(new Error('Can’t reach the vault'), { code: 'unreachable' });
      }
      throw e;
    } finally {
      clearTimeout(t);
    }
  }
  // ---------- pairing: no key yet, so plain requests ----------
  async open(method, p, json) {
    try {
      const r = await fetch(this.base + p, { method, headers: json ? { 'content-type': 'application/json' } : {}, body: json ? JSON.stringify(json) : undefined, signal: AbortSignal.timeout(15000) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(data.error || `Vault answered ${r.status}`), { status: r.status });
      return data;
    } catch (e) {
      if (e.status) throw e;
      throw Object.assign(new Error('Can’t reach the vault'), { code: 'unreachable' });
    }
  }
  pairStart(name) {
    return this.open('POST', '/api/pair/start', { name });
  }
  pairPoll(id, secret) {
    return this.open('GET', `/api/pair/${encodeURIComponent(id)}?secret=${encodeURIComponent(secret)}`);
  }
  heartbeat(status, version) {
    return this.req('POST', '/api/console/heartbeat', { json: { device: this.device, version, status } });
  }
  scan(uid, timeout = 15000) {
    return this.req('POST', '/api/console/scan', { json: { uid, device: this.device }, timeout });
  }
  discs(editionId) {
    return this.req('GET', `/api/console/editions/${editionId}`);
  }
  startSession(playerId, editionId) {
    return this.req('POST', '/api/console/sessions', { json: { player_id: playerId, edition_id: editionId, device: this.device } });
  }
  tick(session, seconds, end = false) {
    return this.req('POST', `/api/console/sessions/${session}`, { json: { seconds, end } });
  }
  offlineSessions(sessions) {
    return this.req('POST', '/api/console/sessions/offline', { json: { sessions, device: this.device } });
  }
  saveInfo(playerId, editionId) {
    return this.req('GET', `/api/console/saves/${playerId}/${editionId}`);
  }
  async putSave(playerId, editionId, kind, buf) {
    return this.req('PUT', `/api/console/saves/${playerId}/${editionId}/${kind}?device=${encodeURIComponent(this.device || '')}`, { body: buf, timeout: 60000 });
  }
  /** Download to a file (via a .part file), reporting progress 0..1. Returns false on 404. */
  async download(p, dest, onProgress) {
    const r = await this.req('GET', p, { raw: true, timeout: 30 * 60 * 1000 });
    if (r.status === 404) return false;
    if (!r.ok) throw new Error(`Download failed (${r.status})`);
    const total = Number(r.headers.get('content-length')) || 0;
    let got = 0;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.part';
    const src = Readable.fromWeb(r.body);
    src.on('data', (c) => {
      got += c.length;
      if (total && onProgress) onProgress(got / total);
    });
    await pipeline(src, fs.createWriteStream(tmp));
    fs.renameSync(tmp, dest);
    return true;
  }
}

async function refused(r) {
  const data = await r.json().catch(() => ({}));
  return Object.assign(new Error(data.code === 'revoked' ? 'The vault doesn’t recognise this console’s key' : 'The vault doesn’t know this console'), { code: data.code === 'revoked' ? 'revoked' : 'unpaired', status: 401 });
}

const sha1File = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

module.exports = { Vault, sha1File };
