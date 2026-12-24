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
  color   TEXT NOT NULL,
  hidden  INTEGER NOT NULL DEFAULT 0   -- removed in Settings but has history (kept, can be brought back)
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
  seasons        INTEGER,              -- shows: how many it has (that are out); can be changed by hand
  tmdb_seasons   INTEGER,              -- shows: how many were out by TMDB, last time we looked (not to be changed by hand)
  seasons_at     TEXT,                 -- shows: when we last looked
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
  whole_seasons  INTEGER,              -- finished shows: how many seasons it had then (title.seasons may have grown since)
  skip_seasons   INTEGER,              -- finished shows: not going on with the new ones, up to this one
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

-- Discover (the "what have you seen?" picker), for movies and shows (kind: TMDB's 'movie' or 'tv'; their ids overlap).
-- A cache of TMDB titles it can suggest, shared by everyone...
CREATE TABLE IF NOT EXISTS tmdb_cand (
  kind   TEXT NOT NULL CHECK (kind IN ('movie', 'tv')),
  id     INTEGER NOT NULL,              -- TMDB id
  title  TEXT NOT NULL,
  year   INTEGER,
  poster TEXT,
  genres TEXT,                          -- TMDB genre ids, comma-separated
  lang   TEXT,
  votes  INTEGER,
  avg    REAL,
  pop    REAL,
  PRIMARY KEY (kind, id)
);
CREATE TABLE IF NOT EXISTS discover_page (key TEXT PRIMARY KEY, at TEXT NOT NULL);       -- pages fetched, "kind:key:page"
CREATE TABLE IF NOT EXISTS discover_pool (kind TEXT NOT NULL, key TEXT NOT NULL, tmdb_id INTEGER NOT NULL, PRIMARY KEY (kind, key, tmdb_id));
CREATE TABLE IF NOT EXISTS discover_rec (kind TEXT NOT NULL, src INTEGER NOT NULL, tmdb_id INTEGER NOT NULL, PRIMARY KEY (kind, src, tmdb_id));
CREATE TABLE IF NOT EXISTS discover_recdone (kind TEXT NOT NULL, src INTEGER NOT NULL, PRIMARY KEY (kind, src));  -- recommendations fetched
-- ...and each person's answers: batches of 20, and what they marked. Seen = on their list (entry_id when Discover
-- made the entry, watch_id when it ticked one that was there); skip = not seen, never shown again.
CREATE TABLE IF NOT EXISTS discover_batch (
  id        INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  ids       TEXT NOT NULL,              -- JSON array of TMDB ids
  why       TEXT NOT NULL,              -- JSON {id: likely | niche | explore}
  made      TEXT NOT NULL,
  closed    TEXT,
  kind      TEXT NOT NULL DEFAULT 'movie'
);
CREATE TABLE IF NOT EXISTS discover_mark (
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL CHECK (kind IN ('movie', 'tv')),
  tmdb_id   INTEGER NOT NULL,
  state     TEXT NOT NULL CHECK (state IN ('seen', 'skip')),
  rating    REAL,
  batch_id  INTEGER REFERENCES discover_batch(id) ON DELETE SET NULL,
  entry_id  INTEGER REFERENCES entry(id) ON DELETE SET NULL,
  watch_id  INTEGER REFERENCES watch(id) ON DELETE SET NULL,
  at        TEXT NOT NULL,
  seasons   INTEGER,              -- shows: seen up to this season (watching); NULL = the whole show (finished)
  added_seasons TEXT,             -- shows: JSON list of the season_done rows Discover added (taken back with the mark)
  PRIMARY KEY (person_id, kind, tmdb_id)
);
`;

export function open(dir: string): DB {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'movies.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function openMemory(): DB {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

// Version 2 (2026-12-16): Discover covers shows too (a kind on its tables); people can be hidden.
// Version 3 (2026-12-16): a show marked in Discover can be "up to season N" rather than finished.
// Version 4 (2026-12-23): new seasons are noticed; a finished show remembers how many it had.
function migrate(db: DB): void {
  const v = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (v < 2) migrate2(db);
  if (v < 3) tx(db, () => {
    const cols = (db.prepare('PRAGMA table_info(discover_mark)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('seasons')) db.exec('ALTER TABLE discover_mark ADD COLUMN seasons INTEGER');
    if (!cols.includes('added_seasons')) db.exec('ALTER TABLE discover_mark ADD COLUMN added_seasons TEXT');
    db.exec('PRAGMA user_version = 3');
  });
  if (v < 4) tx(db, () => {
    const add = (table: string, col: string, type: string) => {
      if (!(db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
    };
    add('title', 'tmdb_seasons', 'INTEGER');
    add('title', 'seasons_at', 'TEXT');
    add('entry', 'whole_seasons', 'INTEGER');
    add('entry', 'skip_seasons', 'INTEGER');
    db.exec('PRAGMA user_version = 4');
  });
  noteWhole(db); // also after an older version of the app ran for a while
}
function migrate2(db: DB): void {
  const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  tx(db, () => {
    const old = has('tmdb_movie');
    if (old) {
      for (const t of ['tmdb_movie', 'discover_pool', 'discover_rec', 'discover_recdone', 'discover_mark']) db.exec(`ALTER TABLE ${t} RENAME TO old_${t}`);
      db.exec("ALTER TABLE discover_batch RENAME COLUMN movie_ids TO ids; ALTER TABLE discover_batch ADD COLUMN kind TEXT NOT NULL DEFAULT 'movie'");
    }
    if (has('person') && !(db.prepare('PRAGMA table_info(person)').all() as { name: string }[]).some((c) => c.name === 'hidden')) {
      db.exec('ALTER TABLE person ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
    }
    db.exec(SCHEMA);
    if (old) {
      db.exec(`INSERT INTO tmdb_cand SELECT 'movie', id, title, year, poster, genres, lang, votes, avg, pop FROM old_tmdb_movie;
        INSERT INTO discover_pool SELECT 'movie', key, movie_id FROM old_discover_pool;
        INSERT INTO discover_rec SELECT 'movie', src, movie_id FROM old_discover_rec;
        INSERT INTO discover_recdone SELECT 'movie', src FROM old_discover_recdone;
        INSERT INTO discover_mark (person_id, kind, tmdb_id, state, rating, batch_id, entry_id, watch_id, at) SELECT person_id, 'movie', movie_id, state, rating, batch_id, entry_id, watch_id, at FROM old_discover_mark;
        UPDATE discover_page SET key = 'movie:' || key WHERE key NOT LIKE 'movie:%' AND key NOT LIKE 'tv:%';
        DROP TABLE old_tmdb_movie; DROP TABLE old_discover_pool; DROP TABLE old_discover_rec; DROP TABLE old_discover_recdone; DROP TABLE old_discover_mark;`);
    }
    db.exec('PRAGMA user_version = 2');
  });
}

// A show just finished remembers how many seasons that was: as many as were out, and at least the last one logged. One
// that's no longer finished forgets it. Call it after changing watches or logged seasons (without an entry: for all).
export function noteWhole(db: DB, entryId: number | null = null): void {
  db.prepare(`UPDATE entry SET whole_seasons = n.whole, skip_seasons = IIF(n.done, skip_seasons, NULL)
    FROM (SELECT id, done, IIF(done, NULLIF(MAX(IFNULL(whole, 0), last), 0), NULL) AS whole FROM (
      SELECT e.id, EXISTS (SELECT 1 FROM watch WHERE entry_id = e.id) AS done,
        IFNULL(e.whole_seasons, MIN(t.seasons, IFNULL(t.tmdb_seasons, t.seasons))) AS whole,
        IFNULL((SELECT MAX(season) FROM season_done WHERE entry_id = e.id), 0) AS last
      FROM entry e JOIN title t ON t.id = e.title_id WHERE e.list = 'shows' AND e.id = IFNULL(?, e.id))) AS n
    WHERE entry.id = n.id AND (entry.whole_seasons IS NOT n.whole OR (NOT n.done AND entry.skip_seasons IS NOT NULL))`).run(entryId);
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

// Everyone in the household (Settings can hide someone; their history stays).
export function people(db: DB): Person[] {
  return db.prepare('SELECT id, name, login, color FROM person WHERE hidden = 0 ORDER BY id').all() as unknown as Person[];
}
export function everyone(db: DB): (Person & { hidden: number })[] {
  return db.prepare('SELECT id, name, login, color, hidden FROM person ORDER BY id').all() as unknown as (Person & { hidden: number })[];
}

// People live in the database and are managed in Settings. people.json (outside the code, [{ name, login, color }])
// only seeds an empty database.
export const COLORS = ['#38bdf8', '#f472b6', '#a3e635', '#fbbf24', '#a78bfa', '#2dd4bf', '#fb923c', '#f87171'];
export function seedPeople(db: DB, list: { name: string; login?: string; color?: string }[]): boolean {
  if ((db.prepare('SELECT count(*) AS n FROM person').get() as { n: number }).n) return false;
  tx(db, () => { for (const p of list) addPerson(db, p); });
  return true;
}
export function addPerson(db: DB, p: { name: string; login?: string | null; color?: string }): number {
  const used = new Set(everyone(db).filter((x) => !x.hidden).map((x) => x.color));
  const color = p.color || COLORS.find((c) => !used.has(c)) || COLORS[everyone(db).length % COLORS.length];
  return Number(db.prepare('INSERT INTO person (name, login, color) VALUES (?, ?, ?)').run(p.name, p.login?.toLowerCase() || null, color).lastInsertRowid);
}

// Backup: a consistent copy while the app runs.
export function backup(db: DB, path: string): void {
  db.prepare('VACUUM INTO ?').run(path);
}
