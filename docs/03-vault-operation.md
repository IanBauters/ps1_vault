# 3. Vault: operation

## 3.1 Pages

The vault has five pages.

| Page | Function |
|---|---|
| **Overview** | Shows the collections, the recently added games, the tasks that need you, the latest rips and the archive health. |
| **Library** | Shows all games. Quick filters show the games that are not verified, not ripped or wanted. |
| **Add games** | Imports rips and scans. Has the download link of the PS1 Disc Tool. |
| **Play** | Has four tabs: **Players**, **Discs**, **Saves** and **Devices**. Refer to chapter 5. |
| **Settings** | Has four tabs: **Sources**, **Emulation files**, **Safety** and **General**. |

## 3.2 Import a game

One folder or one zip file contains one edition of a game. The vault accepts these files:

- `.cue` and `.bin` files (one or more tracks, one or more BIN files)
- `.chd` files
- `.sbi` files
- Scans from a flatbed scanner, with any name (refer to 3.6)
- Other images, with names that start with `front`, `cover`, `back`, `spine`, `cd`, `disc`, `bottom`, `inlay` or `booklet`
- A booklet PDF, or booklet pages in a folder with the name `booklet`

When the names of the scans contain a serial, for example `SLES03191-0001.png`, the vault puts the scans in the edition with that serial. If the vault has no edition with that serial, it makes one from the Redump list.

For a game with more than one disc, put `(Disc 1)`, `(Disc 2)` and so on in the names of the CUE files.

When you import a new rip of a disc that is already in the vault, the vault compares the two rips:

- If all tracks are the same, the vault keeps the rip that it has.
- If only the data track is the same, the vault keeps the better rip. A rip that Redump verifies is better. Then the rip with more tracks that match Redump is better. The other rip goes to the bin (refer to 3.11).

The vault does not import Synology folders (`@eaDir`, `#recycle`) and links. An archive that unpacks to more than 20 GB, or to more space than is free, is not unpacked.

To import from the inbox folder:

1. Copy the folders or zip files to the `inbox` folder on the NAS.
2. Open **Add games**.
3. Click **Import all**.

To import from your computer:

1. Open **Add games**.
2. Drag the folders or zip files on to the page.

NOTE: The PS1 Disc Tool sends rips to the vault automatically. Refer to chapter 4.

### 3.2.1 Add a game without files

Use this procedure for a game that you have but did not rip yet, or for a game that you want to get.

1. In the **Library**, click the add button (+).
2. In **Serial**, type the serial from the case or the disc, for example `SCES-03235`.
3. Make sure that the title in the result box is the correct game. If it is not correct, examine the serial.
4. If you do not have the game yet, select **I don't have it yet, I'm looking for it**.
5. Click **Add game**.

The vault finds the serial in the Redump list and on PlayStation DataCenter. It fills in the title, the year, the genre, the developer and the publisher. You can change these values before you add the game. After you add the game, the vault gets the cover.

If the serial is already in the vault, the button changes to **Open it**. The vault does not add the same serial two times.

If the vault does not find the serial, fill in the fields manually.

## 3.3 Verification against Redump

After an import, the vault calculates the CRC-32, MD5 and SHA-1 of each track. It compares the SHA-1 of each track with the Redump entry of the disc. Only the tracks that are in that entry show **Match**.

To get a new Redump list:

1. Open **Settings** > **Sources**.
2. Click **Update from redump.org**.

When the list changes, the vault checks all discs again.

## 3.4 Alignment of music tracks with Redump

Some drives give music tracks that start some samples too early or too late. Some drives also move by a different number of samples at each track. The data in the track is correct, but its checksum does not agree with Redump.

The vault corrects this automatically:

1. It finds the Redump entry of the disc. If no track agrees, it uses the serial and the total length of the disc.
2. For each music track, it finds the shift (up to 5,880 samples in each direction) that gives the Redump checksum.
3. It writes new tracks with the shifts and the Redump track boundaries.
4. It compares the SHA-1 of each new track with Redump.
5. If more tracks agree than before, it keeps the new tracks.

The vault does this in three conditions:

- After each import of a disc that is not bit-perfect.
- One time for all discs, after the update to version 0.9.3.
- When you click **Line up with Redump** in the disc check panel of a game.

If the result is bit-perfect, the vault deletes the old files. If not, the vault keeps the old files in the folder `unaligned` of the rip.

NOTE: If a music track does not agree at any shift, the drive did not read it correctly. Clean the disc and rip it again.

## 3.5 Game data from PlayStation DataCenter

After each import, the vault looks up the serial on psxdatacenter.com. It adds the empty fields: title, developer, publisher, year, genre, languages, description and number of players. It also gets the covers, the disc print and screenshots.

- Your own scans always replace the covers from the web.
- To look up all games, open **Settings** > **Sources** and click **Look up all**.

## 3.6 Scans and booklets

### 3.6.1 Scan settings

Use these settings on the flatbed scanner (for example the Epson Perfection V39):

- Resolution: 600 dpi
- Colour: 24-bit colour
- File type: PNG or TIFF
- Image corrections: off (no automatic colour, no unsharp mask, no descreening)
- Put one item on the glass for each scan. Keep the item approximately 1 cm from the edges of the glass.
- Remove the staples from the booklet. Scan each side of each sheet.
- Use the serial and a sequence number as file name, for example `SLES03191-0001.png`.

### 3.6.2 Upload scans

1. Open the game, or open **Add games**.
2. Drag the scans, or the folder with the scans, on to the page. The vault keeps the folders: two files with the same name in different folders stay two files.

The vault does these steps for each flatbed scan:

1. It finds the item on the glass. It ignores dust, hairs, shadows and the line at the edge of the glass, also when such a line touches the item. Only shapes that are larger than 2 cm by 1 cm count. For cream booklet paper, it finds the edge of the paper by its colour, because the edge is almost not visible against the white lid.
2. It measures the item and identifies it:

   | Shape and size | Identification |
   |---|---|
   | Square, approximately 12 × 12 cm | Front |
   | Rectangle, approximately 16.5 × 12.4 cm | Back |
   | Rectangle, approximately 24 × 12 cm | Booklet sheet |
   | Circle, approximately 12 cm | Disc (the printed side) |

   The vault does not identify the bottom of a disc. If you scan one, set it to **Disc bottom** manually with **Change**.

3. It straightens the item and crops it. At full resolution, it removes a thin strip of the white lid along the edges (0.8 mm at most).
4. It turns the item upright. For a front, it uses the black PlayStation band: at the bottom on PAL fronts, on the left on US fronts. For other items, and for fronts without this band, it uses text recognition.
5. For a disc, it finds the centre hole. The cut-out is a circle with a radius of 6.0 cm around the hole. A shadow or a line next to the disc does not move it. If the vault cannot find the hole, it uses the outline of the disc. Then it finds the PlayStation logo block and makes the print level. The edges of the block give the angle. The large symbol in the block is above the word PlayStation, and this gives the top. If the disc has no logo block, the vault finds the angle where the most text is readable.
6. For booklet sheets, it cuts each sheet into two pages. It reads the page numbers and puts the pages in sequence. On a sheet side, the left page has an even number, and the sum of the two numbers is the number of pages plus 1. If a page number is not readable, the vault uses the sequence of the scans. The job then shows a warning: examine the page order. If the vault reads a page number that is higher than the number of pages of the sheets, a sheet is possibly missing. The job also shows a warning for this.
7. If there is no front scan, the first page of the booklet becomes the front.
8. Pages without colour become grey in the booklet PDF. The original scans keep their colour.

The vault does not change the colours of a scan. The vault keeps the original file of each scan.

NOTE: The processing takes approximately 10 seconds for each scan. A booklet of 16 sheets takes approximately 3 minutes. The job shows the progress.

### 3.6.3 Examine the scans

When the vault is not sure about a scan, **N to check** shows next to **Scans** on the game page.

1. Click **Check** or **N to check**.
2. For each scan, do one of these steps:
   - To turn a scan, click the left or right turn button.
   - To move a booklet page, click the left or right arrow.
   - To change the angle of a disc, click **Turn**. Grab the disc with the mouse or the trackpad and turn it until the print is level with the line. The disc turns while you move. You can also use the buttons (0.5° and 90°), the arrow keys (0.5°, with Shift 5°) or type the angle. Click **Save**.
   - If the scan is correct, click the tick.
3. Close the check screen.

The vault makes the scan again from the original after each change. After a change to the booklet, the vault makes the booklet PDF again in the background, approximately 2 seconds after your last change. The vault does one change to a scan at a time. The images get a new address after each change, so your browser, the phone app and the console show the new image.

To process all scans again from the stored originals, click **Process all scans again** at the top of the check screen. Use this after an update of the scan processing. You do not have to scan or upload again. The vault measures, straightens and turns the front, the back and the discs again, and makes the booklet pages again. A turn or a disc angle that you set on the check screen stays. If **Make the booklet again** fails, the old pages and the original sheet scans stay as they were.

### 3.6.4 Reader text of the booklet

The Android app can show a text version of the booklet in ASD-STE100. You write or get this text as a Markdown file. Start each page with a heading line such as `## Page 3: Contents`.

1. Open the game.
2. In the **Booklet** panel, click **Add text**.
3. Select the `.md` file.

The vault keeps this text only in its database. The text is not in the source code of the vault.

## 3.7 Barcodes

Each edition can have more than one barcode. The vault gets barcodes from three sources:

| Source | Label on the game page | Description |
|---|---|---|
| Your back scan | **your box** | The vault reads the barcode from the image. This barcode becomes the barcode of the edition. |
| You | **added by you** | You add the barcode on the game page or with the Android app. |
| PlayStation DataCenter and redump.org | **DataCenter**, **Redump**, or **other edition** | The vault gets the barcodes by serial. When the edition has a barcode from your box, the others show as **other edition**. |

If the barcode on your scan is not on Redump or PlayStation DataCenter, the game page shows a notice. Examine the barcode.

To change the barcodes manually:

1. Open the game.
2. In the barcode row, click the edit button.
3. Add or remove the barcodes.
4. Save.

## 3.8 Condition of a game

1. Open the game.
2. In the **Condition** panel, select a condition for **Disc**, **Case** and **Booklet**.

The scale is **Mint**, **Very good**, **Good**, **Fair**, **Poor** and **Missing**.

| Condition | Description |
|---|---|
| **Mint** | No marks. |
| **Very good** | Very small marks only. |
| **Good** | Light scratches or wear. No damage. |
| **Fair** | Damage that does not stop the use. Examples are a crack in the lid, a crease in the booklet or unreadable sectors. |
| **Poor** | Damage that stops correct use or that will get worse. |
| **Missing** | You do not have this part. For example, the booklet is not in the case. |

NOTE: Write the cause of a **Fair** or **Poor** condition in the notes of the game.

**Case origin** tells if the case is the original case:

| Case origin | Description |
|---|---|
| **Original** | The case and the black tray are original. |
| **New case, original tray** | The clear case is a replacement. The black tray with the PlayStation logo is original. |
| **Replacement** | The case and the tray are replacements. |

The **Case** condition is about wear. **Case origin** is about the parts. Set the two values independently. The vault cannot find the case origin from the scans.

## 3.9 Downloads

On the game page, you can download each edition in three formats.

| Format | Use |
|---|---|
| **Disc** (BIN/CUE and SBI) | Burn a new disc. Use with all emulators. |
| **PSP** (EBOOT.PBP) | Play on a PSP. The vault makes the file when you ask for it. |
| **DuckStation** (CHD, and M3U for more than one disc) | Play in DuckStation. The vault makes the file when you ask for it. |

## 3.10 Integrity check

1. Open **Settings** > **Safety**.
2. Click **Verify all discs**.

The vault reads all disc files again and compares them with the stored checksums. The result shows on the same page.

## 3.11 Bin and database copies

- When you delete a game or an edition, its rips, scans and saves go to the bin, the folder `data/trash` on the NAS. The vault empties the bin after 30 days. To get a file back, copy it from `data/trash` before that time.
- Before each deletion, the vault makes a copy of its database in `data/backups`.
- The vault also makes a copy of its database each day. It keeps the newest 14 copies of each type.
- To download a copy of the database now, open **Settings** > **General** and click **Download a copy now**.

CAUTION: The bin and the database copies are on the same NAS. They do not replace a backup of the NAS.
