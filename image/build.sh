#!/usr/bin/env bash
# Builds the console's SD card image: Raspberry Pi OS Lite (64-bit) with RetroArch, the PCSX ReARMed core
# and the console software, set up to start straight into the console on the TV.
# Runs on an arm64 Linux machine (the GitHub Actions arm runner) as root.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(dirname "$HERE")"
OUT="${OUT:-$REPO/out}"
WORK="${WORK:-/tmp/ps1console-build}"
BASE_URL="${BASE_URL:-https://downloads.raspberrypi.com/raspios_lite_arm64_latest}"
CORE_URL="${CORE_URL:-https://buildbot.libretro.com/nightly/linux/aarch64/latest/pcsx_rearmed_libretro.so.zip}"
AUTOCONFIG_URL="${AUTOCONFIG_URL:-https://github.com/libretro/retroarch-joypad-autoconfig/archive/refs/heads/master.tar.gz}"
VERSION="$(node -p "require('$REPO/player/package.json').version")"
NAME="ps1-console"

mkdir -p "$OUT" "$WORK"
cd "$WORK"

echo "::group::Download Raspberry Pi OS Lite"
if [ ! -f base.img ]; then
  curl -fL --retry 3 -o base.img.xz "$BASE_URL"
  xz -d -T0 base.img.xz
fi
cp base.img "$NAME.img"
echo "::endgroup::"

echo "::group::Make room"
truncate -s +1536M "$NAME.img"
parted -s "$NAME.img" resizepart 2 100%
LOOP="$(losetup -fP --show "$NAME.img")"
cleanup() {
  set +e
  for m in dev/pts dev proc sys boot/firmware ''; do umount "$WORK/root/$m" 2>/dev/null; done
  losetup -d "$LOOP" 2>/dev/null
}
trap cleanup EXIT
e2fsck -fy "${LOOP}p2" || true
resize2fs "${LOOP}p2"
mkdir -p root
mount "${LOOP}p2" root
mkdir -p root/boot/firmware
mount "${LOOP}p1" root/boot/firmware
for m in dev dev/pts proc sys; do mount --bind "/$m" "root/$m"; done
cp /etc/resolv.conf root/etc/resolv.conf.build
mv root/etc/resolv.conf root/etc/resolv.conf.orig 2>/dev/null || true
cp root/etc/resolv.conf.build root/etc/resolv.conf
echo "::endgroup::"

echo "::group::Install packages"
chroot root /bin/bash -euxc '
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends retroarch nodejs dnsmasq-base i2c-tools fonts-dejavu-core cage alsa-utils unzip ca-certificates
  apt-get clean
  rm -rf /var/lib/apt/lists/*
'
echo "::endgroup::"

echo "::group::Console software"
install -d root/opt/ps1console/cores root/opt/ps1console/retroarch
# dependencies are installed here on the (arm64) build machine and copied in, so the image needs no npm
rm -rf "$WORK/player" && mkdir -p "$WORK/player"
tar -C "$REPO/player" --exclude=node_modules --exclude=test -cf - . | tar -C "$WORK/player" -xf -
(cd "$WORK/player" && npm install --omit=dev --no-audit --no-fund --os=linux --cpu=arm64 --libc=glibc)
cp -a "$WORK/player/." root/opt/ps1console/
curl -fL --retry 3 -o core.zip "$CORE_URL"
unzip -o core.zip -d root/opt/ps1console/cores
curl -fL --retry 3 -o autoconfig.tgz "$AUTOCONFIG_URL"
mkdir -p ac && tar -xzf autoconfig.tgz -C ac
cp -r ac/*/udev root/opt/ps1console/retroarch/autoconfig
install -m 0644 "$HERE/ps1console.service" root/etc/systemd/system/ps1console.service
install -m 0644 "$HERE/asound.conf" root/etc/asound.conf
chmod 0755 root/opt/ps1console/bootlog.sh
install -m 0644 "$HERE/ps1console-log.service" root/etc/systemd/system/ps1console-log.service
install -m 0644 "$HERE/ps1console-log.timer" root/etc/systemd/system/ps1console-log.timer
echo "::endgroup::"

echo "::group::System settings"
chroot root /bin/bash -euxc '
  systemctl enable ps1console.service ps1console-log.timer
  # the TV shows the console, not a login prompt
  # mask, not disable: getty.target starts the tty1 login prompt even when it is disabled
  systemctl mask getty@tty1.service autovt@tty1.service
  systemctl disable hciuart.service 2>/dev/null || true
  # no first-boot "create a user" wizard on the TV
  if command -v cancel-rename >/dev/null; then cancel-rename pi || true; fi
  systemctl disable userconfig.service 2>/dev/null || true
  echo ps1console > /etc/hostname
  sed -i "s/127\.0\.1\.1.*/127.0.1.1\tps1console/" /etc/hosts
  echo i2c-dev > /etc/modules-load.d/i2c.conf
  mkdir -p /var/lib/ps1console
'
CFG=root/boot/firmware/config.txt
cat >> "$CFG" <<'EOF'

[all]
# PS1 Vault console: the NFC reader on the serial pins (UART) or I2C, Bluetooth off to free the serial port
enable_uart=1
dtoverlay=disable-bt
dtparam=i2c_arm=on
disable_splash=1
EOF
CMD=root/boot/firmware/cmdline.txt
# boot messages go to another screen, so the TV stays black until the console's own picture
node -e "const s=require('$REPO/player/lib/system'); const fs=require('fs'); const n=s.quietCmdline(fs.readFileSync('$CMD','utf8')); if(n) fs.writeFileSync('$CMD', n+'\\n')"
node -e "process.stdout.write(require('$REPO/player/lib/system').SPLASH_UNIT)" > root/etc/systemd/system/ps1console-splash.service
chroot root systemctl enable ps1console-splash.service
node -e "process.stdout.write(require('$REPO/player/lib/config').TEMPLATE)" > root/boot/firmware/ps1console.txt
echo "$VERSION" > root/opt/ps1console/IMAGE_VERSION
echo "::endgroup::"

echo "::group::Check"
chroot root /bin/bash -euxc '
  node --version
  retroarch --version 2>&1 | head -3 || true
  retroarch --features 2>&1 | grep -iE "kms|egl|opengl|alsa|udev" || true
  file /opt/ps1console/cores/pcsx_rearmed_libretro.so || ls -l /opt/ps1console/cores
  cd /opt/ps1console && node -e "require(\"./lib/screen\").renderPng({kind:\"idle\"},640,360).then(b=>console.log(\"screen ok\", b.length))"
  node -e "require(\"/opt/ps1console/lib/player\"); require(\"/opt/ps1console/lib/pn532\"); console.log(\"modules ok\")"
  ls /opt/ps1console/retroarch/autoconfig | head -5
'
cat "$CMD"
echo "::endgroup::"

mv root/etc/resolv.conf.orig root/etc/resolv.conf 2>/dev/null || rm -f root/etc/resolv.conf
rm -f root/etc/resolv.conf.build
sync
for m in dev/pts dev proc sys boot/firmware ''; do umount "$WORK/root/$m"; done
# zero the free space so the image compresses well
zerofree -v "${LOOP}p2" || true
cleanup
trap - EXIT

echo "::group::Compress"
xz -T0 -6 -f "$NAME.img"
mv "$NAME.img.xz" "$OUT/$NAME.img.xz"
ls -lh "$OUT"
echo "version=$VERSION" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "::endgroup::"
