# 4. PS1 Disc Tool (Mac)

## 4.1 Description

The PS1 Disc Tool rips PS1 discs with redumper and burns BIN/CUE files with cdrdao. Both programs are inside the app. The app can send each rip to the vault.

Requirements:

- A Mac with macOS 13 or later.
- A USB CD or DVD drive.

## 4.2 Install the app

1. Open the vault.
2. Open **Add games**.
3. Click **Download for Mac**.
4. Open the file `PS1-Disc-Tool.pkg`.
5. Follow the instructions of the installer.

NOTE: The download link always gives the latest version.

## 4.3 Link the app to the vault

1. In the app, click **Vault**.
2. Type the address of the vault and a name for this Mac.
3. Click **Link**.
4. The app shows a code.
5. In the vault, open **Play** > **Devices**.
6. Click **Add device** and type the code.

The app keeps its key in the macOS keychain. Refer to chapter 7.

## 4.4 Rip a disc

CAUTION: Do not disconnect the drive during a rip. The rip will stop and you must start it again.

1. Put the disc in the drive.
2. Make sure that the app shows the drive and **CD-ROM in the drive**.
3. Keep the **Name** field empty. The app then uses the name of the game.
4. Select the **Save in** folder.
5. Select **Send to the vault when done** to send the rip to the vault.
6. Select **Then remove it from this Mac, if the vault verified it** to delete bit-perfect rips from the Mac.
7. Click **Rip disc**.

A rip takes approximately 10 to 40 minutes. When the rip is complete, the app shows the result and the checksum of each track.

## 4.5 Unreadable sectors

If the drive cannot read some sectors, the app shows **Unfinished rip**. The app keeps all sectors that it read.

1. Remove the disc.
2. Clean the disc with a soft cloth. Wipe in straight lines from the centre to the edge.
3. Put the disc in the drive again.
4. Click **Retry bad sectors**.

The app reads only the sectors that failed, at a low speed and with 100 tries for each sector.

If sectors stay unreadable, you have three options:

- Rip the disc with a different drive.
- Click **Finish anyway**. The app fills the unreadable sectors with zeros. The game can stop at those sectors.
- Click **Forget it**. The app deletes the unfinished rip from its list. The files stay on the Mac.

## 4.6 Reports

1. Click **Copy report** or **Save report to Desktop**.
2. The report contains the app version, the drive, the drive mode, the result, the checksums and the full log.
3. The line **redumper used** shows the drive settings from the log of redumper. The line **Drive check** shows the result of the check in 4.10.

The log of the current rip shows when you click **Show log**. The log opens automatically when a rip fails.

## 4.7 Test a drive

1. Put a disc in the drive.
2. Click **Test drive**.
3. The app shows which read commands the drive accepts.

## 4.8 Burn a disc

CAUTION: Use a CD-R. Do not burn on a disc that has data that you want to keep.

1. Click **Burn**.
2. Click **From the vault** to select a game in the vault, or click **Choose file** to select a CUE file.
3. Put a blank CD-R in the drive.
4. To do a test, select **Test only**. The drive then does not write on the disc.
5. Select **Read the disc back afterwards and compare it** to check the new disc.
6. Click **Burn**.

## 4.9 Problems and corrective actions

| Problem | Possible cause | Action |
|---|---|---|
| The app shows **No drive found**. | The drive is not connected or has no power. | Connect the drive. Use the power supply of the drive, if it has one. |
| The vault shows **Data verified** and not **Bit-perfect**. | The drive did not read the music tracks at the correct position. | The vault aligns the tracks automatically. Refer to 3.4. |
| Music tracks show **Differs** after the alignment. | The drive did not read these tracks correctly. | Clean the disc. Rip it again, or use a better drive. |
| The window is too small for all the controls. | The window size. | Scroll the window. The drive line stays at the top. |
| The rip ends with "redumper didn't read the drive as expected". | redumper used different drive settings. Refer to 4.10. | Save the report. Look at the lines **Drive mode**, **redumper used** and **Drive check**. |
| The drive line shows **generic** for a Plextor drive. | The firmware of the drive is not in the list of redumper. | Look at the firmware version under the drive name. Refer to 4.10. |

## 4.10 Drive modes

The app selects how redumper reads the drive. The line under the drive name shows the firmware and the mode.

| Mode | When | What redumper does |
|---|---|---|
| **redumper's own settings for this drive** | The drive and its firmware are in the list of redumper. | redumper uses the settings from its list. The app adds no settings. |
| **Settings for this model** | The model is known, but the firmware is not in the list. At this time, this applies only to the Plextor PX-S88T. | The app gives the settings of the model to redumper. For the PX-S88T: read offset +98, read method D8, sector order DATA_SUB. |
| **Generic** | The drive is not in the list. An example is the Pioneer BDR-XS07U. | redumper finds the sector order at each rip. |

After the first rip, the line also shows the settings that redumper used, for example "last rip: Generic, offset +98, D8, DATA_SUB".

After each rip, the app compares the settings that redumper used with the mode:

- In the mode of the list, redumper must find the drive and its firmware in the list.
- In the mode of the model, the type, the read method and the sector order must be the same.
- If the read offset of the model is known, the read offset must be the same in all modes.

If a check fails, the app keeps the rip on the Mac. The app does not send the rip to the vault. The result and the report show the difference.

### Plextor PX-S88T firmware

| Firmware | Mode | Result |
|---|---|---|
| 1.05 | Settings for this model | Correct rips. No Plextor functions. |
| 1.06 | redumper's own settings (generic) | Correct rips. No Plextor functions. |
| G106 | redumper's own settings (Plextor) | The drive reports read errors and reads the lead-in and the lead-out. This gives the best rips. |

Firmware 1.06 is an update from Plextor. G106 is a patch of 1.06 from the Redump community.

CAUTION: An incorrect firmware file or an interrupted update can cause permanent damage to the drive. Use only a firmware file for your model.

NOTE: The vault aligns music tracks only if a rip is not bit-perfect (refer to 3.4). A rip in Plextor mode that agrees with Redump does not need an alignment.
