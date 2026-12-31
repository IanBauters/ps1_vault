# 10. Change record

Each build adds an entry at the top of this record.

## 2026-12-31: PS1 Disc Tool 0.2.5

- PS1 Disc Tool: The app no longer sets all drives to generic. For a drive in the list of redumper, the app uses the settings from that list (refer to 4.10).
- PS1 Disc Tool: The firmware of a Plextor PX-S88T can be missing from the list. Then the app gives the settings of the model: read offset +98, read method D8, sector order DATA_SUB.
- PS1 Disc Tool: Other drives, for example the Pioneer BDR-XS07U, read in generic mode as before.
- PS1 Disc Tool: The line under the drive name shows the firmware, the drive mode and the settings of the last rip.
- PS1 Disc Tool: After each rip, the app compares the drive settings from the log of redumper with the mode. If they are different, the app keeps the rip on the Mac and does not send it to the vault.
- PS1 Disc Tool: The report shows the drive mode, the settings that redumper used and the result of the check.
- PS1 Disc Tool: **Retry bad sectors** reads with the same drive settings as the first rip.

## 2026-12-23: Vault 0.10.8

These changes come from the second audit of 23 December 2026.

- Vault: **Download a copy now** in **Settings** > **General** works. Before, it showed "Not found".
- Vault: The sign-in lock uses the network address of the client. Before, a computer on your home network avoided the lock with the header `X-Forwarded-For`. A full lock table no longer drops locked addresses.
- Vault: **Log out** ends the session in the vault. A new password ends all sessions. New button **Sign out everywhere** in **Settings** > **Safety** (refer to 7.2). After this update, sign in again one time.
- Vault: The vault refuses changes from a page of another site, also from another app on the NAS.
- Vault: The vault answers only to known host names (refer to 7.1). Add other names in `VAULT_HOSTS`.
- Vault: Length limits: a title has a maximum of 200 characters, a label 100 and notes 5,000.
- Vault: Without a connection, the page shows "Can’t reach the vault" instead of "Failed to fetch".
- Vault: The search box shows a focus ring when you use the keyboard.
- Builds: Each build checks the repository before the tests (refer to 9.3.2).

## 2026-12-23: Console 0.5.3, vault 0.10.7

- Console: Offline mode. The console plays the games on its SD card without the vault. Play time, time limits and saves work as usual and go to the vault later (refer to 5.12).
- Console: Without a known Wi-Fi, a console with a copy of the vault plays straight away. The TV shows how to join its setup network.
- Console: Play time of a game during which the vault went away is sent later. Before, the last minutes were lost.
- Vault: **Copy all games** next to each console in **Play** > **Devices**. The console copies every game that has a disc, and keeps them.
- Vault: Under each console, a line shows how many games are on the console.

## 2026-12-23: Vault 0.10.6, console 0.5.2, Android app 0.3.2

These changes come from the full security and quality audit of 23 December 2026.

Data safety:

- Console: The console does not lose a save when it cannot reach the vault. It keeps the save and sends it later. Before, the older save of the vault replaced it at the next start.
- Vault: A new rip of a disc that is already in the vault replaces the old rip when it is better (refer to 3.2). Before, the vault kept the old rip when only the first track was the same.
- Vault: **Make the booklet again** does not delete the original sheet scans when it fails. The old pages stay until all new pages are ready.
- Vault: Deleted rips, scans and saves go to the bin (`data/trash`) for 30 days. The vault makes a copy of its database each day and before each deletion (refer to 3.11).
- Vault: A disc copy that fails half-way does not leave a half-imported disc.
- Vault: Changing a scan to or from **Disc** keeps the original until the new scan is ready.

Security:

- Vault: Without a strong password (8 characters or more, not `change-me`), the web interface opens only on your home network. Consoles and apps keep working (refer to 7.2).
- Vault: `/api/health` shows the version only after you sign in. New security headers stop other sites from showing the vault in a frame.
- Vault: **Add device** shows the type and the name of the device before you add it. One address can ask for 3 codes at most.
- Vault: The importer does not follow links and does not import Synology folders. It does not unpack archives that are too large.
- Vault: Error messages do not show paths or database errors.
- Console: The TV code of the settings page has a growing pause after 5 incorrect codes, and a maximum of 6 codes each hour.
- Console: `/api/status` does not show players, games or tags.
- Console: The command port of the emulator changes for each game. New images have a firewall for it (refer to 7.6.1).
- Android app: The key is encrypted with the Android Keystore. The app sends it without HTTPS only to home network addresses.

Scans:

- Vault: The disc cut-out is a circle of 6.0 cm around the centre hole. Before, a shadow or a line next to the disc moved the cut-out by up to 5 mm.
- Vault: The vault removes the thin strip of the lid along the edges of fronts, backs and booklet pages, at full resolution.
- Vault: New images get a new address, so the browser, the phone and the console show a scan that was made again. Before, they showed the old image for up to 7 days.
- Vault: The booklet PDF is made in the background. A turn or a page move does not wait for it.
- Vault: The job shows a warning when page numbers are missing or a sheet is possibly missing.
- Vault: **Process all scans again** keeps the turns and the disc angles that you set by hand.

Other:

- Vault: Serials are kept in one form (SCES-03235) everywhere. Existing serials are changed one time.
- Vault: Folders in an upload stay. File names with accents (é, ë) stay correct.
- Vault: The console lane: a console does not wait for an import or a booklet. Waiting jobs start again after a restart.
- Vault: PSP files are made on a separate thread. The vault answers during the compression.
- Vault: Requests to other sites stop after 30 seconds. Redump lists come over HTTPS when possible.
- Vault: Checks on fields: an empty title, an incorrect serial, an unknown game, a scan type and a page number.
- Vault: The library page needs three database queries instead of three for each game.
- Vault: A BIOS with a name that is already used, but other contents, is kept under a new name.
- Vault: The BIN/CUE download stops with a message when the files of a disc are missing.
- Console: The core options are written at each start, as one file for the core. This can correct the black intro.
- Console: The console does not wait forever for a game that the vault cannot make ready.
- Console: Fewer writes to the SD card: the power state is written when it changes, else every 5 minutes.
- Console: The Wi-Fi country comes from `ps1console.txt`.
- Image: The joypad files come from a fixed version. The checksum of the emulator core is in the image.
- Image: An update that stops at start three times is set aside. Two consoles from one image get different addresses.

## 2026-12-23: Vault 0.10.5

- Vault: A thin line that touches an item (the edge of the glass, a shadow) does not make the crop larger. Before, the crop of some backs had a strip of the scanner lid and an incorrect angle.
- Vault: The vault does not identify disc bottoms. All round scans are discs, and the vault makes their print level.
- Vault: The vault finds the top of a disc from the PlayStation logo block itself: the symbol is above the word PlayStation.
- Vault: New disc turner on the check screen. Turn the disc with the mouse or the trackpad, with a level line, fine steps, the arrow keys and an angle field (refer to 3.6.3).
- Vault: **Process all scans again** on the check screen processes the front, the back, the discs and the booklet again from the originals.

## 2026-12-23: Console 0.5.1, vault 0.10.4

- Console: The console removes the key and the Wi-Fi password from `ps1console.txt` also when the boot partition is read-only. Before, they stayed in the file.
- Console: The console uses a key from `ps1console.txt` one time only. An old key in the file does not replace the key from pairing.
- Console: When the vault does not know the key, the TV shows **The vault doesn't recognise this console**.
- Vault: Contains console 0.5.1 for the automatic update.

## 2026-12-23: Vault 0.10.3, Android app 0.3.1

- Vault: The vault finds the edge of cream booklet paper by its colour. Before, it used the edge of the print, and pages were cut too small or too large.
- Vault: **Make the booklet again** on the check screen. The vault makes all booklet pages again from the stored sheet scans (refer to 3.6.3).
- Vault: New field **Case origin** in the **Condition** panel: **Original**, **New case, original tray** or **Replacement** (refer to 3.8).
- Android app: The edition card shows the case origin with the condition.

## 2026-12-23: Vault 0.10.2

- Vault: The vault turns front scans upright by the black PlayStation band. Before, text recognition sometimes turned a front by 90°.

## 2026-12-23: Vault 0.10.1

- Vault: **Add game** has a **Serial** field. The vault fills in the game from the Redump list and PlayStation DataCenter (refer to 3.2.1).
- Vault: The result box shows the title that the vault found, so you can see an incorrect serial before you add the game.
- Vault: If the serial is already in the vault, **Add game** opens that game. The vault does not add a serial two times.
- Vault: **Add game** keeps the year, the genre, the developer and the publisher that you type.

## 2026-12-23: Vault 0.10.0, Android app 0.3.0

- Vault: Flatbed scans are identified by their shape and size: front, back, booklet sheet, disc and disc bottom (refer to 3.6.2).
- Vault: The vault straightens and crops each scan. Dust, hairs and the line at the edge of the glass do not change the crop.
- Vault: The vault turns scans upright with text recognition.
- Vault: The vault makes the print of a disc level. It uses the PlayStation logo block, or the text when there is no logo block.
- Vault: Booklet sheets are cut into pages. The pages go in sequence by their page numbers.
- Vault: When there is no front scan, the first page of the booklet becomes the front.
- Vault: Pages without colour are grey in the booklet PDF. The PDF pages are 300 dpi. The originals do not change.
- Vault: A serial in the file names of scans selects the edition.
- Vault: New check screen to turn scans, move booklet pages and set the angle of a disc (refer to 3.6.3).
- Vault: Reader text in ASD-STE100 for each edition, as a Markdown file (refer to 3.6.4).
- Vault: New condition **Missing** for the disc, the case and the booklet.
- Vault: The Docker image contains Tesseract with English and Dutch.
- Android app: **Read the booklet** shows the booklet as a book, with two pages in landscape, zoom and reader mode (refer to 6.6).
- Android app: The app keeps opened booklets on the phone for use without the vault.
- Android app: The condition shows in lower case, for example "Booklet missing".

## 2026-12-23: Console 0.5.0, vault 0.9.5

- Console: At power-on, the console plays the Sony diamond and its chime from your BIOS (refer to 5.10).
- Console: The intro plays one time after each power-on. Without a BIOS, the console does not play it.
- Vault: New setting **Sony intro at power-on** in **Play** > **Devices**. The default is **On**.

## 2026-12-21: PS1 Disc Tool 0.2.4, documentation

- PS1 Disc Tool: The drive line, **Vault** and **Eject** stay at the top of the window.
- PS1 Disc Tool: The other controls scroll as one page. The window does not cut off controls.
- PS1 Disc Tool: The log is behind **Show log**. The log opens automatically when a rip fails.
- PS1 Disc Tool: The minimum window height is now 480 points.
- Documentation: New software documentation in ASD-STE100, in the folder `docs`.

## 2026-12-18: Vault 0.9.4

- Vault: **Recently added** shows exactly two full rows. The edges of the hidden cards do not show.

## 2026-12-18: Vault 0.9.3, PS1 Disc Tool 0.2.3

- Vault: The vault aligns music tracks with Redump, track by track (refer to 3.4).
- Vault: The vault finds the Redump entry of a rip by its serial and its length, when no track agrees.
- Vault: **Line up with Redump** in the disc check panel.
- Vault: The download of BIN/CUE files does not include the folder `unaligned`.
- PS1 Disc Tool: The report buttons are at the top of the result. A long track list folds.

## 2026-12-18: Vault 0.9.2, PS1 Disc Tool 0.2.2

- Vault: Each track shows **Match** or **Differs**. Only the tracks in the Redump entry show **Match**.
- Vault: New state **Data verified**.
- Vault: Barcodes from redump.org. The vault reads the barcode on your back scans.
- Vault: The status route of import jobs works again.
- PS1 Disc Tool: The app shows the reason when an import fails.

## 2026-12-18: Vault 0.9.1, Android 0.2.0

- Vault: More than one barcode for each edition, from PlayStation DataCenter. You can edit the barcodes.
- Android: **I have this** adds the scanned barcode to an edition.

## 2026-12-18: Vault 0.9.0

- Vault: New navigation: **Overview**, **Library**, **Add games**, **Play** and **Settings**.
- Vault: **Settings** has four tabs. **Play** has the tabs **Players**, **Discs**, **Saves** and **Devices**.

## 2026-12-18: Vault 0.8.x, PS1 Disc Tool 0.2.0, Android 0.1.0

- Vault: Keys for the Mac and the phone.
- PS1 Disc Tool: Link to the vault, names from the serial, upload with the Redump result, burn from the vault.
- Android: First version: library, barcode scan and wanted list.

## 2026-12-17: Vault 0.7.x, console 0.4.0, PS1 Disc Tool 0.1.x

- Vault and console: A key for each console, with pairing.
- Vault: Limits on the sign-in. Corrections for paths and titles.
- Console: Locked settings page. Signed updates. Better Wi-Fi recovery.
- PS1 Disc Tool: First versions: rip with redumper, burn with cdrdao, **Retry bad sectors**, **Finish anyway** and **Eject**.
