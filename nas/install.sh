#!/bin/sh
# Install or reinstall the vault on a Synology NAS.
# DSM: Control Panel > Task Scheduler > Create > Triggered Task > User-defined script,
# user root, paste this script, save, then select the task and click Run.
# Your data in /volume1/docker/ps1_vault is kept when you run this again.

IMAGE="ghcr.io/ianbauters/ps1_vault:latest"
NAME="ps1_vault"
PORT="8095"
BASE="/volume1/docker/ps1_vault"
PASSWORD=""   # the password for the web interface: 8 characters or more. Empty or change-me = home network only.

mkdir -p "$BASE/data" "$BASE/inbox"

docker pull "$IMAGE" || exit 1
docker rm -f "$NAME" 2>/dev/null

docker run -d \
  --name "$NAME" \
  --restart unless-stopped \
  -p "$PORT:8080" \
  -e VAULT_PASSWORD="$PASSWORD" \
  -e APP_NAME="PS1 Vault" \
  -e TZ="Europe/Brussels" \
  -v "$BASE/data:/data" \
  -v "$BASE/inbox:/inbox" \
  --label com.centurylinklabs.watchtower.enable=true \
  "$IMAGE"

echo "Open http://<your-nas>:$PORT"
