
## 1. Product Overview & Problem Statement

For users who consume multiple forms of media (Anime, Manga, Movies, TV Series, Games), existing tracking ecosystems are heavily fragmented. Tracking platforms usually specialize in only one or two categories (e.g., GoodReads for books, Letterboxd for movies, AniList for anime). Unified self-hosted options like Yamtrack solve aggregation but require a 24/7 running home server or paid virtual private cloud infrastructure.

**MediaKat** is an all-in-one, cross-platform media tracking application designed to serve as a personal cloud-synchronized "Media Ledger". It allows users to track what they have watched, read, or played, maintain wishlists, and view data seamlessly across all their devices (Desktop and Mobile) with **zero server maintenance or hosting fees**.

## 2. Target Users & Personas

* **The Multi-Media Consumer:** Someone who actively balances gaming, watching anime/movies, and reading manga, wanting a clean unified dashboard over multiple disjointed apps.


* **The Low-Maintenance Enthusiast:** A tech-savvy user who loves the ownership feel of a self-hosted layout like Yamtrack, but doesn't want the hardware upkeep, network port-forwarding, or monthly server bills.



## 3. Core Features & Scope

### 3.1 Account & Cross-Device Sync (P0)

* **Unified Account:** Secure email/password login to lock down personal data.


* **Instant Cloud Sync:** Data modifications (adding, updating, or deleting entries) made on one device instantly reflect across all other logged-in instances.


* **Offline Read Cache:** Local storage caching so the user can browse their lists even without an active internet connection (syncs when connection restores).



### 3.2 Media Aggregator Dashboard (P0)

* **Universal Ledger:** A single database storing all media variants.


* **Status Management:** Basic state machine tracking: `Wishlist` (Plan to Watch/Play), `In Progress`, and `Completed`.


* **Metadata Hydration:** Integration with free public APIs so users search a title, click it, and the app automatically pulls down cover art, alternative names, genres, and release years.



### 3.3 Serverless Auto-Syncing (P1)

* **Plex/Jellyfin Integration:** Webhook catcher endpoint that logs movies/TV shows when a "playback finished" payload is received.


* **Steam Sync:** Automated daily cloud routine checking user profiles for library updates and gaming hours.


* **AniList Integration:** Automated daily cloud script pulling recently logged anime and manga progress.



### 3.4 Non-Goals (Out of Scope for V1)

* **Social Interactions:** No community feeds, commenting, or public profiling. It is purely a private ledger.


* **Granular Progress Scrobbling:** No granular episode-by-episode or chapter-by-chapter tracking built natively into the UI interface. The application tracks macro statuses (`Wishlist`, `In Progress`, `Completed`).



## 4. Constraints & Requirements

* **Cross-Platform Parity:** Core functionalities must look and act identically across Windows, Linux, macOS, Android, and iOS.


* **Resource Efficiency:** The app must be ultra-lightweight, respecting memory limits on low-end mobile devices and customized desktop environments.


* **Cost Efficiency:** The entire ecosystem must operate inside the free-tier boundaries of the chosen cloud backend providers.



---

