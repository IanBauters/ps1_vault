#!/bin/bash
# Writes what the console is doing to the SD card's boot partition, so it can be read on a Mac or PC.
BOOT=/boot/firmware
OUT=$BOOT/ps1console-log.txt
# the boot partition is read-only on newer cards: open it just for this
REOPEN=no
if findmnt -no OPTIONS "$BOOT" 2>/dev/null | grep -qE '(^|,)ro(,|$)'; then mount -o remount,rw "$BOOT" && REOPEN=yes; fi
{
  echo "PS1 console log, written $(date)"
  echo "Software: $(cat /opt/ps1console/package.json 2>/dev/null | grep '"version"')"
  [ -f /data/app/package.json ] && echo "Updated to: $(grep '"version"' /data/app/package.json)"
  echo
  echo "== Health"
  cat /var/lib/ps1console/health/health.txt 2>&1
  vcgencmd get_throttled 2>&1
  echo
  echo "== Storage"
  findmnt -no SOURCE,OPTIONS / 2>&1
  df -h / /data 2>/dev/null
  echo
  echo "== Network"
  hostname -I
  nmcli -t -f DEVICE,TYPE,STATE,CONNECTION device 2>&1
  rfkill list 2>&1
  echo
  echo "== Sound cards"
  cat /proc/asound/cards 2>&1
  echo
  echo "== Console service"
  systemctl status ps1console --no-pager -l 2>&1 | head -20
  echo
  echo "== Console log"
  journalctl -b -u ps1console --no-pager -o short-monotonic 2>&1 | tail -n 150
  echo
  echo "== Last emulator run"
  tail -n 80 /var/lib/ps1console/retroarch/last-run.log 2>&1
  echo
  echo "== Network log"
  journalctl -b -u NetworkManager --no-pager -o short-monotonic 2>&1 | tail -n 60
} > "$OUT.tmp" 2>&1
mv "$OUT.tmp" "$OUT"
sync
[ "$REOPEN" = yes ] && mount -o remount,ro "$BOOT"
true
