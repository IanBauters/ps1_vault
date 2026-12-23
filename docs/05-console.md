# 5. Disc console (Raspberry Pi)

## 5.1 Description

The disc console is a Raspberry Pi below the TV. When you put a mini disc on the NFC reader, the console starts the game of that disc. The console uses RetroArch with the PCSX ReARMed core. Each player has their own saves. Each player can have a daily time limit.

## 5.2 Equipment

| Item | Quantity |
|---|---|
| Raspberry Pi 3B or later, with a power supply of the correct power output | 1 |
| microSD card, 16 GB or more | 1 |
| PN532 NFC module (V3) | 1 |
| Female-to-female jumper wires | 4 |
| NTAG215 NFC tags, 25 mm | 1 for each game and 1 for each player |
| USB game controller | 1 or more |
| A4 sticker paper | As necessary |

CAUTION: Use a power supply with the correct power output for the Raspberry Pi. A weak power supply causes restarts during a game.

## 5.3 Connect the NFC reader

CAUTION: Disconnect the power from the Raspberry Pi before you connect the wires.

1. Set the two switches on the PN532 to OFF. This selects UART.
2. Connect the wires as shown in the table.

| PN532 | Raspberry Pi |
|---|---|
| VCC | Pin 1 (3.3 V) |
| GND | Pin 6 |
| TXD | Pin 10 (GPIO 15, RXD) |
| RXD | Pin 8 (GPIO 14, TXD) |

NOTE: To use I2C, set switch 1 to ON and switch 2 to OFF. Connect SDA to pin 3 and SCL to pin 5. Set `reader=i2c` in `ps1console.txt`.

## 5.4 Install the console software

1. Download `ps1-console.img.xz` from the latest release on GitHub.
2. Open Raspberry Pi Imager.
3. Click **Choose OS** > **Use custom** and select the image.
4. Write the image to the microSD card.
5. On your computer, open the partition `bootfs` of the card.
6. Open the file `ps1console.txt`.
7. Type the address of the vault in `vault_url`.
8. Type the name of your Wi-Fi network in `wifi_name`.
9. Type the Wi-Fi password in `wifi_password`.
10. Save the file and eject the card.
11. Put the card in the Raspberry Pi.
12. Connect the TV and the power.
13. The TV shows a code with six digits.
14. In the vault, open **Play** > **Devices**.
15. Click **Add device** and type the code.

NOTE: The console removes the Wi-Fi password from `ps1console.txt` after it uses it.

If the console cannot connect to Wi-Fi, it starts its own network with the name **PS1 Console Setup**. The TV then shows a QR code.

1. Scan the QR code with your phone.
2. Select your home Wi-Fi network.
3. Type the vault address on the page.

## 5.5 Settings of the console

The console has its own page at `http://ps1console.local`.

1. Open the page.
2. Click **Change settings**.
3. The TV shows a code.
4. Type the code on the page.
5. Change the Wi-Fi, the vault address or the reader type.

## 5.6 Make the mini discs

1. In the vault, open **Play** > **Discs**.
2. Download the model of the mini disc.
3. Print the model with the flat side up. Supports are not necessary.
4. Put an NFC tag in the pocket below the disc. Use a drop of glue.
5. Select the games and print their labels at 100 % on sticker paper.
6. Cut along the grey line and attach the label.
7. Put the new disc on the console.
8. In **Play** > **Discs**, the disc shows as a new tag.
9. Link the tag to a game, or to a player.

## 5.7 Players and time limits

1. Open **Play** > **Players**.
2. Add each person who plays.
3. Set a daily time limit in minutes, if necessary.
4. Link a player token (a mini disc) to each player.

To give extra time for one day, use the extra time control of the player in **Play** > **Players**.

To play as a player, put the player token on the console before the game disc.

## 5.8 Saves

The vault keeps the memory card saves and the last save state of each player and each game. It also keeps the previous version of each save.

- When you remove the disc, the console saves the game.
- When you put the disc back, the game continues from that point.
- You can download each memory card from **Play** > **Saves** and use it in DuckStation.
- If the console cannot send a save to the vault (for example, the Wi-Fi is off), it keeps the save. It sends the save again every minute, and before the next game. The save of the vault does not replace a save that the vault does not have yet.
- When a save is deleted in the vault, the console moves its copy aside (the name ends in `.removed-` and a time). It does not delete it.

## 5.9 Games on the SD card

The first time you play a game, the vault makes a CHD file. The console copies it to the SD card. The vault makes CHD files for the console before other jobs. If the CHD file is not ready after 20 minutes, or the job fails, the TV shows a message. Put the disc on the reader again to try again. When the card is full, the console deletes the games that you played longest ago. The games stay in the vault.

## 5.10 Sony intro at power-on

When the console starts, it plays the Sony diamond and its chime one time. The BIOS of the console makes the picture and the sound. The intro takes approximately 8 seconds. Then the TV shows the disc screen.

- The console uses the BIOS that you uploaded to the vault. The console software does not contain the intro.
- The core of the emulator starts the BIOS only with a disc. For the intro, the console makes a small disc image of its own. The image has a program that only waits.
- The intro plays only one time after each power-on. It does not play after a game or after a software update.
- If the console has no BIOS, it does not play the intro.
- If you put a disc on the reader during the intro, the game starts after the intro.

To switch the intro on or off:

1. In the vault, open **Play** > **Devices**.
2. In **Sony intro at power-on**, select **On** or **Off**.

The new setting applies at the next power-on.

## 5.11 Power loss and updates

- The system partitions of the card are read-only. A power loss does not damage them.
- The settings, the games and the updates are on a separate data partition.
- When the vault gets a new version, the console updates itself when it is not in use.
- The console installs only updates with a valid signature. Refer to chapter 7.
- From image 0.5.2: an update can stop within one minute at three starts in sequence. Then the console moves it to `/data/app.bad` and starts the version of the image. The next update from the vault installs again.
- From image 0.5.2: the console asks for its network address with the address of its network card. Two consoles from the same image get different addresses.
- The console writes its power state to the SD card when it changes, and else every 5 minutes. The time of a sudden stop is correct to 5 minutes.
- The Wi-Fi country comes from `wifi_country` in `ps1console.txt` (default `BE`).

## 5.12 Offline mode

The console can play without the vault, for example at another house. It plays the games that are on its SD card.

To prepare the console:

1. At home, in the vault, open **Play** > **Devices**.
2. Next to the console, click **Copy all games**. The button changes to **Keeps all games**.
3. Wait until the line under the console shows **All N games are on the console**. The console copies the games when nobody plays. A game of 500 MB takes approximately one minute.

NOTE: Without **Copy all games**, the console has only the games that you played on it.

How it works:

- At each check-in, the console keeps a copy of the tags, the players, the time limits and the settings on the SD card.
- Without the vault, the TV shows a small line at the bottom: **No connection to the vault: games on this console play as usual**.
- The console counts the play time itself. The time limits apply as usual. When the vault answers again, the console sends the play time and the saves. The vault counts each session one time only.
- A game that is not on the SD card shows **This game is not on the console yet**.
- A new tag that the console does not know shows **This disc is not known on the console**. Link it in the vault when the console is online again.
- When the console starts and finds no known Wi-Fi, it plays from its copy. The TV shows the name and the password of its setup network. Join that network with your phone to set up the Wi-Fi of the other house.
- With **Keeps all games**, the console does not remove these games to make room. If the SD card is too small, the line under the console shows how much space is necessary.

CAUTION: Without the internet, the console has no correct time after a power loss. It then uses the last time that it knew. The daily time limit can then start a day late.

## 5.13 Problems and corrective actions

| Problem | Possible cause | Action |
|---|---|---|
| The console restarts during a game. | The power supply is too weak. | Install a power supply with the correct power output. |
| The console does not read the discs. | The wires or the switches of the reader are incorrect. | Examine the wires and the switches (refer to 5.3). |
| The status page shows the reader, but **Last tag read** stays **—**. | The tag is too far from the antenna, or the reader gets too little power. | Hold the tag flat on the antenna side of the PN532. If the reader reads it there, put the tag nearer to the reader. Connect VCC to pin 2 (5 V) instead of pin 1. |
| After each start, the TV shows **The vault doesn't recognise this console**. | An old key is in `ps1console.txt` (console 0.5.0 and earlier). | Add the console again in the vault. Console 0.5.1 and later uses a key from `ps1console.txt` one time only and removes it from the file. |
| The TV shows a network error. | The Wi-Fi connection is lost. | The console tries to connect again automatically. If the error stays, examine the router. |
| The console does not play the intro at power-on. | The intro is off, or the console has no BIOS. | In **Play** > **Devices**, set **Sony intro at power-on** to **On**. Upload a BIOS in **Settings** > **Emulation files**. |
| You must see the version, the network or the reader on the TV. | - | Edit the player in **Play** > **Players**. Set **Technical details on the TV** to **Show**. |
