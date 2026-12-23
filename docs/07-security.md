# 7. Security

## 7.1 Network

CAUTION: Do not forward the vault port to the internet. Use the vault only on your home network or through a VPN (for example Tailscale).

The vault answers only to known host names. These are IP addresses, names without a dot (for example `nas`) and the names in `VAULT_HOSTS`. Names that end in `.local`, `.lan`, `.home.arpa`, `.internal` or `.ts.net` (Tailscale) are also known. Other names get the answer 421. This stops a website that points its own name at your NAS (DNS rebinding). Device keys work with all names.

The vault refuses a change (POST, PUT, PATCH or DELETE) from a page of another site, also from another app on the same NAS address. It compares the `Origin` header of the browser with the address of the vault.

The vault adds these headers to each answer:

- `X-Frame-Options: DENY` and a content policy with `frame-ancestors 'none'`. Other sites cannot show the vault in a frame.
- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy: same-origin`.

## 7.2 Password of the web interface

- The vault password is in the setting `VAULT_PASSWORD` (refer to chapter 8).
- A strong password has 8 characters or more and is not `change-me`.
- If the password is empty, is `change-me` or has fewer than 8 characters, the web interface opens only on your home network. From other addresses, the vault shows **Only on your home network**. The vault writes a warning in its log and shows a red line on each page.
- Home network addresses are 10.x.x.x, 172.16.x.x to 172.31.x.x, 192.168.x.x, 169.254.x.x, the Tailscale range 100.64.x.x to 100.127.x.x, and local IPv6 addresses. A request through a proxy must come from such an address too.
- Device keys (console, Mac and phone) work from all addresses, also without a strong password. A device key is a long random value.
- `/api/health` shows the version only after you sign in.
- After you sign in, the vault keeps a signed session cookie (HMAC-SHA256) and a record of the session in its database.
- **Log out** ends the session. A new password ends all sessions. To end all sessions now, open **Settings** > **Safety** and click **Sign out everywhere**. Consoles and apps stay connected.
- After 5 incorrect passwords, the vault locks the sign-in for a period. The period increases to a maximum of 15 minutes.
- The lock applies to the network address of the client. The vault ignores the header `X-Forwarded-For`, except from a reverse proxy that you name in `TRUSTED_PROXY`. Then it uses the address that this proxy added.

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
| Console | Games, saves, BIOS files, covers, play time (also from offline play) and console updates |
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
4. The vault shows the type and the name of the device. Make sure that it is your device.
5. Click **Add**. The vault gives the key to the device.

A code is valid for 10 minutes and for one device only. One address can have a maximum of 3 codes at the same time.

## 7.6 Console settings page

The console settings page (`http://ps1console.local`) is locked. To change the settings, you must type the code that the TV shows. The page uses CSRF protection.

- After 5 incorrect codes, the TV code stops. The next code comes after a pause. The pause starts at 30 seconds and increases to a maximum of 15 minutes.
- The TV shows a maximum of 6 codes in one hour.
- `/api/status` on the console shows only the state of the console. It does not show players, games or tags.

## 7.6.1 Firewall of the console

Console images from version 0.5.2 have a firewall. It stops UDP from other computers, except DHCP, DNS and mDNS. The emulator takes commands (quit, pause, save state) over UDP. Only the console itself can send these commands. The command port also changes for each game.

NOTE: The firewall is part of the SD card image. A console that has an older image gets it only when you write a new image to its card.

## 7.7 Signed console updates

The console installs an update only if its Ed25519 signature is valid.

- The GitHub secret `UPDATE_SIGNING_KEY` contains the private key. The image build uses it to sign the console software.
- The console has the public key in `player/lib/update-key.pem`.

CAUTION: Keep a copy of the private key in a safe place. If you lose it, you must install a new console image on each console.

## 7.8 Keys on the phone and the Mac

- The Android app encrypts its device key with a key in the Android Keystore. The app encrypts a key from an older version at the first start.
- The Android app sends its key without HTTPS only to a home network address. For a vault outside your home network, use an `https://` address.
- The Mac app keeps its key in the Keychain.

## 7.9 Known limits

- The console software runs as the user `root`. The settings page and the emulator have full access to the Raspberry Pi. A change to a normal user needs a test on a real console.
- `cheerio` (for PlayStation DataCenter pages) uses `domutils`, which has a known slowness on very deep HTML. No fixed version works with `cheerio` yet. The vault does not read pages larger than 4 MB.
- `archiver` (for zip downloads) uses `minimatch` with a known slowness on some patterns. The vault does not use patterns.

## 7.10 Secrets in GitHub

| Secret | Use |
|---|---|
| `UPDATE_SIGNING_KEY` | Signs the console software. |
| `ANDROID_KEYSTORE_B64` | Signs the Android app. Without this secret, the build uses a temporary key, and Android cannot update the installed app. |
| `GITHUB_TOKEN` | Publishes the Docker image and the releases. GitHub supplies it. |
