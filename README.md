# CrateCaddy

Music metadata exploration tool: React SPA frontend, Express API, and MongoDB database for indexing and discovering your music collection through genre tags.

🤖 *Warning: LLM agents helped build this thing - do not use for club gigs, weddings probably ok* 🚨

Architecture decisions are recorded in [docs/adr/](./docs/adr/).

## Production build / run

CrateCaddy can run as a self-contained service on macOS. MongoDB in Docker, built API serving UI static webapp. Launch with `cratecaddy` command, optional auto-start on boot.

See [PRODUCTION.md](./PRODUCTION.md) for step-by-step install, commands, and what it does to your system.

## Static site

A read-only, offline-capable version of the browse UI can be published from the same library and codebase.

```bash
# Publish: snapshot the prod Library → check → build → confirm → push
cratecaddy publish
cratecaddy publish --publish-to-github     # skip the prompt

# Build locally without publishing, then preview
cratecaddy publish --dry-run
cd src/ui && npm run preview:static        # http://localhost:5328/cratecaddy/

# Develop against the static build with the dev Library
cd src/api && npm run snapshot
cd ../ui && npm run dev:static
```

Published at <https://lab.cartoonbeats.com/cratecaddy> from a single-commit `gh-pages` branch. First-time Pages and custom-domain setup, plus per-publish deploy checks, are in [smoke tests](./docs/smoke-tests.md).

- **Snapshot**: point-in-time, filtered copy of the library, defaulting to songs whose grouping contains `DJing` **and that are owned** (a local file, not cloud-only). Filter lives in `snapshot.config.json`, overridable with `--grouping` / filter flags.
- **Offline**: the app shell and Snapshot are precached; after a first visit it works with no connection. A new Snapshot is fetched and activated automatically, with a "Getting fresh tune data…" signal — no stuck cached version.
- **Read-only by construction**: the site has no edit route, no write-to-Apple Music and no history. Local file paths and import provenance are stripped from the Snapshot.
- **Rollback**: each publish archives its build to `src/data/static-deploys/<sha8>/` (gitignored, last 3 kept). Roll back with `cratecaddy publish --publish-archive=<sha8>`.
- Publishing is manual and local — CI cannot reach the library database.
- The Snapshot is taken from the **prod** appliance database by default (`--use-dev-library` only for wiring checks).

Run the [smoke tests](./docs/smoke-tests.md) before trusting a build or a publish; the ordered dev → prod → publish sequence is the [release run-through](./docs/smoke-tests.md).

See [plans/20261018-static-site-build.md](./plans/20261018-static-site-build.md) and [CONTEXT.md](./CONTEXT.md) for more details.

## Development

### First time setup

Ports and config are in `.env` files (committed, override as needed):

- `src/.env` — API port, MongoDB URI
- `src/ui/.env` — API URL, UI port

```bash
# Start MongoDB (Docker)
docker compose up -d

# Install API dependencies
cd src/api && npm install

# Install UI dependencies
cd src/ui && npm install
```

### Daily build & run

```bash
# Terminal 1: MongoDB (Docker)
docker compose up -d

# Terminal 2: API server (host, macOS)
cd src/api && npm run dev

# Terminal 3: Frontend dev server (Vite)
cd src/ui && npm run dev
```

- Frontend: http://localhost:5325
- API: http://localhost:5326/health

#### Hot reload

Code changes are picked up automatically — no restart needed for normal development.

| Code change | How it's picked up |
|---|---|
| UI source (`src/ui/src/`) | Vite HMR — instant browser update |
| API source (`src/api/src/`) | `tsx watch` — auto-restarts on save |

### Database management

#### Start/stop MongoDB

```bash
docker compose up -d    # Start
docker compose down             # Stop MongoDB + remove container (data persists)
```

#### Reset MongoDB (wipe all data)

```bash
docker compose down --volumes
docker compose up -d
```

### Import data from Apple Music

Import music library metadata from Apple Music. 

- In Apple Music: `File > Library > Export Library` - generates xml file. 
- `cd src/api && npm run import:apple-music-xml ~/Music/Music/Library.xml` to import xml file.

This will import all song metadata with grouping containing `DJing` or `Listening`, and any songs with favourite star/heart.

The daily job does the export and import for you:

- `cratecaddy schedule-apple-import on` — verify and enable the daily export and import
- `cratecaddy schedule-apple-import status` / `off` / `run-now`
- `./scripts/apple-export-import --dev` — run the same job from the checkout into the dev database

See [Scheduled Apple Music export and import](./PRODUCTION.md#scheduled-apple-music-export-and-import).

### Import data from djay Pro

Import from a djay Pro CSV export.

- `cd src/api && npm run import:djaypro src/data/dJayPro.csv`

### Import entry points (dev vs prod)

Import scripts are the same in dev and prod — one source of truth. The entry points differ only in what they export and which database they target:

- `npm run import:apple-music-xml <file>` / `npm run import:djaypro <file>` — lowest-level dev import of an existing file; the CLI calls these.
- `cratecaddy import-xml dev apple <file>` — the same dev import through the appliance CLI.
- `./scripts/apple-export-import --dev` — export the current Music library, then import it into dev. No install required.
- `cratecaddy schedule-apple-import ...` — scheduled prod export and import (see [PRODUCTION.md](./PRODUCTION.md)).

`npm run import:apple-music-xml` is not a separate interface; it is the script entry point used by the CLI and the scheduled job.

Songs are matched by Apple Music persistent ID first, then artist + title + duration. The import is a merge and is safe to run repeatedly. Edits that have not been exported yet are preserved: import refreshes provenance, favourite and additive genres/grouping, but does not overwrite the edited single-value fields.

## Export to Apple Music

Edits are tracked as **dirty** until they are exported back to Apple Music. Open **Bulk export to Apple Music** from the Home header, review the per-Song delta, and start the export. Each run records an export session, writes every Apple Music copy for a Song, verifies the values it wrote, and keeps failed Songs in the queue for the next run. See [CONTEXT.md](./CONTEXT.md#export-apple-music) for the rules.

#### experimental

- `cd src/api && npm run import:rekordbox src/data/rekordbox.xml` 

Experimental import from Rekordbox that includes musical key data. As above, can be rerun, data is merged based on key song metadata. Source-specific metadata is stored separately in the mongodb record. 

## Architecture

- **src/ui/** - Vite + React SPA displaying genre tag clouds from the API
- **src/api/** - Express TypeScript server with Mongoose models, CRUD endpoints at `/api/songs`
  - **MongoDB** - Document database running in Docker, stores song metadata with indexed genre arrays
- **Docker** - Only MongoDB runs in Docker; the API runs on the host (macOS) so it can call `osascript` for write round-trips to Apple Music

## Development / contributing

- Raw bug, improvement and feature ideas: [ideas.csv](./ideas.csv)

