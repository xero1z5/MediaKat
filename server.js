// MediaKat: self-hosted media tracker in the spirit of Yamtrack.
// Zero dependencies: Node's built-in http, sqlite and fetch.
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Per-category vocabulary. A category without `done` has no progress field; without `total` it has no total.
export const TYPES = {
  anime: { name: 'Anime', one: 'anime', doing: 'Watching', creator: 'Studio', done: 'Episodes watched', total: 'Total episodes', unit: 'ep', inc: true },
  manga: { name: 'Manga', one: 'manga', doing: 'Reading', creator: 'Author', done: 'Chapters read', total: 'Total chapters', unit: 'ch', inc: true },
  movie: { name: 'Movies', one: 'movie', doing: 'Watching', creator: 'Director', when: 'Watched on' },
  tv: { name: 'TV', one: 'show', doing: 'Watching', creator: 'Created by', done: 'Episodes watched', total: 'Total episodes', unit: 'ep', inc: true },
  game: { name: 'Games', one: 'game', doing: 'Playing', creator: 'Developer', done: 'Hours played', unit: 'h', inc: true },
  book: { name: 'Books', one: 'book', doing: 'Reading', creator: 'Author', done: 'Pages read', total: 'Total pages', unit: 'p' },
  music: { name: 'Music', one: 'album', doing: 'Listening', creator: 'Artist', when: 'Listened on' },
};
export const STATUSES = ['Planning', 'In progress', 'Paused', 'Completed', 'Dropped'];
const SOURCES = { manual: 'Added manually', anilist: 'From AniList', tmdb: 'From TMDB', openlibrary: 'From Open Library', steam: 'From Steam', musicbrainz: 'From MusicBrainz' };
const statusName = (type, s) => s === 'In progress' && TYPES[type] ? TYPES[type].doing : s;

class Bad extends Error {}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
const today = () => new Date().toISOString().slice(0, 10);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v);

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL, source TEXT NOT NULL, source_id TEXT,
    title TEXT NOT NULL, image TEXT, year INTEGER, total INTEGER,
    status TEXT NOT NULL, score REAL, progress INTEGER NOT NULL DEFAULT 0,
    start_date TEXT, end_date TEXT, notes TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (type, source, source_id));
  CREATE TABLE IF NOT EXISTS genres (id INTEGER PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, UNIQUE (type, name));
  CREATE TABLE IF NOT EXISTS item_genres (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
    PRIMARY KEY (item_id, genre_id));`);
  if (!db.prepare('PRAGMA table_info(items)').all().some(c => c.name === 'creator')) db.exec('ALTER TABLE items ADD COLUMN creator TEXT');
  return db;
}

// ---------- metadata: search and details ----------

async function getJson(url, opts) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`${new URL(url).host} returned HTTP ${r.status}`);
  return r.json();
}
const yearOf = d => parseInt(d) || null; // "2019-05-01" -> 2019

// shortcut: in-memory cache, emptied on restart; persist to SQLite if cold starts feel slow.
const cache = new Map();
function cached(key, fn, ttl = 864e5) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = fn().catch(e => { cache.delete(key); throw e; }); // don't cache failures
  cache.set(key, { value, until: Date.now() + ttl });
  if (cache.size > 1000) cache.delete(cache.keys().next().value);
  return value;
}

const anilist = (query, variables) => getJson('https://graphql.anilist.co', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ query, variables }),
}).then(j => j.data);
const MB = { headers: { 'User-Agent': 'MediaKat/1.0 (self-hosted media tracker)', Accept: 'application/json' } };
const mbCredit = ac => ac?.map(a => a.name + (a.joinphrase || '')).join('');
const mbCover = id => `https://coverartarchive.org/release-group/${id}/front-250`;
const steamCover = id => `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_600x900.jpg`;
const tmdbPoster = p => p && `https://image.tmdb.org/t/p/w342${p}`;
const tmdbKey = () => process.env.TMDB_API_KEY || (() => { throw new Error('Set TMDB_API_KEY to search movies and TV (free at themoviedb.org). You can still add them manually.'); })();

async function fetchSearch(type, q) {
  if (type === 'anime' || type === 'manga') {
    const d = await anilist('query($q:String,$t:MediaType){Page(perPage:24){media(search:$q,type:$t){id title{romaji english} coverImage{large} startDate{year} episodes chapters studios(isMain:true){nodes{name}}}}}',
      { q, t: type.toUpperCase() });
    return d.Page.media.map(m => ({ source: 'anilist', source_id: m.id, title: m.title.english || m.title.romaji,
      image: m.coverImage.large, year: m.startDate.year, total: m.episodes || m.chapters, creator: m.studios?.nodes[0]?.name }));
  }
  if (type === 'movie' || type === 'tv') {
    const j = await getJson(`https://api.themoviedb.org/3/search/${type}?${qs({ query: q, api_key: tmdbKey() })}`);
    return j.results.map(m => ({ source: 'tmdb', source_id: m.id, title: m.title || m.name, image: tmdbPoster(m.poster_path), year: yearOf(m.release_date || m.first_air_date) }));
  }
  if (type === 'book') {
    const j = await getJson(`https://openlibrary.org/search.json?${qs({ q, limit: 24, fields: 'key,title,author_name,first_publish_year,cover_i,number_of_pages_median' })}`);
    return j.docs.map(b => ({ source: 'openlibrary', source_id: b.key, title: b.title, creator: b.author_name?.[0],
      image: b.cover_i && `https://covers.openlibrary.org/b/id/${b.cover_i}-M.jpg`, year: b.first_publish_year, total: b.number_of_pages_median }));
  }
  if (type === 'music') {
    const term = q.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, '\\$&'); // escape Lucene syntax
    const j = await getJson(`https://musicbrainz.org/ws/2/release-group?${qs({ query: `(${term}) AND primarytype:album`, fmt: 'json', limit: 24 })}`, MB);
    return j['release-groups'].map(r => ({ source: 'musicbrainz', source_id: r.id, title: r.title, creator: mbCredit(r['artist-credit']),
      image: mbCover(r.id), year: yearOf(r['first-release-date']) }));
  }
  // shortcut: keyless Steam store search only finds PC games on Steam; add IGDB (needs Twitch credentials) for console games.
  const j = await getJson(`https://store.steampowered.com/api/storesearch/?${qs({ term: q, cc: 'us', l: 'en' })}`);
  return j.items.map(g => ({ source: 'steam', source_id: g.id, title: g.name, image: steamCover(g.id) }));
}
const search = (type, q) => cached(`s:${type}:${q.toLowerCase()}`, () => fetchSearch(type, q), 600e3);

const strip = s => String(s ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
const cap = s => s && s[0].toUpperCase() + s.slice(1).toLowerCase().replaceAll('_', ' ');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FORMAT = { TV: 'TV', TV_SHORT: 'TV short', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music video', MANGA: 'Manga', NOVEL: 'Light novel', ONE_SHOT: 'One shot' };
const AL_MEDIA = `id type format status title{romaji english} description genres episodes chapters startDate{year} coverImage{large} studios(isMain:true){nodes{name}} averageScore
  relations{edges{relationType(version:2) node{id type format title{romaji english} coverImage{large} startDate{year} episodes chapters}}}`;
const alMedia = id => cached(`al:${id}`, () => anilist(`query($id:Int){Media(id:$id){${AL_MEDIA}}}`, { id }).then(d => d.Media));
const alTitle = m => m.title.english || m.title.romaji;

// Everything the details page shows, normalised across sources. Ids come from the URL, so each source validates its own.
async function details(type, source, id) {
  if (source === 'anilist') {
    if (!/^\d+$/.test(id)) throw new Bad('Invalid AniList id');
    const m = await alMedia(+id);
    const walk = async rel => { // follow prequels (or sequels) one hop at a time to build the full season list
      const out = []; let cur = m;
      for (let i = 0; i < 15; i++) {
        const e = cur.relations.edges.find(e => e.relationType === rel && e.node.type === m.type);
        if (!e || e.node.id === m.id || out.some(o => o.id === e.node.id)) break;
        out.push(cur = await alMedia(e.node.id));
      }
      return out;
    };
    const chain = [...(await walk('PREQUEL')).reverse(), m, ...await walk('SEQUEL')];
    const inChain = new Set(chain.map(n => n.id));
    const node = (n, rel) => ({ title: alTitle(n), image: n.coverImage.large, href: `/info?${qs({ type: n.type.toLowerCase(), source, id: n.id })}`, current: n.id === m.id,
      sub: [rel, FORMAT[n.format] ?? cap(n.format), n.startDate.year, (n.episodes || n.chapters) && `${n.episodes || n.chapters} ${n.type === 'ANIME' ? 'ep' : 'ch'}`].filter(Boolean).join(', ') });
    return { title: alTitle(m), image: m.coverImage.large, year: m.startDate.year, total: m.episodes || m.chapters, creator: m.studios.nodes[0]?.name,
      description: strip(m.description), genres: m.genres,
      facts: [['Format', FORMAT[m.format]], ['Status', cap(m.status)], [m.type === 'ANIME' ? 'Episodes' : 'Chapters', m.episodes || m.chapters], ['Average score', m.averageScore && `${m.averageScore}%`]],
      seasons: chain.length > 1 && { label: m.type === 'ANIME' ? `Seasons (${chain.length})` : `Series (${chain.length})`, items: chain.map(n => node(n)) },
      related: m.relations.edges.filter(e => !inChain.has(e.node.id)).map(e => node(e.node, cap(e.relationType))) };
  }
  if (source === 'tmdb') {
    if (!/^\d+$/.test(id)) throw new Bad('Invalid TMDB id');
    const key = tmdbKey();
    const tm = (path, extra) => cached(`tmdb:${path}`, () => getJson(`https://api.themoviedb.org/3/${path}?${qs({ api_key: key, ...extra })}`));
    if (type === 'tv') {
      const s = await tm(`tv/${id}`);
      return { title: s.name, image: tmdbPoster(s.poster_path), year: yearOf(s.first_air_date), total: s.number_of_episodes, creator: s.created_by?.[0]?.name,
        description: s.overview, genres: s.genres.map(g => g.name),
        facts: [['Seasons', s.number_of_seasons], ['Episodes', s.number_of_episodes], ['Network', s.networks?.[0]?.name], ['Status', s.status]],
        seasons: { label: `Seasons (${s.seasons.length})`, items: s.seasons.map(x => ({ title: x.name, image: tmdbPoster(x.poster_path), sub: [yearOf(x.air_date), `${x.episode_count} ep`].filter(Boolean).join(', ') })) } };
    }
    const mv = await tm(`movie/${id}`, { append_to_response: 'credits' });
    const col = mv.belongs_to_collection && await tm(`collection/${mv.belongs_to_collection.id}`).catch(() => null);
    return { title: mv.title, image: tmdbPoster(mv.poster_path), year: yearOf(mv.release_date), creator: mv.credits?.crew.find(c => c.job === 'Director')?.name,
      description: mv.overview, genres: mv.genres.map(g => g.name), facts: [['Runtime', mv.runtime && `${mv.runtime} min`], ['Status', mv.status]],
      seasons: col && { label: col.name, items: col.parts.sort((a, b) => (a.release_date || '9').localeCompare(b.release_date || '9'))
        .map(p => ({ title: p.title, image: tmdbPoster(p.poster_path), sub: yearOf(p.release_date), href: `/info?${qs({ type, source, id: p.id })}`, current: p.id === mv.id })) } };
  }
  if (source === 'steam') {
    if (!/^\d+$/.test(id)) throw new Bad('Invalid Steam id');
    const j = await cached(`steam:${id}`, () => getJson(`https://store.steampowered.com/api/appdetails?${qs({ appids: id, l: 'en', cc: 'us' })}`));
    const g = j[id]?.success && j[id].data;
    if (!g) throw new Error('Steam has no details for this game.');
    return { title: g.name, image: steamCover(id), year: yearOf(g.release_date?.date.match(/\d{4}/)?.[0]), creator: g.developers?.[0],
      description: strip(g.short_description), genres: g.genres?.map(x => x.description) ?? [],
      facts: [['Publisher', g.publishers?.[0]], ['Released', g.release_date?.date], ['Metacritic', g.metacritic?.score]] };
  }
  if (source === 'openlibrary') {
    if (!/^\/works\/OL\d+W$/.test(id)) throw new Bad('Invalid Open Library id');
    const w = await cached(`ol:${id}`, () => getJson(`https://openlibrary.org${id}.json`));
    if (w.type?.key === '/type/redirect' && w.location !== id) return details(type, source, w.location); // merged works point elsewhere
    return { title: w.title, image: w.covers?.[0] > 0 && `https://covers.openlibrary.org/b/id/${w.covers[0]}-M.jpg`, year: yearOf(w.first_publish_date),
      description: strip(w.description?.value ?? w.description), genres: (w.subjects ?? []).slice(0, 12), facts: [] };
  }
  if (source === 'musicbrainz') {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Bad('Invalid MusicBrainz id');
    // MusicBrainz allows about one request per second and answers 503 beyond that, so wait and retry once
    const get = url => getJson(url, MB).catch(() => sleep(1100).then(() => getJson(url, MB)));
    const mb = path => cached(`mb:${path}`, () => get(`https://musicbrainz.org/ws/2/${path}`));
    const rg = await mb(`release-group/${id}?inc=genres+artist-credits&fmt=json`);
    const relPath = `release?release-group=${id}&status=official&inc=recordings&limit=1&fmt=json`;
    const rel = await mb(relPath).catch(() => null); // no tracklist beats no page
    const tracks = rel?.releases?.[0]?.media.flatMap(m => m.tracks) ?? [];
    const ms = tracks.reduce((a, t) => a + (t.length || 0), 0);
    return { title: rg.title, image: mbCover(id), year: yearOf(rg['first-release-date']), creator: mbCredit(rg['artist-credit']), description: '',
      genres: rg.genres.sort((a, b) => b.count - a.count).slice(0, 8).map(g => cap(g.name)),
      facts: [['Tracks', tracks.length], ['Length', ms && `${Math.round(ms / 60000)} min`]], tracks };
  }
  return null; // manual entries have nothing to look up
}

// ---------- validation & tracking rules ----------

function clean(f, type) {
  const c = TYPES[type];
  const opt = (k, ok) => {
    const v = String(f[k] ?? '').trim();
    if (v === '') return null;
    if (!ok(v)) throw new Bad(`Invalid ${k.replace('_', ' ')}`);
    return v;
  };
  const int = (k, max) => { const v = opt(k, v => /^\d+$/.test(v) && +v <= max); return v === null ? null : +v; };
  const title = opt('title', v => v.length <= 300);
  if (!title) throw new Bad('Title is required');
  const status = f.status || 'Planning';
  if (!STATUSES.includes(status)) throw new Bad('Invalid status');
  const score = opt('score', v => /^\d+(\.\d)?$/.test(v) && +v <= 10);
  return {
    title, status,
    creator: opt('creator', v => v.length <= 200),
    image: opt('image', v => /^https?:\/\//.test(v) && v.length <= 1000),
    year: int('year', 3000),
    total: c.total ? int('total', 100000) : null,
    score: score === null ? null : +score,
    progress: c.done ? int('progress', 100000) ?? 0 : 0,
    start_date: opt('start_date', isDate),
    end_date: opt('end_date', isDate),
    notes: opt('notes', v => v.length <= 10000),
  };
}

function rules(v) {
  if (v.total && v.progress >= v.total && ['Planning', 'In progress'].includes(v.status)) v.status = 'Completed';
  if (v.total && (v.status === 'Completed' || v.progress > v.total)) v.progress = v.total;
  if (v.status === 'In progress' || v.status === 'Completed') v.start_date ??= today();
  if (v.status === 'Completed') v.end_date ??= today();
  return v;
}

const UPDATE = `UPDATE items SET title=:title, creator=:creator, image=:image, year=:year, total=:total, status=:status, score=:score,
  progress=:progress, start_date=:start_date, end_date=:end_date, notes=:notes, updated_at=CURRENT_TIMESTAMP WHERE id=:id`;
const INSERT = `INSERT INTO items (type, source, source_id, title, creator, image, year, total, status, score, progress, start_date, end_date, notes)
  VALUES (:type, :source, :source_id, :title, :creator, :image, :year, :total, :status, :score, :progress, :start_date, :end_date, :notes)
  ON CONFLICT (type, source, source_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP RETURNING id`;

const genresOf = (db, type) => db.prepare(`SELECT g.id, g.name, COUNT(ig.item_id) n FROM genres g
  LEFT JOIN item_genres ig ON ig.genre_id = g.id WHERE g.type = ? GROUP BY g.id ORDER BY g.name`).all(type);

function setGenres(db, id, type, ids) {
  db.prepare('DELETE FROM item_genres WHERE item_id = ?').run(id);
  const add = db.prepare('INSERT OR IGNORE INTO item_genres SELECT ?, id FROM genres WHERE id = ? AND type = ?');
  for (const g of ids) add.run(id, g, type); // the WHERE drops ids from other categories or that don't exist
}

// ---------- static assets ----------

const CSS = `:root{color-scheme:dark;--bg:#1c1f23;--side:#22252a;--surf:#2a2e34;--line:#33383f;--fg:#e9eaec;--mut:#9aa0a8;--acc:#7457ff;--acc2:#9b86ff;--star:#f5c518;--c:#8b93a1;--bar:57px}
[data-s="Planning"]{--c:#8b93a1}[data-s="In progress"]{--c:#4f9dff}[data-s="Paused"]{--c:#f0b429}[data-s="Completed"]{--c:#22c58b}[data-s="Dropped"]{--c:#ef5d5d}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}:focus-visible{outline:2px solid var(--acc2);outline-offset:2px}
ul,ol{list-style:none;margin:0;padding:0}img{max-width:100%;height:auto}
h1{font-size:1.5rem;line-height:1.2;font-weight:700;margin:0}
h2{font-size:1.125rem;font-weight:700;margin:2rem 0 .75rem}
.i{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;flex:none}

.shell{display:grid;grid-template-columns:250px minmax(0,1fr);min-height:100vh}

/* sidebar: one 24px inset shared by the logo, icons and footer */
aside{position:sticky;top:0;height:100vh;overflow-y:auto;background:var(--side);border-right:1px solid var(--line);display:flex;flex-direction:column}
.logo{display:flex;align-items:center;height:var(--bar);flex:none;padding:0 24px;font-size:1.35rem;font-weight:700;letter-spacing:-.01em;border-bottom:1px solid var(--line)}
aside nav,.side-foot{padding:12px}
aside nav a,.side-add{display:flex;align-items:center;gap:12px;height:40px;padding:0 12px;border-radius:8px;color:#c9ccd1;font-size:.9375rem}
aside nav li+li{margin-top:2px}
aside nav a:hover,.side-add:hover{background:var(--surf);color:var(--fg)}
aside nav a.on{background:#30343b;color:var(--fg)}aside nav a.on .i{color:var(--acc2)}
aside nav span{flex:1}aside small{font-size:.75rem;color:var(--mut);font-variant-numeric:tabular-nums}
.side-foot{margin-top:auto;border-top:1px solid var(--line)}

/* top bar, same height and rule as the logo cell */
.top{position:sticky;top:0;z-index:5;height:var(--bar);display:flex;align-items:center;justify-content:center;padding:0 24px;
  background:var(--bg);border-bottom:1px solid var(--line)}
.find{position:relative;display:flex;align-items:center;gap:8px;width:100%;max-width:680px;height:40px;padding:0 6px 0 12px;border-radius:8px;background:var(--surf);border:1px solid transparent}
.find:focus-within{border-color:var(--acc)}.find>.i{color:var(--mut);width:18px;height:18px}
.find input,.find select{background:transparent;border:0;padding:6px;box-shadow:none!important}.find input{flex:1;min-width:0}.find select{color:#c9ccd1}
.sugg{position:absolute;top:calc(100% + 6px);left:0;right:0;padding:6px;background:var(--side);border:1px solid var(--line);border-radius:8px;box-shadow:0 16px 40px rgba(0,0,0,.5);max-height:70vh;overflow-y:auto}
.sugg a{display:flex;gap:12px;align-items:center;padding:6px 8px;border-radius:6px}
.sugg a:hover,.sugg a:focus{background:var(--surf);outline:0}
.sugg img,.sugg i{width:34px;height:50px;object-fit:cover;border-radius:4px;background:#353a41;flex:none}
.sugg b{display:block;font-size:.875rem;font-weight:600}.sugg small{color:var(--mut);font-size:.75rem}
.sugg .all{justify-content:center;color:var(--acc2);font-size:.875rem;padding:10px}

.page{max-width:1600px;margin:0 auto;padding:32px clamp(16px,4vw,48px) 48px}
.head{display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between;margin-bottom:20px}
.head .meta{margin:4px 0 0;font-size:.875rem}
.acts{display:flex;gap:8px;align-items:center}.acts form{margin:0}
.btn{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 14px;border-radius:6px;background:var(--acc);color:#fff;font-weight:600;font-size:.875rem}
.btn:hover{filter:brightness(1.1)}

/* genre tabs inside a category, status filters below */
.gtabs{display:flex;flex-wrap:wrap;align-items:center;column-gap:24px;border-bottom:1px solid var(--line);margin-bottom:16px}
.gtabs>a{display:inline-flex;align-items:baseline;gap:6px;padding:10px 0;margin-bottom:-1px;border-bottom:2px solid transparent;color:var(--mut);font-size:.9375rem}
.gtabs>a:hover{color:var(--fg)}.gtabs>a.on{color:var(--fg);border-bottom-color:var(--acc);font-weight:600}
.gtabs small{font-size:.75rem;color:var(--mut);font-weight:400}
.newg{position:relative}.newg summary{cursor:pointer;list-style:none;padding:10px 0;color:var(--acc2);font-size:.9375rem}
.newg summary::-webkit-details-marker{display:none}
.newg form{position:absolute;z-index:4;top:100%;left:0;display:flex;gap:8px;padding:10px;width:max-content;background:var(--side);border:1px solid var(--line);border-radius:8px;box-shadow:0 12px 30px rgba(0,0,0,.45)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:24px}
.chips a,.seg a{display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 12px;border-radius:6px;font-size:.875rem;background:var(--surf);color:#c9ccd1}
.chips a:hover,.seg a:hover{color:var(--fg);background:#32363d}
.chips a[data-s]::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--c)}
.chips a.on,.seg a.on{background:var(--acc);color:#fff}
.seg{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 24px}

/* poster grid */
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:20px 16px}
.card{position:relative;background:var(--surf);border-radius:6px;overflow:hidden;display:flex;flex-direction:column}
.cover{position:relative}.cover>a{display:block}
.card img,.ph{width:100%;height:auto;aspect-ratio:2/3;object-fit:cover;display:block;background:#353a41}
.card[data-t=music] img{object-fit:contain;background:#16181b}
.grid[data-t=music] img,.grid[data-t=music] .ph{aspect-ratio:1;object-fit:cover}
.card h3{margin:0;padding:10px 12px;font-size:.875rem;line-height:1.3;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card .sub{margin:-6px 12px 10px;font-size:.75rem;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar{display:block;height:4px;background:#3a3f47;margin-top:auto}.bar::before{content:"";display:block;height:100%;width:var(--p);background:var(--c)}
/* badges over artwork: solid tint, no backdrop blur (blur on every badge made scrolling slow) */
.tl{position:absolute;top:8px;left:8px;right:8px;display:flex;flex-direction:column;align-items:flex-start;gap:4px;pointer-events:none}
.b{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 7px;border-radius:5px;font-size:.8125rem;font-weight:500;color:#fff;background:rgba(18,20,24,.82);font-variant-numeric:tabular-nums}
.b .i{width:15px;height:15px}.b .ok{color:var(--c)}.b .star{fill:var(--star);stroke:var(--star)}
.b .dot{width:8px;height:8px;border-radius:50%;background:var(--c)}
.bl{position:absolute;left:8px;bottom:8px;pointer-events:none}
.quick{position:absolute;right:8px;bottom:8px;margin:0}
.quick button{height:24px;padding:0 8px;border-radius:5px;font-size:.8125rem;color:#fff;background:rgba(18,20,24,.82);border:1px solid rgba(255,255,255,.18)}
.quick button:hover{background:var(--acc);border-color:var(--acc)}
.quick .add{width:34px;height:34px;padding:0;border-radius:50%;display:grid;place-items:center}

.pager{display:flex;justify-content:center;gap:6px;margin-top:40px}
.pager a,.pager span{min-width:40px;height:40px;display:grid;place-items:center;border-radius:6px;background:var(--surf)}
.pager a:hover{background:#32363d}.pager .on{background:var(--acc);color:#fff}.pager .off{opacity:.4}
.pager-note{text-align:center;color:var(--mut);font-size:.875rem;margin:12px 0 0}

/* details */
.detail{display:grid;grid-template-columns:240px minmax(0,1fr);gap:36px;align-items:start}
.poster img,.poster .ph{width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:8px;display:block}
.detail[data-t=music] .poster img,.detail[data-t=music] .poster .ph{aspect-ratio:1}
.detail h1{font-size:1.875rem}
.gtags{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}.gtags li{padding:3px 10px;border-radius:999px;background:var(--surf);font-size:.8125rem;color:#c9ccd1}
.desc{max-width:70ch;white-space:pre-line;color:#c9ccd1;margin:0 0 20px}
.facts{display:flex;flex-wrap:wrap;gap:8px 32px;margin:0 0 8px}.facts dt{font-size:.75rem;color:var(--mut)}.facts dd{margin:0;font-weight:600}
.strip{display:grid;grid-auto-flow:column;grid-auto-columns:120px;gap:12px;overflow-x:auto;padding-bottom:8px}
.mini{display:flex;flex-direction:column;font-size:.8125rem}
.mini img,.mini .ph{width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:6px;margin-bottom:6px;outline:2px solid transparent;outline-offset:-2px}
.mini.on img,.mini.on .ph{outline-color:var(--acc2)}a.mini:hover b{color:var(--acc2)}
.mini b{font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.mini small{color:var(--mut)}
.tracks{counter-reset:t;max-width:640px;border-top:1px solid var(--line)}
.tracks li{counter-increment:t;display:flex;gap:16px;padding:8px 4px;border-bottom:1px solid var(--line)}
.tracks li::before{content:counter(t);width:24px;text-align:right;color:var(--mut);font-variant-numeric:tabular-nums}
.tracks span{flex:1}.tracks time{color:var(--mut);font-variant-numeric:tabular-nums}

/* forms */
input,select,textarea,button{font:inherit;color:var(--fg);padding:8px 12px;border-radius:6px;border:1px solid var(--line);background:#202328}
input:focus,select:focus,textarea:focus{border-color:var(--acc);outline:0;box-shadow:0 0 0 3px color-mix(in srgb,var(--acc) 30%,transparent)}
button{background:var(--acc);color:#fff;border:0;font-weight:600;padding:8px 18px;cursor:pointer}
button:hover{filter:brightness(1.1)}
button.danger{background:transparent;color:#ef5d5d;border:1px solid rgba(239,93,93,.45)}
.err{color:#ef5d5d}
.panel{background:var(--side);border:1px solid var(--line);border-radius:10px;padding:28px;margin-top:32px}.panel>h1,.panel>h2{margin-top:0}
.meta{color:var(--mut);margin:6px 0 20px}
.fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:16px;margin-bottom:20px}
label{display:flex;flex-direction:column;gap:6px;color:var(--mut);font-size:.8125rem}.wide{grid-column:1/-1}
fieldset{border:0;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
legend{color:var(--mut);font-size:.8125rem;padding:0;margin-bottom:6px}fieldset .meta{margin:0;font-size:.875rem}
.tick{flex-direction:row;align-items:center;gap:8px;padding:5px 12px;border-radius:6px;font-size:.875rem;color:var(--fg);cursor:pointer;background:var(--surf);border:1px solid var(--line)}
.tick input{margin:0;padding:0;accent-color:var(--acc)}.tick:has(:checked){border-color:var(--acc);background:color-mix(in srgb,var(--acc) 22%,var(--surf))}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}

@media (max-width:760px){
  .shell{grid-template-columns:1fr;align-content:start}
  aside{position:static;height:auto;flex-direction:row;align-items:center;border-right:0;border-bottom:1px solid var(--line)}
  .logo{height:52px;border:0;padding:0 16px;font-size:1.15rem}
  aside nav{padding:6px;overflow-x:auto;scrollbar-width:none;min-width:0}aside nav>ul{display:flex;gap:2px}aside nav li+li{margin:0}
  aside nav a{white-space:nowrap;height:36px;padding:0 10px;gap:6px}aside nav a small,.side-foot{display:none}
  .top{padding:0 12px}.page{padding:20px 12px 40px}
  .detail{grid-template-columns:1fr;gap:20px}.poster{max-width:180px}.panel{padding:16px}
  .grid{grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:14px 10px}}`;

const JS = `const f = document.querySelector('.find'), box = document.getElementById('sugg');
let timer, ctl;
const close = () => { box.hidden = true; f.q.setAttribute('aria-expanded', 'false'); };
const suggest = () => {
  clearTimeout(timer);
  const q = f.q.value.trim();
  if (q.length < 2) return close();
  timer = setTimeout(async () => {
    ctl?.abort(); ctl = new AbortController();
    try {
      const r = await fetch('/suggest?' + new URLSearchParams({ type: f.type.value, q }), { signal: ctl.signal });
      if (f.q.value.trim() !== q) return;
      box.innerHTML = await r.text(); box.hidden = false; f.q.setAttribute('aria-expanded', 'true');
    } catch {}
  }, 300);
};
f.q.addEventListener('input', suggest);
f.type.addEventListener('change', suggest);
f.addEventListener('keydown', e => {
  const links = [...box.querySelectorAll('a')], i = links.indexOf(document.activeElement);
  if (e.key === 'Escape') { close(); f.q.focus(); }
  else if (!box.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); (links[e.key === 'ArrowDown' ? i + 1 : i - 1] ?? f.q).focus(); }
});
f.addEventListener('focusout', e => { if (!f.contains(e.relatedTarget)) close(); });

// +1 without a full page reload: post, then swap in the card from the page the server sends back
document.addEventListener('submit', async e => {
  const form = e.target;
  if (!form.matches('.quick[data-inc]')) return;
  e.preventDefault();
  const card = form.closest('.card');
  const r = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) });
  const next = new DOMParser().parseFromString(await r.text(), 'text/html').getElementById(card.id);
  next ? card.replaceWith(next) : card.remove(); // gone means it no longer matches this filter, e.g. now Completed
});

// details from the source load after the page, so the page itself is instant
for (const el of document.querySelectorAll('[data-src]'))
  fetch(el.dataset.src).then(r => r.text()).then(h => { el.innerHTML = h; }, () => { el.innerHTML = '<p class=meta>Could not load details.</p>'; });`;

const asset = (body, type) => ({ body, type, v: crypto.createHash('sha1').update(body).digest('hex').slice(0, 10) });
const ASSETS = { '/app.css': asset(CSS, 'text/css; charset=utf-8'), '/app.js': asset(JS, 'text/javascript; charset=utf-8') };

// ---------- HTML ----------

const ICONS = {
  all: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  anime: '<circle cx="12" cy="12" r="9"/><path d="m10 8.5 5 3.5-5 3.5z"/>',
  manga: '<path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5M9 13h7M9 17h5"/>',
  movie: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  tv: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="m8 3 4 4 4-4"/>',
  game: '<rect x="2" y="7" width="20" height="11" rx="4"/><path d="M7 10.5v4M5 12.5h4M15.5 12h.01M18 14h.01"/>',
  book: '<path d="M5 5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2z"/><path d="M5 20a2 2 0 0 0 2 1h12v-3"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  plus: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.5"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
};
const icon = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden=true>${ICONS[n]}</svg>`;

const options = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('');
const typeOptions = cur => options(Object.entries(TYPES).map(([k, c]) => [k, c.name]), cur);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function sidebar(db, type) {
  const counts = Object.fromEntries(db.prepare('SELECT type, COUNT(*) n FROM items GROUP BY type').all().map(r => [r.type, r.n]));
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const row = (href, ic, label, n, on) => `<a href="${href}"${on ? ' class=on aria-current=page' : ''}>${icon(ic)}<span>${label}</span><small>${n || ''}</small></a>`;
  return `<aside><a class=logo href="/">MediaKat</a><nav aria-label=Categories><ul>
<li>${row('/', 'all', 'All media', all, !type)}</li>
${Object.entries(TYPES).map(([k, c]) => `<li>${row(`/?type=${k}`, k, c.name, counts[k], k === type)}</li>`).join('')}
</ul></nav><div class=side-foot><a class=side-add href="/new${type ? `?type=${type}` : ''}">${icon('plus')}Add manually</a></div></aside>`;
}

function layout(db, title, body, { type, q = '' } = {}) {
  // warm up connections to the image hosts this page uses
  const hosts = [...new Set([...body.matchAll(/src="(https:\/\/[^/"]+)/g)].map(m => m[1]))].slice(0, 4);
  return `<!doctype html><html lang=en><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1"><meta name=theme-color content="#1c1f23"><title>${esc(title)} · MediaKat</title>
${hosts.map(h => `<link rel=preconnect href="${esc(h)}">`).join('')}<link rel=stylesheet href="/app.css?v=${ASSETS['/app.css'].v}"><script src="/app.js?v=${ASSETS['/app.js'].v}" defer></script></head><body>
<div class=shell>${sidebar(db, type)}<div>
<header class=top><form action="/search" role=search class=find>${icon('search')}
<input name=q value="${esc(q)}" placeholder="Search for a title to add" aria-label="Title to search" required autocomplete=off aria-controls=sugg aria-expanded=false>
<select name=type aria-label="Category to search">${typeOptions(type)}</select><div id=sugg class=sugg hidden></div></form></header>
<main class=page>${body}</main></div></div></body></html>`;
}

// the first rows load straight away; everything below the fold waits until scrolled near
const img = (it, i = 99) => it.image
  ? `<img src="${esc(it.image)}" alt="" width=300 height=450 decoding=async ${i < 6 ? 'fetchpriority=high' : i < 18 ? '' : 'loading=lazy'} onerror="this.outerHTML='&lt;div class=ph&gt;&lt;/div&gt;'">`
  : '<div class=ph></div>';

// A library entry: status/date and score badges on the art, progress bottom-left, status-coloured progress bar underneath.
function card(it, i) {
  const c = TYPES[it.type];
  const done = it.status === 'Completed';
  const prog = !c.done ? '' : it.total ? `${it.progress} / ${it.total}` : it.progress ? `${it.progress} ${c.unit}` : '';
  const pct = done ? 100 : it.total ? Math.min(100, Math.round(it.progress / it.total * 100)) : 100;
  const status = done ? `<span class=b>${icon('check', 'ok')}${it.end_date || 'Completed'}</span>` : `<span class=b><i class=dot></i>${esc(statusName(it.type, it.status))}</span>`;
  return `<article class=card id=c${it.id} data-t=${it.type} data-s="${esc(it.status)}"><div class=cover><a href="/item/${it.id}" tabindex=-1 aria-hidden=true>${img(it, i)}</a>
<div class=tl>${status}${it.score != null ? `<span class=b>${icon('star', 'star')}${it.score}</span>` : ''}</div>
${prog ? `<span class="b bl">${prog}</span>` : ''}
${c.inc && it.status === 'In progress' ? `<form method=post action="/item/${it.id}/inc" class=quick data-inc><button aria-label="Add 1 ${c.unit} to ${esc(it.title)}">+1 ${c.unit}</button></form>` : ''}</div>
<h3><a href="/item/${it.id}" title="${esc(it.title)}">${esc(it.title)}</a></h3><i class=bar style="--p:${pct}%" aria-label="${esc(statusName(it.type, it.status))}${prog ? `, ${prog}` : ''}"></i></article>`;
}

function pager(page, pages, href, total) {
  if (pages < 2) return '';
  const nums = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  const link = (n, label, aria) => n < 1 || n > pages ? `<span class=off aria-hidden=true>${label}</span>` : `<a href="${href(n)}" aria-label="${aria}">${label}</a>`;
  const cells = nums.flatMap((n, i) => [i && n - nums[i - 1] > 1 ? '<span class=off>…</span>' : '',
    n === page ? `<span class=on aria-current=page>${n}</span>` : link(n, n, `Page ${n}`)]);
  return `<nav class=pager aria-label=Pages>${link(page - 1, '‹', 'Previous page')}${cells.join('')}${link(page + 1, '›', 'Next page')}</nav>
<p class=pager-note>Page ${page} of ${pages} (${plural(total, 'title')})</p>`;
}

const PAGE = 60;

function genreTabs(db, type, genre) {
  const c = TYPES[type];
  return `<nav class=gtabs aria-label="${c.name} genres"><a href="/?type=${type}"${genre ? '' : ' class=on aria-current=page'}>All</a>
${genresOf(db, type).map(g => `<a href="/?${qs({ type, genre: g.id })}"${g.id === genre ? ' class=on aria-current=page' : ''}>${esc(g.name)}<small>${g.n}</small></a>`).join('')}
<details class=newg><summary>+ New genre</summary><form method=post action="/genres"><input type=hidden name=type value="${type}">
<input name=name placeholder="e.g. ${type === 'music' ? 'Rock' : type === 'game' ? 'Metroidvania' : 'Comfort watch'}" aria-label="New ${c.one} genre" required maxlength=40><button>Create</button></form></details></nav>`;
}

function home(db, { type, status, genre, page }) {
  type = TYPES[type] ? type : undefined;
  status = STATUSES.includes(status) ? status : undefined;
  const g = type && genre ? db.prepare('SELECT * FROM genres WHERE id = ? AND type = ?').get(+genre || 0, type) : undefined;
  const where = [type && 'type = :type', status && 'status = :status', g && 'id IN (SELECT item_id FROM item_genres WHERE genre_id = :genre)'].filter(Boolean);
  const params = Object.fromEntries(Object.entries({ type, status, genre: g?.id }).filter(([, v]) => v));
  const sql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const { n } = db.prepare(`SELECT COUNT(*) n FROM items ${sql}`).get(params);
  const pages = Math.max(1, Math.ceil(n / PAGE));
  page = Math.min(pages, Math.max(1, parseInt(page) || 1));
  const items = db.prepare(`SELECT * FROM items ${sql} ORDER BY updated_at DESC, id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`).all(params);
  const c = TYPES[type];
  const chips = [undefined, ...STATUSES].map(s => `<a class="${s === status ? 'on' : ''}"${s ? ` data-s="${s}"` : ''} href="/?${qs({ type, genre: g?.id, status: s })}">${s ? statusName(type, s) : 'All'}</a>`).join('');
  const empty = g ? `No ${c.one}s tagged ${esc(g.name)} yet. Tick this genre when you edit a ${c.one}, or add one now.`
    : status ? `Nothing marked ${esc(statusName(type, status))}.`
    : c ? `No ${c.name.toLowerCase()} yet. Search above, or add one manually.` : 'Your library is empty. Search above to add your first title.';
  return layout(db, g ? `${g.name} · ${c.name}` : c?.name || 'All media', `<div class=head><div><h1>${c ? c.name : 'All media'}</h1><p class=meta>${plural(n, 'title')}</p></div>
<div class=acts>${g ? `<form method=post action="/genres/${g.id}/delete" onsubmit="return confirm('Delete the genre ${esc(g.name)}? Titles in it stay in your library.')"><button class=danger>Delete ${esc(g.name)}</button></form>` : ''}
<a class=btn href="/new?${qs({ type, genre: g?.id })}">${icon('add')}Add ${c ? c.one : 'manually'}</a></div></div>
${type ? genreTabs(db, type, g?.id) : ''}<nav class=chips aria-label="Filter by status">${chips}</nav>
${items.length ? `<div class=grid${type ? ` data-t=${type}` : ''}>${items.map(card).join('')}</div>` : `<p class=meta>${empty}</p>`}
${pager(page, pages, p => `/?${qs({ type, genre: g?.id, status, page: p > 1 && p })}`, n)}`, { type });
}

const infoHref = (type, r) => `/info?${qs({ type, source: r.source, id: r.source_id })}`;

async function searchPage(db, { type, q = '' }) {
  if (!TYPES[type]) type = 'anime';
  const c = TYPES[type];
  q = q.trim().slice(0, 200);
  let body;
  try {
    const results = q ? await search(type, q) : [];
    const has = db.prepare('SELECT * FROM items WHERE type = ? AND source = ? AND source_id = ?');
    body = results.length ? `<div class=grid data-t=${type}>${results.map((r, i) => {
      const found = has.get(type, r.source, String(r.source_id));
      if (found) return card(found, i); // already tracked: show it the way the library does
      const hidden = Object.entries({ type, ...r }).map(([k, v]) => v == null ? '' : `<input type=hidden name=${k} value="${esc(v)}">`).join('');
      const sub = [r.creator && esc(r.creator), r.year, c.total && r.total && `${r.total} ${c.unit}`].filter(Boolean).join(', ');
      return `<article class=card data-t=${type}><div class=cover><a href="${esc(infoHref(type, r))}" tabindex=-1 aria-hidden=true>${img(r, i)}</a>
<form method=post action="/add" class=quick>${hidden}<button class=add aria-label="Add ${esc(r.title)} to library" title="Add to library">${icon('add')}</button></form></div>
<h3><a href="${esc(infoHref(type, r))}" title="${esc(r.title)}">${esc(r.title)}</a></h3>${sub ? `<p class=sub>${sub}</p>` : ''}</article>`;
    }).join('')}</div>` : '<p class=meta>No results. Try another spelling, or add it manually.</p>';
  } catch (e) {
    body = `<p class=err>${esc(e.message)}</p>`;
  }
  return layout(db, `Search: ${q}`, `<div class=head><div><h1>Search results</h1><p class=meta>${c.name} matching “${esc(q)}”</p></div>
<div class=acts><a class=btn href="/new?type=${type}">${icon('add')}Add ${c.one} manually</a></div></div>${body}`, { type, q });
}

async function suggest(db, type, q) {
  const local = db.prepare('SELECT * FROM items WHERE type = ? AND instr(lower(title), lower(?)) > 0 ORDER BY updated_at DESC LIMIT 4').all(type, q);
  const remote = (await search(type, q).catch(() => []))
    .filter(r => !local.some(l => l.source === r.source && l.source_id === String(r.source_id))).slice(0, 6);
  const rows = [...local.map(it => ({ ...it, sub: `In your library, ${statusName(type, it.status)}`, href: `/item/${it.id}` })),
    ...remote.map(r => ({ ...r, sub: [r.creator, r.year].filter(Boolean).join(', '), href: infoHref(type, r) }))];
  return rows.map(r => `<a href="${esc(r.href)}">${r.image ? `<img src="${esc(r.image)}" alt="" loading=lazy>` : '<i></i>'}<span><b>${esc(r.title)}</b><small>${esc(r.sub)}</small></span></a>`).join('')
    + `<a class=all href="/search?${qs({ type, q })}">See all results for “${esc(q)}”</a>`;
}

const mini = n => {
  const tag = n.href ? `a href="${esc(n.href)}"` : 'div';
  return `<${tag} class="mini${n.current ? ' on' : ''}"${n.current ? ' aria-current=page' : ''}>${img(n)}<b>${esc(n.title)}</b><small>${esc(n.sub)}</small></${n.href ? 'a' : 'div'}>`;
};
const dur = ms => { const s = Math.round(ms / 1000); return ms ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : ''; };

function about(d) {
  if (!d) return '';
  const facts = d.facts.filter(([, v]) => v);
  return `${d.genres.length ? `<ul class=gtags aria-label=Genres>${d.genres.map(g => `<li>${esc(g)}</li>`).join('')}</ul>` : ''}
${d.description ? `<p class=desc>${esc(d.description)}</p>` : ''}
${facts.length ? `<dl class=facts>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
${d.seasons?.items.length ? `<h2>${esc(d.seasons.label)}</h2><div class=strip>${d.seasons.items.map(mini).join('')}</div>` : ''}
${d.tracks?.length ? `<h2>Tracklist</h2><ol class=tracks>${d.tracks.map(t => `<li><span>${esc(t.title)}</span><time>${dur(t.length)}</time></li>`).join('')}</ol>` : ''}
${d.related?.length ? `<h2>Related</h2><div class=strip>${d.related.map(mini).join('')}</div>` : ''}`;
}

const aboutFragment = (type, source, id) => details(type, source, id).then(about, e => `<p class=meta>Couldn't load details: ${esc(e.message)}</p>`);

const detailHead = (it, body) => `<div class=detail data-t=${it.type}><div class=poster>${img(it, 0)}</div><div>
<h1>${esc(it.title)}</h1><p class=meta>${[it.creator && esc(it.creator), it.year, TYPES[it.type].name, SOURCES[it.source]].filter(Boolean).join(', ')}</p>${body}</div></div>`;

async function infoPage(db, { type, source, id }) {
  const d = await details(type, source, id);
  const r = { ...d, source, source_id: id };
  const keep = ['title', 'image', 'year', 'total', 'creator'];
  const hidden = Object.entries({ type, source, source_id: id, ...Object.fromEntries(keep.map(k => [k, d[k]])) })
    .map(([k, v]) => v == null || v === false ? '' : `<input type=hidden name=${k} value="${esc(v)}">`).join('');
  return layout(db, d.title, detailHead({ ...r, type }, `<form method=post action="/add" class=row style="margin-bottom:24px">${hidden}<button>${icon('add')} Add to library</button></form>${about(d)}`), { type });
}

function editForm(db, it, isNew) {
  const c = TYPES[it.type];
  const field = (label, name, type = 'text', extra = '') =>
    `<label>${label}<input type=${type} name=${name} value="${esc(it[name])}" ${extra}></label>`;
  const on = new Set((it.genres || []).map(String));
  const genres = genresOf(db, it.type);
  return `<form method=post action="${isNew ? '/add' : `/item/${it.id}`}">${isNew ? `<input type=hidden name=type value="${it.type}">` : ''}
<input type=hidden name=genres_sent value=1><div class=fields>
<label class=wide>Title<input name=title value="${esc(it.title)}" required maxlength=300${isNew ? ' autofocus' : ''}></label>
${field(c.creator, 'creator', 'text', 'maxlength=200')}
${field('Year', 'year', 'number', 'min=0 max=3000')}
<label>Status<select name=status>${options(STATUSES.map(s => [s, statusName(it.type, s)]), it.status)}</select></label>
${field('Score (0–10)', 'score', 'number', 'min=0 max=10 step=0.1')}
${c.done ? field(c.done, 'progress', 'number', 'min=0') : ''}
${c.total ? field(c.total, 'total', 'number', 'min=0') : ''}
${c.when ? field(c.when, 'end_date', 'date') : field('Started', 'start_date', 'date') + field('Finished', 'end_date', 'date')}
<fieldset class=wide><legend>Your genres</legend>${genres.length ? genres.map(g => `<label class=tick><input type=checkbox name=genre value=${g.id}${on.has(String(g.id)) ? ' checked' : ''}>${esc(g.name)}</label>`).join('')
    : `<p class=meta>No ${c.one} genres yet. Create one with “+ New genre” on the ${c.name} page.</p>`}</fieldset>
<label class=wide>Cover image URL<input type=url name=image value="${esc(it.image)}"></label>
<label class=wide>Notes<textarea name=notes rows=4 maxlength=10000>${esc(it.notes)}</textarea></label>
</div><button>${isNew ? `Add ${c.one}` : 'Save changes'}</button></form>`;
}

function newPage(db, { type, genre }) {
  const seg = Object.entries(TYPES).map(([k, c]) => `<a href="/new?type=${k}"${k === type ? ' class=on aria-current=page' : ''}>${c.name}</a>`).join('');
  if (!TYPES[type]) return layout(db, 'Add manually', `<div class=panel><h1>What are you adding?</h1><p class=meta>Each category has its own fields.</p><nav class=seg aria-label="Category">${seg}</nav></div>`);
  return layout(db, `Add ${TYPES[type].one}`, `<div class=panel><h1>Add ${TYPES[type].one}</h1><nav class=seg aria-label="Category">${seg}</nav>
${editForm(db, { type, status: 'Planning', progress: 0, genres: [genre] }, true)}</div>`, { type });
}

function itemPage(db, it) {
  it.genres = db.prepare('SELECT genre_id FROM item_genres WHERE item_id = ?').all(it.id).map(r => r.genre_id);
  const src = it.source !== 'manual' && `/item/${it.id}/about`;
  return layout(db, it.title, `${detailHead(it, src ? `<div data-src="${src}"><p class=meta>Loading details…</p></div>` : '')}
<section class=panel><h2>Your entry</h2>${editForm(db, it, false)}
<form method=post action="/item/${it.id}/delete" onsubmit="return confirm('Delete this entry?')" style="margin-top:16px"><button class=danger>Delete</button></form></section>`, { type: it.type });
}

// ---------- HTTP ----------

function authorized(req) {
  const pw = process.env.MEDIAKAT_PASSWORD;
  if (!pw) return true;
  const b64 = (req.headers.authorization || '').replace(/^Basic /, '');
  const given = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
  const h = s => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(given), h(pw));
}

async function readForm(req) {
  let body = '';
  for await (const chunk of req) if ((body += chunk).length > 100000) throw new Bad('Form too large');
  const params = new URLSearchParams(body);
  return { ...Object.fromEntries(params), genres: params.getAll('genre') };
}

const send = (res, code, body, headers = {}) => res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', ...headers }).end(body);
const redirect = (res, to) => res.writeHead(303, { Location: to }).end();
const back = req => { try { return '/' + new URL(req.headers.referer).pathname.replace(/^\/+/, '') + new URL(req.headers.referer).search; } catch { return '/'; } };

async function handle(db, req, res) {
  if (!authorized(req)) return send(res, 401, 'Password required', { 'WWW-Authenticate': 'Basic realm="MediaKat"' });
  const origin = req.headers.origin, host = req.headers.host;
  // basic-auth credentials ride along on cross-site form posts, so refuse those (CSRF)
  if (req.method === 'POST' && origin && origin !== `http://${host}` && origin !== `https://${host}`) return send(res, 403, 'Cross-origin request blocked');

  const url = new URL(req.url, 'http://x'), q = Object.fromEntries(url.searchParams), p = url.pathname;
  const a = ASSETS[p];
  if (a) return send(res, 200, a.body, { 'Content-Type': a.type, 'Cache-Control': 'public, max-age=31536000, immutable' });
  const m = p.match(/^\/item\/(\d+)(?:\/(inc|delete|about))?$/);
  const item = m && db.prepare('SELECT * FROM items WHERE id = ?').get(m[1]);
  if (m && !item) return send(res, 404, layout(db, 'Not found', '<p>No such entry.</p>'));

  if (req.method === 'GET') {
    if (p === '/') return send(res, 200, home(db, q));
    if (p === '/search') return send(res, 200, await searchPage(db, q));
    if (p === '/suggest') return send(res, 200, TYPES[q.type] && q.q?.trim().length >= 2 ? await suggest(db, q.type, q.q.trim().slice(0, 200)) : '');
    if (p === '/info') {
      if (!TYPES[q.type] || !SOURCES[q.source] || q.source === 'manual' || !q.id) throw new Bad('Invalid details link');
      const found = db.prepare('SELECT id FROM items WHERE type = ? AND source = ? AND source_id = ?').get(q.type, q.source, q.id);
      return found ? redirect(res, `/item/${found.id}`) : send(res, 200, await infoPage(db, q));
    }
    if (p === '/new') return send(res, 200, newPage(db, q));
    if (m && !m[2]) return send(res, 200, itemPage(db, item));
    if (m?.[2] === 'about') return send(res, 200, item.source === 'manual' ? '' : await aboutFragment(item.type, item.source, item.source_id));
  }
  if (req.method === 'POST') {
    const f = await readForm(req);
    if (p === '/add') {
      if (!TYPES[f.type]) throw new Bad('Invalid category');
      const source = f.source || 'manual';
      if (!SOURCES[source]) throw new Bad('Invalid source');
      const source_id = source === 'manual' ? null : String(f.source_id ?? '').slice(0, 100);
      if (source_id === '') throw new Bad('Missing source id');
      const { id } = db.prepare(INSERT).get({ type: f.type, source, source_id, ...rules(clean(f, f.type)) });
      if (f.genres_sent) setGenres(db, id, f.type, f.genres);
      return redirect(res, `/item/${id}`);
    }
    if (m && !m[2]) {
      db.prepare(UPDATE).run({ id: item.id, ...rules(clean(f, item.type)) });
      if (f.genres_sent) setGenres(db, item.id, item.type, f.genres);
      return redirect(res, `/?type=${item.type}`);
    }
    if (m?.[2] === 'inc') {
      db.prepare(UPDATE).run({ id: item.id, ...rules(clean({ ...item, progress: item.progress + 1 }, item.type)) });
      return redirect(res, back(req));
    }
    if (m?.[2] === 'delete') {
      db.prepare('DELETE FROM items WHERE id = ?').run(item.id);
      return redirect(res, `/?type=${item.type}`);
    }
    if (p === '/genres') {
      if (!TYPES[f.type]) throw new Bad('Invalid category');
      const name = String(f.name ?? '').trim();
      if (!name || name.length > 40) throw new Bad('Genre names need 1 to 40 characters');
      db.prepare('INSERT OR IGNORE INTO genres (type, name) VALUES (?, ?)').run(f.type, name);
      const { id } = db.prepare('SELECT id FROM genres WHERE type = ? AND name = ?').get(f.type, name);
      return redirect(res, `/?type=${f.type}&genre=${id}`);
    }
    const gm = p.match(/^\/genres\/(\d+)\/delete$/);
    const genre = gm && db.prepare('SELECT * FROM genres WHERE id = ?').get(gm[1]);
    if (genre) {
      db.prepare('DELETE FROM genres WHERE id = ?').run(genre.id);
      return redirect(res, `/?type=${genre.type}`);
    }
  }
  send(res, 404, layout(db, 'Not found', '<p>Page not found.</p>'));
}

export const app = db => (req, res) => handle(db, req, res).catch(e => {
  if (!(e instanceof Bad)) console.error(e);
  if (!res.headersSent) send(res, e instanceof Bad ? 400 : 500, layout(db, 'Error', `<p class=err>${esc(e.message)}</p><p><a href="/">Back to library</a></p>`));
});

if (import.meta.main) {
  const db = openDb(process.env.MEDIAKAT_DB || 'mediakat.db');
  const host = process.env.HOST || '127.0.0.1', port = +process.env.PORT || 8000;
  http.createServer(app(db)).listen(port, host, () => console.log(`MediaKat running at http://${host}:${port}`));
}
