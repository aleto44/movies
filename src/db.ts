// The database: one SQLite file, normalized. See ../../README.md ("Data") for what each table means.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type DB = DatabaseSync;
export const LISTS = ['movies', 'shows', 'christmas', 'halloween'] as const;
export type ListId = (typeof LISTS)[number];
export const HOLIDAY: ReadonlySet<string> = new Set(['christmas', 'halloween']);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS person (
  id      INTEGER PRIMARY KEY,
  name    TEXT NOT NULL UNIQUE,
  login   TEXT UNIQUE,                 -- Tailscale login (who a request is from)
  color   TEXT NOT NULL
);

-- A movie or show. Linked ones carry TMDB's id and details; a few typed-in ones aren't linked (tmdb_id NULL).
CREATE TABLE IF NOT EXISTS title (
  id             INTEGER PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('movie', 'tv')),
  tmdb_id        INTEGER,
  name           TEXT NOT NULL,        -- what we show (TMDB's title, "(year)" only when another well-known one shares it)
  original_name  TEXT,
  year           INTEGER,
  poster         TEXT,                 -- TMDB image path, /abc.jpg
  runtime        INTEGER,              -- minutes; a show's is one typical episode
  seasons        INTEGER,              -- shows: how many it has
  overview       TEXT,
  language       TEXT,
  score          REAL,                 -- TMDB users' average, out of 10
  votes          INTEGER,
  details_at     TEXT,                 -- when genres/credits/overview were last fetched
  providers_at   TEXT,                 -- when where-to-watch was last fetched
  providers_link TEXT,
  UNIQUE (kind, tmdb_id)
);
CREATE TABLE IF NOT EXISTS genre (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS title_genre (
  title_id INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genre(id),
  PRIMARY KEY (title_id, genre_id)
);
CREATE TABLE IF NOT EXISTS talent (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS credit (
  title_id  INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('director', 'cast')),   -- a show's creators count as its directors
  ord       INTEGER NOT NULL,
  talent_id INTEGER NOT NULL REFERENCES talent(id),
  PRIMARY KEY (title_id, role, ord)
);
CREATE TABLE IF NOT EXISTS title_country (
  title_id INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  country  TEXT NOT NULL,
  PRIMARY KEY (title_id, country)
);

-- Streaming services (TMDB provider ids) and where each title streams in the US (JustWatch data via TMDB).
CREATE TABLE IF NOT EXISTS provider (
  id    INTEGER PRIMARY KEY,
  name  TEXT NOT NULL,
  logo  TEXT,
  canon TEXT NOT NULL                  -- one key per service across its variants (canon() in tmdb.ts)
);
CREATE TABLE IF NOT EXISTS title_provider (
  title_id    INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('flatrate', 'free', 'ads', 'rent', 'buy')),
  provider_id INTEGER NOT NULL REFERENCES provider(id),
  ord         INTEGER NOT NULL,
  PRIMARY KEY (title_id, kind, provider_id)
);
CREATE TABLE IF NOT EXISTS our_service (canon TEXT PRIMARY KEY);   -- the services we have (shared)

-- A title on one of our lists. owner NULL = Together; else that person's own list, picked by them
-- (recommended_by = owner) or recommended by the other person.
CREATE TABLE IF NOT EXISTS entry (
  id             INTEGER PRIMARY KEY,
  list           TEXT NOT NULL CHECK (list IN ('movies', 'shows', 'christmas', 'halloween')),
  title_id       INTEGER NOT NULL REFERENCES title(id),
  owner_id       INTEGER REFERENCES person(id),
  recommended_by INTEGER REFERENCES person(id),
  added_on       TEXT,                 -- YYYY-MM-DD
  added_by       INTEGER REFERENCES person(id),
  started_on     TEXT,                 -- shows
  progress       TEXT,                 -- shows: "S2 E5"
  dropped        INTEGER NOT NULL DEFAULT 0,
  dropped_on     TEXT,                 -- NULL with dropped = 1: date not known
  note           TEXT,                 -- the old single note (new ones are comments)
  pos            INTEGER NOT NULL DEFAULT 0,
  ha_uid         TEXT,                 -- the Home Assistant to-do item it was imported from
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((owner_id IS NULL) = (recommended_by IS NULL))
);
CREATE INDEX IF NOT EXISTS entry_list ON entry(list, title_id);

-- Each time it was watched. watched_on: YYYY-MM-DD, YYYY-MM (day not known), YYYY (holiday lists: only the
-- season), or NULL (watched, date not recorded). Movies and shows keep one (finished); holiday lists every year's.
CREATE TABLE IF NOT EXISTS watch (
  id         INTEGER PRIMARY KEY,
  entry_id   INTEGER NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
  watched_on TEXT
);
CREATE INDEX IF NOT EXISTS watch_entry ON watch(entry_id);

-- Stars, half stars allowed. person NULL = one shared rating (holiday lists).
CREATE TABLE IF NOT EXISTS rating (
  entry_id  INTEGER NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES person(id),
  stars     REAL NOT NULL CHECK (stars >= 0.5 AND stars <= 5 AND stars * 2 = CAST(stars * 2 AS INTEGER))
);
CREATE UNIQUE INDEX IF NOT EXISTS rating_one ON rating(entry_id, IFNULL(person_id, 0));

-- Shows: the seasons finished, and when (NULL = date not known).
CREATE TABLE IF NOT EXISTS season_done (
  entry_id    INTEGER NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
  season      INTEGER NOT NULL,
  finished_on TEXT,
  PRIMARY KEY (entry_id, season)
);

CREATE TABLE IF NOT EXISTS comment (
  id        INTEGER PRIMARY KEY,
  entry_id  INTEGER NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES person(id),
  author    TEXT NOT NULL,             -- the name as written (kept if a person is ever renamed)
  at        TEXT NOT NULL,             -- YYYY-MM-DD HH:MM, New York time
  body      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comment_entry ON comment(entry_id);

CREATE TABLE IF NOT EXISTS push_sub (
  endpoint   TEXT PRIMARY KEY,
  person_id  INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  data       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS setting (k TEXT PRIMARY KEY, v TEXT NOT NULL);

-- Discover (the "what have you seen?" picker). A cache of TMDB movies it can suggest, shared by everyone...
CREATE TABLE IF NOT EXISTS tmdb_movie (
  id     INTEGER PRIMARY KEY,           -- TMDB movie id
  title  TEXT NOT NULL,
  year   INTEGER,
  poster TEXT,
  genres TEXT,                          -- TMDB genre ids, comma-separated
  lang   TEXT,
  votes  INTEGER,
  avg    REAL,
  pop    REAL
);
CREATE TABLE IF NOT EXISTS discover_page (key TEXT PRIMARY KEY, at TEXT NOT NULL);       -- discover pages fetched
CREATE TABLE IF NOT EXISTS discover_pool (key TEXT NOT NULL, movie_id INTEGER NOT NULL, PRIMARY KEY (key, movie_id));
CREATE TABLE IF NOT EXISTS discover_rec (src INTEGER NOT NULL, movie_id INTEGER NOT NULL, PRIMARY KEY (src, movie_id));
CREATE TABLE IF NOT EXISTS discover_recdone (src INTEGER PRIMARY KEY);                   -- recommendations fetched
-- ...and each person's answers: batches of 20, and what they marked. Seen = on their list (entry_id when Discover
-- made the entry, watch_id when it ticked one that was there); skip = not seen, never shown again.
CREATE TABLE IF NOT EXISTS discover_batch (
  id        INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  movie_ids TEXT NOT NULL,              -- JSON array
  why       TEXT NOT NULL,              -- JSON {id: likely | niche | explore}
  made      TEXT NOT NULL,
  closed    TEXT
);
CREATE TABLE IF NOT EXISTS discover_mark (
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  movie_id  INTEGER NOT NULL,
  state     TEXT NOT NULL CHECK (state IN ('seen', 'skip')),
  rating    REAL,
  batch_id  INTEGER REFERENCES discover_batch(id) ON DELETE SET NULL,
  entry_id  INTEGER REFERENCES entry(id) ON DELETE SET NULL,
  watch_id  INTEGER REFERENCES watch(id) ON DELETE SET NULL,
  at        TEXT NOT NULL,
  PRIMARY KEY (person_id, movie_id)
);
`;

export function open(dir: string): DB {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'movies.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

export function openMemory(): DB {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function getSetting<T>(db: DB, k: string): T | undefined {
  const r = db.prepare('SELECT v FROM setting WHERE k = ?').get(k) as { v: string } | undefined;
  return r ? (JSON.parse(r.v) as T) : undefined;
}

export function setSetting(db: DB, k: string, v: unknown): void {
  db.prepare('INSERT INTO setting (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
}

export interface Person { id: number; name: string; login: string | null; color: string }

export function people(db: DB): Person[] {
  return db.prepare('SELECT id, name, login, color FROM person ORDER BY id').all() as unknown as Person[];
}

// people.json (outside the code): [{ name, login, color }], any number of people. Kept in sync on start; ids follow
// the order, so add new people at the end. Someone removed from the file keeps their history (their row stays).
export const COLORS = ['#38bdf8', '#f472b6', '#a3e635', '#fbbf24', '#a78bfa', '#2dd4bf', '#fb923c', '#f87171'];
export function syncPeople(db: DB, list: { name: string; login?: string; color?: string }[]): void {
  tx(db, () => {
    list.forEach((p, n) => {
      const id = n + 1;
      db.prepare(`INSERT INTO person (id, name, login, color) VALUES (?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, login = excluded.login, color = excluded.color`)
        .run(id, p.name, p.login?.toLowerCase() || null, p.color || COLORS[n % COLORS.length]);
    });
  });
}

// Backup: a consistent copy while the app runs.
export function backup(db: DB, path: string): void {
  db.prepare('VACUUM INTO ?').run(path);
}
