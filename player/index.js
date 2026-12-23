// PS1 Vault console: runs on a Raspberry Pi under the TV.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Config } = require('./lib/config');
const { Vault } = require('./lib/vault');
const { Screen } = require('./lib/screen');
const { Emulator } = require('./lib/emulator');
const { Player } = require('./lib/player');
const { openReader, TagWatcher } = require('./lib/pn532');
const network = require('./lib/network');
const { wifiCode } = require('./lib/qr');
const { ensureSystem } = require('./lib/system');
const { applyWifi } = require('./lib/config');
const { Health } = require('./lib/health');

const VERSION = require('./package.json').version;
const APP_DIR = __dirname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newer = (a, b) => {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};


async function main() {
  const cfg = new Config();
  const screen = new Screen(process.env.PS1CONSOLE_SCREEN || 'fb');
  screen.splashFile = path.join(cfg.dir, 'splash.fb');
  // a calm picture straight away, while the rest starts
  if (screen.target === 'fb') await screen.show({ kind: 'boot' });
  // clock, power and how the previous start ended; kept on the data partition
  const health = new Health({ dir: path.join(cfg.dir, 'health') });
  if (process.env.PS1CONSOLE_HEALTH !== 'off') await health.start().catch((e) => console.warn('[health]', e.message));
  const stopCleanly = () => { health.stop(); process.exit(0); };
  process.on('SIGTERM', stopCleanly);
  process.on('SIGINT', stopCleanly);
  await ensureSystem().catch((e) => console.warn('[system]', e.message));
  // running for a minute: this copy works, start.sh may keep starting it
  if (process.env.PS1CONSOLE_FAILS) setTimeout(() => fs.rmSync(process.env.PS1CONSOLE_FAILS, { force: true }), 60000).unref();
  const boot = await cfg.applyBootFile().catch((e) => ({ error: e.message }));
  console.log(`[console] PS1 Vault console ${VERSION}`, boot);
  const paths = cfg.paths();
  const vault = new Vault({ url: cfg.get('vault_url'), key: cfg.get('vault_key'), device: cfg.get('console_name') });
  const emulator = new Emulator({ retroarch: cfg.get('retroarch'), core: cfg.get('core'), configDir: paths.retroarch, systemDir: paths.system, assetsDir: cfg.get('assets') });
  const player = new Player({ vault, emulator, screen, paths, version: VERSION, cacheGb: Number(cfg.get('cache_gb')) || 0 });
  const state = { reader: null, readerError: null, vaultError: null, lastHeartbeat: null, updating: false, hotspot: null, networks: [], problem: null, pairing: null, pin: null, refusedUpdate: null, offlineSince: null, lastReconnect: 0 };
  state.health = health;
  player.health = () => health.summary();
  player.debugInfo = () => {
    const h = health.summary();
    const power = { low: 'LOW VOLTAGE now', dipped: 'low voltage seen', hot: 'too hot' }[h.power];
    return [`${cfg.get('console_name')} · console ${VERSION}`, `${network.onlineAddress() || 'no network'} · ${state.reader || state.readerError || 'no reader'}`, power ? `Power: ${power}` : null].filter(Boolean).join('\n');
  };
  // an older console's first check-in gives it a key of its own
  player.onDeviceKey = (key, name) => {
    cfg.set({ vault_key: key, ...(name ? { console_name: name } : {}) });
    vault.key = key;
    console.log('[console] got a key of its own from the vault');
  };
  // while being added to a vault, discs wait; a disc on the settings-code screen closes it
  player.interrupt = () => {
    if (state.pairing) return true;
    if (state.pin) state.pin = null;
    return false;
  };
  const busy = () => ['playing', 'loading', 'saving'].includes(player.state);

  // no network: the console starts its own, and the phone tells it which Wi-Fi to use
  state.enterHotspot = async (message) => {
    state.networks = await network.scan();
    try {
      const h = await network.startHotspot();
      state.hotspot = h;
      if (player.hasCopy()) {
        // a console with a copy of the vault plays straight away; the TV says how to set up Wi-Fi
        await player.goOffline(`No Wi-Fi. To set it up, join "${h.ssid}" (password ${h.password}) and open ${h.address || 'http://10.42.0.1'}`);
        console.log('[console] setup network on', h.ssid, '(playing from the copy)');
        return;
      }
      await screen.show({ kind: 'wifi', ...h, qr: wifiCode(h.ssid, h.password), message });
      console.log('[console] setup network on', h.ssid);
    } catch (e) {
      console.warn('[console] setup network:', e.message);
      await screen.show({ kind: 'error', message: 'No network', hint: 'Connect a network cable, or fill in ps1console.txt on the SD card' });
    }
  };
  state.showSetup = () => screen.show({ kind: 'setup', address: `http://${network.onlineAddress() || os.hostname() + '.local'}`, message: 'Or fill in ps1console.txt on the SD card.' });

  // a problem screen that clears itself: only over the waiting screen, never over a game
  state.showProblem = async (kind, extra = {}) => {
    if (!['idle', 'error'].includes(player.state) || player.disc || state.pairing || state.pin) return;
    if (state.problem === kind && player.state === 'error') return;
    state.problem = kind;
    player.state = 'error';
    player.message = extra.message || kind;
    await player.show({ kind, ...extra });
  };
  state.clearProblem = async () => {
    const was = state.problem;
    state.problem = null;
    if (state.pin || state.pairing) return;
    if (player.state === 'error' && (was || /vault|network|wi-fi/i.test(player.message || ''))) await player.showIdle();
  };

  // the setup page: http://<console>/
  startSetupServer({ cfg, player, state, vault, screen });
  await network.powerSaveOff();

  const online = process.env.PS1CONSOLE_NO_HOTSPOT ? true : await network.waitOnline(40000);
  if (!online) await state.enterHotspot();
  else if (!cfg.get('vault_url')) await state.showSetup();
  else if (cfg.ready) await player.showIdle();

  // NFC reader
  (async () => {
    for (;;) {
      try {
        const { reader, fw } = await openReader({ reader: cfg.get('reader'), serial: cfg.get('serial'), i2cBus: cfg.get('i2c_bus') });
        state.reader = `PN532 v${fw.version} (${cfg.get('reader')})`;
        state.readerError = null;
        console.log('[console] reader ready:', state.reader);
        const w = new TagWatcher(reader);
        w.on('tag', (uid) => {
          console.log('[console] tag', uid);
          // on the setup network, a console with a copy of the vault still plays
          if (cfg.ready && (!state.hotspot || player.hasCopy())) player.onTag(uid);
          else player.lastTag = uid;
        });
        w.on('removed', (uid) => cfg.ready && (!state.hotspot || player.hasCopy()) && player.onRemoved(uid));
        w.on('error', (e) => {
          state.readerError = e.message;
          console.warn('[console] reader:', e.message);
        });
        await w.start();
      } catch (e) {
        state.reader = null;
        state.readerError = e.message;
        console.warn('[console] reader not found:', e.message);
        await sleep(5000);
      }
    }
  })();

  // the Wi-Fi: notice when it's gone, say so, and bring it back
  if (!process.env.PS1CONSOLE_NO_HOTSPOT) {
    setInterval(async () => {
      if (state.hotspot) return;
      if (network.onlineAddress()) {
        if (state.offlineSince) {
          console.log(`[console] Wi-Fi back after ${Math.round((Date.now() - state.offlineSince) / 1000)} s`);
          state.offlineSince = null;
          if (state.problem === 'offline') await state.clearProblem();
        }
        return;
      }
      if (!state.offlineSince) {
        state.offlineSince = Date.now();
        console.warn('[console] Wi-Fi connection lost');
      }
      if (player.hasCopy()) await player.goOffline('No Wi-Fi: games on this console play as usual');
      else await state.showProblem('offline');
      if (Date.now() - state.offlineSince > 60000 && Date.now() - state.lastReconnect > 60000) {
        state.lastReconnect = Date.now();
        console.log('[console] reconnecting the Wi-Fi');
        if (await network.reconnect()) await network.powerSaveOff();
      }
    }, 10000).unref?.();
  }

  // heartbeat: every 30 s, and pick up console software updates when idle
  for (;;) {
    if (!state.hotspot && cfg.get('vault_url')) {
      vault.base = cfg.get('vault_url').replace(/\/+$/, '');
      vault.key = cfg.get('vault_key');
      vault.device = cfg.get('console_name');
      if (!vault.key) {
        // not (or no longer) added to this vault: show a code to type in the vault
        if (!busy()) await pairConsole({ cfg, vault, player, screen, state });
        else await sleep(5000);
        continue;
      }
      try {
        const r = await player.heartbeat();
        if (r.device_name && r.device_name !== cfg.get('console_name')) cfg.set({ console_name: r.device_name }); // renamed in the vault
        state.vaultError = null;
        state.lastHeartbeat = new Date().toISOString();
        if (state.problem || (player.state === 'error' && /vault/i.test(player.message || ''))) await state.clearProblem();
        const v = r.player?.version;
        if (r.player?.available && v && newer(v, VERSION) && v !== state.refusedUpdate && ['idle', 'timesup'].includes(player.state) && !player.disc) {
          await selfUpdate(vault, v, state);
        }
      } catch (e) {
        state.vaultError = e.message;
        console.warn('[console] vault:', e.message);
        if (e.code === 'revoked' || e.code === 'unpaired') {
          // removed in the vault: forget the key, the next round shows a new code
          cfg.set({ vault_key: '' });
          if (!busy()) {
            await player.show({ kind: 'removed' });
            await sleep(6000);
          }
          continue;
        }
        if (player.hasCopy() && e.code === 'unreachable') {
          // offline mode: the games on the console play as usual; a small line on the TV says so
          if (state.problem) { state.problem = null; if (player.state === 'error') player.state = 'idle'; }
          await player.goOffline(network.onlineAddress() ? null : 'No Wi-Fi: games on this console play as usual');
        } else if (!network.onlineAddress()) await state.showProblem('offline');
        else await state.showProblem('novault', { hint: `Check that the NAS is on (${vault.base.replace(/^https?:\/\//, '')}). The console keeps trying.` });
      }
    }
    await sleep(30000);
  }
}

/** Show a code on the TV until it's typed in the vault; then the console has its own key. */
async function pairConsole({ cfg, vault, player, screen, state }) {
  state.pairing = true;
  player.state = 'pairing';
  try {
    let p;
    try {
      p = await vault.pairStart(cfg.get('console_name'));
    } catch (e) {
      await screen.show({ kind: 'novault', hint: e.code === 'unreachable' ? `Check that the NAS is on (${vault.base.replace(/^https?:\/\//, '')}).` : e.message });
      await sleep(15000);
      return;
    }
    console.log('[console] waiting to be added in the vault');
    await screen.show({ kind: 'pair', code: p.code, vault: vault.base.replace(/^https?:\/\//, '') });
    const until = Date.now() + (p.expires_in || 600) * 1000 - 5000;
    while (Date.now() < until && !state.hotspot) {
      await sleep(3000);
      let r;
      try {
        r = await vault.pairPoll(p.id, p.secret);
      } catch (e) {
        if (e.status) return; // gone or refused: start over with a new code
        continue; // the vault is away for a moment
      }
      if (r.status === 'done') {
        cfg.set({ vault_key: r.key, console_name: r.name || cfg.get('console_name') });
        vault.key = r.key;
        vault.device = cfg.get('console_name');
        console.log(`[console] added to the vault as "${cfg.get('console_name')}"`);
        state.pairing = null;
        await player.heartbeat().catch(() => {});
        await player.showIdle();
        return;
      }
      if (r.status === 'expired') return;
    }
  } finally {
    state.pairing = null;
    if (player.state === 'pairing') player.state = 'idle';
  }
}

/** The console's software comes from the vault, so a vault update brings the console along. Only signed copies. */
async function selfUpdate(vault, version, state) {
  state.updating = true;
  console.log(`[console] updating to ${version}`);
  // on a read-only system the update goes to the data partition; start.sh runs the newest copy
  const target = process.env.PS1CONSOLE_APP_DIR || APP_DIR;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps1console-'));
  const tgz = path.join(tmp, 'player.tgz');
  const fresh = target + '.new';
  try {
    await vault.download('/api/console/player.tgz', tgz);
    const sigRes = await vault.req('GET', '/api/console/player.sig', { raw: true });
    if (!sigRes.ok) throw Object.assign(new Error('the vault has no signature for it'), { refuse: true });
    const sig = Buffer.from((await sigRes.text()).trim(), 'base64');
    if (!verifyUpdate(fs.readFileSync(tgz), sig)) throw Object.assign(new Error('its signature is not right'), { refuse: true });
    fs.rmSync(fresh, { recursive: true, force: true });
    fs.mkdirSync(fresh, { recursive: true });
    await new Promise((resolve, reject) => {
      const p = spawn('tar', ['-xzf', tgz, '-C', target === APP_DIR ? APP_DIR : fresh]);
      p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error('tar failed'))));
      p.on('error', reject);
    });
    if (target !== APP_DIR) {
      // swap in the whole new copy at once
      fs.rmSync(target + '.old', { recursive: true, force: true });
      if (fs.existsSync(target)) fs.renameSync(target, target + '.old');
      fs.renameSync(fresh, target);
      fs.rmSync(target + '.old', { recursive: true, force: true });
    } else fs.rmSync(fresh, { recursive: true, force: true });
    console.log('[console] updated, restarting');
    state.health?.stop();
    process.exit(0); // systemd starts the new version
  } catch (e) {
    if (e.refuse) {
      // not tried again until the vault offers another version
      state.refusedUpdate = version;
      console.warn(`[console] update ${version} refused: ${e.message}`);
    } else console.warn('[console] update failed:', e.message);
    state.updating = false;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Checks the update against the public key this console carries. */
function verifyUpdate(data, sig, keyFile = process.env.PS1CONSOLE_UPDATE_KEY || path.join(APP_DIR, 'lib', 'update-key.pem')) {
  try {
    return crypto.verify(null, data, crypto.createPublicKey(fs.readFileSync(keyFile)), sig);
  } catch {
    return false;
  }
}

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- the settings page ----------
// On the setup network (first start) it's open: joining that network needs the password on the TV.
// On the home network you first type a code that the TV shows, so only someone in the room can change things.
const SESSION_MS = 15 * 60 * 1000;
const PIN_MS = 5 * 60 * 1000;

function startSetupServer({ cfg, player, state, screen }) {
  const sessions = new Map(); // token -> expiry
  const newSession = () => {
    const t = crypto.randomBytes(24).toString('base64url');
    sessions.set(t, Date.now() + SESSION_MS);
    for (const [k, exp] of sessions) if (exp < Date.now()) sessions.delete(k);
    return t;
  };
  const sessionOf = (req) => {
    const m = /(?:^|;\s*)ps1s=([\w-]+)/.exec(req.headers.cookie || '');
    const t = m && m[1];
    return t && sessions.get(t) > Date.now() ? t : null;
  };
  const cookie = (t) => `ps1s=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`;
  const same = (a, b) => {
    const x = crypto.createHash('sha256').update(String(a)).digest();
    const y = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(x, y);
  };

  const style = `<style>body{font-family:-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;background:#f3f5f9;color:#111827;margin:0;padding:24px}main{max-width:560px;margin:0 auto}
h1{font-size:28px;margin:8px 0 18px}.p{background:#fff;border-radius:20px;padding:20px;box-shadow:0 1px 2px rgba(16,24,40,.06),0 8px 24px rgba(16,24,40,.06);margin-bottom:18px}
h2{font-size:17px;margin:0 0 4px}.hint{color:#6b7280;font-size:13.5px;margin:0 0 8px}.r{display:flex;justify-content:space-between;gap:12px;padding:7px 0;font-size:14px}.r+.r{border-top:1px solid #eef0f4}.r span{color:#6b7280}
label{display:block;font-size:12.5px;color:#6b7280;margin:12px 0 5px;font-weight:600}input,select{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #e5e7eb;border-radius:12px;background:#f9fafb;font:inherit}
input.code{font-size:28px;letter-spacing:8px;text-align:center}
button{margin-top:16px;border:0;border-radius:99px;padding:12px 24px;background:#409cff;color:#fff;font-weight:600;font-size:15px;width:100%}.ok{color:#16a34a}.bad{color:#dc2626}.msg{background:#e8f2ff;color:#1d4ed8;padding:10px 14px;border-radius:12px;font-size:14px}.warn{background:#fdf3e2;color:#92400e}</style>`;
  const shell = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(title)} · PS1 console</title>${style}</head><body><main>${body}</main></body></html>`;
  const row = (k, v) => `<div class="r"><span>${k}</span><b>${v}</b></div>`;

  const statusCard = () => {
    const st = player.status();
    const h = state.health?.summary() || {};
    const power = { ok: '<span class="ok">Fine</span>', low: '<span class="bad">Low voltage right now</span>', dipped: '<span class="bad">Low voltage was seen</span>', hot: '<span class="bad">Too hot</span>' }[h.power];
    const vaultLine = !cfg.get('vault_url') ? '<span class="bad">Not set up</span>' : state.pairing ? 'Waiting to be added (code on the TV)' : !cfg.get('vault_key') ? 'Not added yet' : state.vaultError ? `<span class="bad">${esc(state.vaultError)}</span>` : state.lastHeartbeat ? '<span class="ok">Connected</span>' : 'Connecting…';
    return `<div class="p"><h2>Status</h2>
${row('Vault', vaultLine)}
${power ? row('Power', power) : ''}
${row('Network', network.onlineAddress() ? `<span class="ok">${esc(network.onlineAddress())}</span>` : '<span class="bad">No network</span>')}
${row('NFC reader', state.reader ? `<span class="ok">${esc(state.reader)}</span>` : `<span class="bad">${esc(state.readerError || 'Looking for it…')}</span>`)}
${row('Last tag read', st.last_tag ? `<span style="font-family:monospace">${esc(st.last_tag)}</span>` : '—')}
${row('Now', esc(st.state) + (st.player ? ` · ${esc(st.player.name)}` : '') + (st.edition ? ` · ${esc(st.edition.title)}` : ''))}
${row('Software', esc(VERSION))}</div>`;
  };

  const settingsForm = (token, msg = '') => {
    const hot = !!state.hotspot;
    const nets = state.networks || [];
    return `${msg ? `<p class="msg">${esc(msg)}</p>` : ''}<form method="post" action="/save"><input type="hidden" name="t" value="${esc(token)}">
<div class="p"><h2>Wi-Fi</h2><p class="hint">${hot ? 'Pick your home network. The console joins it and this setup network closes.' : 'Only needed to change networks.'}</p>
<label for="w">Network</label><select id="w" name="wifi_name"><option value="">${hot ? 'Choose a network' : 'Keep the current network'}</option>${nets.map((n) => `<option value="${esc(n.ssid)}">${esc(n.ssid)}${n.secure ? '' : ' (open)'}</option>`).join('')}<option value="__other">Another network…</option></select>
<div id="o" hidden><label for="wo">Network name</label><input id="wo" name="wifi_other" autocapitalize="off" autocomplete="off"></div>
<label for="wp">Password</label><input id="wp" name="wifi_password" type="password" autocomplete="off"></div>
<div class="p"><h2>Vault</h2><p class="hint">Changing the address means adding the console to that vault again, with a code on the TV.</p>
<label for="u">Vault address</label><input id="u" name="vault_url" value="${esc(cfg.get('vault_url'))}" placeholder="http://192.168.1.20:8095" autocapitalize="off">
${hot ? `<label for="n">Console name</label><input id="n" name="console_name" value="${esc(cfg.get('console_name'))}">` : '<p class="hint" style="margin-top:10px">Rename the console in the vault, under Console.</p>'}
<label for="r">NFC reader connection</label><select id="r" name="reader">${['uart', 'i2c'].map((v) => `<option value="${v}" ${cfg.get('reader') === v ? 'selected' : ''}>${v === 'uart' ? 'UART (PN532 default)' : 'I2C'}</option>`).join('')}</select></div>
<button>Save</button></form>
<script>const w=document.getElementById('w');w.onchange=()=>{document.getElementById('o').hidden=w.value!=='__other'};</script>`;
  };

  const readBody = (req) => new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => (body = (body + c).slice(0, 20000)));
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))));
  });
  const send = (res, html, headers = {}) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'", ...headers });
    res.end(html);
  };

  // codes are limited: after a code is used up by wrong tries, the next one waits longer (30 s, 1 min, 2 min … 15 min),
  // and at most 6 codes an hour are shown, so guessing over the network takes years
  const pinGuard = { wait: 0, until: 0, shown: [] };
  const showPin = async () => {
    if (state.pin && state.pin.expires > Date.now()) return true;
    if (['playing', 'loading', 'saving'].includes(player.state) || state.pairing) return false;
    const now = Date.now();
    pinGuard.shown = pinGuard.shown.filter((t) => now - t < 3600e3);
    if (pinGuard.until > now || pinGuard.shown.length >= 6) return 'wait';
    pinGuard.shown.push(now);
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    state.pin = { code, expires: Date.now() + PIN_MS, tries: 0 };
    await screen.show({ kind: 'pin', code });
    setTimeout(async () => {
      if (state.pin?.code === code) {
        state.pin = null;
        if (player.state === 'idle' || player.state === 'error') await player.showIdle();
      }
    }, PIN_MS).unref?.();
    return true;
  };
  const closePin = async () => {
    state.pin = null;
    if (['idle', 'error'].includes(player.state)) await player.showIdle();
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://console');
    const title = state.hotspot ? 'Set up your console' : cfg.get('console_name');
    try {
      if (req.method === 'POST' && url.pathname === '/unlock') {
        const f = await readBody(req);
        if (!f.code) {
          const ok = await showPin();
          if (ok === 'wait') return send(res, shell(title, `<h1>${esc(title)}</h1><p class="msg warn">Too many wrong codes. Wait a few minutes, then try again.</p><p><a href="/">Back</a></p>`));
          return send(res, shell(title, `<h1>${esc(title)}</h1>${ok ? `<div class="p"><h2>Code on the TV</h2><p class="hint">Type the six digits the TV shows now.</p>
<form method="post" action="/unlock"><input class="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" autofocus><button>Continue</button></form></div>` : '<p class="msg warn">Stop the game first: the TV is busy.</p><p><a href="/">Back</a></p>'}`));
        }
        const p = state.pin;
        if (!p || p.expires < Date.now()) return send(res, shell(title, `<h1>${esc(title)}</h1><p class="msg warn">That code has expired.</p><form method="post" action="/unlock"><button>Show a new code</button></form>`));
        if (!same(String(f.code).replace(/\D/g, ''), p.code)) {
          if (++p.tries >= 5) {
            pinGuard.wait = Math.min(15 * 60e3, pinGuard.wait ? pinGuard.wait * 2 : 30e3);
            pinGuard.until = Date.now() + pinGuard.wait;
            await closePin();
          }
          return send(res, shell(title, `<h1>${esc(title)}</h1><p class="msg warn">That isn’t the code on the TV.</p>${state.pin ? `<form method="post" action="/unlock"><input class="code" name="code" inputmode="numeric" maxlength="7" autofocus><button>Try again</button></form>` : '<form method="post" action="/unlock"><button>Show a new code</button></form>'}`));
        }
        pinGuard.wait = 0;
        await closePin();
        const t = newSession();
        return send(res, shell(title, `<h1>${esc(title)}</h1>${settingsForm(t)}`), { 'set-cookie': cookie(t) });
      }

      if (req.method === 'POST' && url.pathname === '/save') {
        const f = await readBody(req);
        const t = sessionOf(req);
        if (!t || !f.t || !same(f.t, t)) {
          res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(shell(title, `<h1>${esc(title)}</h1><p class="msg warn">This page timed out. Open the settings again.</p><p><a href="/">Back</a></p>`));
        }
        sessions.delete(t);
        const before = cfg.get('reader');
        let vaultUrl = (f.vault_url || '').trim();
        if (vaultUrl && !/^https?:\/\//.test(vaultUrl)) vaultUrl = 'http://' + vaultUrl;
        if (vaultUrl && !/^https?:\/\/[\w.-]+(:\d+)?(\/.*)?$/.test(vaultUrl)) vaultUrl = cfg.get('vault_url');
        const changes = { reader: ['uart', 'i2c'].includes(f.reader) ? f.reader : before };
        if (vaultUrl && vaultUrl !== cfg.get('vault_url')) Object.assign(changes, { vault_url: vaultUrl, vault_key: '' }); // a new vault: add it again there
        if (state.hotspot && f.console_name?.trim()) changes.console_name = f.console_name.trim().slice(0, 40);
        cfg.set(changes);
        const ssid = (f.wifi_name === '__other' ? f.wifi_other : f.wifi_name || '').trim();
        send(res, shell(title, `<h2 style="text-align:center;margin-top:40px">${ssid ? `Connecting to ${esc(ssid)}…` : 'Saved'}</h2><p style="text-align:center">${ssid ? 'Watch the TV: it shows the next step. Your phone goes back to its own Wi-Fi by itself.' : 'The console is restarting. Watch the TV.'}</p>`));
        if (!ssid) return setTimeout(() => process.exit(0), 300);
        setTimeout(async () => {
          await screen.show({ kind: 'loading', title: `Connecting to ${ssid}`, line: 'One moment…' });
          await network.stopHotspot();
          state.hotspot = null;
          try {
            await applyWifi(ssid, f.wifi_password || '', cfg.get('wifi_country') || 'BE');
          } catch (e) {
            console.warn('[console] Wi-Fi:', e.message);
          }
          if (await network.waitOnline(40000)) return process.exit(0); // start again, now online
          await state.enterHotspot(`Couldn't join ${ssid}. Check the password and try again.`);
        }, 500);
        return;
      }

      if (url.pathname === '/screen.png' && screen.target !== 'fb') {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(fs.readFileSync(screen.target));
      }
      if (url.pathname === '/api/status') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        // only what the console is doing: no player names, games or tags for anyone on the network
        const st = player.status();
        return res.end(JSON.stringify({ version: VERSION, state: st.state, reader: !!state.reader, hotspot: !!state.hotspot, pairing: !!state.pairing }));
      }
      // every other address shows the page, so phones on the setup network open it by themselves
      if (state.hotspot) {
        // first setup: the setup network itself is the lock
        const t = sessionOf(req) || newSession();
        return send(res, shell(title, `<h1>${esc(title)}</h1>${settingsForm(t)}`), { 'set-cookie': cookie(t) });
      }
      return send(res, shell(title, `<h1>${esc(title)}</h1>${statusCard()}
<div class="p"><h2>Settings</h2><p class="hint">Wi-Fi, vault address and reader. To change them, the TV shows a code to type here.</p>
<form method="post" action="/unlock"><button>Change settings</button></form></div>`));
    } catch (e) {
      console.warn('[console] setup page:', e.message);
      res.writeHead(500);
      res.end();
    }
  });
  server.on('error', (e) => console.warn('[console] setup page:', e.message));
  server.listen(Number(process.env.PS1CONSOLE_PORT || cfg.get('setup_port')));
  return server;
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { main, newer, verifyUpdate, startSetupServer, pairConsole };
