
## 1. Tech Stack Overview

To achieve a cross-platform, serverless, and auto-syncing application, the tech stack is divided into three distinct layers:

### A. The Client (UI & Desktop/Mobile Native Layer)

* **Core Engine:** **Tauri v2** (Rust) — Packages the web application into lightweight native binaries for Windows, Linux, macOS, Android, and iOS.


* **UI Framework:** **Dioxus** (Rust) — Handles the frontend dashboard entirely in Rust, compiled to WebAssembly.
* **Styling:** **Tailwind CSS** — For rapid, responsive UI development mirroring clean designs like Yamtrack.


* **State & Sync:** **Rust HTTP Client** (e.g., `reqwest` + Supabase Rust SDK) — Manages user sessions and handles database interactions natively.

### B. The Cloud Backend (BaaS)

* **Database:** **Supabase (PostgreSQL)** — The central source of truth storing the unified media ledger.


* **Authentication:** **Supabase Auth** — Secure email/password login.


* **Realtime:** **Supabase Realtime** — Broadcasts database changes across all active user devices instantly.



### C. The Automation Engine (Serverless)

* **Cron Jobs:** **Supabase `pg_cron**` — Scheduled database triggers.


* **Workers:** **Supabase Edge Functions** (TypeScript/Deno) — Wakes up to process Plex/Jellyfin webhooks or run `pg_cron` scheduled API calls to Steam and AniList.



## 2. System Architecture & Data Flow

The following diagram illustrates how user devices, the cloud database, and external media APIs interact without a dedicated 24/7 server.

```text
+--------------------+       +-----------------------+       +-------------------+
|                    |       |                       |       |                   |
|  MediaKat App      |<----->|  Supabase (Cloud)     |<----->|  External APIs    |
|  (Tauri + Dioxus)  | Real- |  - PostgreSQL         | Fetch |  - TMDB (Movies)  |
|                    | Time  |  - Auth               | Data  |  - IGDB (Games)   |
+--------------------+       +-----------------------+       |  - AniList        |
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



## 3. Folder & File Structure

The repository follows a standard Rust workspace structure, keeping the Tauri backend strictly separated from the Dioxus frontend.

```text
MediaKat/
├── Cargo.toml                    # Root workspace dependencies
├── src/                          # Dioxus Frontend (Web UI in Rust)
│   ├── main.rs                   # Dioxus entry point
│   ├── components/               # Reusable Dioxus components (Buttons, Cards)
│   └── views/                    # Main views (Dashboard, Movies, Games)
│
├── src-tauri/                    # Tauri Backend (Rust Native Layer)[cite: 1]
│   ├── src/                      #[cite: 1]
│   │   ├── lib.rs                # Core Tauri plugin initialization and mobile entry[cite: 1]
│   │   └── main.rs               # Desktop entry point[cite: 1]
│   ├── tauri.conf.json           # Tauri build and permission configurations[cite: 1]
│   └── Cargo.toml                # Rust dependencies[cite: 1]
│
├── supabase/                     # Cloud Backend Configurations[cite: 1]
│   ├── functions/                # Edge Functions[cite: 1]
│   │   ├── plex-webhook/         # Parses Jellyfin/Plex payloads[cite: 1]
│   │   └── steam-sync/           # Fetches Steam API data[cite: 1]
│   └── schema.sql                # PostgreSQL table definitions and pg_cron rules[cite: 1]
│
└── tailwind.config.js            # Tailwind CSS theme settings[cite: 1]

```

---
