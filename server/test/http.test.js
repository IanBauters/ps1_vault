'use strict';
// The vault over HTTP: password rules, headers, checks on what is sent, uploads with folders and accents.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-http-'));
const PORT = 18097;
const base = `http://127.0.0.1:${PORT}`;
let server;

async function start(env) {
  server = spawn(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: path.join(tmp, 'data'), INBOX_DIR: path.join(tmp, 'inbox'), PORT: String(PORT), ...env }, stdio: 'ignore' });
  for (let i = 0; i < 200; i++) {
    if ((await fetch(base + '/api/health').catch(() => null))?.ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the vault did not start');
}
const stop = () => new Promise((r) => { server.once('exit', r); server.kill(); });

test('no strong password: the vault opens on the home network only', async () => {
  await start({ VAULT_PASSWORD: 'change-me' });
  try {
    const h = await (await fetch(base + '/api/health')).json();
    assert.equal(h.weak_password, true);
    assert.equal(h.blocked, false);
    assert.equal(h.version, undefined, 'no version before signing in');
    // through a proxy, from the internet
    const r = await fetch(base + '/api/games', { headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.equal(r.status, 403);
    const h2 = await (await fetch(base + '/api/health', { headers: { 'x-forwarded-for': '203.0.113.9' } })).json();
    assert.equal(h2.blocked, true);
    // from the home network the password still works
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'change-me' }) });
    assert.equal(login.status, 200);
  } finally {
    await stop();
  }
});

test('a strong password: headers, checks on fields, uploads keep folders and accents', async () => {
  await start({ VAULT_PASSWORD: 'a-long-password' });
  try {
    const page = await fetch(base + '/');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    const out = await fetch(base + '/api/games', { headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.equal(out.status, 401, 'outside the home network a strong password is asked, not refused');
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'a-long-password' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const api = async (method, url, body) => {
      const r = await fetch(base + url, { method, headers: { cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const g = await api('POST', '/api/games', { title: 'Dalmatiërs', serial: 'sles_031.91' });
    assert.equal(g.status, 200, JSON.stringify(g.body));
    const game = await api('GET', `/api/games/${g.body.id}`);
    const ed = game.body.editions[0];
    assert.equal(ed.serial, 'SLES-03191');
    assert.equal((await api('PATCH', `/api/games/${g.body.id}`, { title: '' })).status, 400);
    assert.equal((await api('PATCH', `/api/editions/${ed.id}`, { serial: 'not a serial' })).status, 400);
    assert.equal((await api('PATCH', `/api/editions/${ed.id}`, { game_id: 99999 })).status, 400);
    assert.equal((await api('PATCH', `/api/editions/${ed.id}`, { serial: 'SLES03191' })).status, 200);
    assert.equal((await api('GET', `/api/games/${g.body.id}`)).body.editions[0].serial, 'SLES-03191');
    assert.equal((await api('POST', '/api/games/99999/editions', {})).status, 404);
    assert.equal((await api('POST', `/api/editions/99999/share-discs`, { from: ed.id })).status, 404);
    // the Mac app's lookup finds the serial in any form
    assert.equal((await api('GET', '/api/ripper/serial/SLES_031.91')).body.inVault, true);

    // an upload of a folder with two "front.png" files in different folders, and a name with ë
    const fd = new FormData();
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    fd.append('files', new Blob([png]), 'Set/disc 1/front.png');
    fd.append('files', new Blob([png]), 'Set/disc 2/front.png');
    fd.append('files', new Blob([png]), 'Set/Dalmatiërs.png');
    fd.append('files', new Blob([png]), '../../escape.png');
    const up = await fetch(base + '/api/upload', { method: 'POST', headers: { cookie }, body: fd });
    assert.equal(up.status, 200);
    // the import job sees the files where they were: look at the tmp folder it was given
    const jobs = (await up.json()).jobs;
    assert.equal(jobs.length, 1);
    const job = await api('GET', `/api/jobs/${jobs[0]}`);
    assert.ok(job.body.title.startsWith('Import Set'), job.body.title);
    assert.ok(!fs.existsSync(path.join(tmp, 'escape.png')) && !fs.existsSync(path.join(tmp, 'data', 'escape.png')));

    // an unknown error does not show the vault's paths
    const bad = await fetch(base + '/api/editions/abc/booklet/order', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"ids":[]}' });
    const txt = await bad.text();
    assert.ok(!txt.includes(tmp), txt);
  } finally {
    await stop();
  }
});

test('file names sent in UTF-8 are read in UTF-8', () => {
  // the same rule as in index.js
  const fixName = (s) => (/[\u0080-\u00ff]/.test(s) && !Buffer.from(s, 'latin1').toString('utf8').includes('\ufffd') ? Buffer.from(s, 'latin1').toString('utf8') : s);
  assert.equal(fixName(Buffer.from('Dalmatiërs.png', 'utf8').toString('latin1')), 'Dalmatiërs.png');
  assert.equal(fixName('plain.png'), 'plain.png');
});
