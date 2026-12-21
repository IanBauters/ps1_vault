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
- Scans, with names that start with `front`, `cover`, `back`, `spine`, `cd`, `disc`, `bottom`, `inlay` or `booklet`
- A booklet PDF, or booklet pages in a folder with the name `booklet`

For a game with more than one disc, put `(Disc 1)`, `(Disc 2)` and so on in the names of the CUE files.

To import from the inbox folder:

1. Copy the folders or zip files to the `inbox` folder on the NAS.
2. Open **Add games**.
3. Click **Import all**.

To import from your computer:

1. Open **Add games**.
2. Drag the folders or zip files on to the page.

NOTE: The PS1 Disc Tool sends rips to the vault automatically. Refer to chapter 4.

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

1. Open the game.
2. Upload the scans of the front, the back, the spine, the disc and the inlay.
3. Upload the booklet as a PDF or as images.

The vault crops scans with a plain background. It cuts out disc prints as a circle. It keeps the original file of each scan.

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

The scale is **Mint**, **Very good**, **Good**, **Fair** and **Poor**.

| Condition | Description |
|---|---|
| **Mint** | No marks. |
| **Very good** | Very small marks only. |
| **Good** | Light scratches or wear. No damage. |
| **Fair** | Damage that does not stop the use. Examples are a crack in the lid, a crease in the booklet or unreadable sectors. |
| **Poor** | Damage that stops correct use or that will get worse. |

NOTE: Write the cause of a **Fair** or **Poor** condition in the notes of the game.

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
