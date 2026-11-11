# Nagarik Vani (नागरिक वाणी)

**Digital Governance & Civic Transparency Ledger**

Nagarik Vani is an offline-oriented civic governance prototype for submitting ward-level proposals, identifying nearby reports, supporting proposals with upvotes, and tracking municipal resolution and citizen confirmation. It is not an official government service.

## Features

- Civic proposal intake for roads, waste, streetlights, and water supply, with map coordinates and proximity duplicate prompts.
- Ward-filtered map and ledger views, trending proposals, upvotes, escalation at 25 votes, and role-based triage.
- Resolution evidence, officer notes, citizen confirmation, and a SHA-256 certificate stamp.
- Atomic local JSON persistence (`civic_data.json`) seeded with five demonstration proposals when the file is absent or invalid.
- Optional Firebase Authentication, Firestore, Realtime Database, and PostgreSQL / Cloud SQL integration.
- IndexedDB offline proposal WAL, PWA service worker, multilingual civic announcements, and ward summary projections.

## Local development

Requirements: Node.js 20 or 22 and npm 10+.

```powershell
npm install
Copy-Item .env.example .env
npm test
npm run lint
npm run build
npm run dev
```

Open `http://localhost:3000`. To use the local demonstration mode, leave Firebase and SQL settings blank. The server initializes `civic_data.json` from the demonstration dataset. Do not expose local demo role selection in a public deployment.

## Fresh Firebase setup

1. Sign in to the new Google account and create a new Firebase project. Enable the Authentication providers used by the deployment, create a Web App, and enable Firestore and/or Realtime Database as needed. Create a Storage bucket if resolution evidence will be stored there.
2. Copy the Web App's public configuration into the matching `VITE_FIREBASE_*` entries in `.env`. The API key and app ID are browser identifiers, not service-account credentials.
3. Configure the Firebase Admin SDK for the server using Application Default Credentials or a newly created service account. Never commit a service-account JSON file or private key. For service-account environment configuration, set `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`; encode key newlines as `\n`. `FIREBASE_DATABASE_URL` enables the optional Realtime Database mirror.
4. Assign roles through Firebase Admin custom claims, not client-controlled form values. Supported claims are `role` (`CITIZEN`, `WARD_COUNCILLOR`, `DEPARTMENT_HEAD`, or `SUPER_ADMIN`) and, for ward-scoped roles, `ward_id`. For example:

   ```ts
   await getAuth().setCustomUserClaims(uid, {
     role: 'WARD_COUNCILLOR',
     ward_id: 'WARD-12',
   });
   ```

5. Apply [Firestore rules](./firestore.rules) in the Firestore Rules console. If using Realtime Database, import [database.rules.json](./database.rules.json) in its Rules page. These rules default-deny client writes; the server's Admin SDK is trusted and bypasses client rules. Keep service-account credentials server-side.

### Firebase environment variables

Update these values from the new Firebase project:

```dotenv
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_DATABASE_URL=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
VITE_FIRESTORE_DATABASE_ID=(default)

FIREBASE_PROJECT_ID=
FIREBASE_DATABASE_URL=
FIRESTORE_DATABASE_ID=(default)
FIREBASE_CLIENT_EMAIL=
FIREBASE_PRIVATE_KEY=
```

`VITE_FIREBASE_DATABASE_URL` configures the optional browser SDK connection; `FIREBASE_DATABASE_URL` configures the Admin SDK mirror. Firestore is the default configured server-side Firebase store. `VITE_FIRESTORE_DATABASE_ID` and `FIRESTORE_DATABASE_ID` should match the database ID when using a non-default Firestore database.

## Fresh PostgreSQL / Cloud SQL setup

Create a new, empty database and a dedicated application user on the new SQL instance. Replace the old connection values in `.env` and clear any stale values in the current PowerShell session before running commands:

```powershell
Remove-Item Env:SQL_HOST, Env:SQL_PORT, Env:SQL_USER, Env:SQL_PASSWORD, Env:SQL_DB_NAME, Env:SQL_ADMIN_USER, Env:SQL_ADMIN_PASSWORD -ErrorAction SilentlyContinue
```

Set `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`, and `SQL_SSL` in `.env`. `SQL_ADMIN_*` are used by Drizzle Kit; `SQL_USER` / `SQL_PASSWORD` are used by the application and seed script.

On an empty database, the supported schema and seed pipeline is:

```powershell
npm run db:generate
npm run db:push
npm run db:seed
```

Or run it with confirmation prompts:

```powershell
.\scripts\reset-database.ps1 -PushSchema -Seed
```

The seed inserts four demonstration civic roles and five proposals. It is idempotent for the seeded IDs. `db:push` applies the current schema to the selected database; it is not a data wipe. Never point it at the deprecated instance. For a truly clean start, provision a new database rather than deleting remote data. If a local `drizzle` migration directory belongs to a different project history, archive it before generating new migrations; do not remove a migration journal from a database that has already been migrated.

On a new, empty database only, archive stale local migration output (rather than deleting it) before generating a fresh snapshot:

```powershell
if (Test-Path .\drizzle) {
  $archive = "drizzle.legacy.$(Get-Date -Format 'yyyyMMdd-HHmmss')"
  Move-Item .\drizzle $archive
}
npm run db:generate
```

To clear inherited shell connection strings without changing files, use the `Remove-Item Env:SQL_*` command above. Update the `.env` file directly; do not commit it.

## Local JSON reset

With SQL and Firebase Admin settings blank, the local file is the standalone fallback. To preserve the existing local data and create a fresh seeded file, run from PowerShell:

```powershell
$backup = "civic_data.json.backup.$(Get-Date -Format 'yyyyMMdd-HHmmss')"
if (Test-Path .\civic_data.json) { Move-Item .\civic_data.json $backup }
npm run dev
```

The server creates a new `civic_data.json` on startup. Keep the backup until the reset has been verified.

## API overview

- `GET /api/suggestions` supports `ward_id`, `category`, `status`, and `sort=upvotes|created_at`.
- `POST /api/suggestions` validates the civic payload and checks for active nearby duplicates within 100 meters.
- `POST /api/suggestions/:id/upvote` enforces per-user uniqueness and escalates tickets at 25 upvotes.
- `PATCH /api/suggestions/:id/status` applies role-gated review, progress, resolution, and citizen confirmation transitions.
- `GET /api/citizen/:phone/summary` returns the authenticated citizen's submissions, upvotes, and confirmation alerts.
- `/healthz`, `/readyz`, `/api/ingress/enqueue`, and `/api/sync/delta` support health, ingress, and offline synchronization.

## Verification

```powershell
npm test
npm run lint
npm run build
```

## License

MIT. See [LICENSE](./LICENSE).
