'use strict';
// Tests for the fixes from audit 2 (23 December 2026). Each one fails without its fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-audit2-'));
const PORT = 18098;
const base = `http://127.0.0.1:${PORT}`;
let server;

async function start(password) {
  server = spawn(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: path.join(tmp, 'data'), INBOX_DIR: path.join(tmp, 'inbox'), PORT: String(PORT), VAULT_PASSWORD: password, VAULT_HOSTS: 'vault.example.org' }, stdio: 'ignore' });
  for (let i = 0; i < 200; i++) {
    if ((await fetch(base + '/api/health').catch(() => null))?.ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the vault did not start');
}
const stop = () => new Promise((r) => { if (!server || server.exitCode !== null) return r(); server.once('exit', r); server.kill(); });
const login = async (pw) => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) });
  return r.status === 200 ? r.headers.get('set-cookie').split(';')[0] : null;
};

test.after(stop);

test('every route in chapter 8 of the documentation exists', async () => {
  await start('first-password');
  const cookie = await login('first-password');
  const doc = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', '08-reference.md'), 'utf8');
  const routes = [...doc.matchAll(/^\| `(GET|POST|PUT|PATCH|DELETE)` \| `([^`]+)` \|/gm)].map((m) => [m[1], m[2]]);
  assert.ok(routes.length > 50, `found ${routes.length} routes`);
  const fill = { id: '1', name: 'x', serial: 'SLES-00001', kind: 'card', code: '000000', player: '1', edition: '1', dumpId: '1', uid: '04AABBCC', no: '1', file: 'x.png', ed: '1' };
  const missing = [];
  // sign-out routes last: they end the session
  routes.sort((a, b) => /logout/.test(a[1]) - /logout/.test(b[1]));
  for (const [m, r] of routes) {
    const url = r.replace(/:(\w+)/g, (_, k) => fill[k] ?? '1');
    const res = await fetch(base + url, { method: m, headers: { cookie, 'content-type': 'application/json' }, body: ['GET', 'DELETE'].includes(m) ? undefined : '{}' });
    if (res.headers.get('x-no-route')) missing.push(`${m} ${r}`);
  }
  assert.deepEqual(missing, [], 'routes in the documentation that the vault does not have');
});

test('the database copy downloads', async () => {
  const cookie = await login('first-password');
  const r = await fetch(base + '/api/settings/backup', { headers: { cookie } });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
});

test('the sign-in lock uses the real address, not X-Forwarded-For', async () => {
  const codes = [];
  for (let i = 0; i < 7; i++) {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.7.7.${i}` }, body: '{"password":"wrong"}' });
    codes.push(r.status);
  }
  assert.ok(codes.includes(429), codes.join(','));
});

test('logout ends the session, and a new password ends every session', async () => {
  // the lock from the test above is on 127.0.0.1: start again
  await stop();
  await start('first-password');
  const a = await login('first-password');
  const b = await login('first-password');
  assert.equal((await fetch(base + '/api/games', { headers: { cookie: a } })).status, 200);
  await fetch(base + '/api/logout', { method: 'POST', headers: { cookie: a } });
  assert.equal((await fetch(base + '/api/games', { headers: { cookie: a } })).status, 401, 'the old cookie after logout');
  assert.equal((await fetch(base + '/api/games', { headers: { cookie: b } })).status, 200, 'another browser stays signed in');
  await stop();
  await start('second-password');
  assert.equal((await fetch(base + '/api/games', { headers: { cookie: b } })).status, 401, 'after a new password');
  const c = await login('second-password');
  const d = await login('second-password');
  await fetch(base + '/api/logout-all', { method: 'POST', headers: { cookie: c } });
  assert.equal((await fetch(base + '/api/games', { headers: { cookie: d } })).status, 401, 'after Sign out everywhere');
});

test('another site cannot press buttons; known host names only', async () => {
  const cookie = await login('second-password');
  const post = (headers) => fetch(base + '/api/settings/verify', { method: 'POST', headers: { cookie, ...headers } });
  assert.equal((await post({ origin: 'http://127.0.0.1:5000' })).status, 403, 'another app on the same address');
  assert.equal((await post({ 'sec-fetch-site': 'same-site' })).status, 403, 'a no-cors request from the same site');
  assert.equal((await post({ origin: `http://127.0.0.1:${PORT}` })).status, 200, 'the vault page itself');
  assert.equal((await post({ origin: 'https://vault.example.org' })).status, 200, 'a name in VAULT_HOSTS (behind a reverse proxy)');
  assert.equal((await post({})).status, 200, 'a script without a browser');
  // fetch() sends its own Host header: a plain request sends the one given
  const host = (h) => new Promise((resolve, reject) => {
    require('http').get({ host: '127.0.0.1', port: PORT, path: '/api/health', headers: { host: h } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  assert.equal(await host('evil.example'), 421, 'a website that points its name at the NAS');
  assert.equal(await host(`ds723.local:${PORT}`), 200);
  assert.equal(await host('ds723.tail1234.ts.net'), 200);
  assert.equal(await host('nas'), 200);
  assert.equal(await host('vault.example.org'), 200);
});

test('fields have a length limit', async () => {
  const cookie = await login('second-password');
  const post = (body) => fetch(base + '/api/games', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ title: 'x'.repeat(201) })).status, 400);
  const ok = await post({ title: 'x'.repeat(200) });
  assert.equal(ok.status, 200);
  const id = (await ok.json()).id;
  const r = await fetch(`${base}/api/games/${id}`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ notes: 'n'.repeat(5001) }) });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /notes is too long/);
});
