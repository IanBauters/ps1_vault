# 8. Reference

## 8.1 Settings of the vault container

Set these values as environment variables of the container.

| Variable | Default | Function |
|---|---|---|
| `VAULT_PASSWORD` | Empty | The password of the web interface. If it is empty, `change-me` or shorter than 8 characters, the web interface opens only on your home network (refer to 7.2). |
| `APP_NAME` | `PS1 Vault` | The name in the sidebar and in the browser tab. |
| `PORT` | `8080` | The port in the container. The install script connects it to port 8095 of the NAS. |
| `SCAN_OCR_LANGS` | `eng+nld` | The languages for text recognition on scans (Tesseract codes). The image contains English and Dutch. |
| `DATA_DIR` | `/data` | The folder for the database, the disc copies, the scans and the cache. |
| `INBOX_DIR` | `/inbox` | The folder that **Add games** imports from. |
| `TZ` | `Europe/Brussels` | The time zone. The daily time limits of players use it. |
| `VAULT_SECRET` | Random | The key that signs the session cookies. If it is empty, the vault makes one and keeps it in the database. |
| `PSXDC_DELAY_MS` | `1500` | The pause between two requests to PlayStation DataCenter, in milliseconds. |
| `REDUMP_URL` | `http://redump.org/datfile/psx/` | The address of the Redump list. The vault tries HTTPS first. |
| `REDUMP_SITE` | `http://redump.org` | The address of the Redump disc pages, for barcodes. The vault tries HTTPS first. |
| `MAX_UNPACKED_GB` | `20` | The maximum size of an archive when unpacked, in GB. |
| `VAULT_HOSTS` | Empty | Other host names of the vault, separated by commas, for example the name of a reverse proxy. Refer to 7.1. |
| `TRUSTED_PROXY` | Empty | The address of a reverse proxy in front of the vault. Only from this address does the vault use `X-Forwarded-For`. |

NOTE: The other variables in the code are for tests only.

## 8.2 Background jobs

The vault does long tasks as jobs. Jobs run in two lanes. The `chd` job runs in its own lane, so a console does not wait for an import or a booklet. All other jobs run one at a time in the other lane. The **Overview** page shows the jobs that run or wait.

After a restart, the jobs that waited or ran start again. An upload job that has lost its files is marked as failed. Start it again.

Requests to other sites stop after 30 seconds (the Redump list and the SBI set: 10 minutes).

| Job | Function | Start |
|---|---|---|
| `import` | Imports a folder or a zip file. | **Add games**, or an upload from the PS1 Disc Tool |
| `align` | Aligns the music tracks of one disc with Redump. | **Line up with Redump** |
| `booklet-again` | Makes the booklet pages of one edition again from the stored sheet scans. | (used by `scans-again`) |
| `scans-again` | Processes all scans of one edition again from the originals. | **Process all scans again** on the check screen |
| `align-all` | Aligns all discs that are not bit-perfect. | One time, after the update to 0.9.3 |
| `verify` | Reads all disc files and compares the checksums. | **Verify all discs** |
| `redump-fetch` | Gets the Redump list from redump.org. | **Update from redump.org** |
| `redump-file` | Reads a Redump list that you upload. | Upload in **Settings** > **Sources** |
| `redump-barcodes` | Gets the barcodes of all editions from redump.org. | One time, after the update to 0.9.2 |
| `scan-barcodes` | Reads the barcodes on your back scans. | One time, after the update to 0.9.2 |
| `psxdc`, `psxdc-all` | Gets game data from PlayStation DataCenter for one edition or for all editions. | After an import, or **Look up all** |
| `psxdc-index` | Gets the game lists of PlayStation DataCenter. | One time each week |
| `sbi-fetch`, `sbi-file` | Gets the Redump SBI files for LibCrypt discs. | **Settings** > **Sources** |
| `covers-missing` | Gets covers for games without a front cover. | One time each day, or **Find missing covers** |
| `chd`, `pbp` | Makes a DuckStation or PSP file. | A download, or the disc console |

## 8.3 Database tables

The database is `data/vault.db` (SQLite). Copies are in `data/backups`. Deleted files are in `data/trash` for 30 days.

| Table | Contents |
|---|---|
| `games` | The games. |
| `editions` | The releases of each game (region, serial, barcode, condition, case origin). |
| `edition_barcodes` | All barcodes of each edition, with their source. |
| `dumps` | The disc copies (folder, CUE file, Redump name, verification state). |
| `tracks` | The tracks of each copy (size, CRC-32, MD5, SHA-1, Match). |
| `edition_discs` | The link between editions and copies. |
| `scans` | The scans of each edition. The column `proc` has the processing settings of a flatbed scan (position, angle, turn, page half). |
| `manuals` | The reader text (ASD-STE100) of each edition. |
| `redump` | The Redump list. |
| `redump_lookups` | The barcodes from the redump.org disc pages, for each serial. |
| `psxdc_index`, `psxdc_pages` | The data from PlayStation DataCenter. |
| `boxart_index`, `cover_lookups` | The data for covers from the web. |
| `players`, `bonus_time`, `play_sessions` | The players, extra time and play time of the disc console. |
| `tags`, `tag_scans` | The NFC tags of the mini discs. |
| `saves` | The saves of the disc console. |
| `devices`, `console_keys` | The devices and the hashes of their keys. |
| `jobs` | The background jobs. A failed job has its reason in the column `message`. The column `payload` has the data to start a job again after a restart. |
| `settings` | The settings of the vault. |

## 8.4 API routes

All routes need a session or a key. These routes are the exceptions: `/api/health`, `/api/login`, `/api/pair/start` and `/api/pair/:id`. The vault limits the number of pairing requests from each address. Refer to 7.4 for the access of each key type.

| Method | Route |
|---|---|
| `GET` | `/api/app/hello` |
| `GET` | `/api/collection` |
| `GET` | `/api/console/bios` |
| `POST` | `/api/console/bios` |
| `DELETE` | `/api/console/bios/:name` |
| `GET` | `/api/console/bios/:name` |
| `GET` | `/api/console/chd/:dumpId` |
| `DELETE` | `/api/console/devices/:name` |
| `PATCH` | `/api/console/devices/:name` |
| `GET` | `/api/console/editions/:id` |
| `POST` | `/api/console/heartbeat` |
| `GET` | `/api/console/keys` |
| `POST` | `/api/console/keys` |
| `DELETE` | `/api/console/keys/:id` |
| `PATCH` | `/api/console/keys/:id` |
| `POST` | `/api/console/keys/:id/renew` |
| `GET` | `/api/console/overview` |
| `POST` | `/api/console/pair` |
| `GET` | `/api/console/pair/:code` |
| `GET` | `/api/console/player.sig` |
| `GET` | `/api/console/player.tgz` |
| `POST` | `/api/console/players` |
| `DELETE` | `/api/console/players/:id` |
| `PATCH` | `/api/console/players/:id` |
| `POST` | `/api/console/players/:id/bonus` |
| `GET` | `/api/console/saves/:player/:edition` |
| `DELETE` | `/api/console/saves/:player/:edition/:kind` |
| `GET` | `/api/console/saves/:player/:edition/:kind` |
| `PUT` | `/api/console/saves/:player/:edition/:kind` |
| `GET` | `/api/console/sbi/:dumpId` |
| `POST` | `/api/console/scan` |
| `POST` | `/api/console/sessions` |
| `POST` | `/api/console/sessions/:id` |
| `POST` | `/api/console/sessions/offline` |
| `POST` | `/api/console/settings` |
| `POST` | `/api/console/tags` |
| `DELETE` | `/api/console/tags/:uid` |
| `POST` | `/api/covers/missing` |
| `POST` | `/api/dumps/:id/align` |
| `POST` | `/api/dumps/:id/sbi` |
| `DELETE` | `/api/editions/:id` |
| `PATCH` | `/api/editions/:id` |
| `GET` | `/api/editions/:id/barcodes` |
| `PUT` | `/api/editions/:id/barcodes` |
| `POST` | `/api/editions/:id/build/:kind` |
| `DELETE` | `/api/editions/:id/discs/:no` |
| `GET` | `/api/editions/:id/impact` |
| `POST` | `/api/editions/:id/psxdc` |
| `POST` | `/api/editions/:id/share-discs` |
| `POST` | `/api/editions/:id/upload` |
| `POST` | `/api/editions/:id/booklet/again` |
| `POST` | `/api/editions/:id/scans/again` |
| `POST` | `/api/editions/:id/booklet/order` |
| `GET` | `/api/editions/:id/manual` |
| `PUT` | `/api/editions/:id/manual` |
| `DELETE` | `/api/editions/:id/manual` |
| `GET` | `/api/phone/manual/:id` |
| `GET` | `/api/lookup/serial/:serial` |
| `POST` | `/api/scans/:id/turn` |
| `GET` | `/api/games` |
| `POST` | `/api/games` |
| `DELETE` | `/api/games/:id` |
| `GET` | `/api/games/:id` |
| `PATCH` | `/api/games/:id` |
| `POST` | `/api/games/:id/editions` |
| `GET` | `/api/games/:id/impact` |
| `POST` | `/api/games/:id/merge` |
| `GET` | `/api/health` |
| `GET` | `/api/inbox` |
| `POST` | `/api/inbox/import` |
| `GET` | `/api/jobs` |
| `GET` | `/api/jobs/:id` |
| `POST` | `/api/login` |
| `POST` | `/api/logout` |
| `POST` | `/api/logout-all` |
| `GET` | `/api/pair/:id` |
| `POST` | `/api/pair/start` |
| `POST` | `/api/phone/barcode` |
| `GET` | `/api/phone/search` |
| `POST` | `/api/phone/wanted` |
| `DELETE` | `/api/phone/wanted/:id` |
| `POST` | `/api/psxdc/index` |
| `POST` | `/api/psxdc/lookup-all` |
| `GET` | `/api/psxdc/search` |
| `POST` | `/api/psxdc/settings` |
| `GET` | `/api/ripper/serial/:serial` |
| `POST` | `/api/sbi/fetch` |
| `POST` | `/api/sbi/pack` |
| `DELETE` | `/api/scans/:id` |
| `PATCH` | `/api/scans/:id` |
| `GET` | `/api/settings` |
| `GET` | `/api/settings/backup` |
| `POST` | `/api/settings/loader` |
| `POST` | `/api/settings/redump/fetch` |
| `POST` | `/api/settings/redump/upload` |
| `POST` | `/api/settings/verify` |
| `GET` | `/api/stats` |
| `POST` | `/api/upload` |
| `GET` | `/download/console/labels.pdf` |
| `GET` | `/download/console/mini-disc.stl` |
| `GET` | `/download/edition/:id/bincue` |
| `GET` | `/download/edition/:id/duckstation` |
| `GET` | `/download/edition/:id/psp` |
| `GET` | `/media/scans/:ed/:file` |
| `GET` | `/media/scans/:ed/orig/:file` |
