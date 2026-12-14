// Keeps the Pi set up as a quiet appliance: no boot text, a splash straight away, no login prompt.
// The SD card image does this already; doing it here too means older cards are fixed by an update.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const run = promisify(execFile);
const QUIET = ['quiet', 'loglevel=0', 'logo.nologo', 'vt.global_cursor_default=0', 'consoleblank=0', 'systemd.show_status=false', 'rd.systemd.show_status=false', 'udev.log_level=3', 'rd.udev.log_level=3'];

/** The kernel command line with boot messages sent away from the TV. Returns null when nothing changes. */
function quietCmdline(line) {
  const parts = line.trim().split(/\s+/).filter(Boolean);
  if (!parts.some((p) => p.startsWith('root='))) return null; // not what we expect: leave it alone
  const out = parts.filter((p) => !/^console=(tty1|serial0,\d+)$/.test(p) && !/^loglevel=[1-9]/.test(p));
  if (!out.some((p) => p === 'console=tty3')) out.push('console=tty3');
  for (const q of QUIET) if (!out.includes(q)) out.push(q);
  const next = out.join(' ');
  return next === parts.join(' ') ? null : next;
}

const SPLASH_UNIT = `[Unit]
Description=PS1 console splash
DefaultDependencies=no
After=systemd-udevd.service local-fs.target
Before=sysinit.target

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'for i in 1 2 3 4 5 6 7 8 9 10; do [ -e /dev/fb0 ] && break; sleep 0.3; done; [ -f /var/lib/ps1console/splash.fb ] && cat /var/lib/ps1console/splash.fb > /dev/fb0; printf "\\\\033[?25l" > /dev/tty1'
StandardOutput=null

[Install]
WantedBy=sysinit.target
`;

async function ensureSystem({ boot = '/boot/firmware', log = console } = {}) {
  if (process.getuid?.() !== 0) return { skipped: true };
  // a read-only system was set up completely when the image was made
  const rootRo = fs.readFileSync('/proc/mounts', 'utf8').split('\n').some((l) => l.split(' ')[1] === '/' && /(^|,)ro(,|$)/.test(l.split(' ')[3] || ''));
  if (rootRo) return { skipped: true, readOnly: true };
  const changed = [];
  // no login prompt on the TV
  await run('systemctl', ['mask', '--now', 'getty@tty1.service', 'autovt@tty1.service']).catch(() => {});
  // boot messages to another screen
  const cmd = path.join(boot, 'cmdline.txt');
  try {
    const next = quietCmdline(fs.readFileSync(cmd, 'utf8'));
    if (next) {
      fs.copyFileSync(cmd, cmd + '.before-ps1console');
      fs.writeFileSync(cmd + '.tmp', next + '\n');
      fs.renameSync(cmd + '.tmp', cmd);
      changed.push('cmdline');
    }
  } catch (e) {
    log.warn('[system] cmdline:', e.message);
  }
  // the splash, drawn as early as possible on the next boot
  const unit = '/etc/systemd/system/ps1console-splash.service';
  try {
    if (!fs.existsSync(unit) || fs.readFileSync(unit, 'utf8') !== SPLASH_UNIT) {
      fs.writeFileSync(unit, SPLASH_UNIT);
      await run('systemctl', ['daemon-reload']);
      await run('systemctl', ['enable', 'ps1console-splash.service']);
      changed.push('splash');
    }
  } catch (e) {
    log.warn('[system] splash:', e.message);
  }
  if (changed.length) log.log('[system] updated:', changed.join(', '));
  return { changed };
}

module.exports = { ensureSystem, quietCmdline, SPLASH_UNIT };
