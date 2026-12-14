#!/bin/sh
# Only when the kernel command line asks for it (the image build boots the image once in an emulator).
sleep 20
{
  echo "SELFTEST-BEGIN"
  echo "root: $(findmnt -no OPTIONS /)"
  echo "boot: $(findmnt -no OPTIONS /boot/firmware)"
  echo "data: $(findmnt -no SOURCE,SIZE,OPTIONS /data 2>/dev/null || echo missing) $(df -h /data | tail -1)"
  echo "nm-connections: $(findmnt -no SOURCE /etc/NetworkManager/system-connections 2>/dev/null || echo not-mounted)"
  for u in ps1console ps1console-splash ps1console-growdata NetworkManager systemd-journald; do echo "unit $u: $(systemctl is-active $u)"; done
  echo "failed: $(systemctl --failed --no-legend --plain | awk '{print $1}' | tr '\n' ' ')"
  echo "console log:"
  journalctl -b -u ps1console --no-pager -n 25 -o cat
  echo "write test: $(touch /etc/ps1-should-fail 2>&1 >/dev/null && echo ROOT-WRITABLE || echo root-read-only)"
  echo "data write: $(touch /data/selftest && echo ok || echo FAILED)"
  echo "SELFTEST-END"
} > /dev/ttyAMA0 2>&1
systemctl poweroff
