# Activity GPS Track Storage and Streaming Export

**Issue:** `Back_End_App#35` (Part of `#37`, after `#32`)
**Date:** 2026-12-11
**Status:** Spike complete — recommendation ready for implementation

---

## 1. Executive Summary and Recommendation

Storing one PostgreSQL row per GPS point in `activity_waypoints` consumes **128.6 bytes per point** (306.6 MiB for 2.5M points) and breaks down as soon as students bulk-import `.fit` files:

- At 1,000 active students importing 100 GPS activities per year (5,000 points each), `activity_waypoints` grows by **59.9 GiB/year** before WAL, bloat, and backups.
- `GET /activities/export` buffers the entire user history through `json_agg` and `JSON.stringify`, peaking at **843 MiB RSS / 706 MiB Node.js heap** for a single 500-activity (2.5M-point) export.
- `HeatmapsService.personal` fails with HTTP `413` whenever a user's 20 latest activities average more than 5,000 points (~83 minutes at 1 Hz).

### Recommendation

1. **Compact track storage (`activity_tracks`)**: Replace row-per-point storage with a single-row-per-activity `activity_tracks` table storing:
   - `track_gzip BYTEA` (`STORAGE EXTERNAL`) containing a versioned, **lossless** delta-encoded columnar JSON payload compressed with Node.js built-in `node:zlib` (`gzip` level 6). Measured at **2.84 bytes/point** (**45.3x smaller** than `activity_waypoints`, **17.6x faster** inserts, **1.4x–1.8x faster** full-track reads, zero new npm or PostgreSQL extensions).
   - `summary_polyline TEXT` (Google Encoded Polyline, precision 5, Douglas-Peucker epsilon = 10 m; ~68 points / ~286 bytes per 5,000-point activity) for instant map thumbnails without decompressing full tracks.
   - `heatmap_gzip BYTEA` (`STORAGE EXTERNAL`), a pre-simplified track (Douglas-Peucker epsilon = 2 m, preserving `recorded_at`, capped at 5,000 points/activity; ~1.2 KiB per 5,000-point activity, +10.2% storage) dedicated to `HeatmapsService.personal`.
2. **Streaming GDPR export (`GET /activities/export`)**: Replace the single `json_agg` query with keyset-paginated (`(started_at, id)`) streaming in batches of 10 activities (or 1 when `waypoint_count > 25,000`). Stream a backwards-compatible `application/json` array by default (cutting peak Node.js heap **11x** from 705.8 MiB to 64.0 MiB and wall time **2.9x** from 10.6 s to 3.7 s), while also supporting opt-in `application/x-ndjson` (`Accept` header or `?format=ndjson`) and optional cursor pagination (`?cursor=&limit=`).
3. **Bounded personal heatmap (`HeatmapsService.personal`)**: Read `activity_tracks.heatmap_gzip` instead of scanning `activity_waypoints`. Twenty 10,000-point activities (200,000 raw points) reduce to ~7,910 points and serialize in **15.6 ms mean** (vs HTTP `413` today), with a defensive per-track budget cap (`floor(100000 / trackCount)`) making HTTP `413` unreachable on the 20-track window.

---

## 2. Benchmark Environment and Synthetic Dataset

All measurements ran locally against **PostgreSQL 16.4** (`postgis/postgis:16-3.4-alpine`, PostGIS 3.4, default `shared_buffers = 128MB`) initialized with `initdb/02_schema.sql` and the production roles (`api_role` with Row-Level Security enabled and `app.current_user_id` set per transaction; `admin_role` with `BYPASSRLS`). The client used Node.js `v26.13.1` with the repository's `postgres` (`3.4.8`) driver.

- **Primary dataset**: 500 activities x 5,000 points = **2,500,000 GPS points** owned by one user.
- **Synthetic track properties**: Deterministic 1 Hz EPFL/Lausanne trajectories (`NUMERIC(9,6)` lat/lon, ~3.0–6.5 m/s with realistic heading changes and ~0.3 m GPS noise; 90% with `NUMERIC(7,2)` barometric altitude, 10% `altitude_m = null`; monotonic UTC timestamps).
- **Single-track ceiling**: 1 activity x **100,000 points** (`FitImportsService` `MAX_POINTS`).
- **Heatmap stress set**: 20 activities x **10,000 points** = **200,000 raw points** (2x the current 100,000-point `413` limit).
- **Disk sizes**: Measured via `pg_relation_size`, `pg_total_relation_size(reltoastrelid)`, `pg_indexes_size`, and `pg_total_relation_size` after `VACUUM (FULL, ANALYZE)`.
- **Export memory**: Measured in isolated Node.js child processes (`--expose-gc`), sampling `process.memoryUsage()` every 10 ms from query start through full JSON serialization.

---

## 3. Storage and Latency Comparison (Question 1)

### 3.1 Evaluated Schemas

| Option | Schema | Notes |
|---|---|---|
| **Baseline** | `activity_waypoints` (row per point + `idx_activity_waypoints_act_seq`) | Current schema in `initdb/02_schema.sql`; 1,000-row batched inserts |
| **JSONB** | `activity_tracks_jsonb (activity_id PK, points JSONB, summary_polyline TEXT)` | One row per activity; PostgreSQL TOAST (`pglz`) compresses `JSONB` |
| **PostGIS** | `activity_tracks_postgis (activity_id PK, track_geom GEOMETRY(LineStringZM, 4326), summary_polyline TEXT)` | Binary EWKB insert/read (`ST_GeomFromEWKB` / `ST_AsEWKB`); `Z = altitude_m` (`NaN` if null), `M = epoch_ms` |
| **Gzip Plain JSON** | `activity_tracks_gzip_plain (activity_id PK, track_gzip BYTEA, summary_polyline TEXT)` | `gzipSync(JSON.stringify(waypoints))`, `STORAGE EXTERNAL` |
| **Gzip Delta Columnar (Recommended)** | `activity_tracks_gzip (activity_id PK, encoding_version SMALLINT, point_count INT, summary_polyline TEXT, track_gzip BYTEA)` | Lossless delta-encoded microdegrees/centimeters/ms columnar JSON + `gzipSync(..., { level: 6 })`, `STORAGE EXTERNAL` |

Lossless round-trip equivalence (exact `latitude`, `longitude`, `altitude_m`, `recorded_at`, and `sequence_order`) was verified on all 5,000 points of the gzip delta columnar codec.

### 3.2 Measured Disk Usage (500 Activities x 5,000 Points = 2,500,000 Points)

| Schema | Heap (MiB) | TOAST (MiB) | Indexes (MiB) | Total (MiB) | Bytes / Point | Bytes / Activity | Size vs Baseline |
|---|---:|---:|---:|---:|---:|---:|---:|
| `activity_waypoints` (current) | 199.45 | 0.00 | 107.16 | **306.60** | 128.60 B | 642,990 B | 1.0x |
| `activity_tracks_jsonb` | 0.17 | 56.47 | 0.03 | **56.67** | 23.77 B | 118,850 B | 5.4x smaller (-81.5%) |
| `activity_tracks_postgis` | 0.04 | 56.00 | 0.03 | **56.07** | 23.52 B | 117,588 B | 5.5x smaller (-81.7%) |
| `activity_tracks_gzip_plain` | 0.17 | 39.54 | 0.03 | **39.74** | 16.67 B | 83,345 B | 7.7x smaller (-87.0%) |
| **`activity_tracks_gzip` (delta columnar)** | **0.17** | **6.56** | **0.03** | **6.77** | **2.84 B** | **14,189 B** | **45.3x smaller (-97.8%)** |

Adding `heatmap_gzip` (DP 2 m, preserving timestamps) adds ~1,223 bytes per 5,000-point activity (+10.2%, bringing total storage to ~3.08 bytes/point or **7.35 MiB** for 2.5M points — still **41.7x smaller** than `activity_waypoints`).

`summary_polyline` (Douglas-Peucker epsilon = 10 m, precision 5) averaged **68.2 points** (p95: 86) and **286 bytes** (p95: 361 bytes) per 5,000-point activity.

### 3.3 Projected Storage at 100 and 1,000 Active Students

Assuming 100 GPS activities per student per year averaging 5,000 points (500,000 points/student/year), using measured bytes/point (excluding WAL, backups, and autovacuum headroom):

| Scale (Annual New Points) | `activity_waypoints` | `JSONB` | PostGIS `LINESTRING ZM` | Gzip Plain JSON | **Gzip Delta Columnar + `heatmap_gzip`** |
|---|---:|---:|---:|---:|---:|
| 100 students (50M pts/yr) | 5.99 GiB | 1.11 GiB | 1.10 GiB | 0.78 GiB | **0.14 GiB** |
| 1,000 students (500M pts/yr) | 59.88 GiB | 11.07 GiB | 10.95 GiB | 7.76 GiB | **1.44 GiB** |
| Heavy FIT bulk import: 1,000 students x 200 acts (1B pts) | 119.77 GiB | 22.14 GiB | 21.90 GiB | 15.52 GiB | **2.87 GiB** |
| Single 100,000-point FIT activity | ~12.26 MiB | ~2.27 MiB | ~2.24 MiB | ~1.59 MiB | **~0.26 MiB** (`233.1 KiB` + `24.5 KiB` heatmap + `6.3 KiB` polyline) |

### 3.4 Measured Insert and Single-Track Read Latency

Insert timings cover serialization/compression + RLS-checked SQL transaction (excluding synthetic point generation). Read timings cover RLS-checked SQL + decoding into the exact `GET /activities/:id/waypoints` JSON object array (50 warm runs for 5,000 points; 10 warm runs for 100,000 points).

| Schema | Insert 500 x 5k Total (ms) | Insert 5k Mean / p95 (ms) | Insert 100k (ms) | Read 5k Mean / p95 (ms) | Read 100k Mean / p95 (ms) |
|---|---:|---:|---:|---:|---:|
| `activity_waypoints` (current) | 90,543 | 181.09 / 270.29 | 6,321.4 | 12.98 / 16.80 | 187.66 / 351.47 |
| `activity_tracks_jsonb` | 13,875 | 27.75 / 43.94 | 583.4 | 14.83 / 16.43 | 210.90 / 258.93 |
| `activity_tracks_postgis` | 12,755 | 25.51 / 58.34 | 365.5 | 13.22 / 15.96 | 166.12 / 188.88 |
| `activity_tracks_gzip_plain` | 7,288 | 14.58 / 16.95 | — | 8.25 / 10.10 | — |
| **`activity_tracks_gzip` (delta columnar)** | **5,158** | **10.32 / 11.88** | **177.8** | **9.12 / 9.75** | **105.39 / 123.38** |

Batch-reading `summary_polyline` for the 20 latest activities (for feed/timeline map previews) took **4.43 ms mean** (p50: 4.20 ms, p95: 5.26 ms).

### 3.5 Why Not `JSONB` or PostGIS `LINESTRING ZM`?

- **`JSONB`** is 8.4x larger than gzip delta-columnar `BYTEA` (56.67 MiB vs 6.77 MiB) and *slower* to read than the current table (14.83 ms vs 12.98 ms at 5k; 210.9 ms vs 187.7 ms at 100k) because PostgreSQL must decompress TOASTed JSONB, re-serialize it to text, and send ~12 MiB of JSON text over the wire for a 100k-point track.
- **PostGIS `LINESTRING ZM`** is also 8.3x larger than gzip delta-columnar `BYTEA` (56.07 MiB vs 6.77 MiB) because uncompressed IEEE-754 `float64` coordinates compress poorly under `pglz`. It would also require replacing `postgres:16-alpine` with `postgis/postgis:16-3.4-alpine` in `docker-compose.yml` and `deploy/staging/docker-compose.yml`, complicates PostgreSQL major upgrades, and cannot natively represent sparse `NULL` `altitude_m` values inside a `ZM` geometry without `NaN` sentinels. Neither spatial bounding-box search nor server-side geometry intersections are currently required by Campus Motion.

---

## 4. Streaming GDPR Export Design (Question 2)

### 4.1 Measured Export Memory and Latency

Isolated Node.js child processes (`--expose-gc`) exported 100 activities (500k points) and 500 activities (2.5M points) for a single user:

| Dataset | Export Mode | Wall Time (ms) | Output (MiB) | Peak RSS (MiB) | Delta RSS (MiB) | Peak Heap (MiB) | Delta Heap (MiB) |
|---|---|---:|---:|---:|---:|---:|---:|
| 100 acts (500k pts) | Baseline (`json_agg`, buffered) | 6,584 | 60.71 | 263.72 | +215.25 | 145.54 | +139.82 |
| 100 acts (500k pts) | Streaming NDJSON (batch 10, gzip delta) | 1,215 | 60.23 | 107.25 | +58.27 | 36.00 | +30.27 |
| 100 acts (500k pts) | Streaming JSON array (batch 10, gzip delta) | **988** | 60.23 | 108.25 | +59.38 | 36.01 | +30.28 |
| 500 acts (2.5M pts) | Baseline (`json_agg`, buffered) | **10,629** | 303.55 | **843.19** | **+794.39** | **705.78** | **+700.05** |
| 500 acts (2.5M pts) | Streaming NDJSON (batch 10, gzip delta) | 3,871 | 301.16 | **162.63** | +114.02 | **64.03** | +58.30 |
| 500 acts (2.5M pts) | Streaming JSON array (batch 10, gzip delta) | **3,716** | 301.16 | **162.59** | **+113.80** | **64.04** | **+58.31** |

At ~850 activities x 5,000 points (~4.2M points), the current buffered `JSON.stringify` hits V8's ~512 MiB string length ceiling (`RangeError: Invalid string length`), and two concurrent 500-activity exports exhaust a typical 1–2 GiB API container.

### 4.2 Recommended Export Protocol

1. **Keyset-paginated DB reads**: Query `activities LEFT JOIN activity_tracks` using the existing `idx_activities_user_started (user_id, started_at DESC, id DESC)` index with `(a.started_at, a.id) < ($cursor_started_at, $cursor_id)` in batches of **10 activities** (falling back to **1 activity** if the next row has `waypoint_count > 25,000`). Each batch runs in a short transaction with `set_config('app.current_user_id', ..., true)` so no long-lived DB transaction blocks autovacuum.
2. **Backpressure-aware HTTP streaming**: Write directly to the Express `Response` (`res.write(...)`, awaiting `drain` when `write()` returns `false`, and aborting the loop on `req.on('close')`). Flush headers immediately (`Cache-Control: no-store`, `Content-Disposition: attachment; filename="activities-export.json"`) so reverse proxies (Caddy/nginx) never hit first-byte read timeouts.
3. **Wire formats and backwards compatibility**:
   - **Default (`application/json`)**: Stream `[` + comma-separated activity JSON objects + `]`. Existing clients (including `ActivityService.exportActivities()` in `mobile-app-flutter`) continue working without any breaking change.
   - **Opt-in NDJSON (`Accept: application/x-ndjson` or `?format=ndjson`)**: One JSON activity object per line (`Content-Type: application/x-ndjson`), allowing future mobile/CLI clients to stream-parse exports onto disk without buffering the whole JSON array in client RAM.
   - **Optional cursor pagination (`?cursor=<base64>&limit=<1..50>`)**: Returns `{ data, meta: { limit, has_more, next_cursor } }` for resumable exports over unstable mobile networks.
   - **HTTP transfer compression**: Pipe through `zlib.createGzip()` when the client sends `Accept-Encoding: gzip` (reduces a 301 MiB JSON export to ~15–25 MiB over the wire).
   - **Error handling mid-stream**: Validate JWT and open the first batch *before* calling `res.writeHead(200, ...)`. If a later batch fails mid-stream, destroy the socket (`res.destroy()`) rather than writing a truncated valid closing `]`, so clients never mistake a partial stream for a complete GDPR export.

---

## 5. Heatmap Downsampling Strategy (Question 3)

`HeatmapsService.personal` (`api_v1/src/activities/heatmaps.service.ts`) sends up to 20 recent GPS activities to `POST http://heatmap:3041/heatmaps/waypoints` with `{ latitude, longitude, recorded_at }` per point, and rejects payloads above 100,000 points with HTTP `413`. Note that `summary_polyline` alone **cannot** feed `heatmap:3041` because polylines omit `recorded_at`, which the renderer uses for motion filtering.

### 5.1 Measured Comparison on 20 Activities x 10,000 Points (200,000 Raw Points)

| Approach | Output Points | SQL + CPU Time (Mean) | Extra Storage per 5k Track | Worst-Case 20 x 100k Risk |
|---|---:|---:|---:|---|
| Current (`activity_waypoints`, `LIMIT 100001`) | Fails (`413`) | Fails (`413`) | 0 B | Fails (`413`) |
| Read-time uniform stride (`track_gzip` -> 5k/track) | 100,000 | 215.95 ms | 0 B | High JSON payload (~8 MiB) to renderer; drops sharp turns |
| Read-time Douglas-Peucker (5 m) on `track_gzip` | 4,262 | 282.80 ms (9.75 ms SQL + 273.05 ms CPU) | 0 B | **Blocks Node.js event loop ~3.6 s** on 20 x 100k tracks (`181.1 ms` per 100k track) |
| **Storage-time `heatmap_gzip` (DP 2 m + 5,000-pt cap)** | **7,910** | **15.62 ms** | **1,223 B (+10.2%)** | **Always <= 100,000 pts; ~15–30 ms read; zero event-loop stall** |

### 5.2 Recommendation for `HeatmapsService.personal`

Compute `heatmap_gzip` once at write time (`POST /activities/import-fit` and `POST /activities/:id/waypoints`):

1. Run Douglas-Peucker with epsilon = **2 m** (tighter than consumer GPS accuracy of 3–5 m, keeping rendered heatmap geometry visually faithful while preserving `recorded_at` on kept vertices).
2. If the simplified track still exceeds **5,000 points** (`100,000 / 20`), apply uniform index-stride downsampling (keeping first and last points) down to 5,000 points.
3. Compress with the same delta-columnar gzip codec (`alt: null` since `heatmap:3041` does not use altitude) into `activity_tracks.heatmap_gzip`.
4. At read time in `HeatmapsService.personal`, fetch `heatmap_gzip` for the 20 latest activities (`waypoint_count >= 2`) and apply a defensive uniform cap of `Math.floor(100000 / rows.length)` points per track before POSTing to `heatmap:3041`.

---

## 6. Impact on Existing Endpoints and Services

| Component | Current Behaviour | Impact After Migration |
|---|---|---|
| `GET /activities/:id/waypoints` (`ActivitiesService.getWaypoints`) | `SELECT ... FROM activity_waypoints WHERE activity_id = $1 ORDER BY sequence_order ASC` | Read one row from `activity_tracks.track_gzip` (fallback to `activity_waypoints` until backfill completes) and decode to the exact same JSON array (`sequence_order`, `recorded_at`, `latitude`, `longitude`, `altitude_m`, plus synthetic `id: sequence_order` for client compatibility). **1.4x–1.8x faster** on 5k–100k tracks; zero breaking change for Flutter `Waypoint.fromJson`. |
| `POST /activities/:id/waypoints` (`ActivitiesService.addWaypoints`) | Batched `INSERT INTO activity_waypoints`, then re-reads all waypoints under `FOR UPDATE` to recompute summary metrics | Inside the existing `FOR UPDATE` transaction, read existing `track_gzip` (if any), merge and sort incoming waypoints, recompute summary metrics, and upsert `activity_tracks` (`track_gzip`, `heatmap_gzip`, `summary_polyline`, `point_count`). Live mobile uploads are typically one batch at finish or a few chunks, taking ~10–15 ms per update. |
| `POST /activities/import-fit` (`FitImportsService.importActivity`) | Loops 1,000-row `INSERT INTO activity_waypoints` batches (up to 100 batches for 100k points) | Single `INSERT INTO activity_tracks` inside the same transaction as `INSERT INTO activities`. Cuts 5k-point FIT import DB time from **181 ms to 10.3 ms** and 100k-point FIT import from **6,321 ms to 178 ms**. |
| `GET /activities/export` (`FitImportsService.exportActivities`) | Single `json_agg` query buffered in memory | Keyset-paginated streaming from `activity_tracks` (`application/json` array default, opt-in `application/x-ndjson` and cursor pagination). **11x lower heap**, **2.9x faster**, no 512 MiB `JSON.stringify` crash. |
| `HeatmapsService.personal` (`GET /activities/heatmap`) | Joins `activity_waypoints` with `LIMIT 100001`; throws `413` above 100k points | Reads `activity_tracks.heatmap_gzip` for up to 20 activities; never hits `413`, runs in **~15.6 ms** for 20 x 10k tracks. |
| `DELETE /activities/:id/waypoints` (Issue `#36`) | Planned to delete from `activity_waypoints` | Single `DELETE FROM activity_tracks WHERE activity_id = $1` (instant primary-key delete, no 100k-row vacuum churn) + reset `activities.waypoint_count = 0`. |
| Timeline/list endpoints (`GET /activities`, `#33`) | No route preview available without N+1 waypoint fetches | Can optionally expose `summary_polyline` via lightweight PK join (~4.4 ms for 20 rows, ~286 B/row) in a future follow-up if the mobile UI needs card route previews. |

---

## 7. GDPR Erasure and RLS Verification

### 7.1 Target DDL for `activity_tracks`

```sql
CREATE TABLE activity_tracks (
    activity_id      INTEGER  PRIMARY KEY
                              REFERENCES activities (id) ON DELETE CASCADE,
    encoding_version SMALLINT NOT NULL DEFAULT 1,
    point_count      INTEGER  NOT NULL CHECK (point_count >= 0),
    summary_polyline TEXT,
    heatmap_gzip     BYTEA,
    track_gzip       BYTEA    NOT NULL
);

-- Prevent PostgreSQL TOAST from attempting pglz/lz4 re-compression on gzip bytes.
ALTER TABLE activity_tracks ALTER COLUMN track_gzip   SET STORAGE EXTERNAL;
ALTER TABLE activity_tracks ALTER COLUMN heatmap_gzip SET STORAGE EXTERNAL;

GRANT SELECT, INSERT, UPDATE, DELETE ON activity_tracks TO api_role, admin_role;

ALTER TABLE activity_tracks ENABLE ROW LEVEL SECURITY;

CREATE POLICY activity_tracks_select ON activity_tracks
    FOR SELECT TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE is_public = TRUE
               OR user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY activity_tracks_insert ON activity_tracks
    FOR INSERT TO api_role
    WITH CHECK (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY activity_tracks_update ON activity_tracks
    FOR UPDATE TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    )
    WITH CHECK (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY activity_tracks_delete ON activity_tracks
    FOR DELETE TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );
```

### 7.2 Live PostgreSQL 16.4 Verification Results

All eight checks below were executed against the local PostgreSQL 16.4 instance using `api_role` (with `app.current_user_id` set per transaction) and `admin_role` (`BYPASSRLS`):

| Check | Role | Result |
|---|---|---|
| Bob cannot `SELECT` Alice's private track | `api_role` (`bob`) | Passed (0 rows returned) |
| Bob can `SELECT` Alice's public track | `api_role` (`bob`) | Passed (1 row returned) |
| Bob cannot `INSERT` a track into Alice's activity | `api_role` (`bob`) | Passed (`row-level security` error) |
| Bob cannot `UPDATE` Alice's private or public track | `api_role` (`bob`) | Passed (0 rows updated) |
| Bob cannot `DELETE` Alice's private or public track | `api_role` (`bob`) | Passed (0 rows deleted) |
| Alice can `DELETE` her own track row (GPS-only erasure for `#36`) | `api_role` (`alice`) | Passed (1 row deleted) |
| `DELETE FROM activities WHERE id = ...` cascades to `activity_tracks` | `api_role` (`alice`) | Passed (0 orphan rows in `activity_tracks`) |
| `DELETE FROM users WHERE id = ...` cascades `users -> activities -> activity_tracks` | `admin_role` | Passed (0 orphan rows in `activity_tracks`) |

Note on GDPR Article 17 (erasure) and TOAST storage: deleting an `activity_tracks` row marks both the main heap tuple and its external TOAST chunks dead immediately, and standard PostgreSQL autovacuum reclaims them. Compared to deleting 100,000 rows from `activity_waypoints` (which dirties hundreds of heap and B-tree index pages), deleting a single `activity_tracks` row generates minimal WAL and dead-tuple bloat.

---

## 8. Draft Follow-Up Implementation Issues

The work splits into four sequential/parallelizable pull requests so no single PR mixes schema migrations, codec logic, streaming HTTP exports, and destructive cleanup.

---

### Draft 1

**Title:** `feat(activities): add activity_tracks table and compact track codec`
**Labels:** `enhancement`

```markdown
### Goal

Store each activity's GPS track as a single compressed row in `activity_tracks` (with a simplified `summary_polyline` and `heatmap_gzip`) instead of one row per GPS point, reducing GPS storage by ~45x and cutting FIT import latency by ~17x while keeping existing endpoints backwards-compatible.

### Today

- `initdb/02_schema.sql` stores GPS points as individual rows in `activity_waypoints` (~128.6 bytes/point, 306.6 MiB per 2.5M points).
- `FitImportsService.importActivity` (`api_v1/src/activities/fit-imports.service.ts`) inserts up to 100,000 rows in 1,000-row batches (~6.3 s for a 100k-point FIT file).
- `ActivitiesService.addWaypoints` and `ActivitiesService.getWaypoints` (`api_v1/src/activities/activities.service.ts`) read and write `activity_waypoints` directly.

### What to build

- Add the `activity_tracks` table (`activity_id` PK with `ON DELETE CASCADE`, `encoding_version`, `point_count`, `summary_polyline`, `heatmap_gzip`, `track_gzip` with `STORAGE EXTERNAL`), `GRANT`s for `api_role` and `admin_role`, and `SELECT`/`INSERT`/`UPDATE`/`DELETE` RLS policies matching `activity_waypoints` in `initdb/02_schema.sql` and an idempotent migration `migrations/004_activity_tracks.sql`.
- Add a pure codec module `api_v1/src/activities/track-codec.ts` using Node.js built-in `node:zlib` (no new dependencies) providing:
  - Lossless v1 delta-encoded columnar JSON gzip encode/decode (`latitude`, `longitude`, `altitude_m`, `recorded_at`, `sequence_order`).
  - Douglas-Peucker simplification (10 m for `summary_polyline`, 2 m + 5,000-point cap for `heatmap_gzip`) and Google Encoded Polyline precision-5 encoder.
- Update `FitImportsService.importActivity` and `ActivitiesService.addWaypoints` to write to `activity_tracks` atomically inside their existing database transactions.
- Update `ActivitiesService.getWaypoints` to read from `activity_tracks` first and fall back to `activity_waypoints` for not-yet-backfilled activities, returning the existing JSON response shape.
- Add an idempotent backfill script/migration step that converts existing `activity_waypoints` rows into `activity_tracks` in small batches.

### Acceptance criteria

- [ ] `initdb/02_schema.sql` and `migrations/004_activity_tracks.sql` create `activity_tracks` with `ON DELETE CASCADE`, `STORAGE EXTERNAL` on `BYTEA` columns, `GRANT`s for `api_role` and `admin_role`, and RLS policies for `SELECT`, `INSERT`, `UPDATE`, and `DELETE`
- [ ] Unit tests in `api_v1/test/activities/` verify lossless round-trip encoding/decoding (including sparse and all-null `altitude_m`), Douglas-Peucker simplification, and polyline encoding
- [ ] `POST /activities/import-fit` and `POST /activities/:id/waypoints` populate `activity_tracks` (`track_gzip`, `heatmap_gzip`, `summary_polyline`, `point_count`) atomically with activity summary metrics
- [ ] `GET /activities/:id/waypoints` returns identical waypoint objects from `activity_tracks` and falls back cleanly to `activity_waypoints` for legacy rows
- [ ] DB-level e2e tests verify RLS isolation and `ON DELETE CASCADE` from both `activities` and `users` on `activity_tracks`

### Out of scope

Streaming `GET /activities/export`, updating `HeatmapsService.personal`, and dropping `activity_waypoints` (handled in separate follow-up issues). Changing Flutter endpoints or response shapes.

### Dependencies

Part of #37. Blocked by #35.

### Size

M (one to two days)
```

---

### Draft 2

**Title:** `feat(activities): stream and paginate GET /activities/export`
**Labels:** `enhancement`

```markdown
### Goal

Stream `GET /activities/export` in bounded keyset-paginated batches so GDPR Article 20 exports of large FIT histories stay under ~70 MiB Node.js heap and do not hit V8 string limits or HTTP proxy timeouts.

### Today

- `FitImportsService.exportActivities` (`api_v1/src/activities/fit-imports.service.ts`) runs a single `SELECT` with a correlated `json_agg` subquery across all owned `activity_waypoints`, returning the entire array to NestJS for `JSON.stringify`.
- On 500 activities x 5,000 points (2.5M points), this consumes 843 MiB RSS / 706 MiB heap and takes 10.6 s; above ~4.2M points it crashes `JSON.stringify`.

### What to build

- Refactor `FitImportsService.exportActivities` and `ActivitiesController.exportActivities` (`api_v1/src/activities/activities.controller.ts`) to iterate owned activities with keyset pagination (`(started_at, id)`) in batches of 10 activities (or 1 when `waypoint_count > 25000`), reading tracks from `activity_tracks` (with fallback to `activity_waypoints`).
- Stream directly to Express `Response` with backpressure (`res.write` + `drain`) and client disconnect cleanup (`req.on('close')`), keeping `Cache-Control: no-store`.
- Keep streaming `application/json` (a valid JSON array) as the default so existing Flutter clients (`ActivityService.exportActivities`) remain compatible.
- Add opt-in NDJSON (`Accept: application/x-ndjson` or `?format=ndjson`, `Content-Type: application/x-ndjson`), optional cursor pagination (`?cursor=<base64>&limit=<1..50>`), and optional gzip response compression when `Accept-Encoding: gzip` is sent.
- Update `Api_end_point_documentation.md` with the streaming, NDJSON, and cursor query options.

### Acceptance criteria

- [ ] `GET /activities/export` streams a valid JSON array by default containing all owned activities (private and public) ordered by `started_at DESC, id DESC`, excluding other users' activities
- [ ] `GET /activities/export?format=ndjson` (or `Accept: application/x-ndjson`) streams one JSON activity object per line with `Content-Type: application/x-ndjson`
- [ ] `GET /activities/export?cursor=...&limit=...` returns a single keyset-paginated page without duplicates or gaps
- [ ] Requests that fail authentication or initial DB access return proper HTTP error status codes before headers are flushed; mid-stream errors abort the connection rather than emitting a truncated valid JSON array
- [ ] Unit and HTTP tests cover default JSON array streaming, NDJSON output, cursor pagination, backpressure handling, and owner-only scoping

### Out of scope

Flutter UI changes to switch the mobile app from JSON array to NDJSON or resumable downloads. Asynchronous background export jobs or object storage (S3).

### Dependencies

Part of #37. Blocked by #35 and Draft 1 (replace with issue number once created).

### Size

S (about half a day)
```

---

### Draft 3

**Title:** `feat(activities): read pre-simplified heatmap tracks in HeatmapsService.personal`
**Labels:** `enhancement`

```markdown
### Goal

Prevent `GET /activities/heatmap` from failing with HTTP `413` when a user's 20 most recent FIT activities exceed 5,000 points each, while keeping heatmap generation fast and accurate.

### Today

- `HeatmapsService.personal` (`api_v1/src/activities/heatmaps.service.ts`) fetches raw points from `activity_waypoints` for the latest 20 activities with `LIMIT 100001` and throws `PayloadTooLargeException` (`413`) whenever the total exceeds 100,000 points.
- Twenty typical 2-hour 1 Hz FIT activities (~7,200 points each = 144,000 points) always trigger `413`.

### What to build

- Update `HeatmapsService.personal` to join `activities` with `activity_tracks` and decode `heatmap_gzip` (pre-simplified Douglas-Peucker 2 m with `recorded_at`, capped at 5,000 points/track) instead of scanning `activity_waypoints`.
- Keep a temporary fallback for unmigrated activities that still only have `activity_waypoints` rows (downsampling per track to `Math.floor(100000 / trackCount)`).
- Enforce a defensive per-track point budget (`Math.floor(100000 / tracks.length)`) before POSTing `{ tracks }` to `HEATMAP_URL/heatmaps/waypoints`.
- Update `Api_end_point_documentation.md` and `api_v1/test/activities/heatmaps.spec.ts`.

### Acceptance criteria

- [ ] `GET /activities/heatmap` renders successfully (HTTP `200`, not `413`) when 20 recent activities each have 10,000+ raw waypoints
- [ ] Only `{ latitude, longitude, recorded_at }` fields for the authenticated user's own activities are forwarded to `HEATMAP_URL/heatmaps/waypoints`
- [ ] Total forwarded points never exceed 100,000 even if the track count or per-track point count varies
- [ ] Unit tests cover `heatmap_gzip` decoding, defensive per-track capping, legacy fallback, `204` empty response, and `503` error sanitization

### Out of scope

Changing the `trail-parcours` heatmap renderer service, persisting rendered PNGs, or changing the 20-activity recency window.

### Dependencies

Part of #37. Blocked by #35 and Draft 1 (replace with issue number once created).

### Size

S (about half a day)
```

---

### Draft 4

**Title:** `chore(activities): remove legacy activity_waypoints fallback and drop table`
**Labels:** `(none)`

```markdown
### Goal

Complete the storage migration to `activity_tracks` by removing dual-read fallbacks and dropping the legacy `activity_waypoints` table so PostgreSQL reclaims disk space.

### What to do

- Verify on staging and production that every activity with `waypoint_count > 0` has a corresponding row in `activity_tracks` (zero unbackfilled rows).
- Remove fallback reads to `activity_waypoints` in `ActivitiesService.getWaypoints`, `FitImportsService.exportActivities`, and `HeatmapsService.personal`.
- Ensure `DELETE /activities/:id/waypoints` (from `#36`) deletes from `activity_tracks` and resets `activities.waypoint_count = 0`.
- Add an idempotent migration `migrations/005_drop_activity_waypoints.sql` (and update `initdb/02_schema.sql` and `ROLES_AND_PERMISSIONS.md`) dropping `activity_waypoints` after asserting no unmigrated rows remain.
- Replace `api_v1/test/activities/activity-waypoints-schema.spec.ts` and `api_v1/test/db-level/activity-waypoints-rls.e2e-spec.ts` assertions with the `activity_tracks` equivalents.

### Acceptance criteria

- [ ] Migration refuses to drop `activity_waypoints` if any `activity_id` in `activity_waypoints` is missing from `activity_tracks`
- [ ] No runtime SQL query in `api_v1/src/` references `activity_waypoints`
- [ ] `initdb/02_schema.sql`, `ROLES_AND_PERMISSIONS.md`, and `Api_end_point_documentation.md` reflect `activity_tracks` as the sole GPS track store
- [ ] All unit and DB-level e2e tests pass without `activity_waypoints`

### Out of scope

Changing the `activity_tracks` binary encoding format or modifying public REST response contracts.

### Dependencies

Part of #37. Blocked by #36, Draft 1, Draft 2, and Draft 3 (replace with issue numbers once created).

### Size

S (about half a day)
```
