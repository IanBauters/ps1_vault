# PS1 Vault

A self-hosted vault for your PS1 discs. Keep a perfect copy of every disc, its scans and booklet, and download it as:

- **Disc**: the original BIN/CUE (with `.sbi`), for burning a new copy
- **PSP**: an `EBOOT.PBP`, made on request (multi-disc games become one file)
- **DuckStation**: a CHD, made on request (multi-disc games get an `.m3u`)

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
