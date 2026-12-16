// One-way copy of the Home Assistant Movies dashboard into this database (the host script import-from-ha
// fetches it). Replaces every list here; Home Assistant isn't touched. Re-runnable while both exist side by side.
import type { DB, ListId } from './db.ts';
import { HOLIDAY, people, tx } from './db.ts';
import { storeCredits } from './tmdb.ts';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const ISO_M = /^\d{4}(-\d{2}(-\d{2})?)?$/;
const POSTER_RE = /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png)$/;
const ARROW = /\s*(?:→|->|>)\s*/;
const KEYS = ['added', 'started', 'watched', 'progress', 'rating', 'note', 'seasons', 'season log', 'dropped', 'suggestion', 'year', 'tmdb', 'poster', 'runtime', 'comment'];

// The card's parse() (watchlist.js), unchanged in meaning.
export function parse(desc: string) {
  const m = { added: '', by: '', started: '', watched: [] as string[], wq: false, progress: '', rating: 0, ratings: {} as Record<string, number>,
    comments: [] as { ts: string; who: string; text: string }[], note: '', seasons: 0, log: {} as Record<number, string>, dropped: '', from: '', to: '',
    year: '', tmdb: '', poster: '', runtime: 0 };
  let inNote = false;
  for (const line of String(desc || '').split('\n')) {
    const i = line.indexOf(':');
    const k = i > 0 ? line.slice(0, i).trim().toLowerCase() : '';
    const v = i > 0 ? line.slice(i + 1).trim() : line.trim();
    if (inNote || !KEYS.includes(k)) { if (line.trim()) m.note += (m.note ? ' ' : '') + line.trim(); continue; }
    if (k === 'added') { const [d, by] = v.split('·').map((s) => s.trim()); m.added = ISO.test(d || '') ? d : ''; m.by = by || ''; }
    else if (k === 'comment') { const [ts, who, ...t] = v.split(' · '); if (t.length) m.comments.push({ ts: ts.trim(), who: who.trim(), text: t.join(' · ').trim() }); }
    else if (k === 'year') m.year = /^\d{4}$/.test(v) ? v : '';
    else if (k === 'runtime') m.runtime = Math.max(0, Math.min(9999, parseInt(v, 10) || 0));
    else if (k === 'tmdb') m.tmdb = /^(movie|tv)\/\d+$/.test(v) ? v : '';
    else if (k === 'poster') m.poster = POSTER_RE.test(v) ? v : '';
    else if (k === 'suggestion') { const [f, t] = v.split(ARROW).map((x) => x.trim()); if (f && t) { m.from = f; m.to = t; } }
    else if (k === 'started') m.started = ISO.test(v) ? v : '';
    else if (k === 'watched') { m.watched = v.split(',').map((s) => s.trim()).filter((s) => ISO_M.test(s)).sort(); m.wq = /\?/.test(v); }
    else if (k === 'progress') m.progress = v;
    else if (k === 'seasons') m.seasons = Math.max(0, Math.min(99, parseInt(v, 10) || 0));
    else if (k === 'dropped') m.dropped = ISO.test(v) ? v : '?';
    else if (k === 'season log') for (const e of v.split(',')) { const x = e.trim().match(/^S?(\d+)\s*(\S*)/i); if (x) m.log[+x[1]] = ISO.test(x[2]) ? x[2] : ''; }
    else if (k === 'rating') {
      const clamp = (x: string) => Math.max(0, Math.min(5, Math.round((parseFloat(x) || 0) * 2) / 2));
      if (/^\d(\.5)?$/.test(v)) m.rating = clamp(v);
      else for (const e of v.split(',')) { const x = e.trim().match(/^(.+?)\s+(\d(?:\.5)?)$/); if (x) m.ratings[x[1]] = clamp(x[2]); }
    }
    else if (k === 'note') { m.note = v; inNote = true; }
  }
  return m;
}

export interface HaItem { uid: string; summary: string; status: string; description?: string }
export interface HaExport {
  lists: Record<ListId, HaItem[]>;
  settings?: { services?: number[] };
  providers?: { titles?: Record<string, any>; names?: Record<string, { name: string; logo: string; canon: string }> };
  credits?: { titles?: Record<string, any> };
}

export function importHa(db: DB, x: HaExport) {
  const ps = people(db);
  const pid = (name: string) => ps.find((p) => p.name.toLowerCase() === String(name || '').toLowerCase())?.id;
  const counts: Record<string, number> = {};
  const unknown = new Set<string>();
  tx(db, () => {
    for (const t of ['entry', 'title_provider', 'title_country', 'credit', 'title_genre', 'title', 'genre', 'talent', 'provider', 'our_service']) db.exec(`DELETE FROM ${t}`);
    // Providers first (titles reference them).
    for (const [id, n] of Object.entries(x.providers?.names || {})) {
      db.prepare('INSERT INTO provider (id, name, logo, canon) VALUES (?, ?, ?, ?)').run(+id, n.name, n.logo || '', n.canon);
    }
    const titleIds = new Map<string, number>();
    for (const [list, items] of Object.entries(x.lists) as [ListId, HaItem[]][]) {
      counts[list] = 0;
      items.forEach((it, pos) => {
        const m = parse(it.description || '');
        // The title: one row per TMDB id, shared by every list it's on.
        let titleId = m.tmdb ? titleIds.get(m.tmdb) : undefined;
        if (!titleId) {
          const [kind, tid] = m.tmdb ? m.tmdb.split('/') : [list === 'shows' ? 'tv' : 'movie', ''];
          titleId = Number(db.prepare('INSERT INTO title (kind, tmdb_id, name, year, poster, runtime, seasons) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(kind, tid ? +tid : null, it.summary, m.year ? +m.year : null, m.poster || null, m.runtime || null, m.seasons || null).lastInsertRowid);
          if (m.tmdb) titleIds.set(m.tmdb, titleId);
        } else if (m.seasons) {
          db.prepare('UPDATE title SET seasons = MAX(IFNULL(seasons, 0), ?) WHERE id = ?').run(m.seasons, titleId);
        }
        const holiday = HOLIDAY.has(list);
        const owner = !holiday && m.to ? pid(m.to) : undefined;
        if (m.to && !owner && !holiday) unknown.add(m.to);
        const rec = owner ? pid(m.from) ?? owner : undefined;
        const dropped = !!m.dropped;
        const id = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, started_on, progress,
          dropped, dropped_on, note, pos, ha_uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(list, titleId, owner ?? null, rec ?? null, m.added || null, pid(m.by) ?? null, m.started || null, m.progress || null,
            dropped ? 1 : 0, dropped && m.dropped !== '?' ? m.dropped : null, m.note || null, pos, it.uid).lastInsertRowid);
        // Watched: dated watches; "Watched: ?" (or ticked with no date, from before dates) is one undated watch.
        for (const d of [...new Set(m.watched)]) db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, ?)').run(id, d);
        const wq = !holiday && !dropped && !m.watched.length && (m.wq || it.status === 'completed');
        if (wq) db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, NULL)').run(id);
        // Ratings belong to people now. A bare "Rating: 4" was the owner's on an own list, shared on holiday lists, and
        // (the card's fallback) both people's on a Together movie or show.
        const rate = (p: number | null | undefined, n: number) => {
          if (n && p !== undefined) db.prepare('INSERT OR REPLACE INTO rating (entry_id, person_id, stars) VALUES (?, ?, ?)').run(id, p, n);
        };
        const named = Object.entries(m.ratings);
        if (holiday) rate(null, m.rating || (named[0]?.[1] ?? 0));
        else if (owner) rate(owner, m.rating || (named.find(([n]) => pid(n) === owner)?.[1] ?? 0));
        else if (named.length) for (const [n, v] of named) { const p = pid(n); if (p) rate(p, v); else unknown.add(n); }
        else if (m.rating) for (const p of ps) rate(p.id, m.rating);
        for (const [n, d] of Object.entries(m.log)) db.prepare('INSERT INTO season_done (entry_id, season, finished_on) VALUES (?, ?, ?)').run(id, +n, d || null);
        for (const c of m.comments) {
          db.prepare('INSERT INTO comment (entry_id, person_id, author, at, body) VALUES (?, ?, ?, ?, ?)').run(id, pid(c.who) ?? null, c.who, c.ts, c.text);
        }
        counts[list]++;
      });
    }
    // What TMDB told the dashboard already: genres, directors, cast (the Stats tab) and where things stream.
    for (const [key, c] of Object.entries(x.credits?.titles || {})) {
      const id = titleIds.get(key);
      if (!id || !c) continue;
      storeCredits(db, id, { genres: c.genres || [], directors: c.directors || [], cast: c.cast || [], countries: c.countries || [] });
      db.prepare('UPDATE title SET language = ?, score = ?, votes = ?, details_at = ? WHERE id = ?')
        .run(c.lang || null, c.score ?? null, c.votes ?? null, c.t ? new Date(c.t * 1000).toISOString() : null, id);
    }
    for (const [key, p] of Object.entries(x.providers?.titles || {})) {
      const id = titleIds.get(key);
      if (!id || !p) continue;
      for (const kind of ['flatrate', 'free', 'ads', 'rent', 'buy']) {
        (p[kind] || []).forEach((pv: number, i: number) => {
          if (db.prepare('SELECT 1 FROM provider WHERE id = ?').get(pv)) {
            db.prepare('INSERT OR IGNORE INTO title_provider (title_id, kind, provider_id, ord) VALUES (?, ?, ?, ?)').run(id, kind, pv, i);
          }
        });
      }
      db.prepare('UPDATE title SET providers_at = ?, providers_link = ? WHERE id = ?').run(p.t ? new Date(p.t * 1000).toISOString() : null, p.link || '', id);
    }
    const cat = (x.providers as any)?.catalog;
    if (cat?.list?.length) db.prepare("INSERT OR REPLACE INTO setting (k, v) VALUES ('catalog', ?)").run(JSON.stringify({ t: (cat.t || 0) * 1000, list: cat.list }));
    const names = x.providers?.names || {};
    for (const s of x.settings?.services || []) {
      const c = names[String(s)]?.canon;
      if (c) db.prepare('INSERT OR IGNORE INTO our_service (canon) VALUES (?)').run(c);
    }
  });
  return { counts, unknownPeople: [...unknown] };
}

// The stand-alone "Seen it" picker (a Python app, 2026) kept one person's answers in its own SQLite file:
// movie (TMDB cache), pool/page/rec/recdone (what it had fetched), batch, mark. Copies them into Discover's tables.
export function importPicker(db: DB, old: DB, personId: number) {
  const n = { movies: 0, batches: 0, marks: 0 };
  tx(db, () => {
    for (const m of old.prepare('SELECT id, title, year, poster, genres, lang, votes, avg, pop FROM movie').all() as any[]) {
      db.prepare("INSERT OR IGNORE INTO tmdb_cand (kind, id, title, year, poster, genres, lang, votes, avg, pop) VALUES ('movie', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(m.id, m.title, m.year, m.poster, m.genres, m.lang, m.votes, m.avg, m.pop);
      n.movies++;
    }
    for (const r of old.prepare('SELECT key, id FROM pool').all() as any[]) db.prepare("INSERT OR IGNORE INTO discover_pool (kind, key, tmdb_id) VALUES ('movie', ?, ?)").run(r.key, r.id);
    for (const r of old.prepare('SELECT key, at FROM page').all() as any[]) db.prepare('INSERT OR IGNORE INTO discover_page (key, at) VALUES (?, ?)').run(`movie:${r.key}`, r.at);
    for (const r of old.prepare('SELECT src, id FROM rec').all() as any[]) db.prepare("INSERT OR IGNORE INTO discover_rec (kind, src, tmdb_id) VALUES ('movie', ?, ?)").run(r.src, r.id);
    for (const r of old.prepare('SELECT src FROM recdone').all() as any[]) db.prepare("INSERT OR IGNORE INTO discover_recdone (kind, src) VALUES ('movie', ?)").run(r.src);
    const ids = new Map<number, number>();
    for (const b of old.prepare('SELECT n, ids, why, made, closed FROM batch WHERE closed IS NOT NULL ORDER BY n').all() as any[]) {
      ids.set(b.n, Number(db.prepare("INSERT INTO discover_batch (person_id, kind, ids, why, made, closed) VALUES (?, 'movie', ?, ?, ?, ?)").run(personId, b.ids, b.why, b.made, b.closed).lastInsertRowid));
      n.batches++;
    }
    for (const k of old.prepare('SELECT id, state, rating, batch, at FROM mark').all() as any[]) {
      db.prepare("INSERT OR IGNORE INTO discover_mark (person_id, kind, tmdb_id, state, rating, batch_id, at) VALUES (?, 'movie', ?, ?, ?, ?, ?)")
        .run(personId, k.id, k.state, k.state === 'seen' ? k.rating : null, k.batch ? ids.get(k.batch) ?? null : null, k.at);
      n.marks++;
    }
  });
  return n;
}
