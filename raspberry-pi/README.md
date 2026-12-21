# Campus Motion — Garmin FIT collector (Raspberry Pi)

**Status:** Stages 1–2 implemented and tested (December 2026). This folder documents the Raspberry Pi proof of concept, not the Campus Motion API implementation.

The collector retrieves `.fit` activity files from a **Garmin Forerunner 55** over USB and stores verified local copies on a **Raspberry Pi 4**. A separate systemd timer synchronizes them to a Mac via Wi-Fi, SSH, and `rsync`. Local import does not depend on the Mac being available.

## Architecture

```text
Garmin Forerunner 55 (USB mass storage; GARMIN/Activity/*.fit)
      |
      v
Raspberry Pi 4: campusmotion-import.timer -> campusmotion-import
      | read FIT; SHA-256 deduplication and copy verification
      v
/home/pi/campusmotion/fit_files/
      |
      v
campusmotion-sync.timer -> sync_to_mac.sh
      | rsync over SSH (retry on a future timer run)
      v
Mac: ~/CampusMotion/fit_files/
```

**This is a post-activity import system, not live Garmin telemetry.** Connect the Garmin over USB after recording an activity.

## Hardware used for validation

- Raspberry Pi 4 running Raspberry Pi OS Lite (64-bit), Python 3, systemd, and rsync.
- Garmin Forerunner 55, USB ID `091e:12e6`, VFAT storage labeled `GARMIN`.
- Pi and Mac connected to the same iPhone Wi-Fi hotspot; access to Pi by `ssh pi@campusmotion.local`.
- Mac Remote Login enabled, with a dedicated Pi SSH key authorized on the Mac.
- Pi rsync 3.x and macOS openrsync compatibility through `--protocol=29`.

## Repository files

```text
raspberry-pi/
├── README.md
├── docs/
│   └── architecture-and-roadmap.md
├── scripts/
│   ├── import_fit.py
│   ├── campusmotion-import
│   └── sync_to_mac.sh
└── systemd/
    ├── campusmotion-import.service
    ├── campusmotion-import.timer
    ├── campusmotion-sync.service
    └── campusmotion-sync.timer
```

The scripts and units are reconstructed from the seven actual Raspberry Pi files shared on December 9, 2026. The terminal paste contained Markdown escapes; compare against the live Pi before any redeployment or editing.

## Paths and behavior

| Purpose | Prototype path |
| --- | --- |
| Garmin device | `/dev/disk/by-label/GARMIN` (often resolves to `/dev/sda`) |
| Garmin OS mount | Often `/media/pi/GARMIN` |
| Helper-owned read-only mount | `/mnt/campusmotion-garmin` |
| FIT source | `<mountpoint>/GARMIN/Activity/*.fit` |
| Pi destination | `/home/pi/campusmotion/fit_files/` |
| Mac destination | `/Users/bogdankulyk/CampusMotion/fit_files/` |

The Python importer computes SHA-256 hashes of local and incoming files, skips identical content, and checks each copied file's hash. If a filename already exists with different contents, it appends a short checksum suffix. The Garmin originals are not intentionally modified.

The mount helper uses an existing OS mount if present. Only when it mounts the Garmin itself does it specify `-o ro`, and only then does it automatically unmount on exit. **Do not assume existing OS mounts are read-only.**

The sync script uses `rsync -ac --protocol=29` over SSH with a dedicated key. It never deletes original or destination FIT files. If Mac is offline, local copies remain and the next run retries.

## Operating the Pi

Run these commands **on the Raspberry Pi**, not in the Mac terminal outside SSH:

```bash
systemctl is-active campusmotion-import.timer
systemctl is-active campusmotion-sync.timer
sudo journalctl -u campusmotion-import.service -n 40 --no-pager
sudo journalctl -u campusmotion-sync.service -n 40 --no-pager
lsblk -o NAME,LABEL,MOUNTPOINTS
ls -lh /home/pi/campusmotion/fit_files/
```

The import timer runs after 30 s from boot, then roughly 15 s after each completed run; sync begins after 45 s, then roughly every 30 s following completed runs. Failed syncs retry on later timer activations.

### Safe unplug and shutdown

```bash
sudo systemctl stop campusmotion-import.timer
systemctl is-active campusmotion-import.service
lsblk -o NAME,LABEL,MOUNTPOINTS
```

Wait for `campusmotion-import.service` to report `inactive`. If the watch is still mounted, unmount **the actual location** shown by `lsblk`, e.g. `sudo umount /media/pi/GARMIN` or `sudo umount /mnt/campusmotion-garmin`. Disconnect the watch only once unmount succeeds or no mount point remains.

To remove power from the Pi safely:

```bash
sudo systemctl stop campusmotion-sync.timer
systemctl is-active campusmotion-sync.service
sudo shutdown -h now
```

Wait for the sync service to finish before shutdown and allow Linux to halt before disconnecting the power bank. Timers that are stopped but still enabled will start again on the next boot.

## Reproducing the prototype on another Pi

These are reference implementation files, **not an installer**. They assume the `pi` Linux account, an initialized Pi OS, a reachable Mac, required packages and SSH trust. Never commit private SSH keys, tokens or activity datasets.

1. Create `/home/pi/campusmotion/fit_files/` (owned by `pi`) and `/mnt/campusmotion-garmin`.
2. Install `scripts/import_fit.py` and `scripts/sync_to_mac.sh` to `/home/pi/campusmotion/`, and install the executable `scripts/campusmotion-import` at `/usr/local/sbin/campusmotion-import`. Its `#!/bin/bash` must be on the very first line.
3. Configure the Mac username, hostname, output directory, SSH key, and compatible rsync command in `sync_to_mac.sh`. These values are developer-machine-specific.
4. Copy `systemd/*` to `/etc/systemd/system/`; run `sudo systemctl daemon-reload`.
5. Test scripts and file hashes manually, then enable timers with `sudo systemctl enable --now campusmotion-import.timer campusmotion-sync.timer`.
6. Examine journal logs and confirm that repeated imports do not duplicate FIT data.

## Validated results and caveats

- Successful automatic Garmin imports, SHA-256 duplicate detection, and Pi-to-Mac synchronization in December 2026.
- A Mac/network outage was tested: the Pi retained local files and synced successfully after reconnection.
- Current import writes directly to the final `.fit` name. Interrupted copying can leave a partial local file. Future version: temporary file, verified hash, atomic rename.
- No direct Campus Motion server upload, automatic safe-to-unplug LED, or managed battery shutdown yet.
- FIT files may contain sensitive GPS and biometric information. Protect local storage and obtain participant consent before using real data.

See [Architecture and roadmap](docs/architecture-and-roadmap.md) for the technical decisions and upcoming work.
