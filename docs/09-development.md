# 9. Development and release

## 9.1 Source layout

| Folder | Contents | Language |
|---|---|---|
| `server` | The vault: web server, jobs, web interface (`server/public/index.html`), tests | JavaScript (Node.js 22) |
| `server/lib` | The modules of the vault. Refer to 9.2. | JavaScript |
| `player` | The software of the disc console | JavaScript (Node.js) |
| `image` | The script that makes the SD card image of the console | Shell |
| `mac` | The PS1 Disc Tool | Swift (SwiftUI) |
| `android` | The Android app | Kotlin (Jetpack Compose) |
| `nas` | The install script for the NAS | Shell |
| `docs` | This documentation | Markdown (ASD-STE100) |
| `.github/workflows` | The build instructions for GitHub Actions | YAML |

## 9.2 Modules of the vault

| Module | Function |
|---|---|
| `db.js` | Opens the database and makes the main tables. |
| `config.js` | Reads the settings of the container. |
| `auth.js` | Passwords, sessions, the API token and the routes of each device type. |
| `keys.js` | Device keys and pairing. |
| `jobs.js` | The queue of background jobs. |
| `importer.js` | Imports folders and zip files. |
| `discs.js` | Stores disc copies, calculates checksums and compares them with Redump. |
| `align.js` | Aligns music tracks with Redump, with a rolling CRC-32. |
| `cue.js`, `hash.js`, `iso.js` | Reads CUE files, calculates checksums, reads the disc file system. |
| `redump.js`, `redumpdisc.js` | Reads the Redump list. Gets barcodes from the Redump disc pages. |
| `psxdc.js` | Gets game data from PlayStation DataCenter. |
| `covers.js` | Gets covers from the web for games without a front cover. |
| `scans.js`, `scancode.js` | Stores scans and makes them again from the original. Reads barcodes on scans. Makes the booklet PDF. |
| `scanproc.js` | Processes flatbed scans: finds, measures and identifies the item, straightens and crops it, turns it upright, levels discs by the PlayStation logo block, cuts booklet sheets into pages and puts them in sequence. Uses OpenCV (WebAssembly) and Tesseract. |
| `manuals.js` | Keeps the reader text (ASD-STE100) of each edition and splits it into pages. |
| `barcodes.js` | Keeps the barcodes of each edition and their source. |
| `sbi.js` | Gets and adds SBI files for LibCrypt discs. |
| `console.js`, `printables.js` | The disc console: players, tags, saves, labels and the mini disc model. |
| `removal.js` | Deletes games, editions and discs. |
| `settings.js` | Settings actions, for example a new check of all tracks. |
| `pbp` | Makes PSP files. `worker.js` runs the compression on its own thread. |
| `media.js` | Makes image addresses with a version (`?v=`), from the size and the change time of the file. |
| `serials.js` | Writes serials in one form (SCES-03235). |
| `net.js` | Requests to other sites with a time limit, over HTTPS first. |

The console software (`player/lib`) has the module `introdisc.js`. It makes the small disc image for the intro at power-on. The image contains only data that the module writes itself.

## 9.3 Run the tests

1. Open a terminal in the folder `server`.
2. Type `npm install`.
3. Type `npm test`.
4. Make sure that all tests pass.
5. Open a terminal in the folder `player`.
6. Type `npm test`.

NOTE: The tests of the vault need `chdman`, `7z`, `pdftoppm`, `pdfimages`, Ghostscript and Tesseract (with the languages `eng` and `nld`).

To test the scan processing with a real scan set, set `SCANSET_DIR` to a folder with the scans, for example `SCANSET_DIR="/scans/SLES 03191" npm test`. Without `SCANSET_DIR`, the vault skips this test. Do not add real scans to the repository.

### 9.3.1 Examine the scan processing

Tests cannot see if a cut-out looks correct. Before a build with a change to the scan processing is complete, do these steps:

1. Open a terminal in the folder `server`.
2. Type `node tools/contact-sheet.js sheet.jpg <folder with scans>`.
3. Open `sheet.jpg`. Magenta is outside the cut-out.
4. Make sure that no white lid shows between a cut-out and the magenta.
5. Make sure that each disc shows `(hole)`, and that the hole is in the centre.
6. Make sure that the booklet pages are in sequence and upright. The terminal shows the warnings about page numbers.

The test files `audit.test.js`, `http.test.js` and `audit2.test.js` contain one test for each problem that the two audits of 23 December 2026 found. Each test fails without its correction. `audit2.test.js` also calls each route in chapter 8, and fails when the vault does not have one of them.

### 9.3.2 Repository checks

Each build runs `node tools/repo-checks.js` in the folder `server` before the tests. The build stops when one of these checks fails:

- The repository contains a Python file.
- `docs/CHANGES.md`, a release text in a workflow or the last commit message mentions Claude.
- `docs/CHANGES.md` has no entry for the current version of the vault, the console, the Android app or the PS1 Disc Tool.
- A sentence in `docs/` has more than 25 words, or uses a word that ASD-STE100 does not use (`should`, `ensure`, `please`, `could`, `would`, `utilize`, `via`).

## 9.4 Builds

Each push to the branch `main` starts the builds. Each build starts only when its files change.

| Workflow | Starts when these change | Result |
|---|---|---|
| `docker.yml` | All files | The Docker image `ghcr.io/ianbauters/ps1_vault:latest`, with the signed console software |
| `mac-app.yml` | `mac/**` | `PS1-Disc-Tool.pkg` in the releases `mac-v<version>` and `mac` |
| `android.yml` | `android/**` | `PS1-Vault.apk` in the releases `android-v<version>` and `android` |
| `console-image.yml` | `player/**`, `image/**` | `ps1-console.img.xz` in the release `console-v<version>` |

## 9.5 Version numbers

| Component | File with the version |
|---|---|
| Vault | `server/package.json` (also in `server/package-lock.json`) |
| Disc console | `player/package.json` |
| PS1 Disc Tool | `mac/VERSION` |
| Android app | `android/VERSION` |

## 9.6 Release procedure

1. Make the change.
2. Run the tests (refer to 9.3).
3. Increase the version of each component that changed (refer to 9.5).
4. Update this documentation.
5. Add an entry to the change record (`docs/CHANGES.md`).
6. Update the table of versions in `docs/README.md`.
7. Commit the changes and push them to `main`.
8. Make sure that each build in GitHub Actions is successful.

CAUTION: Do not write the names of tools that helped to write the code in the release notes.
