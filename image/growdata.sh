#!/bin/sh
# First start: the data partition grows to fill the rest of the SD card. Runs before it is mounted.
DEV=$(blkid -L PS1DATA) || exit 0
DISK=/dev/$(lsblk -no PKNAME "$DEV")
NUM=$(cat /sys/class/block/$(basename "$DEV")/partition)
END=$(( $(cat /sys/class/block/$(basename "$DEV")/start) + $(cat /sys/class/block/$(basename "$DEV")/size) ))
TOTAL=$(cat /sys/block/$(basename "$DISK")/size)
# already (nearly) at the end of the card: nothing to do
[ $((TOTAL - END)) -lt 204800 ] && exit 0
echo "Growing $DEV to fill the card"
parted -s "$DISK" resizepart "$NUM" 100% || exit 0
partx -u "$DISK" 2>/dev/null || partprobe "$DISK" 2>/dev/null
udevadm settle
e2fsck -fy "$DEV" >/dev/null 2>&1
resize2fs "$DEV"
