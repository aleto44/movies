// Every change to the lists. Each runs in one transaction and returns an undo token.
// The rules are the Movies dashboard's (Home Assistant, 2026-11-29 to 12-15), now kept by the server:
//  - per person and title, one entry covers them: their own, or a Together one (absorb()). Only something they've seen on
//    their own while Together still wants to see it has both;
//  - ratings belong to people (person_id), so moving between lists needs no rewriting of "Rating:" lines;
//  - holiday lists have only Together, one shared rating, and every year's watches.
import type { DB, ListId, Person } from './db.ts';
import { HOLIDAY, LISTS, people, noteWhole, tx } from './db.ts';
import { getEntry } from './model.ts';
import { norm } from './tmdb.ts';

export const ISO = /^\d{4}-\d{2}-\d{2}$/;
const WATCH_RE = /^\d{4}(-\d{2}(-\d{2})?)?$/;
export const TZ = 'America/New_York';

export function today(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
export function nowStamp(d = new Date()): string {
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return `${today(d)} ${hm}`;
}

export class Bad extends Error {}

// A notice for the push sender: who gets it and what it says.
export interface Notice { to: number; title: string; body: string; url: string }

export interface Ctx { db: DB; me: Person; notices: Notice[] }

// ---------------------------------------------------------------- undo

interface Snap { ids: number[]; created: number[]; rows: Record<string, unknown[]>; after?: string }
const undos = new Map<string, Snap>();
let undoSeq = 0;

function snap(db: DB, ids: number[]): Snap {
  const q = (t: string, col = 'entry_id') => ids.length ? db.prepare(`SELECT * FROM ${t} WHERE ${col} IN (${ids.join(',')}) ORDER BY rowid`).all() : [];
  // The Discover marks on those titles too: they point at the entries and watches.
  const marks = ids.length ? db.prepare(`SELECT * FROM discover_mark WHERE (kind, tmdb_id) IN
    (SELECT t.kind, t.tmdb_id FROM entry e JOIN title t ON t.id = e.title_id WHERE e.id IN (${ids.join(',')})) ORDER BY person_id, kind, tmdb_id`).all() : [];
  return { ids, created: [], rows: { entry: q('entry', 'id'), watch: q('watch'), rating: q('rating'), season_done: q('season_done'), comment: q('comment'), discover_mark: marks } };
}
// Everything an undo would overwrite or delete, as it is now: its entries, any other entry of the same title (one added
// since would end up there twice), and the title's name and seasons if it changed those.
function nowAt(db: DB, s: Snap): string {
  const { rows } = snap(db, [...s.ids, ...s.created]);
  const titles = [...new Set([...s.rows.entry, ...rows.entry].map((e) => (e as { title_id: number }).title_id))];
  // How many seasons it had is worked out by the app, maybe after the change (a new title's details come in later).
  rows.entry = rows.entry.map((e) => ({ ...(e as object), whole_seasons: undefined }));
  return JSON.stringify([rows, db.prepare(`SELECT id FROM entry WHERE title_id IN (${titles.join(',')}) ORDER BY id`).all(),
    (s.rows.title as { id: number }[]).map((t) => db.prepare('SELECT name, seasons FROM title WHERE id = ?').get(t.id))]);
}
// Call it once the change is complete (still in its transaction).
function keep(db: DB, s: Snap, titleRows: unknown[] = []): string {
  const k = `u${++undoSeq}${Math.random().toString(36).slice(2, 8)}`;
  const u: Snap = { ...s, rows: { ...s.rows, title: titleRows } };
  undos.set(k, { ...u, after: nowAt(db, u) });
  if (undos.size > 200) undos.delete(undos.keys().next().value!);
  return k;
}
export function undo(db: DB, token: string): number[] {
  const s = undos.get(token);
  if (!s) throw new Bad('Too late to undo that');
  undos.delete(token);
  tx(db, () => {
    if (nowAt(db, s) !== s.after) throw new Bad('it has changed since, maybe on another phone');
    for (const id of [...s.ids, ...s.created]) db.prepare('DELETE FROM entry WHERE id = ?').run(id);
    for (const t of s.rows.title as Record<string, unknown>[]) {
      db.prepare('UPDATE title SET name = ?, seasons = ? WHERE id = ?').run(t.name as string, t.seasons as number | null, t.id as number);
    }
    const newId = new Map<number, number>(); // watches whose number has gone to another one since
    for (const table of ['entry', 'watch', 'rating', 'season_done', 'comment']) {
      for (const old of s.rows[table] as Record<string, any>[]) {
        const taken = (table === 'watch' || table === 'comment') && db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(old.id);
        const r = taken ? { ...old, id: null } : old, cols = Object.keys(r);
        const id = Number(db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c])).lastInsertRowid);
        if (taken && table === 'watch') newId.set(old.id, id);
      }
    }
    for (const id of s.ids) noteWhole(db, id);
    for (const m of s.rows.discover_mark as Record<string, any>[]) {
      db.prepare('UPDATE discover_mark SET entry_id = ?, watch_id = ?, added_seasons = ? WHERE person_id = ? AND kind = ? AND tmdb_id = ?')
        .run(m.entry_id, newId.get(m.watch_id) ?? m.watch_id, m.added_seasons, m.person_id, m.kind, m.tmdb_id);
    }
  });
  return [...s.ids, ...s.created];
}

// ---------------------------------------------------------------- helpers

function person(db: DB, name: string | undefined | null): Person | undefined {
  if (!name) return undefined;
  return people(db).find((p) => p.name.toLowerCase() === String(name).toLowerCase());
}
function mustPerson(db: DB, name: string): Person {
  const p = person(db, name);
  if (!p) throw new Bad(`Who is ${name}?`);
  return p;
}
function others(db: DB, p: Person): Person[] {
  return people(db).filter((x) => x.id !== p.id);
}
interface Raw { id: number; list: ListId; title_id: number; owner_id: number | null; recommended_by: number | null; started_on: string | null }
function raw(db: DB, id: number): Raw {
  const r = db.prepare('SELECT id, list, title_id, owner_id, recommended_by, started_on FROM entry WHERE id = ?').get(id) as Raw | undefined;
  if (!r) throw new Bad('That one is gone (deleted on the other phone?)');
  return r;
}
function titleName(db: DB, titleId: number): string {
  return (db.prepare('SELECT name FROM title WHERE id = ?').get(titleId) as { name: string }).name;
}
// Same title: the same title row (same TMDB id), or, when either isn't linked, the same name.
function sameTitles(db: DB, titleId: number): number[] {
  const t = db.prepare('SELECT id, tmdb_id, name FROM title WHERE id = ?').get(titleId) as { id: number; tmdb_id: number | null; name: string };
  const all = db.prepare('SELECT id, tmdb_id, name FROM title').all() as { id: number; tmdb_id: number | null; name: string }[];
  const n = norm(t.name);
  return all.filter((x) => x.id === t.id || ((!x.tmdb_id || !t.tmdb_id) && norm(x.name) === n)).map((x) => x.id);
}
function isDone(db: DB, id: number): boolean {
  return !!db.prepare('SELECT 1 FROM watch WHERE entry_id = ? LIMIT 1').get(id);
}
function setWatches(db: DB, id: number, watched: string[] = [], wq = false): void {
  const ws = [...new Set(watched.filter((d) => WATCH_RE.test(d)))].sort();
  db.prepare('DELETE FROM watch WHERE entry_id = ?').run(id);
  for (const d of ws) db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, ?)').run(id, d);
  if (!ws.length && wq) db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, NULL)').run(id);
  noteWhole(db, id);
}
function stars(n: unknown): number {
  return Math.max(0, Math.min(5, Math.round((Number(n) || 0) * 2) / 2));
}
function setRating(db: DB, id: number, personId: number | null, n: unknown): void {
  const s = stars(n);
  db.prepare('DELETE FROM rating WHERE entry_id = ? AND IFNULL(person_id, 0) = ?').run(id, personId ?? 0);
  if (s) db.prepare('INSERT INTO rating (entry_id, person_id, stars) VALUES (?, ?, ?)').run(id, personId, s);
}
function ratingOf(db: DB, id: number, personId: number | null): number {
  const r = db.prepare('SELECT stars FROM rating WHERE entry_id = ? AND IFNULL(person_id, 0) = ?').get(id, personId ?? 0) as { stars: number } | undefined;
  return r?.stars || 0;
}
function touch(db: DB, id: number): void {
  db.prepare("UPDATE entry SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(id);
}
// Ratings for an entry: per person on Together movies/shows, the owner's on an own list, one shared on holiday lists.
// ratings holds only the people whose stars change. If the title has left Together since the page looked, the owner's
// count; if it has gone to Together, a single rating is from whoever sent it.
function applyRatings(db: DB, me: Person, e: Raw, p: { rating?: unknown; ratings?: Record<string, unknown> }): void {
  if (p.ratings && !HOLIDAY.has(e.list)) {
    for (const [name, n] of Object.entries(p.ratings)) {
      const who = mustPerson(db, name).id;
      if (!e.owner_id || e.owner_id === who) setRating(db, e.id, who, n);
    }
  } else if (p.rating !== undefined) {
    setRating(db, e.id, HOLIDAY.has(e.list) ? null : e.owner_id ?? me.id, p.rating);
  }
}

// Other entries of the same title in this list: Together ones first, then people's own.
function twins(db: DB, e: Raw): { id: number; title_id: number; owner_id: number | null }[] {
  if (HOLIDAY.has(e.list)) return [];
  return db.prepare(`SELECT id, title_id, owner_id FROM entry WHERE list = ? AND id != ? AND title_id IN (${sameTitles(db, e.title_id).join(',')})
    AND (owner_id IS NULL OR owner_id IN (SELECT id FROM person WHERE hidden = 0)) ORDER BY owner_id IS NOT NULL, id`).all(e.list, e.id) as { id: number; title_id: number; owner_id: number | null }[];
}
const ownCopy = (db: DB, e: Raw, personId: number) => twins(db, e).find((x) => x.owner_id === personId)?.id;

// What one entry of a title has and the other doesn't goes along: stars (one person's, or everyone's), seasons, comments,
// the note, the start date and the progress. Not when it was watched: that's for the caller.
function carry(db: DB, from: number, to: number, personId: number | null): void {
  db.prepare(`INSERT INTO rating (entry_id, person_id, stars) SELECT ?, person_id, stars FROM rating r WHERE entry_id = ? AND person_id = IFNULL(?, person_id)
    AND NOT EXISTS (SELECT 1 FROM rating x WHERE x.entry_id = ? AND x.person_id = r.person_id)`).run(to, from, personId, to);
  db.prepare(`INSERT INTO season_done (entry_id, season, finished_on) SELECT ?, season, finished_on FROM season_done WHERE entry_id = ?
    ON CONFLICT (entry_id, season) DO UPDATE SET finished_on = IFNULL(finished_on, excluded.finished_on)`).run(to, from);
  db.prepare(`INSERT INTO comment (entry_id, person_id, author, at, body) SELECT ?, person_id, author, at, body FROM comment c WHERE entry_id = ?
    AND NOT EXISTS (SELECT 1 FROM comment x WHERE x.entry_id = ? AND x.author = c.author AND x.at = c.at AND x.body = c.body) ORDER BY id`).run(to, from, to);
  db.prepare(`UPDATE entry SET note = IFNULL(entry.note, f.note), started_on = IFNULL(entry.started_on, f.started_on), progress = IFNULL(entry.progress, f.progress)
    FROM (SELECT note, started_on, progress FROM entry WHERE id = ?) AS f WHERE entry.id = ?`).run(from, to);
  noteWhole(db, to);
  touch(db, to);
}
function copyWatches(db: DB, from: number, to: number): void {
  db.prepare('INSERT INTO watch (entry_id, watched_on) SELECT ?, watched_on FROM watch WHERE entry_id = ? ORDER BY id').run(to, from);
  db.prepare('UPDATE entry SET whole_seasons = f.whole_seasons, skip_seasons = f.skip_seasons FROM (SELECT whole_seasons, skip_seasons FROM entry WHERE id = ?) AS f WHERE entry.id = ?').run(from, to);
}
// Someone's own entry became Together's: taking back their Discover mark mustn't undo anything there anymore.
function settleMark(db: DB, personId: number, titleId: number): void {
  db.prepare(`UPDATE discover_mark SET entry_id = NULL, watch_id = NULL, added_seasons = NULL
    WHERE person_id = ? AND (kind, tmdb_id) = (SELECT kind, tmdb_id FROM title WHERE id = ?)`).run(personId, titleId);
}

// Per person and title, one entry covers them: the other entries of a Together title merge into it (carry()), then go.
// The date of an own copy doesn't come along: it would read as all of us watching that day. So one that's watched while
// the Together title is still to watch stays: they've seen it on their own, and we want to see it together.
function absorb(db: DB, togetherId: number): void {
  const e = raw(db, togetherId);
  if (e.owner_id) return;
  mergeTogether(db, e);
  for (const x of twins(db, e)) {
    if (isDone(db, x.id) && !isDone(db, e.id)) continue;
    settleMark(db, x.owner_id!, x.title_id);
    carry(db, x.id, e.id, x.owner_id);
    db.prepare('DELETE FROM entry WHERE id = ?').run(x.id);
  }
}
// Together twice (e.g. an own title moved there beside the one that was there): one stays, watched if either was.
function mergeTogether(db: DB, e: Raw): void {
  for (const x of twins(db, e).filter((t) => !t.owner_id)) {
    if (!isDone(db, e.id)) copyWatches(db, x.id, e.id);
    carry(db, x.id, e.id, null);
    db.prepare('DELETE FROM entry WHERE id = ?').run(x.id);
  }
}
// The entries a change to this one can merge or fill in (for undo).
const affected = (db: DB, id: number) => [id, ...twins(db, raw(db, id)).map((x) => x.id)];

// ---------------------------------------------------------------- create

export interface NewEntry {
  list: ListId;
  title: string;
  tmdb?: { type: 'movie' | 'tv'; id: number; year?: string; poster?: string } | null;
  to?: string;            // whose list ("" or missing = Together)
  watched?: string[];
  wq?: boolean;
  rating?: number;
  ratings?: Record<string, number>;
}

export function titleFor(db: DB, list: ListId, name: string, t: NewEntry['tmdb']): { id: number; needsLink: boolean } {
  if (t && (t.type === 'movie' || t.type === 'tv') && Number.isInteger(t.id)) {
    const ex = db.prepare('SELECT id, details_at FROM title WHERE kind = ? AND tmdb_id = ?').get(t.type, t.id) as { id: number; details_at: string | null } | undefined;
    if (ex) return { id: ex.id, needsLink: !ex.details_at };
    const id = Number(db.prepare('INSERT INTO title (kind, tmdb_id, name, year, poster) VALUES (?, ?, ?, ?, ?)')
      .run(t.type, t.id, name, /^\d{4}$/.test(t.year || '') ? +t.year! : null, /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png)$/.test(t.poster || '') ? t.poster! : null).lastInsertRowid);
    return { id, needsLink: true };
  }
  const id = Number(db.prepare('INSERT INTO title (kind, name) VALUES (?, ?)').run(list === 'shows' ? 'tv' : 'movie', name).lastInsertRowid);
  return { id, needsLink: false };
}

export function create(c: Ctx, n: NewEntry): { id: number; undo: string; link?: number } {
  const { db, me } = c;
  if (!LISTS.includes(n.list)) throw new Bad('Which list?');
  const name = String(n.title || '').trim().slice(0, 200);
  if (!name) throw new Bad('Type a title first');
  const owner = n.to && !HOLIDAY.has(n.list) ? mustPerson(db, n.to) : undefined;
  let out!: { id: number; undo: string; link?: number };
  tx(db, () => {
    const t = titleFor(db, n.list, name, n.tmdb);
    const maxPos = (db.prepare('SELECT IFNULL(MAX(pos), 0) AS m FROM entry WHERE list = ?').get(n.list) as { m: number }).m;
    // From me: my own pick, or my recommendation to the other person.
    const rec = owner ? (people(db).some((p) => p.id === me.id) ? me.id : owner.id) : null;
    const id = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, pos)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(n.list, t.id, owner?.id ?? null, rec, today(), me.id, maxPos + 1).lastInsertRowid);
    const e = raw(db, id);
    let s: Snap = { ...snap(db, []), created: [id] };
    if (n.watched?.length || n.wq) {
      setWatches(db, id, n.watched, n.wq);
      if (n.list === 'shows') db.prepare('UPDATE entry SET started_on = ? WHERE id = ?').run(n.watched?.find((d) => ISO.test(d)) || null, id);
      applyRatings(db, me, e, n);
      if (!owner && !HOLIDAY.has(n.list)) {
        const more = affected(db, id).filter((x) => x !== id);
        s = { ...snap(db, more), created: [id] };
        absorb(db, id);
      }
    }
    out = { id, undo: keep(db, s), link: t.needsLink ? t.id : undefined };
    if (owner && rec !== owner.id) c.notices.push({ to: owner.id, title: `🎬 ${me.name} recommended “${titleName(db, t.id)}”`, body: `It’s on your ${listWord(n.list)} list now.`, url: `/?list=${n.list}&view=${owner.name}&e=${id}` });
  });
  return out;
}
const listWord = (l: ListId) => (l === 'shows' ? 'shows' : 'movies');

// ---------------------------------------------------------------- edit

export interface Patch {
  title?: string; added?: string; started?: string; progress?: string; dropped?: string;
  watched?: string[]; wq?: boolean; log?: Record<string, string>; seasons?: number;
  rating?: number; ratings?: Record<string, number>; note?: string;
  // watched and log above replace the whole list. These change only the dates and seasons named, so what the other
  // person added since this page last looked stays.
  watchedAdd?: string[]; watchedDrop?: string[]; logSet?: Record<string, string>; logDrop?: number[];
  skipSeasons?: boolean; // a finished show: not going on with the seasons that came out since
  seasonSeen?: string;   // holiday lists: watched this season (its year), day not known; nothing to add if it has a date already
}

// A holiday season's year. Christmas movies watched in January still count for the Christmas just gone.
const seasonOf = (list: ListId, d: string) => String(+d.slice(0, 4) - (list === 'christmas' && d.slice(5, 7) === '01' ? 1 : 0));

export function patch(c: Ctx, id: number, p: Patch): { undo: string } {
  const { db } = c;
  let token = '';
  tx(db, () => {
    const e = raw(db, id);
    const watching = [p.watched, p.wq, p.watchedAdd, p.watchedDrop, p.seasonSeen].some((x) => x !== undefined);
    const togetherWatch = watching && !e.owner_id && !HOLIDAY.has(e.list);
    const s = snap(db, togetherWatch ? affected(db, id) : [id]);
    const tRow = db.prepare('SELECT id, name, seasons FROM title WHERE id = ?').all(e.title_id);
    if (p.title !== undefined) {
      const name = String(p.title).trim().slice(0, 200);
      if (name) db.prepare('UPDATE title SET name = ? WHERE id = ?').run(name, e.title_id);
    }
    if (p.seasons !== undefined) {
      const n = Math.max(0, Math.min(99, Math.round(+p.seasons || 0))) || null;
      const at = db.prepare('SELECT whole_seasons AS whole, seasons FROM entry JOIN title ON title.id = title_id WHERE entry.id = ?').get(id) as { whole: number | null; seasons: number | null };
      // On a finished show with newer seasons it's about how many we've seen; else about how many it has, for everyone.
      if (at.whole === null || at.whole >= (at.seasons || 0) || (n || 0) > (at.seasons || 0)) db.prepare('UPDATE title SET seasons = ? WHERE id = ?').run(n, e.title_id);
      db.prepare('UPDATE entry SET whole_seasons = ? WHERE id = ? AND EXISTS (SELECT 1 FROM watch WHERE entry_id = entry.id)').run(n, id);
    }
    if (p.skipSeasons) db.prepare('UPDATE entry SET skip_seasons = (SELECT tmdb_seasons FROM title WHERE id = title_id) WHERE id = ?').run(id);
    if (p.added !== undefined && ISO.test(p.added)) db.prepare('UPDATE entry SET added_on = ? WHERE id = ?').run(p.added, id);
    if (p.started !== undefined) db.prepare('UPDATE entry SET started_on = ? WHERE id = ?').run(ISO.test(p.started) ? p.started : null, id);
    if (p.progress !== undefined) db.prepare('UPDATE entry SET progress = ? WHERE id = ?').run(String(p.progress).slice(0, 100) || null, id);
    if (p.note !== undefined) db.prepare('UPDATE entry SET note = ? WHERE id = ?').run(String(p.note).slice(0, 1000) || null, id);
    if (p.dropped !== undefined) {
      if (!p.dropped) db.prepare('UPDATE entry SET dropped = 0, dropped_on = NULL WHERE id = ?').run(id);
      else db.prepare('UPDATE entry SET dropped = 1, dropped_on = ? WHERE id = ?').run(ISO.test(p.dropped) ? p.dropped : null, id);
    }
    if (watching) {
      const cur = getEntry(db, id)!;
      const kept = (p.watched ?? cur.watched).filter((d) => !p.watchedDrop?.includes(d));
      const seen = p.seasonSeen && !kept.some((d) => seasonOf(e.list, d) === p.seasonSeen) ? [p.seasonSeen] : [];
      setWatches(db, id, [...kept, ...(p.watchedAdd ?? []), ...seen], p.wq ?? cur.wq);
    }
    if (p.log !== undefined) {
      db.prepare('DELETE FROM season_done WHERE entry_id = ?').run(id);
      for (const [n, d] of Object.entries(p.log)) {
        const k = Math.round(+n);
        if (k >= 1 && k <= 99) db.prepare('INSERT INTO season_done (entry_id, season, finished_on) VALUES (?, ?, ?)').run(id, k, ISO.test(d) ? d : null);
      }
    }
    for (const n of p.logDrop ?? []) db.prepare('DELETE FROM season_done WHERE entry_id = ? AND season = ?').run(id, Math.round(+n));
    for (const [n, d] of Object.entries(p.logSet ?? {})) {
      const k = Math.round(+n);
      // "Date not recorded" doesn't wipe a date that's already there.
      if (k >= 1 && k <= 99) db.prepare(`INSERT INTO season_done (entry_id, season, finished_on) VALUES (?, ?, ?)
        ON CONFLICT (entry_id, season) DO UPDATE SET finished_on = IFNULL(excluded.finished_on, finished_on)`).run(id, k, ISO.test(d) ? d : null);
    }
    noteWhole(db, id);
    applyRatings(db, c.me, e, p);
    if (togetherWatch && isDone(db, id)) absorb(db, id);
    touch(db, id);
    token = keep(db, s, p.title !== undefined || p.seasons !== undefined ? tRow : []);
  });
  return { undo: token };
}

// A Together title is about to become someone's own: person p keeps the same on their own list (still to watch, or when
// watched, how far, their stars; the comments and note). If they already have one of their own there, it gets what it lacks. Returns its id.
function keepOwn(db: DB, s: Snap, e: Raw, p: Person): number {
  const had = ownCopy(db, e, p.id);
  if (had) {
    if (!isDone(db, had) && isDone(db, e.id)) {
      copyWatches(db, e.id, had);
      db.prepare('UPDATE entry SET dropped = 0, dropped_on = NULL WHERE id = ?').run(had);
    }
    carry(db, e.id, had, p.id);
    return had;
  }
  const id = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, started_on, progress, dropped, dropped_on, note, pos)
    SELECT list, title_id, ?, ?, added_on, added_by, started_on, progress, dropped, dropped_on, note, pos FROM entry WHERE id = ?`).run(p.id, p.id, e.id).lastInsertRowid);
  s.created.push(id);
  copyWatches(db, e.id, id);
  carry(db, e.id, id, p.id);
  // What they marked in Discover goes with their copy: taking it back there must not touch the other person's.
  db.prepare('UPDATE discover_mark SET entry_id = ? WHERE person_id = ? AND entry_id = ?').run(id, p.id, e.id);
  db.prepare(`UPDATE discover_mark SET watch_id = (SELECT MIN(id) FROM watch WHERE entry_id = ?)
    WHERE person_id = ? AND watch_id IN (SELECT id FROM watch WHERE entry_id = ?)`).run(id, p.id, e.id);
  return id;
}

// The entry itself becomes person p's own, or, if they have one of their own already, goes into that.
function becomeOwn(db: DB, s: Snap, e: Raw, p: Person, from: number): void {
  if (ownCopy(db, e, p.id)) {
    keepOwn(db, s, e, p);
    db.prepare('DELETE FROM entry WHERE id = ?').run(e.id);
    return;
  }
  db.prepare('UPDATE entry SET owner_id = ?, recommended_by = ? WHERE id = ?').run(p.id, from, e.id);
  db.prepare('DELETE FROM rating WHERE entry_id = ? AND IFNULL(person_id, 0) != ?').run(e.id, p.id);
  touch(db, e.id);
}

// Moving between Together and the two people's lists. To a person: from me (my own pick, or my recommendation).
// Ratings already belong to people: moving to Together keeps the owner's; to a person keeps only theirs.
// Each person's list is their own: "My list" never takes anything off someone else's, watched or not. Only recommending
// an untouched title moves it over whole.
export function move(c: Ctx, id: number, to: string, both = false): { undo: string } {
  const { db, me } = c;
  let token = '';
  tx(db, () => {
    const e = raw(db, id);
    if (HOLIDAY.has(e.list)) throw new Bad('Holiday lists are only Together');
    const prevOwner = e.owner_id;
    if (to === 'us' || !to) {
      const s = snap(db, affected(db, id)); // with every copy absorb() is about to merge in
      if (prevOwner) settleMark(db, prevOwner, e.title_id);
      db.prepare('UPDATE entry SET owner_id = NULL, recommended_by = NULL WHERE id = ?').run(id);
      db.prepare('DELETE FROM rating WHERE entry_id = ? AND person_id IS NULL').run(id);
      absorb(db, id);
      touch(db, id);
      token = keep(db, s);
      if (both && prevOwner) {
        const p = people(db).find((x) => x.id === prevOwner)!;
        c.notices.push({ to: p.id, title: `🍿 “${titleName(db, e.title_id)}” is on Together now`, body: `${me.name} wants to watch it too, so it moved from your list to Together.`, url: `/?list=${e.list}&view=us&e=${id}` });
      }
    } else {
      const target = mustPerson(db, to);
      const rec = people(db).some((p) => p.id === me.id) ? me.id : target.id;
      const at = db.prepare('SELECT progress, dropped FROM entry WHERE id = ?').get(id) as { progress: string | null; dropped: number };
      const history = !!db.prepare('SELECT 1 FROM watch WHERE entry_id = ? UNION ALL SELECT 1 FROM season_done WHERE entry_id = ?').get(id, id)
        || !!e.started_on || !!at.progress;
      const mustKeep = (p: number) => history || !!at.dropped || !!ratingOf(db, id, p);
      const mine = rec === target.id;
      // "My list" on a Together title: everyone gets it on their own list (or keeps the one they have there).
      if (!e.owner_id && mine) {
        const s = snap(db, affected(db, id));
        mergeTogether(db, e);
        for (const p of others(db, target)) keepOwn(db, s, e, p);
        becomeOwn(db, s, e, target, rec);
        token = keep(db, s);
        return;
      }
      // Never twice on one list: not if they have it already, on their own or through (another) Together.
      if (e.owner_id === target.id || (!e.owner_id && history) || twins(db, e).some((x) => !x.owner_id || x.owner_id === target.id)) {
        throw new Bad(`“${titleName(db, e.title_id)}” is already on ${mine ? 'your' : `${target.name}’s`} list`);
      }
      // Something from their list on mine, or recommending something I've watched (or started, dropped, rated): it stays
      // where it is, and a fresh copy goes on the other watchlist.
      if (e.owner_id && (mine || mustKeep(e.owner_id))) {
        const maxPos = (db.prepare('SELECT IFNULL(MAX(pos), 0) AS m FROM entry WHERE list = ?').get(e.list) as { m: number }).m;
        const nid = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, pos) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(e.list, e.title_id, target.id, rec, today(), me.id, maxPos + 1).lastInsertRowid);
        token = keep(db, { ...snap(db, []), created: [nid] });
        if (!mine) c.notices.push({ to: target.id, title: `🎬 ${me.name} recommended “${titleName(db, e.title_id)}”`, body: `It’s on your ${listWord(e.list)} list now.`, url: `/?list=${e.list}&view=${target.name}&e=${nid}` });
        return;
      }
      const s = snap(db, affected(db, id));
      if (!e.owner_id) for (const p of others(db, target)) if (mustKeep(p.id)) keepOwn(db, s, e, p);
      becomeOwn(db, s, e, target, rec);
      token = keep(db, s);
      c.notices.push({ to: target.id, title: `🎬 ${me.name} recommended “${titleName(db, e.title_id)}”`, body: `It’s on your ${listWord(e.list)} list now.`, url: `/?list=${e.list}&view=${target.name}&e=${id}` });
    }
  });
  return { undo: token };
}

interface WatchIn { watched?: string[]; wq?: boolean; rating?: number }

// A watched copy in person p's own list (for "seen it too").
function watchedCopy(db: DB, me: Person, src: Raw, p: Person, w: WatchIn): number {
  const maxPos = (db.prepare('SELECT IFNULL(MAX(pos), 0) AS m FROM entry WHERE list = ?').get(src.list) as { m: number }).m;
  const id = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, pos, started_on)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(src.list, src.title_id, p.id, p.id, today(), me.id, maxPos + 1,
    src.list === 'shows' ? w.watched?.find((d) => ISO.test(d)) || null : null).lastInsertRowid);
  setWatches(db, id, w.watched, w.wq ?? !w.watched?.length);
  if (w.rating) setRating(db, id, p.id, w.rating);
  return id;
}

// ✓ on a Together title from a person's list, "Just me": it goes into that person's own list as watched, with their
// rating and what we'd already logged. With two people the Together title becomes the other person's own (with their rating); with more, it stays
// Together for the rest (minus this person's rating, which moved to their copy).
export function justMe(c: Ctx, id: number, who: string, w: WatchIn): { undo: string } {
  const { db, me } = c;
  let token = '';
  tx(db, () => {
    const e = raw(db, id);
    if (e.owner_id || HOLIDAY.has(e.list)) throw new Bad('Only for a Together title');
    const p = mustPerson(db, who), rest = others(db, p);
    const s = snap(db, affected(db, id));
    mergeTogether(db, e);
    const had = ownCopy(db, e, p.id), before = had ? getEntry(db, had)!.watched : [];
    const copy = keepOwn(db, s, e, p);
    // This watch, and any of their own from before. Without a date, one that's there stays.
    setWatches(db, copy, w.watched?.length ? [...before, ...w.watched] : getEntry(db, copy)!.watched, true);
    db.prepare('UPDATE entry SET dropped = 0, dropped_on = NULL WHERE id = ?').run(copy);
    if (e.list === 'shows') db.prepare('UPDATE entry SET started_on = IFNULL(started_on, ?) WHERE id = ?').run(w.watched?.find((d) => ISO.test(d)) || null, copy);
    if (w.rating !== undefined) setRating(db, copy, p.id, w.rating);
    if (rest.length > 1) db.prepare('DELETE FROM rating WHERE entry_id = ? AND person_id = ?').run(id, p.id);
    else becomeOwn(db, s, e, rest[0], rest[0].id);
    touch(db, id);
    token = keep(db, s);
  });
  return { undo: token };
}

// "I've seen it too": from the other person's watched list, mark one as seen by me. Marks my own (or our
// Together) entry of that title as watched, or adds a watched copy to my list.
export function seenToo(c: Ctx, id: number, w: WatchIn): { id: number; undo: string; already?: boolean } {
  const { db, me } = c;
  let out!: { id: number; undo: string; already?: boolean };
  tx(db, () => {
    const e = raw(db, id);
    const titles = sameTitles(db, e.title_id);
    // The one I have already: my own before Together's. It can be this very one, if it went to Together since the page looked.
    const twin = db.prepare(`SELECT id, owner_id FROM entry WHERE list = ? AND (owner_id = ? OR owner_id IS NULL) AND title_id IN (${titles.join(',')}) ORDER BY owner_id IS NULL`)
      .get(e.list, me.id) as { id: number; owner_id: number | null } | undefined;
    if (twin && isDone(db, twin.id)) {
      const s = snap(db, [twin.id]);
      if (w.rating) { setRating(db, twin.id, me.id, w.rating); touch(db, twin.id); }
      out = { id: twin.id, undo: w.rating ? keep(db, s) : '', already: true };
      return;
    }
    if (twin) {
      const s = snap(db, [twin.id]);
      setWatches(db, twin.id, w.watched, w.wq ?? !w.watched?.length);
      db.prepare('UPDATE entry SET dropped = 0, dropped_on = NULL WHERE id = ?').run(twin.id);
      if (e.list === 'shows') {
        const t = raw(db, twin.id);
        if (!t.started_on) db.prepare('UPDATE entry SET started_on = ? WHERE id = ?').run(w.watched?.find((d) => ISO.test(d)) || null, twin.id);
      }
      if (w.rating) setRating(db, twin.id, me.id, w.rating);
      out = { id: twin.id, undo: keep(db, s) };
    } else {
      const copy = watchedCopy(db, me, e, me, w);
      out = { id: copy, undo: keep(db, { ...snap(db, []), created: [copy] }) };
    }
  });
  return out;
}

export function remove(c: Ctx, id: number): { undo: string } {
  const { db } = c;
  let token = '';
  tx(db, () => {
    raw(db, id);
    const s = snap(db, [id]);
    db.prepare('DELETE FROM entry WHERE id = ?').run(id);
    token = keep(db, s);
  });
  return { undo: token };
}

export function addComment(c: Ctx, id: number, text: string): { id: number } {
  const { db, me } = c;
  const body = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (!body) throw new Bad('Write something first');
  let cid = 0;
  tx(db, () => {
    const e = raw(db, id);
    cid = Number(db.prepare('INSERT INTO comment (entry_id, person_id, author, at, body) VALUES (?, ?, ?, ?, ?)').run(id, me.id, me.name, nowStamp(), body).lastInsertRowid);
    touch(db, id);
    const owner = e.owner_id ? people(db).find((p) => p.id === e.owner_id)?.name : 'us';
    for (const o of others(db, me)) c.notices.push({ to: o.id, title: `💬 ${me.name} on “${titleName(db, e.title_id)}”`, body, url: `/?list=${e.list}&view=${owner}&e=${id}&open=1` });
  });
  return { id: cid };
}

// Only your own comments (the server checks now; the old card could only hide the button).
export function deleteComment(c: Ctx, commentId: number): { undo: string } {
  const { db, me } = c;
  let token = '';
  tx(db, () => {
    const r = db.prepare('SELECT entry_id, person_id FROM comment WHERE id = ?').get(commentId) as { entry_id: number; person_id: number | null } | undefined;
    if (!r) throw new Bad('That comment is gone');
    if (r.person_id !== me.id) throw new Bad('You can only delete your own comments');
    const s = snap(db, [r.entry_id]);
    db.prepare('DELETE FROM comment WHERE id = ?').run(commentId);
    token = keep(db, s);
  });
  return { undo: token };
}

// Points an entry at a TMDB title (made or found by the caller with upsertTitle). A typed-in title row left
// with no entries is removed.
export function relink(db: DB, id: number, titleId: number): void {
  tx(db, () => {
    const e = raw(db, id);
    if (e.title_id !== titleId) db.prepare('UPDATE entry SET title_id = ?, whole_seasons = NULL, skip_seasons = NULL WHERE id = ?').run(titleId, id);
    noteWhole(db, id);
    const old = db.prepare('SELECT tmdb_id FROM title WHERE id = ?').get(e.title_id) as { tmdb_id: number | null };
    if (e.title_id !== titleId && !old.tmdb_id && !db.prepare('SELECT 1 FROM entry WHERE title_id = ?').get(e.title_id)) {
      db.prepare('DELETE FROM title WHERE id = ?').run(e.title_id);
    }
  });
}
