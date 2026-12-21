# Campus Motion — REST API Documentation

**Base URL:** `https://<your-server>/api/v1/CampusMotion`  
**Format:** All requests and responses use `application/json`  
**Auth:** Protected routes require a Bearer JWT in the `Authorization` header

---

## Authentication

### Roles

| Role        | Description                                          |
| ----------- | ---------------------------------------------------- |
| `user`      | Default role, can manage own data                    |
| `moderator` | Can create events and post news                      |
| `admin`     | Full access including user management and moderation |

### JWT Usage

Include the token returned from `/auth/login` in every protected request:

```
Authorization: Bearer <access_token>
```

---

## Rate limiting

Requests are counted per client IP address over a sliding minute. Over the limit, the API answers `429` with `message: "Too many requests. Wait a minute and try again."` and a `Retry-After` header in seconds.

| Routes | Limit per minute |
| --- | --- |
| `POST /auth/register`, `POST /auth/login`, `PUT /auth/password` | 5 |
| `POST` and `DELETE /events/:id/guest_participants` | 5 |
| `GET /events`, `GET /events/:id`, `GET /news`, `GET /news/:id` | 60 |
| Every other route | 300 |

Students on one campus network can share an address, so they also share these counts. Limits live in `api_v1/src/common/throttler.config.ts`. For the E2E suite, a server started with `DISABLE_THROTTLE=true` skips them unless `NODE_ENV=production`.

---

## Query Parameters

All list endpoints support the following optional query parameters for pagination and filtering.  
Example: `GET /events?limit=5&after=2026-04-01T00:00:00Z`

| Parameter | Type      | Default | Description                                                                 |
| --------- | --------- | ------- | --------------------------------------------------------------------------- |
| `limit`   | `integer` | `20`    | Max number of results to return (max: `100`)                                |
| `offset`  | `integer` | `0`     | Number of results to skip (for page-based pagination)                       |
| `cursor`  | `string` / `integer` | — | Pagination cursor from `meta.next_cursor` (opaque base64url keyset token on `GET /users/me/activities`; numeric ID on legacy cursor endpoints) |
| `after`   | `ISO8601` | —       | Filter results after this timestamp                                         |
| `before`  | `ISO8601` | —       | Filter results before this timestamp                                        |
| `type`    | `string`  | —       | Filter by type (activities only: `run`, `walk`, etc.)                       |
| `public`  | `boolean` | —       | Filter by `is_public` (activities only)                                     |

### Pagination response envelope

All paginated endpoints wrap their data in a standard envelope:

```json
{
  "data": [ ...items ],
  "meta": {
    "total": 42,
    "limit": 20,
    "offset": 0,
    "has_more": true,
    "next_cursor": 17
  }
}
```

---

## Endpoints

### Auth

#### `POST /auth/register`

Create a new user account.

- **Access:** Public
- **Body:**

```json
{
  "username": "flavien",
  "email": "flavien@epfl.ch",
  "password": "securepassword123",
  "terms_version": "1.0",
  "terms_accepted_at": "2026-12-21T10:15:00.000Z"
}
```

- **Returns:** `201`

```json
{ "message": "User registered successfully", "userId": 5 }
```

- **Rules:** `username` 3 to 30 characters, only letters, digits, `.` and `_`; `email` a valid address of at most 254 characters; `password` 8 to 128 characters. Optional: `terms_version`, the Terms of Service version accepted (not blank, at most 20 characters), and `terms_accepted_at`, an ISO 8601 date. The server stores `terms_version` and its own current time as the acceptance time; `terms_accepted_at` is checked but not stored. No other fields are allowed.
- **Errors:** `400` if a field is missing or invalid (`message` is one string naming each problem, e.g. `"email must be an email. password must be at least 8 characters"`; this holds for all `/auth` routes, other endpoints return an array), `409` if the email or username is already in use, `429` after 5 requests in a minute from the same address (`message`: `"Too many requests. Wait a minute and try again."`)

---

#### `POST /auth/login`

Authenticate and receive a JWT.

- **Access:** Public
- **Body:**

```json
{ "email": "flavien@epfl.ch", "password": "securepassword123" }
```

- **Returns:** `200`

```json
{ "access_token": "eyJhbGci..." }
```

- **Rules:** `email` at most 254 characters, `password` at most 128 characters. No format rule, so accounts created before the register rules can still sign in.
- **Errors:** `400` if `email` or `password` is missing, empty or too long (`message` is one string), `401` if credentials are invalid, `429` after 5 requests in a minute from the same address (same message as register)

---

#### `PUT /auth/password`

Change the password of the current user.

- **Access:** Authenticated
- **Body:**

```json
{
  "current_password": "oldPassword1",
  "new_password": "newPassword2"
}
```

- **Returns:** `200`

```json
{ "message": "Password updated successfully" }
```

- **Rules:** `current_password` non-empty and at most 128 characters, `new_password` 8 to 128 characters (same rule as register). No other fields are allowed.
- **Errors:** `400` if a field is missing or invalid (`message` is one string), `401` if the token or the current password is invalid, `429` after 5 requests in a minute from the same address (same message as register)

---

#### `POST /auth/logout`

Record a logout event in the audit log. Since JWT is stateless, this does not invalidate the token server-side — the client is responsible for discarding it.

- **Access:** Authenticated

- **Returns:** `200`

```json
{ "message": "Logged out successfully" }
```

---

### Users

#### `GET /users/me`

Get the currently authenticated user's profile.

- **Access:** Authenticated
- **Returns:** `200`

```json
{
  "id": 5,
  "username": "flavien",
  "email": "flavien@epfl.ch",
  "photo_url": "/uploads/profiles/a3f8c2d1-9b4e-4f2a-b1c2.jpg",
  "section": "IC",
  "role": "user",
  "created_at": "2026-03-26T10:00:00Z",
  "updated_at": "2026-03-26T10:00:00Z",
  "last_login_at": "2026-03-26T10:00:00Z",
  "terms_version": "1.0",
  "terms_accepted_at": "2026-03-26T10:00:00Z"
}
```

`terms_version` and `terms_accepted_at` are `null` for accounts created before Terms acceptance was recorded.

---

#### `GET /users/me/events`

List the events the current user joined with their account (`POST /events/:id/participants`). Guest sign-ups are not included.

- **Access:** Authenticated
- **Query params:** `limit`, `offset`, `after`, `before` (same as `GET /events`)
- **Returns:** `200` — paginated envelope, sorted by `start_time` (earliest first). Each event has the same fields as in `GET /events`, plus `joined_at`.

```json
{
  "data": [
    {
      "id": 1,
      "title": "Spring 5K",
      "start_time": "2026-04-02T18:00:00Z",
      "participant_count": 12,
      "joined_at": "2026-03-31T15:00:00Z"
    }
  ],
  "meta": { "total": 1, "limit": 20, "offset": 0, "has_more": false }
}
```

- **Errors:** `401` without a valid token, `400` for an invalid query parameter

---

#### `GET /users/me/activities`

List the currently authenticated user's own activity history (both private and public). Strictly filtered to `user_id = req.user.id` — other members' public activities are never returned. Ordered by `(started_at DESC, id DESC)` with stable keyset cursor pagination.

- **Access:** Authenticated
- **Response headers:** `Cache-Control: no-store`
- **Query params (all optional):**
  - `limit` — integer from `1` to `100` (default `20`)
  - `cursor` — opaque base64url keyset cursor returned as `meta.next_cursor` by the previous page
  - `type` — activity type (`run`, `walk`, `cycle`, `hike`, `swim`, `triathlon`, `street_workout`, `fitness_trail`, `climbing`, `volleyball`, `basketball`, `soccer`, `badminton`, `tennis`, `golf`, `other`)
  - `after` — strict ISO-8601 timestamp; returns activities with `started_at > after`
  - `before` — strict ISO-8601 timestamp; returns activities with `started_at < before`
  - `public` — boolean (`true` or `false`); filters by `is_public`
- **Returns:** `200` — cursor-paginated envelope. Each item has the same activity fields as `GET /activities`. `meta.next_cursor` is `null` when `meta.has_more` is `false`.

```json
{
  "data": [
    {
      "id": 42,
      "title": "Morning Run",
      "type": "run",
      "user_id": 5,
      "is_public": false,
      "started_at": "2026-03-26T08:00:00Z",
      "created_at": "2026-03-26T08:45:00Z",
      "updated_at": null,
      "duration": 42.5,
      "distance_km": 8.4,
      "elevation_gain_m": 120,
      "elevation_loss_m": 115,
      "waypoint_count": 320,
      "source": "live",
      "body": null,
      "event_id": null
    }
  ],
  "meta": {
    "limit": 20,
    "has_more": true,
    "next_cursor": "eyJzdGFydGVkX2F0IjoiMjAyNi0wMy0yNlQwODowMDowMC4wMDAwMDBaIiwiaWQiOjQyfQ"
  }
}
```

- **Errors:** `401` without a valid token, `400` for any invalid or unknown query parameter (invalid `limit`, malformed `cursor`, unsupported `type`, invalid `after`/`before` timestamp, or non-boolean `public`)

---

#### `GET /users/me/activities/stats`

Compute aggregated personal activity statistics directly in PostgreSQL from the `activities` summary columns (without reading `activity_waypoints`). Strictly scoped to the authenticated user (`user_id = req.user.id`); other users' public activities are never included.

- **Access:** Authenticated (own activities only, private and public)
- **Response headers:** `Cache-Control: no-store`
- **Query params (all optional):**
  - `type` — filter by a single `activity_type` discipline (`run`, `walk`, `cycle`, `hike`, `swim`, `triathlon`, `street_workout`, `fitness_trail`, `climbing`, `volleyball`, `basketball`, `soccer`, `badminton`, `tennis`, `golf`, `other`)
  - `after` — strict ISO-8601 timestamp lower bound on `started_at` (exclusive: `started_at > after`, aligned with `GET /users/me/activities`)
  - `before` — strict ISO-8601 timestamp upper bound on `started_at` (exclusive: `started_at < before`, aligned with `GET /users/me/activities`)
  - `group_by` — set to `type` to return one stats object per discipline in a single request
- **Returns:** `200`

Default (ungrouped):

```json
{
  "activity_count": 2,
  "gps_activity_count": 1,
  "total_distance_km": 15.75,
  "total_duration_minutes": 82.5,
  "total_elevation_gain_m": 140,
  "total_elevation_loss_m": 120,
  "longest_distance_km": 10.25,
  "longest_duration_minutes": 52.5,
  "biggest_total_climb_and_descent_m": 260
}
```

When no activities match, counts and distance/duration totals are `0`, and elevation totals and personal records (`total_elevation_gain_m`, `total_elevation_loss_m`, `longest_distance_km`, `longest_duration_minutes`, `biggest_total_climb_and_descent_m`) are `null`. `gps_activity_count` counts rows with `waypoint_count >= 2`, and `biggest_total_climb_and_descent_m` is the maximum single-activity total climb and descent (`elevation_gain_m + elevation_loss_m`).

With `group_by=type`:

```json
{
  "data": {
    "cycle": {
      "activity_count": 2,
      "gps_activity_count": 1,
      "total_distance_km": 50.5,
      "total_duration_minutes": 135,
      "total_elevation_gain_m": 420,
      "total_elevation_loss_m": 380,
      "longest_distance_km": 32.5,
      "longest_duration_minutes": 90,
      "biggest_total_climb_and_descent_m": 800
    },
    "run": {
      "activity_count": 2,
      "gps_activity_count": 1,
      "total_distance_km": 15.75,
      "total_duration_minutes": 82.5,
      "total_elevation_gain_m": 140,
      "total_elevation_loss_m": 120,
      "longest_distance_km": 10.25,
      "longest_duration_minutes": 52.5,
      "biggest_total_climb_and_descent_m": 260
    }
  }
}
```

When no activities match with `group_by=type`, returns `{ "data": {} }`.

- **Errors:** `401` without a valid token, `400` for invalid or unknown query parameters

---

#### `GET /users/:id`

Get a public user profile.

- **Access:** Authenticated
- **Returns:** `200` — public fields only (no email, no health data)

```json
{
  "id": 2,
  "username": "alice",
  "photo_url": "/uploads/profiles/uuid.jpg",
  "role": "moderator",
  "created_at": "2026-01-01T00:00:00Z"
}
```

---

#### `GET /users/search`

Find members whose username starts with the given text (case-insensitive). `%` and `_` match literally. The caller and accounts pending deletion are never returned.

- **Access:** Authenticated
- **Query params:** `q` (required, 2 to 50 characters after trimming), `limit` (default `20`, capped at `20`)
- **Returns:** `200` — exact match first, then alphabetical; public fields only (no email, no health data)

```json
{
  "data": [
    {
      "id": 2,
      "username": "alice",
      "photo_url": "/uploads/profiles/uuid.jpg",
      "section": "IN",
      "role": "user",
      "created_at": "2026-01-01T00:00:00Z"
    }
  ],
  "meta": { "total": 1, "limit": 20 }
}
```

- **Errors:** `400` for a missing or too short `q`, `401` without a valid token

---

#### `PUT /users/me`

Update the current user's profile.

- **Access:** Authenticated (own profile only)
- **Body (all fields optional):**

```json
{ "username": "flavien_v2", "email": "new@epfl.ch" }
```

- **Rules:** a changed `username` follows the register rules (3 to 30 characters, letters, digits, `.` and `_`); sending the current username unchanged is always accepted, even if it predates those rules. `username` at most 50 characters in any case, `email` a valid address of at most 254 characters.
- **Returns:** `200` — updated user object
- **Errors:** `400` if a field is invalid or a changed username breaks the rules, `409` if the username or email is taken

---

#### `POST /users/me/photo`

Upload a profile picture.

- **Access:** Authenticated
- **Content-Type:** `multipart/form-data`
- **Body:** form field `photo` containing the image file (JPEG, PNG, WebP — max 10MB)
- **Returns:** `200`

```json
{ "photo_url": "/uploads/profiles/a3f8c2d1-9b4e-4f2a-b1c2.jpg" }
```

---

#### `GET /users/me/preferences`

Get the current user's activity preferences. Returns default values if no preferences have been set yet.

- **Access:** Authenticated
- **Returns:** `200`

```json
{
  "user_id": 5,
  "preferred_sports": ["run", "hike"],
  "intensity": "moderate",
  "goal": "improve_endurance",
  "level": "intermediate",
  "open_to_groups": true,
  "open_to_new_sports": false,
  "max_distance_km": 25.0,
  "updated_at": "2026-04-25T11:00:00Z"
}
```

---

#### `PUT /users/me/preferences`

Create or update the current user's activity preferences. All fields are optional — only the fields provided will be updated. Used to generate tailored activity and event recommendations.

- **Access:** Authenticated
- **Body (all fields optional):**

```json
{
  "preferred_sports": ["run", "hike"],
  "intensity": "moderate",
  "goal": "improve_endurance",
  "level": "intermediate",
  "open_to_groups": true,
  "open_to_new_sports": false,
  "max_distance_km": 25.0
}
```

- **Field values:**

| Field                | Accepted values                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `preferred_sports`   | `run` `walk` `cycle` `hike` `swim` `triathlon` `street_workout` `fitness_trail` `climbing` `volleyball` `basketball` `soccer` `badminton` `tennis` `golf` `other` |
| `intensity`          | `light` `moderate` `intense` `extreme`                                                                                                           |
| `goal`               | `lose_weight` `build_muscle` `improve_endurance` `stay_active` `compete` `have_fun`                                                              |
| `level`              | `beginner` `intermediate` `advanced` `expert`                                                                                                    |
| `open_to_groups`     | `true` `false`                                                                                                                                   |
| `open_to_new_sports` | `true` `false`                                                                                                                                   |
| `max_distance_km`    | number between `1` and `500`                                                                                                                     |

- **Returns:** `200` — full updated preferences object
- **Errors:** `400` if any field value is not in the accepted list

---

#### `DELETE /users/me`

Request account deletion (RGPD right to erasure). Sets `deletion_requested_at`. From that moment:

- the account can no longer sign in (`401 This account is scheduled for deletion`, only after a correct password) and its existing tokens stop working;
- other members no longer see it in `GET /users/{id}` (`404`), followers, following, search, or as a follow target;
- after a grace period of 30 days (`ACCOUNT_DELETION_GRACE_DAYS`, default 30) a job erases the account for good. It runs at API start and every 24 hours. Credentials, health data, activities, routes, follows, preferences, comments, likes, notifications and uploaded photos are removed. Events and news the member wrote stay with no author. The audit log keeps one `user.delete` entry with the user id and no name or email.

- **Access:** Authenticated (own account only)
- **Returns:** `200`

```json
{ "message": "Deletion request registered" }
```

---

### Admin

All endpoints in this section require `admin` role. A `403` is returned for any other role.

---

#### `GET /admin/users`

List all users with their roles.

- **Access:** `admin` only
- **Query params:** `limit`, `offset`, `role` (filter by role)
- **Returns:** `200` — paginated user list with roles and account status

```json
{
  "data": [
    {
      "id": 1,
      "username": "alice",
      "email": "alice@epfl.ch",
      "role": "admin",
      "created_at": "..."
    },
    {
      "id": 2,
      "username": "bob",
      "email": "bob@epfl.ch",
      "role": "moderator",
      "created_at": "..."
    }
  ],
  "meta": { "total": 12, "limit": 20, "offset": 0, "has_more": false }
}
```

---

#### `PATCH /admin/users/:id/role`

Promote or demote a user's role.

- **Access:** `admin` only
- **Body:**

```json
{ "role": "moderator" }
```

- **Allowed values:** `"user"` `"moderator"` `"admin"`
- **Returns:** `200`

```json
{ "id": 3, "username": "candice", "role": "moderator" }
```

- **Errors:** `403` if trying to demote another `admin` (safety guard), `404` if user not found

---

#### `DELETE /admin/users/:id`

Hard-delete a user account and all associated data.

- **Access:** `admin` only
- **Returns:** `200`

```json
{ "message": "User deleted" }
```

- **Note:** Cascades to activities, health data, comments, likes (enforced by DB `ON DELETE CASCADE`)

---

#### `DELETE /admin/comments/:id`

Remove any comment regardless of author (moderation).

- **Access:** `admin` or `moderator`
- **Returns:** `200`

---

#### `DELETE /admin/activities/:id`

Remove any activity regardless of owner (moderation).

- **Access:** `admin` only
- **Returns:** `200`

---

#### `GET /admin/audit`

View the audit log of all sensitive actions.

- **Access:** `admin` only
- **Query params:** `limit`, `offset`, `after`, `before`, `user_id`
- **Returns:** `200`

```json
{
  "data": [
    {
      "id": 1,
      "user_id": 3,
      "action": "DELETE",
      "target_table": "health_data",
      "target_id": 2,
      "performed_at": "2026-04-01T10:00:00Z",
      "ip_address": "128.178.0.1"
    }
  ],
  "meta": { "total": 240, "limit": 20, "offset": 0, "has_more": true }
}
```

---

### Activities

#### `GET /activities`

Get activities visible to the current user (own + public).

- **Access:** Authenticated
- **RLS:** PostgreSQL automatically filters — returns own rows + rows where `is_public = true`. For strictly personal activity history with cursor pagination and date filters, use `GET /users/me/activities`.
- **Query params:** `limit`, `offset`, `type`, `public`
- **Returns:** `200`

```json
{
  "data": [
    {
      "id": 1,
      "title": "Morning Run",
      "type": "run",
      "user_id": 5,
      "is_public": true,
      "started_at": "2026-03-26T08:00:00Z",
      "created_at": "2026-03-26T08:45:00Z",
      "updated_at": null,
      "duration": 42.5,
      "distance_km": 8.4,
      "elevation_gain_m": 120,
      "elevation_loss_m": 115,
      "waypoint_count": 320,
      "source": "live",
      "body": null,
      "event_id": null
    }
  ],
  "meta": { "total": 8, "limit": 20, "offset": 0, "has_more": false }
}
```

- **Units & summary fields:** `started_at` is an ISO-8601 UTC timestamp (`TIMESTAMPTZ`, defaults to creation time); `duration` is numeric minutes (`number | null`, stored as a PostgreSQL `INTERVAL`); `distance_km` is numeric kilometres (`number | null`); `elevation_gain_m` and `elevation_loss_m` are non-negative integer metres (`number | null`); `waypoint_count` is a non-negative integer; `source` is one of `manual`, `live`, `fit_import`.

---

#### `GET /activities/:id`

Get a single activity.

- **Access:** Authenticated (owner, or public activity)
- **Returns:** `200` — activity object (including `started_at`, `duration` in minutes, `distance_km` in kilometres, `elevation_gain_m`, `elevation_loss_m`, `waypoint_count`, and `source`)
- **Errors:** `404` if not found or not accessible

---

#### `POST /activities`

Create a new activity for the current user.

- **Access:** Authenticated
- **Body:**

```json
{
  "title": "Evening Cycle",
  "type": "cycle",
  "body": "Great trail near Lausanne",
  "started_at": "2026-03-26T17:30:00Z",
  "source": "live",
  "duration": 45.5,
  "distance_km": 15.2,
  "is_public": false,
  "event_id": null
}
```

- **Optional fields:** `body`, `started_at` (ISO-8601 timestamp, defaults to `NOW()`), `source` (`manual` | `live` | `fit_import`, defaults to `manual`), `duration` (number `0`–`525600`, in minutes), `distance_km` (number `0`–`100000`, in kilometres), `is_public` (defaults to `false`), `event_id`
- **Types available:** `run` `walk` `cycle` `hike` `swim` `triathlon` `street_workout` `fitness_trail` `climbing` `volleyball` `basketball` `soccer` `badminton` `tennis` `golf` `other`
- **Returns:** `201` — created activity object (`duration`, `distance_km`, `elevation_gain_m`, and `elevation_loss_m` are `null` when unset; `waypoint_count` starts at `0`)

---

#### `PUT /activities/:id`

Update an existing activity.

- **Access:** Authenticated (owner only, enforced by RLS)
- **Body (all fields optional):**

```json
{
  "title": "Updated title",
  "type": "cycle",
  "duration": 50,
  "distance_km": 16.5,
  "is_public": false
}
```

- **Field rules:** `duration` (number `0`–`525600`, in minutes), `distance_km` (number `0`–`100000`, in kilometres), `type` (same `activity_type` values as `POST /activities`)
- **Returns:** `200` — updated activity object
- **Errors:** `403` if not owner, `404` if not found or private activity owned by another user

---

#### `DELETE /activities/:id`

Delete an activity.

- **Access:** Authenticated (owner only, enforced by RLS)
- **Returns:** `200`

```json
{ "message": "Activity deleted" }
```

---

### Activity Waypoints

#### `POST /activities/:id/waypoints`

Add GPS waypoints to an activity (route tracking).

- **Access:** Authenticated (owner only)
- **Body:** _Altitude is an optional field_

```json
{
  "waypoints": [
    {
      "latitude": 46.5197,
      "longitude": 6.6323,
      "altitude_m": 3.3,
      "recorded_at": "2026-03-26T08:01:00Z",
      "sequence_order": 1
    },
    {
      "latitude": 46.52,
      "longitude": 6.633,
      "altitude_m": 3.4,
      "recorded_at": "2026-03-26T08:02:00Z",
      "sequence_order": 2
    }
  ]
}
```

- **Returns:** `201` — atomically inserts the waypoints and updates the parent activity's `waypoint_count`, `elevation_gain_m`, and `elevation_loss_m` (plus `duration` and `distance_km` when unset) within the same database transaction.

---

#### `GET /activities/:id/waypoints`

Get the GPS route of an activity.

- **Access:** Authenticated (owner, or public activity)
- **Returns:** `200` — ordered array of waypoints

---

#### `DELETE /activities/:id/waypoints`

Erase all GPS waypoints for an owned activity while preserving the activity summary (`started_at`, `duration`, `distance_km`, `elevation_gain_m`, `elevation_loss_m`, `title`, `type`) and resetting `waypoint_count` to `0` (supports GDPR Article 5 data minimization).

- **Access:** Authenticated (owner only, enforced by RLS)
- **Returns:** `200`

```json
{
  "message": "Activity waypoints deleted",
  "activity_id": 12,
  "deleted": 320,
  "waypoint_count": 0
}
```

- **Errors:** `401` without a valid token, `403` if not owner, `404` if activity not found or not accessible
- **Notes:** Idempotent when the activity already has `0` waypoints (`deleted: 0`). Once erased, the activity no longer appears in `GET /activities/heatmap` and exports with `waypoints: []` in `GET /activities/export`. Any `fit_fingerprint` on the activity summary is kept so re-importing the same folder does not recreate the activity unless the activity itself is deleted (`DELETE /activities/:id`).

---

### Routes

#### `POST /routes/generate`

Generate up to three running loops around Lausanne for a distance and a difficulty.

- **Access:** Authenticated
- **Body:** _`start` is optional; without it the loops start inside EPFL_

```json
{
  "distance_km": 5,
  "difficulty": "moderate",
  "start": { "latitude": 46.5191, "longitude": 6.5668 }
}
```

- **Validation:** `distance_km` 1 to 12; `difficulty` is `easy`, `moderate` or `hard`
- **Returns:** `200` — `{ "data": [ ...routes ] }`. Each route has `id`, `length_km`, `gain_m`, `loss_m`, `mean_difficulty`, `max_grade_pct`, `overlap_pct`, `busy_road_pct`, `path` (list of `[latitude, longitude]`) and `difficulty` (one value per step of `path`, from 0 to 1). The list is empty when the start is outside the covered area.
- **Errors:** `400` invalid body, `503` planner busy or unavailable (retry shortly)
- **Privacy:** the start location is used for this request only and is not stored or logged

---

### Events

#### `GET /events`

Get upcoming events.

- **Access:** Public (no JWT required)
- **Query params:** `limit`, `offset`, `after`, `before`
- **Example:** `GET /events?limit=5` — fetch only the next 5 events
- **Returns:** `200`

```json
{
  "data": [
    {
      "id": 1,
      "title": "Spring 5K",
      "body": "Come join us for a beautiful sunrise run.",
      "start_time": "2026-04-15T09:00:00Z",
      "end_time": "2026-04-15T11:00:00Z",
      "distance_m": 5000,
      "participant_count": 14,
      "created_at": "2026-03-01T00:00:00Z"
    }
  ],
  "meta": { "total": 4, "limit": 5, "offset": 0, "has_more": false }
}
```

---

#### `GET /events/:id`

Get a single event with full participant list.

- **Access:** Public
- **Returns:** `200` — event object + participants array

---

#### `POST /events`

Create a new event.

- **Access:** `admin` or `moderator` role
- **Body:**

```json
{
  "title": "Campus 10K",
  "body": "Annual spring race across campus.",
  "start_time": "2026-05-01T09:00:00Z",
  "end_time": "2026-05-01T11:00:00Z",
  "distance_m": 10000,
  "start_location_id": 1,
  "end_location_id": 2
}
```

- **Returns:** `201` — created event object

---

#### `PUT /events/:id`

Update an event.

- **Access:** `admin` or `moderator` (creator only)
- **Body (all fields optional):**

```json
{ "title": "Campus 10K – Updated Route", "distance_m": 10500 }
```

- **Returns:** `200`

---

#### `DELETE /events/:id`

Delete an event.

- **Access:** `admin` only
- **Returns:** `200`

---

#### `POST /events/:id/participants`

Join an event as the current user.

- **Access:** Authenticated
- **Returns:** `201`

```json
{ "message": "Joined event successfully", "joined_at": "2026-03-31T15:00:00Z" }
```

- **Errors:** `409` if already joined

---

#### `DELETE /events/:id/participants`

Leave an event.

- **Access:** Authenticated
- **Returns:** `200`

---

#### `GET /events/:id/participants`

List all participants of an event.

- **Access:** Public
- **Query params:** `limit`, `offset`
- **Returns:** `200` — paginated array of user objects (public fields only)

---

### News

#### `GET /news`

Get all published news articles.

- **Access:** Public
- **Query params:** `limit`, `cursor`, `before`
- **Returns:** `200` — paginated array of published articles (`is_published = true` only)

---

#### `GET /news/:id`

Get a single news article with its comments.

- **Access:** Public
- **Returns:** `200` — news object + comments array

---

#### `POST /news`

Create a news article (saved as draft by default).

- **Access:** `admin` or `moderator` role required
- **Body:**

```json
{
  "title": "New trail open",
  "body": "The south campus trail is now open.",
  "photo_url": "/uploads/news/uuid.jpg",
  "is_published": false
}
```

- **Returns:** `201`

---

#### `POST /news/:id/photo`

Upload a cover photo for a news article.

- **Access:** `admin` or `moderator` (author only)
- **Content-Type:** `multipart/form-data`
- **Body:** form field `photo` (JPEG, PNG, WebP — max 10MB)
- **Returns:** `200`

```json
{ "photo_url": "/uploads/news/uuid.jpg" }
```

---

#### `PUT /news/:id`

Update or publish a news article. Setting `is_published: true` automatically sets `published_at` via DB trigger.

- **Access:** `admin` or `moderator` (author only)
- **Returns:** `200`

---

#### `DELETE /news/:id`

Delete a news article and all its comments.

- **Access:** `admin` only
- **Returns:** `200`

---

### Comments

#### `GET /comments`

Get comments for a news article or activity.

- **Access:** Public for news comments; Authenticated for activity comments
- **Query params:** `news_id` OR `activity_id` (required), `limit`, `cursor`
- **Example:** `GET /comments?news_id=1&limit=10`
- **Returns:** `200` — paginated array of comments

---

#### `POST /comments`

Post a comment on a news article or activity. Exactly one of `news_id` or `activity_id` must be provided (enforced by DB CHECK constraint).

- **Access:** Authenticated
- **Body:**

```json
{ "body": "Great run!", "activity_id": 1 }
```

or

```json
{ "body": "Thanks for the update!", "news_id": 2 }
```

- **Returns:** `201`

---

#### `PUT /comments/:id`

Edit a comment.

- **Access:** Authenticated (author only)
- **Body:**

```json
{ "body": "Updated comment text" }
```

- **Returns:** `200`

---

#### `DELETE /comments/:id`

Delete a comment.

- **Access:** Authenticated (author or `admin`/`moderator`)
- **Returns:** `200`

---

### Likes

#### `GET /likes`

Get like counts for a news article or activity.

- **Access:** Public for news; Authenticated for activities
- **Query params:** `news_id` OR `activity_id` (required)
- **Example:** `GET /likes?activity_id=1`
- **Returns:** `200`

```json
{ "count": 12, "liked_by_me": true }
```

---

#### `POST /likes`

Like a news article or activity. Exactly one of `news_id` or `activity_id` must be set.

- **Access:** Authenticated
- **Body:**

```json
{ "activity_id": 1 }
```

- **Returns:** `201`
- **Errors:** `409` if already liked (DB unique constraint)

---

#### `DELETE /likes`

Remove a like.

- **Access:** Authenticated (own like only)
- **Body:**

```json
{ "activity_id": 1 }
```

- **Returns:** `200`

---

### Social — Follows

#### `GET /users/:id/followers`

Get the list of users who follow this user.

- **Access:** Authenticated
- **Query params:** `limit`, `cursor`
- **Returns:** `200` — paginated array of public user profiles

---

#### `GET /users/:id/following`

Get the list of users this user follows.

- **Access:** Authenticated
- **Query params:** `limit`, `cursor`
- **Returns:** `200` — paginated array of public user profiles

---

#### `POST /users/:id/follow`

Follow another user.

- **Access:** Authenticated
- **Returns:** `201`
- **Errors:** `400` if trying to follow yourself (DB CHECK constraint), `409` if already following

---

#### `DELETE /users/:id/follow`

Unfollow a user.

- **Access:** Authenticated
- **Returns:** `200`

---

### Notifications

#### `GET /notifications`

Get all notifications for the current user.

- **Access:** Authenticated (own only, enforced by RLS)
- **Query params:** `limit`, `cursor`, `is_read` (filter by read status)
- **Returns:** `200`

```json
{
  "data": [
    {
      "id": 1,
      "type": "like",
      "message": "Alice liked your activity",
      "is_read": false,
      "ref_id": 1,
      "ref_table": "activities",
      "created_at": "2026-03-31T10:00:00Z"
    }
  ],
  "meta": { "total": 5, "limit": 20, "offset": 0, "has_more": false }
}
```

---

#### `PUT /notifications/:id/read`

Mark a single notification as read.

- **Access:** Authenticated (own only)
- **Returns:** `200`

---

#### `PUT /notifications/read-all`

Mark all notifications as read at once.

- **Access:** Authenticated
- **Returns:** `200`

```json
{ "message": "All notifications marked as read" }
```

---

### Health Data

#### `GET /health`

Get the current user's health data. Sensitive fields are returned as E2EE ciphertext — decryption happens client-side only. The server never sees plaintext health values.

- **Access:** Authenticated (strictly own data, enforced by RLS)
- **Returns:** `200`

```json
{
  "born": "1998-11-05",
  "weight_kg": null,
  "height_cm": null,
  "sensitive_data": "U2FsdGVkX1+Base64CipherText==",
  "client_key_version": 1,
  "consent_given_at": "2026-03-26T10:00:00Z",
  "retain_until": "2028-03-26",
  "deletion_requested_at": null
}
```

---

#### `POST /health`

Create the health data record for the current user (one record per user — enforced by DB unique constraint).

- **Access:** Authenticated
- **Body:**

```json
{
  "born": "1998-11-05",
  "sensitive_data": "U2FsdGVkX1+Base64CipherText==",
  "client_key_version": 1,
  "consent_given_at": "2026-03-31T15:00:00Z",
  "retain_until": "2028-03-31"
}
```

- **Returns:** `201`
- **Errors:** `409` if record already exists

---

#### `PUT /health`

Update health data (e.g. after re-encryption with a new key version).

- **Access:** Authenticated (own only)
- **Body (all fields optional):**

```json
{
  "sensitive_data": "U2FsdGVkX1+NewCipherText==",
  "client_key_version": 2
}
```

- **Returns:** `200`

---

#### `DELETE /health`

Request deletion of health data only (RGPD — separate from full account deletion).

- **Access:** Authenticated (own only)
- **Returns:** `200`

```json
{ "message": "Health data deletion request registered" }
```

---

## Activity Photos

#### `POST /activities/:id/photos`

Upload a photo to an activity. Multiple photos can be added to the same activity.

- **Access:** Authenticated (owner only)
- **Content-Type:** `multipart/form-data`
- **Body:** form field `photo` containing the image file (JPEG, PNG, WebP — max 10MB), optional field `position` (integer, defaults to `0`)
- **Returns:** `201`

```json
{
  "id": 3,
  "activity_id": 12,
  "photo_url": "/uploads/activities/2d1660f3-d45e-4e22-ac52-620154af5372.png",
  "position": 0,
  "created_at": "2026-04-23T11:00:00Z"
}
```

- **Errors:** `403` if not owner, `404` if activity not found

---

#### `GET /activities/:id/photos`

Get all photos attached to an activity.

- **Access:** Authenticated (owner, or public activity)
- **Returns:** `200` — ordered array of photo objects

```json
[
  {
    "id": 1,
    "activity_id": 12,
    "photo_url": "/uploads/activities/uuid-1.png",
    "position": 0,
    "created_at": "2026-04-23T11:00:00Z"
  },
  {
    "id": 2,
    "activity_id": 12,
    "photo_url": "/uploads/activities/uuid-2.jpg",
    "position": 1,
    "created_at": "2026-04-23T11:05:00Z"
  }
]
```

- **Errors:** `403` if activity is private and not owner, `404` if activity not found

---

#### `DELETE /activities/:id/photos/:photoId`

Delete a specific photo from an activity.

- **Access:** Authenticated (owner only)
- **Returns:** `200`

```json
{ "message": "Photo deleted" }
```

- **Errors:** `403` if not owner, `404` if photo or activity not found

---

## Event Photos

#### `POST /events/:id/photos`

Upload a photo to an event.

- **Access:** `admin` or `moderator` (creator only)
- **Content-Type:** `multipart/form-data`
- **Body:** form field `photo` (JPEG, PNG, WebP — max 10MB), optional field `position` (integer, defaults to `0`)
- **Returns:** `201`

```json
{
  "id": 5,
  "event_id": 2,
  "photo_url": "/uploads/events/3a9f72b1-cc1d-41ea-9e7e-d7f9b1234567.jpg",
  "position": 0,
  "created_at": "2026-04-23T11:00:00Z"
}
```

- **Errors:** `403` if not creator or insufficient role, `404` if event not found

---

#### `GET /events/:id/photos`

Get all photos attached to an event.

- **Access:** Public
- **Returns:** `200` — ordered array of photo objects

```json
[
  {
    "id": 1,
    "event_id": 2,
    "photo_url": "/uploads/events/uuid-1.jpg",
    "position": 0,
    "created_at": "2026-04-23T11:00:00Z"
  }
]
```

- **Errors:** `404` if event not found

---

#### `DELETE /events/:id/photos/:photoId`

Delete a specific photo from an event.

- **Access:** `admin` or `moderator` (creator only)
- **Returns:** `200`

```json
{ "message": "Photo deleted" }
```

- **Errors:** `403` if not creator or insufficient role, `404` if photo or event not found

---

## Locations

#### `GET /locations`

List all available locations (used as event start/end points).

- **Access:** Public
- **Query params:** `limit`, `offset`
- **Returns:** `200` — paginated array of location objects

```json
{
  "data": [
    {
      "id": 1,
      "latitude": 46.519653,
      "longitude": 6.632273,
      "label": "EPFL Main Gate"
    },
    {
      "id": 2,
      "latitude": 46.521076,
      "longitude": 6.567623,
      "label": "Lausanne Ouchy"
    }
  ],
  "meta": { "total": 8, "limit": 20, "offset": 0, "has_more": false }
}
```

---

#### `POST /locations`

Create a new location.

- **Access:** `admin` or `moderator`
- **Body:**

```json
{
  "latitude": 46.519653,
  "longitude": 6.632273,
  "label": "EPFL Main Gate"
}
```

- **Returns:** `201`

```json
{
  "id": 9,
  "latitude": 46.519653,
  "longitude": 6.632273,
  "label": "EPFL Main Gate"
}
```

- **Errors:** `400` if `latitude` or `longitude` are missing or out of range

---

#### `DELETE /locations/:id`

Delete a location. Will fail if the location is currently referenced by an event.

- **Access:** `admin` only
- **Returns:** `200`

```json
{ "message": "Location deleted" }
```

- **Errors:** `409` if location is still referenced by one or more events, `404` if not found

---

## Standard Error Responses

| Code  | Meaning                                     |
| ----- | ------------------------------------------- |
| `400` | Bad request — missing or invalid fields     |
| `401` | Unauthorized — missing or invalid JWT       |
| `403` | Forbidden — valid JWT but insufficient role |
| `404` | Resource not found                          |
| `409` | Conflict — duplicate entry                  |
| `422` | Unprocessable — business rule violation     |
| `500` | Internal server error                       |

---

## Security Notes

- Passwords are hashed with **Argon2** and stored in `user_secret`, a table inaccessible to the API role
- Health `sensitive_data` is **E2EE** — the server stores only Base64 ciphertext, never plaintext
- Row-Level Security (RLS) on `activities`, `health_data`, and `notifications` enforces data isolation at the PostgreSQL level — the API cannot bypass it
- All inputs use **parameterized queries** (postgres.js tagged templates) — no SQL injection possible
- JWT expiry: `7d` (configurable via `JWT_SECRET` env variable)
- Role changes are logged to `audit_log` automatically
- The `audit_log` table is inaccessible to the `api_role` — only admins can read it via `/admin/audit`
- Audit log entries are kept 12 months, also after the account is deleted: once at startup and then every 24 hours the API runs `purge_expired_audit_log()` (`migrations/007_purge_expired_audit_log.sql`), which deletes older entries. Only `audit_writer` may run it, and no role may `DELETE` from `audit_log` directly

---

## Changelog

| Version | Date       | Changes                                                                     |
| ------- | ---------- | --------------------------------------------------------------------------- |
| `v1.0`  | 2026-03-26 | Initial release — auth, activities, events, news                            |
| `v1.1`  | 2026-03-31 | Added social features: likes, comments, follows, notifications              |
| `v1.2`  | 2026-04-01 | Added admin endpoints, photo uploads, query parameters, pagination envelope |
| `v1.3`  | 2026-12-10 | Added `POST /routes/generate` (route planner service)                       |

## Personal heatmap

`GET /activities/heatmap` requires a Bearer JWT. The authenticated user ID is
used exclusively; clients cannot request another user's heatmap. The endpoint
uses the user's latest 20 GPS activities (filtered by `waypoint_count >= 2` and
ordered by `started_at DESC, id DESC`) and returns a PNG data URL (`image`),
`bounds: [[south, west], [north, east]]`, `runs`, `points`, `pixel_m`, and
`saturation`. 204 indicates no usable moving routes, 413 over 100,000 points,
and 503 an unavailable/busy renderer. Responses are `Cache-Control: no-store`.
The internal renderer is configured through `HEATMAP_URL`; see `api_v1/README.md` deployment
instructions. No user data or heatmap results are persisted by rendering.

## FIT import, deduplication and GPS data retention

- `POST /activities/import-fit`: Bearer JWT plus multipart field `file`, exactly
  one `.fit` file, nonempty and at most 10 MiB. Creates one private activity
  (`title: Imported FIT activity`, `type: other`, `source: fit_import`,
  `started_at` from the earliest waypoint's `recorded_at`, plus precomputed
  `waypoint_count`, `duration`, `distance_km`, and elevation metrics when
  `altitude_m` is present) and up to 100,000 ordered GPS waypoints atomically.
  Returns the activity with status `201`. The JWT determines ownership; client
  owner fields are rejected. Original FIT bytes, filenames and health/sensor
  fields are not retained. Invalid/unsupported GPS data returns `422`, oversized
  input returns `413` and a decoder outage returns `503`.
- **Per-user FIT deduplication:** On import, the API computes a SHA-256 hex
  digest (`fit_fingerprint`, `VARCHAR(64)`) of the uploaded `.fit` file buffer
  and stores it on `activities` with a partial unique index
  `UNIQUE (user_id, fit_fingerprint) WHERE fit_fingerprint IS NOT NULL`.
  - Uploading the same `.fit` file again for the same user returns HTTP `409
    Conflict` without creating a second activity or inserting duplicate
    waypoints:

    ```json
    {
      "statusCode": 409,
      "error": "Conflict",
      "message": "FIT file has already been imported",
      "activity_id": 12
    }
    ```

  - Deduplication is scoped per `user_id`: two different users uploading
    identical `.fit` files do not conflict with each other.
  - Manual and live activities leave `fit_fingerprint` as `NULL` and are not
    constrained by the partial unique index.
  - Deleting an imported activity (`DELETE /activities/:id`) frees its
    `fit_fingerprint` so the user can re-import that file if desired.
- `GET /activities/export`: Bearer JWT, all owned activities ordered by
  `started_at DESC, id DESC` (including `started_at`, `duration`, `distance_km`,
  `elevation_gain_m`, `elevation_loss_m`, `waypoint_count`, and `source`) with
  `waypoints` arrays (`latitude`, `longitude`, `altitude_m`, `recorded_at` with
  timezone, `sequence_order`). Includes private routes, excludes everyone else's
  public activities, and does not silently truncate the export. Responses are
  `Cache-Control: no-store`.
- **GPS data retention and erasure options (GDPR Article 5):**
  - **Erase precise GPS track, keep summary (`DELETE /activities/:id/waypoints`):**
    Owner-only (enforced by RLS). Hard-deletes all rows in `activity_waypoints`
    for the activity and sets `waypoint_count = 0`, while preserving summary
    metrics (`started_at`, `duration`, `distance_km`, `elevation_gain_m`,
    `elevation_loss_m`). The activity is immediately excluded from
    `GET /activities/heatmap` and exports with `waypoints: []`. The activity's
    `fit_fingerprint` is retained so re-importing the same folder does not
    silently re-upload the erased GPS track.
  - **Erase entire activity (`DELETE /activities/:id`):** Hard-deletes the
    activity and cascades to all `activity_waypoints` and `activity_photos`.
  - **Account erasure (`DELETE /users/me` / `DELETE /admin/users/:id`):**
    Registers account deletion; hard-deleting the user cascades to `activities`
    and `activity_waypoints`.
  - **Data minimization on import:** Raw `.fit` bytes, original filenames, and
    non-GPS health/sensor streams are discarded immediately after decoding; only
    GPS coordinates, timestamps, optional altitude, summary metrics, and the
    one-way SHA-256 `fit_fingerprint` are stored.
  - **Scope note:** Unlike `health_data` (which carries a per-record
    `retain_until` date), automatic scheduled GPS purge jobs and start/end
    home-zone privacy masking on public routes are not enabled yet and are
    tracked as separate follow-up work.

The internal decoder is `POST /fit/parse` on `HEATMAP_URL`. Keep it private,
behind the authenticated API; raw FIT files are processed temporarily and
removed. Deleting an activity cascades to its imported waypoints through the
existing foreign key. On existing databases, run
`migrations/003_activity_started_at_and_summary_metrics.sql` to backfill
`started_at` and `waypoint_count`, and
`migrations/004_activity_fit_fingerprint.sql` to add `fit_fingerprint` and its
per-user partial unique index.
