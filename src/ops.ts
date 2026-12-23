// Every change to the lists. Each runs in one transaction and returns an undo token.
// The rules are the Movies dashboard's (Home Assistant, 2026-11-29 to 12-15), now kept by the server:
//  - per person and title, one entry covers them: their own, or a Together one (absorb());
//  - ratings belong to people (person_id), so moving between lists needs no rewriting of "Rating:" lines;
//  - holiday lists have only Together, one shared rating, and every year's watches.
import type { DB, ListId, Person } from './db.ts';
import { HOLIDAY, LISTS, people, tx } from './db.ts';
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

interface Snap { ids: number[]; created: number[]; rows: Record<string, unknown[]> }
const undos = new Map<string, Snap>();
let undoSeq = 0;

function snap(db: DB, ids: number[]): Snap {
  const q = (t: string, col = 'entry_id') => ids.length ? db.prepare(`SELECT * FROM ${t} WHERE ${col} IN (${ids.join(',')})`).all() : [];
  return { ids, created: [], rows: { entry: q('entry', 'id'), watch: q('watch'), rating: q('rating'), season_done: q('season_done'), comment: q('comment') } };
}
function keep(s: Snap, titleRows: unknown[] = []): string {
  const k = `u${++undoSeq}${Math.random().toString(36).slice(2, 8)}`;
  undos.set(k, { ...s, rows: { ...s.rows, title: titleRows } });
  if (undos.size > 200) undos.delete(undos.keys().next().value!);
  return k;
}
export function undo(db: DB, token: string): number[] {
  const s = undos.get(token);
  if (!s) throw new Bad('Too late to undo that');
  undos.delete(token);
  tx(db, () => {
    for (const id of [...s.ids, ...s.created]) db.prepare('DELETE FROM entry WHERE id = ?').run(id);
    for (const t of (s.rows.title || []) as Record<string, unknown>[]) {
      db.prepare('UPDATE title SET name = ?, seasons = ? WHERE id = ?').run(t.name as string, t.seasons as number | null, t.id as number);
    }
    for (const table of ['entry', 'watch', 'rating', 'season_done', 'comment']) {
      for (const r of s.rows[table] as Record<string, any>[]) {
        const cols = Object.keys(r);
        db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c]));
      }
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
// ratings holds only the people whose stars change. If the title has left Together since the page looked, the owner's count.
function applyRatings(db: DB, e: Raw, p: { rating?: unknown; ratings?: Record<string, unknown> }): void {
  if (p.ratings && !HOLIDAY.has(e.list)) {
    for (const [name, n] of Object.entries(p.ratings)) {
      const who = mustPerson(db, name).id;
      if (!e.owner_id || e.owner_id === who) setRating(db, e.id, who, n);
    }
  } else if (p.rating !== undefined) {
    setRating(db, e.id, HOLIDAY.has(e.list) ? null : e.owner_id, p.rating);
  }
}

// Per person and title, one entry covers them: their own copies of a Together title merge into it.
// A watched copy's rating carries over if Together has none from them yet; its date doesn't (it would read as both
// of us watching that day). Then the own copies are deleted.
function absorb(db: DB, togetherId: number): number[] {
  const e = raw(db, togetherId);
  if (e.owner_id || HOLIDAY.has(e.list)) return [];
  const titles = sameTitles(db, e.title_id);
  const gone: number[] = [];
  for (const p of people(db)) {
    const own = db.prepare(`SELECT id FROM entry WHERE list = ? AND owner_id = ? AND id != ? AND title_id IN (${titles.join(',')})`)
      .all(e.list, p.id, e.id) as { id: number }[];
    for (const x of own) {
      const r = ratingOf(db, x.id, p.id);
      if (isDone(db, x.id) && r && !ratingOf(db, e.id, p.id)) setRating(db, e.id, p.id, r);
      gone.push(x.id);
    }
  }
  for (const id of gone) db.prepare('DELETE FROM entry WHERE id = ?').run(id);
  return gone;
}
function affected(db: DB, togetherId: number): number[] {
  const e = raw(db, togetherId);
  if (e.owner_id || HOLIDAY.has(e.list)) return [e.id];
  const titles = sameTitles(db, e.title_id);
  return [e.id, ...(db.prepare(`SELECT id FROM entry WHERE list = ? AND owner_id IS NOT NULL AND id != ? AND title_id IN (${titles.join(',')})`)
    .all(e.list, e.id) as { id: number }[]).map((r) => r.id)];
}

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
    let s: Snap = { ids: [], created: [id], rows: {} };
    if (n.watched?.length || n.wq) {
      setWatches(db, id, n.watched, n.wq);
      if (n.list === 'shows') db.prepare('UPDATE entry SET started_on = ? WHERE id = ?').run(n.watched?.find((d) => ISO.test(d)) || null, id);
      applyRatings(db, e, n);
      if (!owner && !HOLIDAY.has(n.list)) {
        const more = affected(db, id).filter((x) => x !== id);
        s = { ...snap(db, more), created: [id] };
        absorb(db, id);
      }
    }
    out = { id, undo: keep(s), link: t.needsLink ? t.id : undefined };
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
}

export function patch(c: Ctx, id: number, p: Patch): { undo: string } {
  const { db } = c;
  let token = '';
  tx(db, () => {
    const e = raw(db, id);
    const watching = [p.watched, p.wq, p.watchedAdd, p.watchedDrop].some((x) => x !== undefined);
    const togetherWatch = watching && !e.owner_id && !HOLIDAY.has(e.list);
    const s = snap(db, togetherWatch ? affected(db, id) : [id]);
    const tRow = db.prepare('SELECT id, name, seasons FROM title WHERE id = ?').all(e.title_id);
    if (p.title !== undefined) {
      const name = String(p.title).trim().slice(0, 200);
      if (name) db.prepare('UPDATE title SET name = ? WHERE id = ?').run(name, e.title_id);
    }
    if (p.seasons !== undefined) db.prepare('UPDATE title SET seasons = ? WHERE id = ?').run(Math.max(0, Math.min(99, Math.round(+p.seasons || 0))) || null, e.title_id);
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
      setWatches(db, id, [...kept, ...(p.watchedAdd ?? [])], p.wq ?? cur.wq);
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
    applyRatings(db, e, p);
    if (togetherWatch && isDone(db, id)) absorb(db, id);
    touch(db, id);
    token = keep(s, p.title !== undefined || p.seasons !== undefined ? tRow : []);
  });
  return { undo: token };
}

// A Together title is about to become someone's own: person p keeps the same record on their own list (when watched, how
// far, their stars, the comments), unless they already have one of their own there. Returns the copy's id.
function keepOwn(db: DB, e: Raw, p: Person): number | undefined {
  if (db.prepare(`SELECT 1 FROM entry WHERE list = ? AND owner_id = ? AND title_id IN (${sameTitles(db, e.title_id).join(',')})`).get(e.list, p.id)) return undefined;
  const id = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, started_on, progress, dropped, dropped_on, note, pos)
    SELECT list, title_id, ?, ?, added_on, added_by, started_on, progress, dropped, dropped_on, note, pos FROM entry WHERE id = ?`).run(p.id, p.id, e.id).lastInsertRowid);
  for (const [table, cols] of [['watch', 'watched_on'], ['season_done', 'season, finished_on'], ['comment', 'person_id, author, at, body']]) {
    db.prepare(`INSERT INTO ${table} (entry_id, ${cols}) SELECT ?, ${cols} FROM ${table} WHERE entry_id = ? ORDER BY rowid`).run(id, e.id);
  }
  setRating(db, id, p.id, ratingOf(db, e.id, p.id));
  // What they marked in Discover goes with their copy: taking it back there must not touch the other person's.
  db.prepare('UPDATE discover_mark SET entry_id = ? WHERE person_id = ? AND entry_id = ?').run(id, p.id, e.id);
  db.prepare(`UPDATE discover_mark SET watch_id = (SELECT MIN(id) FROM watch WHERE entry_id = ?)
    WHERE person_id = ? AND watch_id IN (SELECT id FROM watch WHERE entry_id = ?)`).run(id, p.id, e.id);
  return id;
}

// Moving between Together and the two people's lists. To a person: from me (my own pick, or my recommendation).
// Ratings already belong to people: moving to Together keeps the owner's; to a person keeps only theirs.
// Each person's list is their own record, so a title with history never leaves anyone else's list this way.
export function move(c: Ctx, id: number, to: string, both = false): { undo: string } {
  const { db, me } = c;
  let token = '';
  tx(db, () => {
    const e = raw(db, id);
    if (HOLIDAY.has(e.list)) throw new Bad('Holiday lists are only Together');
    const prevOwner = e.owner_id;
    if (to === 'us' || !to) {
      // Snapshot this entry and every own copy absorb() is about to merge in, so undo brings them all back.
      const titles = sameTitles(db, e.title_id);
      const extra = (db.prepare(`SELECT id FROM entry WHERE list = ? AND owner_id IS NOT NULL AND id != ? AND title_id IN (${titles.join(',')})`).all(e.list, id) as { id: number }[]).map((r) => r.id);
      const s = snap(db, [id, ...extra]);
      db.prepare('UPDATE entry SET owner_id = NULL, recommended_by = NULL WHERE id = ?').run(id);
      db.prepare('DELETE FROM rating WHERE entry_id = ? AND person_id IS NULL').run(id);
      absorb(db, id);
      touch(db, id);
      token = keep(s);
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
      // Recommending something I've watched (or started, dropped, rated): it stays on my list, with my watch and rating,
      // and a fresh copy goes on their watchlist. The same when I put something from their list on mine. Only a title
      // nobody has touched yet moves over whole.
      if (e.owner_id && e.owner_id !== target.id ? mustKeep(e.owner_id) : rec !== target.id && history) {
        const theirs = db.prepare(`SELECT 1 FROM entry WHERE list = ? AND (owner_id = ? OR owner_id IS NULL) AND title_id IN (${sameTitles(db, e.title_id).join(',')})`).get(e.list, target.id);
        if (theirs) throw new Bad(`“${titleName(db, e.title_id)}” is already on ${target.name}’s list`);
        const maxPos = (db.prepare('SELECT IFNULL(MAX(pos), 0) AS m FROM entry WHERE list = ?').get(e.list) as { m: number }).m;
        const nid = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, pos) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(e.list, e.title_id, target.id, rec, today(), me.id, maxPos + 1).lastInsertRowid);
        token = keep({ ids: [], created: [nid], rows: { entry: [], watch: [], rating: [], season_done: [], comment: [] } });
        if (rec !== target.id) c.notices.push({ to: target.id, title: `🎬 ${me.name} recommended “${titleName(db, e.title_id)}”`, body: `It’s on your ${listWord(e.list)} list now.`, url: `/?list=${e.list}&view=${target.name}&e=${nid}` });
        return;
      }
      const s = snap(db, [id]);
      if (!e.owner_id) s.created = others(db, target).filter((p) => mustKeep(p.id)).flatMap((p) => keepOwn(db, e, p) ?? []);
      db.prepare('UPDATE entry SET owner_id = ?, recommended_by = ? WHERE id = ?').run(target.id, rec, id);
      db.prepare('DELETE FROM rating WHERE entry_id = ? AND IFNULL(person_id, 0) != ?').run(id, target.id);
      touch(db, id);
      token = keep(s);
      if (rec !== target.id) c.notices.push({ to: target.id, title: `🎬 ${me.name} recommended “${titleName(db, e.title_id)}”`, body: `It’s on your ${listWord(e.list)} list now.`, url: `/?list=${e.list}&view=${target.name}&e=${id}` });
    }
  });
  return { undo: token };
}

interface WatchIn { watched?: string[]; wq?: boolean; rating?: number }

// A watched copy in person p's own list (for "seen it too", or "just me" on a Together title).
function watchedCopy(db: DB, me: Person, src: Raw, p: Person, w: WatchIn): number {
  const maxPos = (db.prepare('SELECT IFNULL(MAX(pos), 0) AS m FROM entry WHERE list = ?').get(src.list) as { m: number }).m;
  const id = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, pos, started_on)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(src.list, src.title_id, p.id, p.id, today(), me.id, maxPos + 1,
    src.list === 'shows' ? w.watched?.find((d) => ISO.test(d)) || null : null).lastInsertRowid);
  setWatches(db, id, w.watched, w.wq ?? !w.watched?.length);
  if (w.rating) setRating(db, id, p.id, w.rating);
  return id;
}

// ✓ on a Together title from a person's list, "Just me": a watched copy goes into that person's own list (with
// their rating). With two people the Together title becomes the other person's own (with their rating); with more, it stays
// Together for the rest (minus this person's rating, which moved to their copy).
export function justMe(c: Ctx, id: number, who: string, w: WatchIn): { undo: string } {
  const { db, me } = c;
  let token = '';
  tx(db, () => {
    const e = raw(db, id);
    if (e.owner_id || HOLIDAY.has(e.list)) throw new Bad('Only for a Together title');
    const p = mustPerson(db, who), rest = others(db, p);
    const s = snap(db, [id]);
    const rating = w.rating ?? ratingOf(db, id, p.id);
    const copy = watchedCopy(db, me, e, p, { ...w, rating });
    if (rest.length === 1) {
      db.prepare('UPDATE entry SET owner_id = ?, recommended_by = ? WHERE id = ?').run(rest[0].id, rest[0].id, id);
      db.prepare('DELETE FROM rating WHERE entry_id = ? AND IFNULL(person_id, 0) != ?').run(id, rest[0].id);
    } else db.prepare('DELETE FROM rating WHERE entry_id = ? AND person_id = ?').run(id, p.id);
    s.created.push(copy);
    token = keep(s);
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
    const twin = db.prepare(`SELECT id, owner_id FROM entry WHERE list = ? AND id != ? AND (owner_id = ? OR owner_id IS NULL) AND title_id IN (${titles.join(',')})`)
      .get(e.list, id, me.id) as { id: number; owner_id: number | null } | undefined;
    if (twin && isDone(db, twin.id)) { out = { id: twin.id, undo: '', already: true }; return; }
    if (twin) {
      const s = snap(db, [twin.id]);
      setWatches(db, twin.id, w.watched, w.wq ?? !w.watched?.length);
      db.prepare('UPDATE entry SET dropped = 0, dropped_on = NULL WHERE id = ?').run(twin.id);
      if (e.list === 'shows') {
        const t = raw(db, twin.id);
        if (!t.started_on) db.prepare('UPDATE entry SET started_on = ? WHERE id = ?').run(w.watched?.find((d) => ISO.test(d)) || null, twin.id);
      }
      if (w.rating) setRating(db, twin.id, me.id, w.rating);
      out = { id: twin.id, undo: keep(s) };
    } else {
      const copy = watchedCopy(db, me, e, me, w);
      out = { id: copy, undo: keep({ ids: [], created: [copy], rows: {} }) };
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
    token = keep(s);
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
    token = keep(s);
  });
  return { undo: token };
}

// Points an entry at a TMDB title (made or found by the caller with upsertTitle). A typed-in title row left
// with no entries is removed.
export function relink(db: DB, id: number, titleId: number): void {
  tx(db, () => {
    const e = raw(db, id);
    db.prepare('UPDATE entry SET title_id = ? WHERE id = ?').run(titleId, id);
    const old = db.prepare('SELECT tmdb_id FROM title WHERE id = ?').get(e.title_id) as { tmdb_id: number | null };
    if (e.title_id !== titleId && !old.tmdb_id && !db.prepare('SELECT 1 FROM entry WHERE title_id = ?').get(e.title_id)) {
      db.prepare('DELETE FROM title WHERE id = ?').run(e.title_id);
    }
  });
}
