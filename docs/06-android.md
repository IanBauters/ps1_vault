# 6. Android app

## 6.1 Description

The PS1 Vault app shows your library on your phone. You can scan the barcode of a case to see if you have the game. You can also keep a list of the games that you want.

The app has three tabs: **Library**, **Scan** and **Wanted**.

The app keeps a copy of the library on the phone. The copy is available when the phone is not connected to your home network.

## 6.2 Install the app

1. On the phone, open `https://github.com/IanBauters/ps1_vault/releases/download/android/PS1-Vault.apk`.
2. Download the file.
3. Open the file and install the app.

NOTE: Android can ask for permission to install apps from this source. Give the permission to install this app.

## 6.3 Link the app to the vault

NOTE: The phone must be on the same network as the NAS. For a vault outside your home network, type an `https://` address: the app does not send its key without HTTPS to other addresses.

The app keeps its key encrypted with the Android Keystore.

1. Open the app.
2. Type the address of the vault, for example `10.0.0.105:8095`.
3. Tap **Link to my vault**.
4. The app shows a code.
5. In the vault, open **Play** > **Devices**.
6. Click **Add device** and type the code.

## 6.4 Library

The **Library** tab shows all games in the vault, with the cover and the verification state. Tap a game to see its details.

## 6.5 Scan a barcode

1. Tap **Scan**.
2. Hold the barcode on the back of the case in the frame.

The app shows the result:

- If the barcode is in the vault, the app shows the game.
- If the barcode is not in the vault, the app shows **Not in your vault**.

If you have the game but the vault does not know the barcode:

1. Tap **I have this**.
2. Select the game.
3. The vault adds the barcode to that edition.

If the case has no barcode, tap **No barcode? Search by title instead**.

The card of an edition shows its condition, for example "Disc good · Case good · new case, original tray · Booklet missing".

## 6.6 Read the booklet

When an edition has booklet scans or reader text, its card shows **Read the booklet**.

1. Open the game.
2. Tap **Read the booklet**.
3. Swipe to the left or right to turn the pages.

- Turn the phone to landscape to see two pages side by side, as in an open booklet.
- Pinch or double-tap to zoom. Double-tap again to go back to the full page.
- When the booklet has reader text, tap **Reader** to read the ASD-STE100 text of the page. Tap **Book** to go back to the scans.

The app keeps the booklet on the phone when you open it the first time. After that, you can read it without a connection to the vault.

## 6.7 Wanted list

1. Tap **Wanted**.
2. Tap **Add a game**.
3. Find the game and tap the heart.

To remove a game from the list, tap its heart again.

The wanted list is also in the vault, in the **Library** quick filter **Wanted**.
