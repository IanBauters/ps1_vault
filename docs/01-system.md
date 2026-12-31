# 1. System description

## 1.1 Purpose

PS1 Vault keeps exact copies of PlayStation (PS1) discs that you own. It also keeps the scans, the booklets and the condition of each game. You can play the copies on a disc console, in DuckStation or on a PSP. You can also burn a new disc from a copy.

## 1.2 Components

The system has five components.

| Component | Where it runs | Function |
|---|---|---|
| Vault | Docker container on a Synology NAS | Keeps the library, the disc copies and the scans. Has a web interface on port 8095. |
| PS1 Disc Tool | Mac (macOS 13 or later) | Rips discs to BIN/CUE files and sends them to the vault. Burns discs. |
| Disc console | Raspberry Pi 3B or later | Starts a game when you put an NFC mini disc on the reader. |
| Android app | Android phone | Shows the library. Scans case barcodes. Keeps a wanted list. |
| GitHub Actions | GitHub | Builds and publishes all components. |

## 1.3 Data flow

1. The PS1 Disc Tool reads a disc with redumper and writes BIN/CUE files.
2. The PS1 Disc Tool sends the files to the vault.
3. The vault calculates a checksum for each track. It compares the checksums with the Redump list.
4. If the music tracks do not agree, the vault tries to align them with Redump (refer to 3.4).
5. The vault gets the game data, covers and barcodes from PlayStation DataCenter and redump.org.
6. The disc console asks the vault for a game when you put a mini disc on the reader. The vault makes a CHD file. The console keeps a copy on its SD card.
7. The Android app reads the library from the vault. The app can add barcodes and wanted games.

## 1.4 Verification states

The vault shows one of these states for each disc.

| State | Description |
|---|---|
| **Bit-perfect** | All tracks are identical to the Redump entry. |
| **Data verified** | All data tracks are identical to Redump. One or more music tracks are different. The game plays correctly. |
| **Unverified** | The data track is different from Redump, or Redump does not know the disc. |

For each track, the disc check panel shows **Match** or **Differs**.

## 1.5 Drives

The quality of a rip depends on the drive.

- The vault and the PS1 Disc Tool work with all USB CD and DVD drives.
- A drive that redumper fully supports gives the best result. Examples are some Plextor, LG and ASUS models.
- redumper has a list of drives and their firmware. For a drive in this list, the PS1 Disc Tool uses the settings from the list (refer to 4.10).
- The Plextor PX-S88T with firmware G106 reads in Plextor mode. With firmware 1.06, it reads as a generic drive with a read offset of +98.
- A generic drive (for example the Pioneer BDR-XS07U) reads data tracks correctly. Its music tracks can start some samples too early or too late. The vault corrects this when it can (refer to 3.4).
