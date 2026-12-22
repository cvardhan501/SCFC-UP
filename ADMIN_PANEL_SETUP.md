# SCFC StudentOS — Admin Panel Setup & Security Guide

## 1. Environment Variables

Configure the following environment variables in `.env` (local) and Vercel Project Settings (Production):

- `ADMIN_SESSION_SECRET` *(recommended)*: Dedicated cryptographic signing secret for Admin session cookies. Falls back to `SESSION_SECRET` or `JWT_SECRET` if omitted in development, but must be set in production (`NODE_ENV=production`).
- `ADMIN_SETUP_SECRET` *(optional)*: Only needed if you want to initialize the Admin PIN once from the `/admin` web UI on an empty database instead of using the server CLI script. Leave unset if using the CLI setup script exclusively.
- `EMAIL_DRY_RUN` *(default `true` when unset)*: Set explicitly to `EMAIL_DRY_RUN=false` to permit live bulk email dispatch. While `true` or unset, campaigns run in dry-run simulation mode.
- `PRODUCTION_EMAIL_AUTHORIZED` *(default `false` when unset)*: Must be set explicitly to `PRODUCTION_EMAIL_AUTHORIZED=true` alongside `EMAIL_DRY_RUN=false` and valid Gmail OAuth credentials (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GMAIL_SENDER_EMAIL`, `APP_URL`) before the Communication Center permits live Gmail API bulk dispatch.

> Never store any Admin PIN in source code, `.env`, or frontend JavaScript.

---

## 2. One-Time Admin PIN Setup

Run the server-side CLI setup script once against your configured MongoDB database:

```bash
node scripts/setup-admin-pin.js
```

- You will be prompted interactively (with masked input) for a **4-digit numeric PIN**.
- The script hashes the PIN using `bcryptjs` (salt rounds: 12) and stores only the salted hash in the `adminconfigs` collection (`models/AdminConfig.js`).
- Running `node scripts/setup-admin-pin.js` again once configured is blocked unless you explicitly pass `--reset` from the server CLI:

```bash
node scripts/setup-admin-pin.js --reset
```

---

## 3. Admin Routes & Navigation

- `/admin` — Dedicated 4-digit PIN login screen (does not render student login or expose admin data prior to authentication).
- `/admin/dashboard` — Admin overview with KPI metrics, service health tiles, and recent critical events.
- `/admin/site-monitoring` — Website Overview, Server & Database, API Monitoring, Email Service Monitoring, OAuth & Authentication, Errors & Failures, and System Logs.
- `/admin/students` — Searchable, filterable, paginated All Students directory.
- `/admin/students/[usn]` — Isolated Individual Student Profile (`Overview`, `Login History`, `Password History`, `Activity Timeline`, `Security`, `Devices`).

---

## 4. Security Architecture

- **Cookie Session:** `scfc_admin_session` (`HttpOnly`, `SameSite=Strict`, `Secure` in production, 4-hour expiry, HMAC-SHA256 signed).
- **CSRF Protection:** State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) require the `X-Admin-CSRF` header matching the signed session payload.
- **Brute-Force Lockout:** 5 consecutive invalid PIN attempts lock admin login for 15 minutes in MongoDB (`AdminConfig.lockUntil`) alongside per-IP sliding-window rate limiting.
- **Protected PIN Change:** Authenticated admins can update their PIN via the top-right Admin menu (`Change Admin PIN`). Changing the PIN increments `sessionVersion`, invalidating all previous sessions.
- **Telemetry Redaction:** Passwords, bcrypt hashes, reset tokens, OAuth secrets/refresh tokens, cookies, authorization headers, and database URIs are stripped before writing telemetry or returning API responses.
