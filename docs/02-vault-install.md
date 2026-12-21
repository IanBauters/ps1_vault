# 2. Vault: installation and maintenance

## 2.1 Requirements

- A Synology NAS with Container Manager (Docker).
- Access to DSM as an administrator.
- A free network port. The default port is 8095.
- Approximately 700 MB of free disk space for each disc, plus the scans.

## 2.2 Install the vault

CAUTION: Do not forward the vault port to the internet. Use the vault on your home network or through a VPN only.

1. On the NAS, open **Control Panel** > **Task Scheduler**.
2. Click **Create** > **Triggered Task** > **User-defined script**.
3. In **User**, select `root`.
4. Paste the contents of `nas/install.sh` into **Run command**.
5. Change the value of `PASSWORD` to a strong password.
6. Click **OK**.
7. Select the task and click **Run**.
8. Open `http://<NAS address>:8095` in a web browser.
9. Sign in with the password from step 5.

NOTE: The script keeps your data. You can run it again at any time.

## 2.3 First configuration

1. Open **Settings** > **Sources**.
2. Click **Update from redump.org** to get the Redump list.
3. Open **Settings** > **Emulation files**.
4. Upload the PSP loader files (`EBOOT.PBP` from a PS1 Classic that you own, and `PGD.BIN`).
5. Upload the PS1 BIOS files for the disc console.

NOTE: Sony owns the loader files and the BIOS files. The vault does not include them.

## 2.4 Update the vault

Each push to the `main` branch builds a new image. There are two procedures to update.

Procedure A (automatic):

1. Make sure that Watchtower runs on the NAS.
2. Wait. Watchtower installs the new image.

Procedure B (manual):

1. Open **Task Scheduler** on the NAS.
2. Select the vault task.
3. Click **Run**.

When the vault starts after an update, it does the one-time tasks of that version. Examples are a new check of all tracks, or new barcodes. These tasks show on the **Overview** page.

## 2.5 Folders

All data is in `/volume1/docker/ps1_vault`.

| Folder or file | Contents |
|---|---|
| `data/masters` | The disc copies (BIN/CUE). |
| `data/masters/<game>/unaligned` | The original files of a rip that the vault aligned but that is not bit-perfect. |
| `data/scans` | The scans and the booklet PDF of each edition. |
| `data/cache` | CHD and PSP files. The vault makes them again when necessary. |
| `data/system` | The PSP loader files and the BIOS files. |
| `data/saves` | Memory card saves and save states of the disc console. |
| `data/vault.db` | The database. |
| `inbox` | Folders and zip files that you want to import. |

## 2.6 Back up the vault

CAUTION: Stop the vault before you copy `data/vault.db` manually. A copy of an open database can be damaged.

1. In Hyper Backup, select the folder `/volume1/docker/ps1_vault/data`.
2. Exclude the folders `data/cache` and `data/tmp`.
3. Start the backup.

## 2.7 Restore the vault

1. Stop the vault container.
2. Put the backup of the `data` folder back in `/volume1/docker/ps1_vault`.
3. Run the install task again (refer to 2.2, step 7).

## 2.8 Problems and corrective actions

| Problem | Possible cause | Action |
|---|---|---|
| The web page does not open. | The container does not run. | In Container Manager, start `ps1_vault`. Examine its log. |
| The sign-in page refuses the password. | After 5 incorrect passwords, the vault locks the sign-in for a period. The period increases to a maximum of 15 minutes. | Wait for the period to end, then try again. |
| A job stays in the list with status "failed". | Refer to the message of the job. | Correct the cause, then start the job again. |
| The vault shows "Unverified" for a good rip. | The Redump list is old. | Click **Update from redump.org** in **Settings** > **Sources**. |
