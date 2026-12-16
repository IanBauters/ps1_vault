// PS1 Vault console: runs on a Raspberry Pi under the TV.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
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
  const boot = await cfg.applyBootFile().catch((e) => ({ error: e.message }));
  console.log(`[console] PS1 Vault console ${VERSION}`, boot);
  const paths = cfg.paths();
  const vault = new Vault({ url: cfg.get('vault_url'), key: cfg.get('vault_key'), device: cfg.get('console_name') });
  const emulator = new Emulator({ retroarch: cfg.get('retroarch'), core: cfg.get('core'), configDir: paths.retroarch, systemDir: paths.system, assetsDir: cfg.get('assets') });
  const player = new Player({ vault, emulator, screen, paths, version: VERSION, cacheGb: Number(cfg.get('cache_gb')) || 0 });
  const state = { reader: null, readerError: null, vaultError: null, lastHeartbeat: null, updating: false, hotspot: null, networks: [] };
  state.health = health;
  player.health = () => health.summary();
  player.debugInfo = () => {
    const h = health.summary();
    const power = { low: 'LOW VOLTAGE now', dipped: 'low voltage seen', hot: 'too hot' }[h.power];
    return [`${cfg.get('console_name')} · console ${VERSION}`, `${network.onlineAddress() || 'no network'} · ${state.reader || state.readerError || 'no reader'}`, power ? `Power: ${power}` : null].filter(Boolean).join('\n');
  };

  // no network: the console starts its own, and the phone tells it which Wi-Fi to use
  state.enterHotspot = async (message) => {
    state.networks = await network.scan();
    try {
      const h = await network.startHotspot();
      state.hotspot = h;
      await screen.show({ kind: 'wifi', ...h, qr: wifiCode(h.ssid, h.password), message });
      console.log('[console] setup network on', h.ssid);
    } catch (e) {
      console.warn('[console] setup network:', e.message);
      await screen.show({ kind: 'error', message: 'No network', hint: 'Connect a network cable, or fill in ps1console.txt on the SD card' });
    }
  };
  state.showSetup = () => screen.show({ kind: 'setup', address: `http://${network.onlineAddress() || os.hostname() + '.local'}`, message: 'Or fill in ps1console.txt on the SD card.' });

  // the setup page: http://<console>/
  startSetupServer({ cfg, player, state, vault, screen });

  const online = process.env.PS1CONSOLE_NO_HOTSPOT ? true : await network.waitOnline(40000);
  if (!online) await state.enterHotspot();
  else if (!cfg.ready) await state.showSetup();
  else await player.showIdle();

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
          if (cfg.ready) player.onTag(uid);
          else player.lastTag = uid;
        });
        w.on('removed', (uid) => cfg.ready && player.onRemoved(uid));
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

  // heartbeat: every 30 s, and pick up console software updates when idle
  for (;;) {
    if (cfg.ready && !state.hotspot) {
      vault.base = cfg.get('vault_url').replace(/\/+$/, '');
      vault.key = cfg.get('vault_key');
      vault.device = cfg.get('console_name');
      try {
        const r = await player.heartbeat();
        state.vaultError = null;
        state.lastHeartbeat = new Date().toISOString();
        if (player.state === 'error' && /vault/i.test(player.message)) await player.showIdle();
        if (r.player?.available && r.player.version && newer(r.player.version, VERSION) && ['idle', 'timesup'].includes(player.state) && !player.disc) {
          await selfUpdate(vault, r.player.version, state);
        }
      } catch (e) {
        state.vaultError = e.message;
        console.warn('[console] vault:', e.message);
        if (player.state === 'idle') await player.show({ kind: 'error', message: e.message, hint: 'Check that the NAS is on and the address and key are right' });
        else if (player.state === 'error') { /* already showing it */ }
      }
    }
    await sleep(30000);
  }
}

/** The console's software comes from the vault, so a vault update brings the console along. */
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
    console.warn('[console] update failed:', e.message);
    state.updating = false;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const esc = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

function startSetupServer({ cfg, player, state, screen }) {
  const page = (msg = '') => {
    const st = player.status();
    const hot = !!state.hotspot;
    const row = (k, v) => `<div class="r"><span>${k}</span><b>${v}</b></div>`;
    const nets = state.networks || [];
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(cfg.get('console_name'))} · PS1 console</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;background:#f3f5f9;color:#111827;margin:0;padding:24px}main{max-width:560px;margin:0 auto}
h1{font-size:28px;margin:8px 0 18px}.p{background:#fff;border-radius:20px;padding:20px;box-shadow:0 1px 2px rgba(16,24,40,.06),0 8px 24px rgba(16,24,40,.06);margin-bottom:18px}
h2{font-size:17px;margin:0 0 4px}.hint{color:#6b7280;font-size:13.5px;margin:0 0 8px}.r{display:flex;justify-content:space-between;gap:12px;padding:7px 0;font-size:14px}.r+.r{border-top:1px solid #eef0f4}.r span{color:#6b7280}
label{display:block;font-size:12.5px;color:#6b7280;margin:12px 0 5px;font-weight:600}input,select{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #e5e7eb;border-radius:12px;background:#f9fafb;font:inherit}
button{margin-top:16px;border:0;border-radius:99px;padding:12px 24px;background:#409cff;color:#fff;font-weight:600;font-size:15px;width:100%}.ok{color:#16a34a}.bad{color:#dc2626}.msg{background:#e8f2ff;color:#1d4ed8;padding:10px 14px;border-radius:12px;font-size:14px}</style></head>
<body><main><h1>${hot ? 'Set up your console' : esc(cfg.get('console_name'))}</h1>${msg ? `<p class="msg">${esc(msg)}</p>` : ''}
${hot ? '' : `<div class="p"><h2>Status</h2>
${row('Vault', cfg.ready ? (state.vaultError ? `<span class="bad">${esc(state.vaultError)}</span>` : state.lastHeartbeat ? '<span class="ok">Connected</span>' : 'Connecting…') : '<span class="bad">Not set up</span>')}
${(() => { const h = state.health?.summary() || {}; const w = { ok: '<span class="ok">Fine</span>', low: '<span class="bad">Low voltage right now</span>', dipped: '<span class="bad">Low voltage was seen</span>', hot: '<span class="bad">Too hot</span>' }[h.power]; return w ? row('Power', w) : ''; })()}
${row('NFC reader', state.reader ? `<span class="ok">${esc(state.reader)}</span>` : `<span class="bad">${esc(state.readerError || 'Looking for it…')}</span>`)}
${row('Last tag read', st.last_tag ? `<span style="font-family:monospace">${esc(st.last_tag)}</span>` : '—')}
${row('Now', esc(st.state) + (st.player ? ` · ${esc(st.player.name)}` : '') + (st.edition ? ` · ${esc(st.edition.title)}` : ''))}
${row('Software', esc(VERSION))}</div>`}
<form method="post" action="/">
<div class="p"><h2>Wi-Fi</h2><p class="hint">${hot ? 'Pick your home network. The console joins it and this setup network closes.' : 'Only needed to change networks.'}</p>
<label for="w">Network</label><select id="w" name="wifi_name"><option value="">${hot ? 'Choose a network' : 'Keep the current network'}</option>${nets.map((n) => `<option value="${esc(n.ssid)}">${esc(n.ssid)}${n.secure ? '' : ' (open)'}</option>`).join('')}<option value="__other">Another network…</option></select>
<div id="o" hidden><label for="wo">Network name</label><input id="wo" name="wifi_other" autocapitalize="off" autocomplete="off"></div>
<label for="wp">Password</label><input id="wp" name="wifi_password" type="password" autocomplete="off"></div>
<div class="p"><h2>Vault</h2>
<label for="u">Vault address</label><input id="u" name="vault_url" value="${esc(cfg.get('vault_url'))}" placeholder="http://192.168.1.20:8095" autocapitalize="off">
<label for="k">Console key (in the vault: Console → Console key)</label><input id="k" name="vault_key" value="${esc(cfg.get('vault_key'))}" autocomplete="off" autocapitalize="off">
<label for="n">Console name</label><input id="n" name="console_name" value="${esc(cfg.get('console_name'))}">
<label for="r">NFC reader connection</label><select id="r" name="reader">${['uart', 'i2c'].map((v) => `<option value="${v}" ${cfg.get('reader') === v ? 'selected' : ''}>${v === 'uart' ? 'UART (PN532 default)' : 'I2C'}</option>`).join('')}</select></div>
<button>Save</button></form>
<script>const w=document.getElementById('w');w.onchange=()=>{document.getElementById('o').hidden=w.value!=='__other'};</script></main></body></html>`;
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body = (body + c).slice(0, 20000)));
      req.on('end', async () => {
        const f = Object.fromEntries(new URLSearchParams(body));
        const before = cfg.get('reader');
        if (f.vault_url && !/^https?:\/\//.test(f.vault_url)) f.vault_url = 'http://' + f.vault_url;
        cfg.set({ vault_url: f.vault_url?.trim(), vault_key: f.vault_key?.trim(), console_name: f.console_name?.trim() || cfg.get('console_name'), reader: ['uart', 'i2c'].includes(f.reader) ? f.reader : before });
        const ssid = (f.wifi_name === '__other' ? f.wifi_other : f.wifi_name || '').trim();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:-apple-system,sans-serif;padding:32px;text-align:center"><h2>${ssid ? `Connecting to ${esc(ssid)}…` : 'Saved'}</h2><p>${ssid ? 'Watch the TV: it shows the next step. Your phone goes back to its own Wi-Fi by itself.' : 'The console is restarting.'}</p></body>`);
        if (!ssid) return setTimeout(() => process.exit(0), 300);
        setTimeout(async () => {
          await screen.show({ kind: 'loading', title: `Connecting to ${ssid}`, line: 'One moment…' });
          await network.stopHotspot();
          state.hotspot = null;
          try {
            await applyWifi(ssid, f.wifi_password || '', 'BE');
          } catch (e) {
            console.warn('[console] Wi-Fi:', e.message);
          }
          if (await network.waitOnline(40000)) return process.exit(0); // start again, now online
          await state.enterHotspot(`Couldn't join ${ssid}. Check the password and try again.`);
        }, 500);
      });
      return;
    }
    if (req.url === '/screen.png' && screen.target !== 'fb') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(fs.readFileSync(screen.target));
    }
    if (req.url === '/api/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ version: VERSION, ...player.status(), reader: state.reader, readerError: state.readerError, vaultError: state.vaultError, hotspot: !!state.hotspot }));
    }
    // every other address shows the setup page, so phones on the setup network open it by themselves
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page(req.url.includes('saved=1') ? 'Saved. The console is restarting.' : ''));
  });
  server.on('error', (e) => console.warn('[console] setup page:', e.message));
  server.listen(Number(process.env.PS1CONSOLE_PORT || cfg.get('setup_port')));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { main, newer };
