
## Phase 1: Cloud Core & Database Foundation (Weeks 1-2)

*Goal: Establish the central source of truth and all serverless automated pipelines before building any UI.*

### Phase 1.1: Database & Auth Setup

* Initialize a free-tier project on Supabase.
* Write and execute `schema.sql` to build the core tables: `profiles`, `media_items` (handling type, status, and metadata columns).
* Enable Row Level Security (RLS) to ensure users can only read/write their own data.

### Phase 1.2: Serverless Webhooks & Edge Functions

* Develop the `plex-webhook` Edge Function to parse JSON payloads from Plex/Jellyfin and upsert into PostgreSQL.
* Develop the `steam-sync` Edge Function utilizing the Steam Web API to poll recently played games.
* Enable `pg_cron` in Supabase to run the `steam-sync` function automatically once every 24 hours.

---

## Phase 2: Desktop Core & Frontend Dashboard (Weeks 3-4)

*Goal: Build the responsive web dashboard and bundle it into a functional desktop application.*

### Phase 2.1: Frontend Scaffolding

* Set up the React application using Vite with Tailwind CSS.
* Implement Supabase Auth context (Sign In / Sign Up screens).
* Build the main responsive shell: a clean sidebar navigation system optimized for scanning.

### Phase 2.2: The Media Ledger UI

* Create the universal listing view, separating media by categories (Anime, Movies, Games, etc.).
* Implement simple state management to toggle items between `Wishlist`, `In Progress`, and `Completed`.
* Integrate third-party API search bars (TMDB, AniList, IGDB) inside the app to let users instantly fetch and log media metadata/covers.
* Implement Supabase Realtime listeners to enable live syncing between open windows.

### Phase 2.3: Tauri Desktop Wrapper

* Initialize Tauri v2 (`src-tauri`) inside the repository.
* Configure `tauri.conf.json` permissions for network access to Supabase.
* Build and test native binaries for your desktop operating system (`npm run tauri dev`).

---

## Phase 3: Mobile Compilation & Caching (Week 5)

*Goal: Bring the application onto iOS and Android while ensuring stability when offline.*

### Phase 3.1: Tauri Mobile Configuration

* Initialize Android and iOS project layers using the Tauri v2 CLI toolchain.
* Optimize Tailwind CSS components to adapt cleanly to phone screens and notch layouts.
* Test mobile native builds on emulators and real physical hardware.

### Phase 3.2: Offline Caching

* Implement a local caching layer (using state stores or local storage) to save user data text arrays.
* Ensure that opening the app without an internet connection allows browsing of the cached list gracefully, queuing cloud writes until connection is restored.

---

## Phase 4: Polish & Refinement (Week 6)

*Goal: Performance optimization, browser extension integration, and final cleanup.*

### Phase 4.1: Streaming Browser Extension (Optional P1 Feature)

* Scaffold a lightweight manifest v3 browser extension.
* Write a simple content script for streaming platforms that shoots a `POST` request to your Supabase API endpoint upon video completion.

### Phase 4.2: Final Audit

* Audit asset memory footprints to ensure the app stays ultra-lightweight.
* Run clean production builds for all five target platforms.

---

## Development Progress Matrix

| Milestone | Key Objective | Verification Test |
| --- | --- | --- |
| **Phase 1** | Serverless Automation | Triggering a local curl payload updates the cloud DB automatically. |
| **Phase 2** | Desktop App & UI Sync | Changing an entry on the web UI immediately shifts data in the Tauri app window. |
| **Phase 3** | Mobile Launch | App runs cleanly on your phone, displaying the shared desktop data. |
| **Phase 4** | Production Builds | Executable binaries compiled and exported for Linux, Windows, and mobile. |

---

### Ready for the final document?

Let me know when you are ready to review **`design.md`**, where we will define the typography, theming, visual components, and UX principles for MediaKat.
