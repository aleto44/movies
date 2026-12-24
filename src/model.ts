// Reading the lists for the app: one object per entry, joined from the normalized tables.
import type { DB, ListId } from './db.ts';
import { HOLIDAY, LISTS } from './db.ts';

export interface Comment { id: number; ts: string; who: string; text: string }
export interface Entry {
  id: number;
  list: ListId;
  titleId: number;
  title: string;
  tmdb: string;          // "movie/603", "" when not linked
  poster: string;
  year: string;
  runtime: number;
  seasons: number;       // shows: how many it has; a finished one: how many it had then
  newSeasons: number;    // finished shows: there are more now, this many in all (0: none, or not going on with them)
  from: string;          // who picked/recommended it ("" = Together)
  to: string;            // whose list it's on ("" = Together)
  added: string;
  by: string;
  started: string;
  progress: string;
  dropped: string;       // "" not dropped, a date, or "?" (date not known)
  watched: string[];     // dated watches, oldest first
  wq: boolean;           // watched without a date
  log: Record<number, string>;   // shows: season -> date finished ("" = not known)
  rating: number;        // the owner's (own lists) or the shared one (holiday lists)
  ratings: Record<string, number>;   // Together movies/shows: each person's
  comments: Comment[];
  note: string;
  pos: number;
}

interface Row {
  id: number; list: ListId; title_id: number; name: string; kind: string; tmdb_id: number | null; poster: string | null;
  year: number | null; runtime: number | null; seasons: number | null; tmdb_seasons: number | null; whole_seasons: number | null; skip_seasons: number | null; owner: string | null; rec: string | null;
  added_on: string | null; added_by: string | null; started_on: string | null; progress: string | null; dropped: number;
  dropped_on: string | null; note: string | null; pos: number;
}

const SELECT = `SELECT e.id, e.list, e.title_id, t.name, t.kind, t.tmdb_id, t.poster, t.year, t.runtime, t.seasons, t.tmdb_seasons,
    o.name AS owner, r.name AS rec, e.added_on, ab.name AS added_by, e.started_on, e.progress, e.dropped, e.dropped_on,
    e.note, e.pos, e.whole_seasons, e.skip_seasons
  FROM entry e JOIN title t ON t.id = e.title_id
  LEFT JOIN person o ON o.id = e.owner_id LEFT JOIN person r ON r.id = e.recommended_by
  LEFT JOIN person ab ON ab.id = e.added_by`;

function build(db: DB, rows: Row[]): Entry[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const inList = `(${ids.join(',')})`;
  const by = <T>(sql: string) => {
    const m = new Map<number, T[]>();
    for (const r of db.prepare(sql).all() as unknown as (T & { entry_id: number })[]) {
      const a = m.get(r.entry_id) || [];
      a.push(r);
      m.set(r.entry_id, a);
    }
    return m;
  };
  const watches = by<{ watched_on: string | null }>(`SELECT entry_id, watched_on FROM watch WHERE entry_id IN ${inList} ORDER BY id`);
  const ratings = by<{ who: string | null; stars: number }>(
    `SELECT entry_id, p.name AS who, stars FROM rating LEFT JOIN person p ON p.id = rating.person_id WHERE entry_id IN ${inList} AND IFNULL(p.hidden, 0) = 0`);
  const seasons = by<{ season: number; finished_on: string | null }>(
    `SELECT entry_id, season, finished_on FROM season_done WHERE entry_id IN ${inList} ORDER BY season`);
  const comments = by<{ id: number; at: string; author: string; body: string }>(
    `SELECT id, entry_id, at, author, body FROM comment WHERE entry_id IN ${inList} ORDER BY at, id`);
  return rows.map((r) => {
    const w = watches.get(r.id) || [];
    const rs = ratings.get(r.id) || [];
    const perPerson = !r.owner && !HOLIDAY.has(r.list);
    const whole = w.length && !r.dropped ? r.whole_seasons : null, out = r.tmdb_seasons || 0;
    const own = rs.find((x) => (r.owner ? x.who === r.owner : x.who === null));
    return {
      id: r.id,
      list: r.list,
      titleId: r.title_id,
      title: r.name,
      tmdb: r.tmdb_id ? `${r.kind}/${r.tmdb_id}` : '',
      poster: r.poster || '',
      year: r.year ? String(r.year) : '',
      runtime: r.runtime || 0,
      seasons: whole ?? r.seasons ?? 0,
      newSeasons: whole && out > whole && out > (r.skip_seasons || 0) ? out : 0,
      from: r.rec || '',
      to: r.owner || '',
      added: r.added_on || '',
      by: r.added_by || '',
      started: r.started_on || '',
      progress: r.progress || '',
      dropped: r.dropped ? r.dropped_on || '?' : '',
      watched: w.map((x) => x.watched_on).filter((x): x is string => !!x).sort(),
      wq: w.some((x) => x.watched_on === null),
      log: Object.fromEntries((seasons.get(r.id) || []).map((s) => [s.season, s.finished_on || ''])),
      rating: perPerson ? 0 : own?.stars || 0,
      ratings: perPerson ? Object.fromEntries(rs.filter((x) => x.who).map((x) => [x.who as string, x.stars])) : {},
      comments: (comments.get(r.id) || []).map((c) => ({ id: c.id, ts: c.at, who: c.author, text: c.body })),
      note: r.note || '',
      pos: r.pos,
    };
  });
}

export function allLists(db: DB): Record<ListId, Entry[]> {
  const rows = db.prepare(`${SELECT} WHERE IFNULL(o.hidden, 0) = 0 ORDER BY e.pos, e.id`).all() as unknown as Row[];
  const all = build(db, rows);
  const out = Object.fromEntries(LISTS.map((l) => [l, [] as Entry[]])) as Record<ListId, Entry[]>;
  for (const e of all) out[e.list].push(e);
  return out;
}

export function getEntry(db: DB, id: number): Entry | undefined {
  const rows = db.prepare(`${SELECT} WHERE e.id = ?`).all(id) as unknown as Row[];
  return build(db, rows)[0];
}
