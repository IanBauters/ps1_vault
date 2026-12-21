# PS1 Vault

A self-hosted vault for your PS1 discs. Keep a perfect copy of every disc, its scans and booklet, and download it as:

- **Disc**: the original BIN/CUE (with `.sbi`), for burning a new copy
- **PSP**: an `EBOOT.PBP`, made on request (multi-disc games become one file)
- **DuckStation**: a CHD, made on request (multi-disc games get an `.m3u`)

Full documentation, in ASD-STE100 Simplified Technical English: [docs](docs/README.md).

Rips are checked against the Redump list, so you know each copy is bit-perfect. Game info, covers and screenshots are looked up by serial on [PlayStation DataCenter](https://psxdatacenter.com), so even an unverified rip gets its proper name.

*"PS1 Vault" is a working name. Change it any time with the `APP_NAME` setting.*

## Install on the Synology

1. Push this repo to GitHub (`main`). The workflow builds the image and publishes it to `ghcr.io/ianbauters/ps1_vault`. In the package settings on GitHub, set the package to **public** so the NAS can pull it without logging in.
2. In DSM, open **Control Panel → Task Scheduler → Create → Triggered Task → User-defined script**. Run it as **root** and paste [`nas/install.sh`](nas/install.sh). Change `PASSWORD` at the top, save it, select the task and click **Run**.
   Prefer Container Manager, like Arca? **Project → Create**, path `/volume1/docker/ps1_vault`, paste [`docker-compose.yml`](docker-compose.yml) and change `VAULT_PASSWORD`.
3. Open `http://<nas>:8095` and sign in with that password.

Watchtower picks up new versions automatically (the container carries the `watchtower.enable` label). Running the task again reinstalls without touching your data.

Everything lives in `/volume1/docker/ps1_vault`:

| Folder | What's in it |
|---|---|
| `data/masters` | Your original rips, never changed |
| `data/scans` | Scans as uploaded, plus cleaned-up versions and `booklet.pdf` (PDF/A-2b) |
| `data/cache` | PSP and DuckStation files. Safe to delete, they are made again on request |
| `data/system` | The PSP loader files you added |
| `data/vault.db` | The library database |
| `inbox` | Drop folders or zips here to import them |

For Hyper Backup, back up `data` and leave out `data/cache` and `data/tmp`.

## PlayStation DataCenter

After every import (and when you type a serial), the vault looks the edition up on psxdatacenter.com and fills in what's still empty: title (only for rips without a Redump match, and never one you typed yourself), developer, publisher, year, genre, languages, description, players, memory card blocks, and the other regional releases. It also fetches the hi-res covers, the disc print and the screenshots. Your own scans always win: uploading your own front replaces the fetched one. Fetched images carry a PSXDC label.

The vault reads the site's three game lists once a week and then one page per game, one request at a time with a pause in between, and keeps a copy of everything. Turn automatic lookups off, or look up everything at once, in **Settings → PlayStation DataCenter**.

### LibCrypt and SBI files

Some European discs (Magical Racing Tour, for one) are protected with LibCrypt and need an SBI file to play properly in emulators. The vault downloads Redump's set of SBI files and adds the right one to every matching rip, for the console and the DuckStation download. For a disc Redump doesn't match, add the SBI by hand from the game's Disc check panel.

### Covers for every game

A game with no front cover (no scan of your own, nothing on PlayStation DataCenter, or no serial) gets box art from the [libretro thumbnails](https://github.com/libretro-thumbnails/Sony_-_PlayStation) project, matched on the disc's Redump name or the game's title and region. Those covers are marked **Web**; your own scan replaces them. The vault checks for missing covers a minute after it starts and then once a day, or use **Find missing covers** in Settings.

## First steps

1. **Settings → Redump list → Update from redump.org** (or upload the PSX DAT yourself).
2. **Settings → PSP loader files**: upload the `EBOOT.PBP` of a PS1 Classic you own (the vault takes `DATA.PSP` from it) and `PGD.BIN`. These are Sony's and are not included.
3. Copy your existing rips and scan sets into the `inbox` folder and click **Import all**, or drag them onto the Import page.

### What an import understands

One folder or zip = one edition. Inside it:

- `.cue` + `.bin` (multi-track and multi-bin are fine), `.chd`, and matching `.sbi` files
- Multi-disc games: name the cues `… (Disc 1).cue`, `… (Disc 2).cue`
- Scans, sorted by file name: `front`/`cover`, `back`, `spine`, `cd`/`disc`, `bottom`, `inlay`, `booklet`
- A booklet PDF, or booklet page images (in a folder called `booklet`, numbered)
- Rough scans with a plain background are cropped automatically. Disc prints are cut out as a circle.

A scan-only zip is matched to a game by its name (`Magical_Racing_Tour.zip` finds *Walt Disney World Quest: Magical Racing Tour*).

## Disc console

A Raspberry Pi under the TV that plays a game when you put a mini disc on it. Each disc is a printed 80 mm disc with an NFC tag inside and the game's disc print on top. Everyone has their own saves, and a player can have a daily time limit (with extra time granted from your phone in the vault). Lifting the disc saves the game; putting it back carries on where you left off.

### What you need

- A Raspberry Pi 3B+ or newer, with a power supply and a 16 GB (or bigger) microSD card
- A PN532 NFC module (the red "PN532 NFC RFID module V3" board, about €10) and 4 female-to-female jumper wires
- 25 mm NTAG215 NFC coin tags: one per game, one per player
- A USB controller
- A4 sticker paper for the labels

### Wiring the reader (UART, the default)

Set both switches on the PN532 to **off** (that's UART, also called HSU). Then connect it to the Pi's pins:

| PN532 | Raspberry Pi |
| --- | --- |
| VCC | pin 1 (3.3 V) |
| GND | pin 6 |
| TXD | pin 10 (GPIO 15, RXD) |
| RXD | pin 8 (GPIO 14, TXD) |

Using I2C instead: switch 1 **on**, switch 2 off, connect SDA to pin 3 and SCL to pin 5, and set `reader=i2c` in `ps1console.txt`.

Lay the reader flat with the disc resting on it, centred over the antenna.

### Set up the Pi

1. Download the [SD card image](https://github.com/IanBauters/ps1_vault/releases/latest/download/ps1-console.img.xz).
2. Write it with Raspberry Pi Imager: **Choose OS → Use custom**.
3. Open the card's `bootfs` on your Mac and edit **ps1console.txt**: the vault address (as you open it in the browser), a name, and your Wi-Fi. The Wi-Fi password is removed from the file once it has been used.
4. Put the card in the Pi, connect the TV and switch it on. The TV shows a six-digit code: in the vault under **Play → Devices**, press **Add device** and type it. The console continues by itself.

### Console keys

Every console has its own key, like an API key. The vault keeps only a scrambled copy, and a console key only opens what a console needs (games, saves, BIOS files, covers and its updates). Under **Play → Devices** you can rename a console, make it a new key, or remove it: a removed console stops straight away and shows a new code on its TV. No TV at hand? **Play → Devices → Make a key** shows a key once, to paste as `vault_key=` in `ps1console.txt`; the console takes it out of the file after use.

Consoles from before 0.4 used the vault's API token. They get their own key automatically after updating, and the API token is then replaced.

No Wi-Fi in `ps1console.txt`, or it can't connect? The console starts its own network, **PS1 Console Setup**, and shows a QR code on the TV. Scan it with your phone, pick your home Wi-Fi and fill in the vault details on the page that opens.

To see the console's version, network and reader on the TV while testing, edit your player on the vault's Console page and set **Technical details on the TV** to Show.

The console also has its own page at `http://ps1console.local` (or its IP address, shown on the TV until it's set up) with its status. To change its Wi-Fi, vault address or reader there, press **Change settings**: the TV shows a code to type on the page, so only someone in the room can change them.

### Power cuts and updates

The console's system and boot partitions are read-only, so pulling the plug can't damage them. Everything that changes (its settings, saved Wi-Fi, the games copied to the card, saves and console updates) lives on a separate data partition, which grows to fill the card on the first start. Console updates from the vault go to that data partition too; the newest copy runs.

### Making the discs

On the vault's Console page:

1. Download the **mini disc** model and print it flat side up, no supports.
2. Press a coin tag into the pocket underneath with a drop of glue.
3. Tick the games under **Discs** and print their labels at 100 % on sticker paper. Cut along the grey line.
4. Put a new disc on the console: it shows up under **Discs** as a new tag. Link it to a game, or to a player for a player token.

The first time a game is played, the vault makes its CHD and the console copies it to the SD card. After that it starts straight away. When the card fills up, the games played longest ago are removed from it (they stay in the vault).

### Saves and play time

Memory card saves and "where you stopped" (an automatic save state) are kept per player and per game in the vault's `saves` folder, with the previous version next to each. Memory card saves are standard 128 KB cards: download one from the Console page and DuckStation can use it.

The console software comes with the vault, so when Watchtower updates the vault, the console updates itself the next time it's idle. The image build signs the console software; consoles only install a copy with a valid signature. For the signing to work, the repository needs the secret `UPDATE_SIGNING_KEY` (Settings → Secrets and variables → Actions).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `VAULT_PASSWORD` | *(empty)* | Password for the web interface. If empty, anyone on the network can open the vault. |
| `APP_NAME` | `PS1 Vault` | Name shown in the sidebar and browser tab. |
| `PORT` | `8080` | Port inside the container. |
| `DATA_DIR` | `/data` | Database, disc masters, scans, cache. |
| `INBOX_DIR` | `/inbox` | Folder watched by the Import page. |
| `PSXDC_DELAY_MS` | `1500` | Pause between requests to PlayStation DataCenter. |

The vault is meant for your LAN or Tailscale. Don't forward its port to the internet.

The interface shares Arca's design: same sidebar, overview, cards and dialogs.

## Development

```sh
cd server
npm install
npm test
DATA_DIR=../data INBOX_DIR=../inbox VAULT_PASSWORD=changeme node index.js
```

Needs Node 22.5+, `chdman` (mame-tools), `7z`, `pdftoppm`, `pdfimages` and Ghostscript on the path.

See [THIRD_PARTY.md](THIRD_PARTY.md) for credits.
