# 7. Security

## 7.1 Network

CAUTION: Do not forward the vault port to the internet. Use the vault only on your home network or through a VPN (for example Tailscale).

## 7.2 Password of the web interface

- The vault password is in the setting `VAULT_PASSWORD` (refer to chapter 8).
- If `VAULT_PASSWORD` is empty, all persons on the network can open the vault. The vault writes a warning in its log.
- After you sign in, the vault keeps a signed session cookie (HMAC-SHA256).
- After 5 incorrect passwords, the vault locks the sign-in for a period. The period increases to a maximum of 15 minutes.

## 7.3 API token

The vault has one API token with full access. Find it in **Settings** > **Safety** > **API token**.

- Use the API token only for your own scripts.
- To make a new API token, click the replace button. The old token stops immediately.

## 7.4 Device keys

Each device (console, Mac or phone) has its own key.

- The vault shows a key one time only, during the pairing.
- The vault keeps only a SHA-256 hash of each key.
- Each type of key opens only the routes that the device needs. Refer to `server/lib/auth.js` for the list of routes for each type.

| Device type | Access |
|---|---|
| Console | Games, saves, BIOS files, covers and console updates |
| Mac | Upload of rips, look-up of serials, the status of import jobs and the editions to burn |
| Phone | The library, the search, barcodes and the wanted list |

To manage the keys:

1. Open **Play** > **Devices**.
2. Rename a device, make a new key for it, or remove it.

When you remove a device, its key stops immediately.

## 7.5 Pairing

1. The device asks the vault for a pairing code.
2. The device shows the code.
3. You type the code in **Play** > **Devices** > **Add device**.
4. The vault gives the key to the device.

A code is valid for a short time and for one device only.

## 7.6 Console settings page

The console settings page (`http://ps1console.local`) is locked. To change the settings, you must type the code that the TV shows. The page uses CSRF protection.

## 7.7 Signed console updates

The console installs an update only if its Ed25519 signature is valid.

- The GitHub secret `UPDATE_SIGNING_KEY` contains the private key. The image build uses it to sign the console software.
- The console has the public key in `player/lib/update-key.pem`.

CAUTION: Keep a copy of the private key in a safe place. If you lose it, you must install a new console image on each console.

## 7.8 Secrets in GitHub

| Secret | Use |
|---|---|
| `UPDATE_SIGNING_KEY` | Signs the console software. |
| `ANDROID_KEYSTORE_B64` | Signs the Android app. Without this secret, the build uses a temporary key, and Android cannot update the installed app. |
| `GITHUB_TOKEN` | Publishes the Docker image and the releases. GitHub supplies it. |
