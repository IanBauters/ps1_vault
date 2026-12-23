// Runs RetroArch with the PCSX ReARMed core, and stops it cleanly so the game gets saved.
'use strict';
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const CMD_PORT = 55355;

/** The TV's sound card, as ALSA names it (vc4hdmi on a Pi 3, vc4hdmi0 on a Pi 4 and 5). */
function hdmiDevice(cards = null) {
  let text = cards;
  if (text == null) {
    try {
      text = fs.readFileSync('/proc/asound/cards', 'utf8');
    } catch {
      return 'default';
    }
  }
  const ids = [...text.matchAll(/^\s*\d+\s+\[(\S+)\s*\]/gm)].map((m) => m[1]);
  const hdmi = ids.find((id) => /^vc4hdmi0?$/i.test(id)) || ids.find((id) => /hdmi/i.test(id));
  return hdmi ? `hdmi:CARD=${hdmi},DEV=0` : 'default';
}

/** RetroArch settings for a kiosk: no menu, saves where we say, quits when asked over the network. */
function baseConfig({ systemDir, assetsDir, cmdPort = CMD_PORT }) {
  const lines = {
    video_fullscreen: 'true',
    video_vsync: 'true',
    video_smooth: 'false',
    video_scale_integer: 'false',
    video_aspect_ratio_auto: 'true',
    audio_enable: 'true',
    // plain ALSA straight to the TV's HDMI: there is no PulseAudio or PipeWire on the console
    audio_driver: 'alsathread',
    audio_device: hdmiDevice(),
    audio_latency: '64',
    audio_sync: 'true',
    menu_driver: 'rgui',
    pause_nonactive: 'false',
    config_save_on_exit: 'false',
    quit_press_twice: 'false',
    quit_on_close_content: '1',
    network_cmd_enable: 'true',
    // a new port for every start (and the firewall on the image keeps it to the console itself)
    network_cmd_port: String(cmdPort),
    savestate_auto_save: 'true',
    savestate_auto_load: 'true',
    savestate_auto_index: 'false',
    savestate_thumbnail_enable: 'false',
    autosave_interval: '60',
    sort_savefiles_enable: 'false',
    sort_savestates_enable: 'false',
    sort_savefiles_by_content_enable: 'false',
    sort_savestates_by_content_enable: 'false',
    system_directory: systemDir,
    // no menu for little hands: the disc is the menu
    input_menu_toggle_gamepad_combo: '0',
    input_menu_toggle: 'nul',
    input_exit_emulator: 'nul',
    input_enable_hotkey: 'nul',
    input_autodetect_enable: 'true',
    input_max_users: '2',
    notification_show_autoconfig: 'false',
    notification_show_remap_load: 'false',
    notification_show_config_override_load: 'false',
    notification_show_set_initial_disk: 'false',
    menu_show_load_content_animation: 'false',
    video_font_enable: 'true',
    log_verbosity: 'true',
    core_options_path: path.join(path.dirname(systemDir), 'retroarch-core-options.cfg'),
    // one options file for the core: newer RetroArch otherwise prefers a per-core file of its own
    global_core_options: 'true',
    game_specific_options: 'false',
  };
  if (assetsDir) {
    lines.joypad_autoconfig_dir = path.join(assetsDir, 'autoconfig');
    lines.assets_directory = path.join(assetsDir, 'assets');
  }
  return Object.entries(lines).map(([k, v]) => `${k} = "${v}"`).join('\n') + '\n';
}

const CORE_OPTIONS = [
  'pcsx_rearmed_bios = "auto"',
  'pcsx_rearmed_region = "auto"',
  'pcsx_rearmed_memcard2 = "disabled"',
  'pcsx_rearmed_dithering = "enabled"',
  'pcsx_rearmed_frameskip_type = "disabled"',
  'pcsx_rearmed_show_bios_bootlogo = "disabled"',
].join('\n') + '\n';

function sendCommand(cmd, port = CMD_PORT) {
  if (!port) return Promise.resolve();
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.send(Buffer.from(cmd), port, '127.0.0.1', () => {
      s.close();
      resolve();
    });
  });
}

class Emulator extends EventEmitter {
  constructor({ retroarch = 'retroarch', core, configDir, systemDir, assetsDir, wrappers = [[], ['cage', '-s', '--']] }) {
    super();
    this.retroarch = retroarch;
    this.core = core;
    this.configDir = configDir;
    this.systemDir = systemDir;
    this.assetsDir = assetsDir;
    this.wrappers = wrappers; // how to start it: straight on the screen first, then inside cage
    this.wrapperIndex = 0;
    this.proc = null;
  }
  writeConfig() {
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.mkdirSync(this.systemDir, { recursive: true });
    this.cmdPort = 20000 + Math.floor(Math.random() * 40000);
    fs.writeFileSync(path.join(this.configDir, 'retroarch.cfg'), baseConfig(this));
    // written every start, so a newer console version's settings always reach the core
    fs.writeFileSync(path.join(path.dirname(this.systemDir), 'retroarch-core-options.cfg'), CORE_OPTIONS);
    for (const d of ['PCSX-ReARMed', 'PCSX ReARMed']) fs.rmSync(path.join(this.configDir, 'config', d), { recursive: true, force: true });
  }
  get running() {
    return !!this.proc;
  }
  /** Start a game. Resolves once it has been running for a few seconds (or rejects if it died straight away). */
  async start(content, { saveDir, stateDir, coreOptions = null }) {
    if (this.proc) throw new Error('A game is already running');
    this.writeConfig();
    const launch = path.join(this.configDir, 'launch.cfg');
    let extra = '';
    if (coreOptions) {
      // core options for this start only, for example the BIOS boot logo for the intro
      const f = path.join(this.configDir, 'launch-core-options.cfg');
      fs.writeFileSync(f, coreOptions);
      extra = `core_options_path = "${f}"\nsavestate_auto_save = "false"\nsavestate_auto_load = "false"\n`;
    }
    fs.writeFileSync(launch, `savefile_directory = "${saveDir}"\nsavestate_directory = "${stateDir}"\n${extra}`);
    for (let attempt = this.wrapperIndex; attempt < this.wrappers.length; attempt++) {
      const [cmd, ...pre] = this.wrappers[attempt].length ? this.wrappers[attempt] : [this.retroarch];
      const args = [...(this.wrappers[attempt].length ? [...pre, this.retroarch] : []), '--config', path.join(this.configDir, 'retroarch.cfg'), '--appendconfig', launch, '-L', this.core, content];
      const ok = await this.spawnAndWatch(cmd, args);
      if (ok) {
        this.wrapperIndex = attempt;
        return;
      }
      console.warn(`[emulator] ${cmd} exited straight away, trying the next way to start it`);
    }
    throw new Error("The emulator wouldn't start");
  }
  spawnAndWatch(cmd, args) {
    return new Promise((resolve) => {
      let settled = false;
      const started = Date.now();
      let p;
      try {
        p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || '/run/user/0' } });
      } catch {
        return resolve(false);
      }
      const log = [];
      const keep = (b) => {
        log.push(b.toString());
        if (log.length > 200) log.shift();
      };
      p.stdout.on('data', keep);
      p.stderr.on('data', keep);
      p.on('error', () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      });
      p.on('exit', (code, signal) => {
        if (this.proc === p) this.proc = null;
        this.lastLog = log.join('');
        try {
          fs.writeFileSync(path.join(this.configDir, 'last-run.log'), `${cmd} ${args.join(' ')}\nexit ${code} ${signal || ''}\n\n${this.lastLog}`);
        } catch {
          /* not important */
        }
        if (!settled) {
          settled = true;
          return resolve(false);
        }
        this.emit('exit', { code, signal, ranFor: Date.now() - started, requested: !!this.stopping });
      });
      this.proc = p;
      setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(true);
        }
      }, 4000);
    });
  }
  /** Quit, giving RetroArch time to write the memory card and the save state. */
  async stop({ timeout = 15000 } = {}) {
    const p = this.proc;
    if (!p) return;
    this.stopping = true;
    // the process may already have ended between the check above and now
    const gone = p.exitCode !== null || p.signalCode !== null ? Promise.resolve() : new Promise((r) => p.once('exit', r));
    await sendCommand('QUIT', this.cmdPort);
    let t = await Promise.race([gone.then(() => 'exit'), new Promise((r) => setTimeout(() => r('wait'), timeout / 2))]);
    if (t !== 'exit') {
      p.kill('SIGTERM');
      t = await Promise.race([gone.then(() => 'exit'), new Promise((r) => setTimeout(() => r('wait'), timeout / 2))]);
    }
    if (t !== 'exit') p.kill('SIGKILL');
    await gone;
    this.stopping = false;
  }
  pauseToggle() {
    return sendCommand('PAUSE_TOGGLE', this.cmdPort);
  }
  message(text) {
    return sendCommand(`SHOW_MSG ${text}`, this.cmdPort);
  }
}

/** Core options for the intro: as for a game, but with the BIOS boot logo (the Sony diamond and chime). */
const INTRO_CORE_OPTIONS = CORE_OPTIONS.replace('pcsx_rearmed_show_bios_bootlogo = "disabled"', 'pcsx_rearmed_show_bios_bootlogo = "enabled"');

module.exports = { Emulator, baseConfig, sendCommand, hdmiDevice, CMD_PORT, CORE_OPTIONS, INTRO_CORE_OPTIONS };
