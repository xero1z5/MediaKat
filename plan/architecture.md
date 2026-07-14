
To achieve a cross-platform, serverless, and auto-syncing application, the tech stack is divided into three distinct layers:

### A. The Client (UI & Desktop/Mobile Native Layer)

* **Core Engine:** **Tauri v2** (Rust) — Packages the web application into lightweight native binaries for Windows, Linux, macOS, Android, and iOS.
* **UI Framework:** **React** (via Vite or Next.js Static Export) — Handles the frontend dashboard.
* **Styling:** **Tailwind CSS** — For rapid, responsive UI development mirroring clean designs like Yamtrack.
* **State & Sync:** **Supabase JS Client** — Manages user sessions and listens to real-time database changes via WebSockets.

### B. The Cloud Backend (BaaS)

* **Database:** **Supabase (PostgreSQL)** — The central source of truth storing the unified media ledger.
* **Authentication:** **Supabase Auth** — Secure email/password login.
* **Realtime:** **Supabase Realtime** — Broadcasts database changes across all active user devices instantly.

### C. The Automation Engine (Serverless)

* **Cron Jobs:** **Supabase `pg_cron**` — Scheduled database triggers.
* **Workers:** **Supabase Edge Functions** (TypeScript) — Wakes up to process Plex/Jellyfin webhooks or run `pg_cron` scheduled API calls to Steam and AniList.

---

## 2. System Architecture & Data Flow

The following diagram illustrates how user devices, the cloud database, and external media APIs interact without a dedicated 24/7 server.

```text
+-------------------+       +-----------------------+       +-------------------+
|                   |       |                       |       |                   |
|  MediaKat App     |<----->|  Supabase (Cloud)     |<----->|  External APIs    |
|  (Tauri + React)  | Real- |  - PostgreSQL         | Fetch |  - TMDB (Movies)  |
|                   | Time  |  - Auth               | Data  |  - IGDB (Games)   |
+-------------------+       +-----------------------+       |  - AniList        |
                                   ^       ^                +-------------------+
                                   |       |
                 Trigger (pg_cron) |       | HTTP POST (Webhook)
                                   v       v
                    +----------------+   +----------------+
                    | Steam/AniList  |   | Plex / Jellyfin|
                    | (Edge Function)|   | (Edge Function)|
                    +----------------+   +----------------+

```

### Data Flow Scenarios

1. **Manual Update:** User adds a movie on their Android phone -> App pushes data to Supabase Postgres -> Supabase Realtime broadcasts the update to the user's open desktop app.
2. **Webhook Auto-Sync:** User finishes a movie on Plex -> Plex sends a payload to a Supabase Edge Function URL -> Function updates the Postgres database -> App updates automatically.
3. **Polling Auto-Sync:** At midnight, `pg_cron` triggers the Steam Edge Function -> Function fetches recent playtime from the Steam API -> Function updates Postgres.

---

## 3. Folder & File Structure

The repository follows the standard Tauri v2 structure, keeping the Rust backend (`src-tauri`) strictly separated from the React frontend (`src`).

```text
MediaKat/
├── src/                          # React Frontend (Web UI)
│   ├── assets/                   # Static images, icons, global CSS
│   ├── components/               # Reusable React components (Buttons, Cards)
│   ├── pages/                    # Main views (Dashboard, Movies, Games, Settings)
│   ├── lib/                      # Supabase client setup and external API wrappers
│   ├── store/                    # Global state management (e.g., Zustand)
│   ├── App.jsx                   # Main React routing component
│   └── main.jsx                  # React entry point
│
├── src-tauri/                    # Tauri Backend (Rust Native Layer)
│   ├── src/
│   │   ├── lib.rs                # Core Tauri plugin initialization and mobile entry
│   │   └── main.rs               # Desktop entry point
│   ├── tauri.conf.json           # Tauri build and permission configurations
│   └── Cargo.toml                # Rust dependencies
│
├── supabase/                     # Cloud Backend Configurations
│   ├── functions/                # Edge Functions (TypeScript)
│   │   ├── plex-webhook/         # Parses Jellyfin/Plex payloads
│   │   └── steam-sync/           # Fetches Steam API data
│   └── schema.sql                # PostgreSQL table definitions and pg_cron rules
│
├── package.json                  # Frontend dependencies and dev scripts
└── tailwind.config.js            # Tailwind CSS theme settings

```

---

