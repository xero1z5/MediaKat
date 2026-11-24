# MediaKat

Self-hosted media tracker in the spirit of Yamtrack: anime, manga, movies, TV, games, books and music in one library.
One file, zero dependencies: Node's built-in HTTP server, SQLite and fetch.

## Run

Needs Node 24+.

```sh
npm start          # http://127.0.0.1:8000
npm test
```

| Env var | Default | Purpose |
| --- | --- | --- |
| `TMDB_API_KEY` | – | Enables movie/TV search (free v3 key from themoviedb.org) |
| `MEDIAKAT_PASSWORD` | – | Password-protects the app (browser login prompt, any username) |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to open it from your phone on the same network. Set a password first. |
| `PORT` | `8000` | |
| `MEDIAKAT_DB` | `mediakat.db` | SQLite file. Copy it to back up. |

## Features

- Search and add with cover art: AniList (anime/manga), TMDB (movies/TV), Open Library (books), Steam (games), MusicBrainz (albums). Anything can also be added manually.
- Status (Planning / In progress / Paused / Completed / Dropped), score, progress, start/end dates, notes.
- A +1 progress button on in-progress cards. Reaching the total marks the entry Completed, and dates fill in automatically.
- Your own genres per category (Metroidvania games, rock albums…). A title can have several. Filter by category, genre and status.
- Each category gets its own fields: hours played for games, pages for books, episodes for anime and TV, a single "watched on" date for movies.
- Tap any title for details from its source: genres and description, every season of an anime or TV show, an album's tracklist, a film series.
- Suggestions appear as you type in the search bar.
- Works in desktop and mobile browsers.

The `plan/` folder holds the earlier Tauri/Supabase idea and is not what's built here.
