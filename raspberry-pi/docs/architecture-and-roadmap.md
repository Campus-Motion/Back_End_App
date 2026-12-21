# Raspberry Pi FIT collector — Architecture and roadmap

This document describes the **currently validated Stages 1–2** and agreed future work. The [README](../README.md) contains setup and operational instructions.

## Current implementation

### Stage 1: Garmin → Raspberry Pi

- `campusmotion-import.timer`: `OnBootSec=30s`; `OnUnitInactiveSec=15s`; `AccuracySec=1s`.
- `campusmotion-import.service`: root `oneshot`, runs `/usr/local/sbin/campusmotion-import`, 120 s timeout.
- Shell helper: detects `/dev/disk/by-label/GARMIN`, reuses an existing mount if present, otherwise mounts read-only at `/mnt/campusmotion-garmin`. Its exit trap unmounts **only when it made the mount**.
- `import_fit.py` runs as `pi`, reads `<mountpoint>/GARMIN/Activity`, hashes FIT files, avoids duplicate content and verifies each copied file. It never intentionally deletes files from the Garmin.

### Stage 2: Raspberry Pi → Mac

- `campusmotion-sync.timer`: `OnBootSec=45s`, `OnUnitInactiveSec=30s`, `AccuracySec=1s`.
- `campusmotion-sync.service`: user `pi`, network-online ordering, 60 s timeout.
- `sync_to_mac.sh`: `rsync -ac --protocol=29` over SSH with dedicated ED25519 key, BatchMode, connection and I/O timeouts. Mac destination is outside the macOS Documents directory to avoid privacy-permission restrictions.
- The Mac may disappear from the Wi-Fi network: sync fails without deleting local FIT files, then succeeds on a later timer execution.

## Important limitations and design decisions

| Concern | Current state | Proposed change |
| --- | --- | --- |
| Mount options | Reuses an OS mount, possibly read-write | Controlled read-only Garmin mount |
| Automatic unmount | Only when shell helper mounted the watch | Safely unmount after verified local import even if OS mounted it |
| Repeated polling | Connected Garmin is checked every ~15 s | Avoid automatic remount loops in the same USB plug session |
| Interrupted copying | Direct copy into final `.fit` name | Temp file, verified copy, atomic rename, durable flush |
| Mac outage | Periodic retry; local files retained | Preserve this fallback during server rollout |
| Authentication | Dedicated SSH key for Mac only | Separate revocable device credentials for API |
| Privacy | Raw FIT files remain on Pi and Mac | Access control, encryption as appropriate, retention and participant consent |
| Physical status | No safe-unplug LED | Green only when Garmin is confirmed unmounted after successful import |
| Power | Manual safe shutdown | Battery shutdown and optional power-cut controller |

**Critical rule:** once relevant FIT files have been copied and verified *on the Pi*, unmount the Garmin immediately. Do **not** wait for transfer to Mac or Campus Motion server. A green "safe to unplug" indicator should mean locally copied **and unmounted**, not necessarily "delivered to server."

## Existing Campus Motion server

The connected repository `Campus-Motion/Back_End_App` uses **NestJS/TypeScript**, PostgreSQL, and JWT authentication. Findings from the December 2026 inspection of `main`:

- `POST /activities/import-fit` already accepts a multipart `file` of up to 10 MiB for authenticated users: [activities.controller.ts](../../api_v1/src/activities/activities.controller.ts).
- [fit-imports.service.ts](../../api_v1/src/activities/fit-imports.service.ts) forwards the FIT to the internal `/fit/parse` service, then creates a private activity and stores GPS waypoints in one transaction.
- The current backend does **not** preserve original FIT bytes, filename, or biometric fields; repeat submissions create duplicate activities.
- Normal user access JWTs expire after 24 hours, so unattended Pi uploads need different device authentication.
- `GET /activities/heatmap` returns a PNG heatmap from stored recent waypoints, **not** the earlier interactive HTML map.
- Staging is documented in [deploy/staging/README.md](../../deploy/staging/README.md). Network access and certificate trust from the phone hotspot are not yet verified; SQL migrations are not automatic.

This is a **source-code assessment**, not a live backend, staging, or production verification.

## Five-stage project roadmap

| Stage | Status | Scope |
| --- | --- | --- |
| **1 — Garmin → Pi** | **Completed** | USB FIT extraction and checksum duplicate detection |
| **2 — Pi → Mac** | **Completed** | Automatic SSH/rsync sync with network recovery |
| **3 — Pi → server** | **Planned** | HTTPS uploader, API authentication, durable upload acknowledgements and retries |
| **4 — Physical autonomy** | **Planned** | Read-only mounts, automatic unmount, safe-to-unplug LED, battery management |
| **5 — App integration** | **Planned** | FIT processing, biometric metrics as appropriate, heatmaps, database and mobile app |

Stages 3 and 4 can be implemented independently. Do not postpone safe unmounting until the server feature is complete.

### Proposed implementation sequence

1. Verify connectivity to an authorized **test/staging** API and upload a test FIT using the existing endpoint.
2. Add per-device credentials linked server-side to the owning user; support revocation without embedding user passwords.
3. Add server-side idempotency/deduplication (e.g. per-user SHA-256 with a database uniqueness constraint) so lost acknowledgements do not produce duplicate activities.
4. Decide on durable original-FIT storage and retention; do not acknowledge original-file preservation if only GPS waypoints were stored.
5. Introduce `upload_to_server.py`, `campusmotion-upload.service`, and `campusmotion-upload.timer`, plus durable retry state (e.g. SQLite). Upload local copies **after** Garmin unmounting, not from the watch.
6. Integrate necessary biometric fields and new heatmap outputs into the backend and app.

## Handover checklist

- Compare committed files with the live Pi before installation or restart.
- Validate Linux paths, mount options, `pi` ownership, `rsync` compatibility, reachable Mac, and dedicated SSH key.
- **Never commit** SSH private keys, API tokens, passwords, participant FIT files, or private GPS logs.
- Preserve the working Mac sync during server testing.
- Test duplicate imports, network loss, incomplete copy, USB unplug, retry handling, and service restarts before enabling unattended uploads.
