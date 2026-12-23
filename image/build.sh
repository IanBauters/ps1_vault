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
# the joypad files at a fixed commit, so every build gets the same files
AUTOCONFIG_REF="${AUTOCONFIG_REF:-054056810fc306ab307498511d0c2971cadd7420}"
AUTOCONFIG_URL="${AUTOCONFIG_URL:-https://github.com/libretro/retroarch-joypad-autoconfig/archive/$AUTOCONFIG_REF.tar.gz}"
# the core comes from the libretro nightly builds, which have no fixed versions: set CORE_SHA256 to accept
# only one known file; without it the checksum is written into the image (CORE_SHA256 in /opt/ps1console)
CORE_SHA256="${CORE_SHA256:-}"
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
  apt-get install -y --no-install-recommends retroarch nodejs dnsmasq-base parted iw rfkill i2c-tools fonts-dejavu-core cage alsa-utils unzip ca-certificates nftables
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
GOT_SHA="$(sha256sum core.zip | cut -d' ' -f1)"
if [ -n "$CORE_SHA256" ] && [ "$GOT_SHA" != "$CORE_SHA256" ]; then echo "core.zip checksum $GOT_SHA is not $CORE_SHA256"; exit 1; fi
echo "$GOT_SHA  pcsx_rearmed_libretro.so.zip ($CORE_URL)" > root/opt/ps1console/CORE_SHA256
unzip -o core.zip -d root/opt/ps1console/cores
curl -fL --retry 3 -o autoconfig.tgz "$AUTOCONFIG_URL"
mkdir -p ac && tar -xzf autoconfig.tgz -C ac
cp -r ac/*/udev root/opt/ps1console/retroarch/autoconfig
install -m 0644 "$HERE/ps1console.service" root/etc/systemd/system/ps1console.service
install -m 0644 "$HERE/asound.conf" root/etc/asound.conf
chmod 0755 root/opt/ps1console/bootlog.sh
install -m 0644 "$HERE/ps1console-log.service" root/etc/systemd/system/ps1console-log.service
install -m 0644 "$HERE/ps1console-log.timer" root/etc/systemd/system/ps1console-log.timer
chmod 0755 root/opt/ps1console/start.sh
install -m 0755 "$HERE/growdata.sh" root/usr/local/sbin/ps1console-growdata
install -m 0644 "$HERE/ps1console-growdata.service" root/etc/systemd/system/ps1console-growdata.service
install -m 0755 "$HERE/selftest.sh" root/usr/local/sbin/ps1console-selftest
# firewall: the emulator's network commands only from the console itself
install -m 0644 "$HERE/nftables.conf" root/etc/nftables.conf
# each console asks for its address with its own network card, not the machine id all copies of this image share
install -d root/etc/NetworkManager/conf.d
install -m 0644 "$HERE/dhcp-id.conf" root/etc/NetworkManager/conf.d/ps1console-dhcp-id.conf
install -m 0644 "$HERE/ps1console-selftest.service" root/etc/systemd/system/ps1console-selftest.service
echo "::endgroup::"

echo "::group::System settings"
chroot root /bin/bash -euxc '
  systemctl enable ps1console.service ps1console-log.timer ps1console-growdata.service ps1console-selftest.service nftables.service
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
  # a fixed machine id, so the console keeps the same address on the network with a read-only system
  rm -f /etc/machine-id && systemd-machine-id-setup
  # things that write to the system disk on a schedule: not on a read-only console
  for u in dphys-swapfile.service apt-daily.timer apt-daily-upgrade.timer man-db.timer e2scrub_all.timer logrotate.timer rpi-eeprom-update.service rpi-resize-swap-file.service; do systemctl disable "$u" 2>/dev/null || true; done
  # cloud-init (Raspberry Pi Imager settings) writes to the system; the console uses ps1console.txt instead
  mkdir -p /etc/cloud && touch /etc/cloud/cloud-init.disabled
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

echo "::group::Read-only system"
# The system and boot partitions are mounted read-only, so a power cut can't damage them.
# What changes (settings, saved Wi-Fi, games copied to the card, saves, updates) lives on /data.
sed -i -E -e 's/,?x-systemd\.growfs//' -e 's#^(PARTUUID=[^ ]+-02[[:space:]]+/[[:space:]]+ext4[[:space:]]+)([^ ]+)#\1\2,ro#' root/etc/fstab
sed -i -E 's#^(PARTUUID=[^ ]+-01[[:space:]]+/boot/firmware[[:space:]]+vfat[[:space:]]+)([^ ]+)#\1\2,ro#' root/etc/fstab
cat >> root/etc/fstab <<'FSTAB'
LABEL=PS1DATA /data ext4 defaults,noatime,commit=5 0 2
/data/nm /etc/NetworkManager/system-connections none bind,x-systemd.requires-mounts-for=/data 0 0
tmpfs /var/log tmpfs nodev,nosuid,mode=0755,size=32m 0 0
tmpfs /var/tmp tmpfs nodev,nosuid,mode=1777,size=32m 0 0
tmpfs /var/lib/systemd tmpfs mode=0755,size=8m 0 0
tmpfs /var/lib/NetworkManager tmpfs mode=0700,size=4m 0 0
tmpfs /root tmpfs mode=0700,size=16m 0 0
FSTAB
cat root/etc/fstab
[ "$(grep -c ',ro' root/etc/fstab)" -ge 2 ] || { echo "fstab not changed as expected"; exit 1; }
mkdir -p root/data
rm -rf root/var/lib/ps1console && ln -s /data/ps1console root/var/lib/ps1console
mkdir -p root/etc/systemd/journald.conf.d
printf '[Journal]\nStorage=volatile\nRuntimeMaxUse=16M\n' > root/etc/systemd/journald.conf.d/ps1console.conf
# the setup network sends every web address to the console's own page
mkdir -p root/etc/NetworkManager/dnsmasq-shared.d
echo 'address=/#/10.42.0.1' > root/etc/NetworkManager/dnsmasq-shared.d/ps1console.conf
# the partitions are laid out here, so nothing resizes the system partition on first start
sed -i -E -e 's/(^| )resize( |$)/ /' -e 's#(^| )init=/usr/lib/raspberrypi-sys-mods/firstboot( |$)# #' -e 's/  +/ /g' "$CMD"
echo "::endgroup::"

echo "::group::Check"
chroot root /bin/bash -euxc '
  node --version
  retroarch --version 2>&1 | head -3 || true
  retroarch --features 2>&1 | grep -iE "kms|egl|opengl|alsa|udev" || true
  file /opt/ps1console/cores/pcsx_rearmed_libretro.so || ls -l /opt/ps1console/cores
  cd /opt/ps1console && node -e "require(\"./lib/screen\").renderPng({kind:\"idle\"},640,360).then(b=>console.log(\"screen ok\", b.length))"
  node -e "require(\"/opt/ps1console/lib/player\"); require(\"/opt/ps1console/lib/pn532\"); console.log(\"modules ok\")"
  echo "controller profiles: $(ls /opt/ps1console/retroarch/autoconfig | wc -l)"
'
cat "$CMD"
echo "::endgroup::"

rm -f root/etc/resolv.conf root/etc/resolv.conf.orig root/etc/resolv.conf.build
ln -s ../run/NetworkManager/resolv.conf root/etc/resolv.conf
sync
for m in dev/pts dev proc sys boot/firmware ''; do umount "$WORK/root/$m"; done
echo "::group::Partitions: system, then data"
# shrink the system partition to what it holds plus some room, and add a small data partition after it;
# the data partition grows to fill the card on the first start
e2fsck -fy "${LOOP}p2" || true
resize2fs -M "${LOOP}p2"
BLOCKS=$(dumpe2fs -h "${LOOP}p2" 2>/dev/null | awk -F: '/^Block count/ {gsub(/ /,"",$2); print $2}')
BSIZE=$(dumpe2fs -h "${LOOP}p2" 2>/dev/null | awk -F: '/^Block size/ {gsub(/ /,"",$2); print $2}')
ROOT_BYTES=$(( BLOCKS * BSIZE + 400 * 1024 * 1024 ))
ROOT_SECTORS=$(( (ROOT_BYTES / 512 + 8191) / 8192 * 8192 ))
P2_START=$(partx -g -o START -n 2 "$NAME.img" | tr -d ' ')
P3_START=$(( P2_START + ROOT_SECTORS ))
P3_SECTORS=$(( 256 * 2048 ))
losetup -d "$LOOP"
sfdisk -d "$NAME.img" > parts.txt
cat parts.txt
sed -i -E "/img2 /s/size= *[0-9]+/size=$ROOT_SECTORS/" parts.txt
echo "$NAME.img3 : start=$P3_START, size=$P3_SECTORS, type=83" >> parts.txt
# the file has to be big enough for the new layout before the table is written
truncate -s $(( (P3_START + P3_SECTORS) * 512 + 1024 * 1024 )) "$NAME.img"
sfdisk --no-reread "$NAME.img" < parts.txt
LOOP="$(losetup -fP --show "$NAME.img")"
resize2fs "${LOOP}p2"
mkfs.ext4 -F -L PS1DATA "${LOOP}p3"
mkdir -p data && mount "${LOOP}p3" data
mkdir -p data/ps1console data/nm data/app
chmod 700 data/nm
umount data
fdisk -l "$NAME.img"
echo "::endgroup::"
# zero the free space so the image compresses well
zerofree -v "${LOOP}p2" || true
cleanup
trap - EXIT

echo "::group::Self-test in an emulator"
# Boot a copy of the image once in QEMU and check it comes up read-only with its data partition.
# QEMU can't run the Raspberry Pi kernel reliably, so the copy gets Debian's generic arm64 kernel;
# everything else (systemd, mounts, the console service) is the real image.
SELFTEST_OK=0
if [ "${SELFTEST:-1}" = 1 ] && command -v qemu-system-aarch64 >/dev/null; then
  cp "$NAME.img" test.img
  truncate -s 8G test.img
  TL="$(losetup -fP --show test.img)"
  mkdir -p troot && mount "${TL}p2" troot && mount "${TL}p1" troot/boot/firmware
  for m in dev dev/pts proc sys; do mount --bind "/$m" "troot/$m"; done
  rm -f troot/etc/resolv.conf && cp /etc/resolv.conf troot/etc/resolv.conf
  chroot troot /bin/bash -euc 'export DEBIAN_FRONTEND=noninteractive; sed -i "s/^MODULES=.*/MODULES=most/" /etc/initramfs-tools/initramfs.conf; apt-get update -qq; apt-get install -y -qq --no-install-recommends linux-image-cloud-arm64 initramfs-tools >/dev/null'
  cp "$(ls troot/boot/vmlinuz-*cloud* | tail -1)" vmlinuz
  cp "$(ls troot/boot/initrd.img-*cloud* | tail -1)" initrd
  ROOTID="$(grep -o 'root=PARTUUID=[^ ]*' troot/boot/firmware/cmdline.txt)"
  for m in dev/pts dev proc sys boot/firmware ''; do umount "troot/$m"; done
  losetup -d "$TL"
  timeout 1500 qemu-system-aarch64 -M virt -cpu cortex-a72 -m 1024 -smp 2 -kernel vmlinuz -initrd initrd \
    -drive file=test.img,if=virtio,format=raw \
    -append "$ROOTID rootfstype=ext4 rootwait console=ttyAMA0 ps1console.selftest=1" \
    -nographic -no-reboot > selftest.log 2>&1 || true
  sed -n '/SELFTEST-BEGIN/,/SELFTEST-END/p' selftest.log
  if grep -q 'write test: root-read-only' selftest.log && grep -q 'data write: ok' selftest.log && grep -q 'unit ps1console: active' selftest.log && grep -qE 'data: [^ ]+ +[1-9][0-9.]*G' selftest.log; then
    echo "SELFTEST PASSED"; SELFTEST_OK=1
  else
    echo "::error::Self-test did not pass"; tail -n 150 selftest.log
  fi
  cp selftest.log "$OUT/selftest.log" 2>/dev/null || true
  rm -f test.img vmlinuz initrd
fi
echo "::endgroup::"
[ "${SELFTEST:-1}" = 1 ] && [ "$SELFTEST_OK" != 1 ] && { echo "Not publishing an image that failed its self-test"; exit 1; }

echo "::group::Compress"
xz -T0 -6 -f "$NAME.img"
mv "$NAME.img.xz" "$OUT/$NAME.img.xz"
ls -lh "$OUT"
echo "version=$VERSION" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "::endgroup::"
