# 10. Change record

Each build adds an entry at the top of this record.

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
