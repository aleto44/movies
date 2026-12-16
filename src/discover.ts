// Discover: batches of 20 movie posters; tap the ones you've seen (and rate them), the rest count as not seen and
// never come back. Seen ones go straight onto your list as watched (date not recorded). Each person has their own
// batches; the candidate cache is shared.
//
// The picking: a score per movie = log-odds this person has seen it, from
//   popularity: how often they've seen movies with this many TMDB votes (a prior, updated by their batch answers)
//   + taste: per genre / decade / original language, P(feature | seen) vs P(feature | skipped), naive-Bayes style,
//     smoothed toward the candidate pool's base rate and damped until a feature has a few movies behind it; seen
//     movies weighted by their rating
//   + TMDB recommendations of movies they've seen (rating-weighted)
//   + a small nudge toward well-rated movies.
// A batch: a growing share of niche picks (< 2,500 votes) that fit their taste, 2 random very popular ones (keeps the
// popularity estimate honest), the rest best guesses; at most 7 per main genre.
import type { DB, Person } from './db.ts';
import { tx } from './db.ts';
import type { Tmdb } from './tmdb.ts';
import { pool } from './tmdb.ts';
import type { Ctx } from './ops.ts';
import { Bad, today, titleFor } from './ops.ts';

export const BATCH = 20;
const NICHE_VOTES = 2500;
const MIN_VOTES = 80;
const GENRE_BLOCK = new Set(['10770']);   // TV Movie: mostly noise
const VOTE_BUCKETS: [number, number][] = [[20000, 0.5], [10000, 0.35], [5000, 0.24], [2500, 0.15], [1000, 0.09], [300, 0.05], [0, 0.03]];
const COMMON_LANGS = new Set(['en', 'fr', 'es', 'ja', 'ko', 'it', 'de', 'zh', 'cn', 'hi', 'pt', 'sv', 'da']);
const MOVIE_LISTS = "('movies', 'christmas', 'halloween')";

interface M { id: number; title: string; year: number | null; poster: string | null; genres: string | null; lang: string | null; votes: number; avg: number | null }

const bucket = (votes: number) => { const i = VOTE_BUCKETS.findIndex(([f]) => votes >= f); return i < 0 ? VOTE_BUCKETS.length - 1 : i; };
function feats(m: M): [string, number][] {
  const gs = (m.genres || '').split(',').filter(Boolean);
  const out: [string, number][] = gs.map((g) => [`g${g}`, 1 / Math.sqrt(gs.length)]);
  if (m.year) out.push([`d${Math.floor(m.year / 10) * 10}`, 0.7]);
  out.push([`l${COMMON_LANGS.has(m.lang || '') ? m.lang : 'other'}`, 0.6]);
  return out;
}
const likeWeight = (r: number | null) => (r == null ? 1 : 0.15 + 0.27 * r);   // unrated 1, 5 stars 1.5, 1 star 0.4
const now = () => new Date().toISOString();

export class Discover {
  db: DB;
  tmdb: Tmdb;
  growing = new Set<number>();
  constructor(db: DB, tmdb: Tmdb) { this.db = db; this.tmdb = tmdb; }

  // ------------------------------------------------------------ the candidate cache

  store(results: any[]): number[] {
    const ids: number[] = [];
    tx(this.db, () => {
      for (const r of results) {
        if (!r?.id || r.adult) continue;
        const genres = r.genre_ids ?? (r.genres || []).map((g: any) => g.id);
        const y = String(r.release_date || '').slice(0, 4);
        this.db.prepare(`INSERT INTO tmdb_movie (id, title, year, poster, genres, lang, votes, avg, pop) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET title = excluded.title, year = excluded.year, poster = excluded.poster, genres = excluded.genres,
          lang = excluded.lang, votes = excluded.votes, avg = excluded.avg, pop = excluded.pop`)
          .run(r.id, r.title || r.original_title || '', /^\d{4}$/.test(y) ? +y : null, r.poster_path || '', genres.join(','),
            r.original_language || '', r.vote_count || 0, r.vote_average || 0, r.popularity || 0);
        ids.push(r.id);
      }
    });
    return ids;
  }
  pagesDone(key: string): number {
    return (this.db.prepare('SELECT count(*) AS n FROM discover_page WHERE key LIKE ?').get(`${key}:%`) as { n: number }).n;
  }
  async fetchPages(key: string, path: string, pages: number[], params: Record<string, string | number>): Promise<void> {
    const todo = pages.filter((p) => !this.db.prepare('SELECT 1 FROM discover_page WHERE key = ?').get(`${key}:${p}`));
    await pool(todo, 6, async (p) => {
      let res: any;
      try { res = await this.tmdb.get(path, { ...params, page: p }); } catch (e) { console.warn(`discover ${key}:${p}: ${(e as Error).message}`); return; }
      const ids = this.store(res.results || []);
      tx(this.db, () => {
        for (const i of ids) this.db.prepare('INSERT OR IGNORE INTO discover_pool (key, movie_id) VALUES (?, ?)').run(key, i);
        this.db.prepare('INSERT OR REPLACE INTO discover_page (key, at) VALUES (?, ?)').run(`${key}:${p}`, now());
      });
    });
  }
  async movie(id: number): Promise<M> {
    let m = this.db.prepare('SELECT * FROM tmdb_movie WHERE id = ?').get(id) as M | undefined;
    if (!m) {
      this.store([await this.tmdb.get(`/movie/${id}`)]);
      m = this.db.prepare('SELECT * FROM tmdb_movie WHERE id = ?').get(id) as M | undefined;
    }
    if (!m) throw new Bad('TMDB doesn’t know that movie');
    return m;
  }

  // ------------------------------------------------------------ one person's record

  // Movies on their record (their own list, or Together), with whether watched and their rating.
  record(personId: number): Map<number, { watched: boolean; rating: number | null; entryId: number; list: string }> {
    const rows = this.db.prepare(`SELECT e.id, e.list, e.owner_id, t.tmdb_id,
        EXISTS (SELECT 1 FROM watch w WHERE w.entry_id = e.id) AS watched,
        (SELECT stars FROM rating r WHERE r.entry_id = e.id AND (r.person_id = ? OR (r.person_id IS NULL AND e.list != 'movies'))) AS rating
      FROM entry e JOIN title t ON t.id = e.title_id
      WHERE t.kind = 'movie' AND t.tmdb_id IS NOT NULL AND e.list IN ${MOVIE_LISTS} AND (e.owner_id = ? OR e.owner_id IS NULL)
      ORDER BY e.list = 'movies' DESC, e.owner_id IS NULL`).all(personId, personId) as { id: number; list: string; tmdb_id: number; watched: number; rating: number | null }[];
    const out = new Map<number, { watched: boolean; rating: number | null; entryId: number; list: string }>();
    for (const r of rows) {
      const cur = out.get(r.tmdb_id);
      if (!cur) out.set(r.tmdb_id, { watched: !!r.watched, rating: r.rating, entryId: r.id, list: r.list });
      else if (r.watched && !cur.watched) Object.assign(cur, { watched: true, rating: cur.rating ?? r.rating });
    }
    return out;
  }
  seenRows(personId: number): Map<number, number | null> {
    const out = new Map<number, number | null>();
    for (const [id, r] of this.record(personId)) if (r.watched) out.set(id, r.rating);
    for (const r of this.db.prepare("SELECT movie_id, rating FROM discover_mark WHERE person_id = ? AND state = 'seen'").all(personId) as { movie_id: number; rating: number | null }[]) {
      if (!out.has(r.movie_id) || out.get(r.movie_id) == null) out.set(r.movie_id, r.rating);
    }
    return out;
  }

  model(personId: number) {
    const seen = this.seenRows(personId);
    const movies = new Map((this.db.prepare('SELECT * FROM tmdb_movie').all() as unknown as M[]).map((m) => [m.id, m]));
    const skipped = (this.db.prepare("SELECT movie_id FROM discover_mark WHERE person_id = ? AND state = 'skip'").all(personId) as { movie_id: number }[]).map((r) => r.movie_id);
    const base = new Map<string, number>();
    for (const m of movies.values()) for (const [f] of feats(m)) base.set(f, (base.get(f) || 0) + 1);
    for (const [f, c] of base) base.set(f, c / Math.max(1, movies.size));
    const sCnt = new Map<string, number>();
    let sW = 0;
    for (const [i, r] of seen) {
      const m = movies.get(i); if (!m) continue;
      const w = likeWeight(r); sW += w;
      for (const [f] of feats(m)) sCnt.set(f, (sCnt.get(f) || 0) + w);
    }
    const nCnt = new Map<string, number>();
    for (const i of skipped) { const m = movies.get(i); if (m) for (const [f] of feats(m)) nCnt.set(f, (nCnt.get(f) || 0) + 1); }
    const A = 8, B = 40;
    const lift = new Map<string, number>();
    for (const [f, b] of base) {
      const ps = ((sCnt.get(f) || 0) + A * b) / (sW + A);
      const pn = ((nCnt.get(f) || 0) + B * b) / (skipped.length + B);
      const evidence = (sCnt.get(f) || 0) + (nCnt.get(f) || 0) / 4;   // one Swedish film shouldn't count fully yet
      lift.set(f, Math.max(-2, Math.min(2, Math.log(ps / pn))) * evidence / (evidence + 4));
    }
    // Popularity from batch answers only (a list isn't a random sample).
    const hits = VOTE_BUCKETS.map(() => 0), shown = VOTE_BUCKETS.map(() => 0);
    for (const r of this.db.prepare('SELECT movie_id, state FROM discover_mark WHERE person_id = ? AND (batch_id IS NOT NULL OR state = \'skip\')').all(personId) as { movie_id: number; state: string }[]) {
      const m = movies.get(r.movie_id); if (!m) continue;
      const b = bucket(m.votes); shown[b]++; if (r.state === 'seen') hits[b]++;
    }
    const K = 12;
    const rate = VOTE_BUCKETS.map(([, p], i) => (hits[i] + K * p) / (shown[i] + K));
    const popLogit = rate.map((r) => Math.log(r / (1 - r)));
    const recw = new Map<number, number>();
    for (const r of this.db.prepare('SELECT src, movie_id FROM discover_rec').all() as { src: number; movie_id: number }[]) {
      if (!seen.has(r.src)) continue;
      const rt = seen.get(r.src)!;
      const w = rt == null ? 1 : rt <= 2 ? 0.2 : 0.5 + (rt - 2.5) * 0.4;
      recw.set(r.movie_id, (recw.get(r.movie_id) || 0) + w);
    }
    const score = (m: M) => {
      const taste = feats(m).reduce((n, [f, w]) => n + (lift.get(f) || 0) * w, 0);
      const rec = 0.8 * Math.log1p(recw.get(m.id) || 0);
      const quality = 0.25 * ((m.avg || 6) - 6.5);
      return { s: popLogit[bucket(m.votes)] + taste + rec + quality, taste, rec };
    };
    return { score, lift, movies, seen, info: { seen: seen.size, skipped: skipped.length, pool: movies.size, popRate: rate.map((r) => +r.toFixed(3)) } };
  }

  eligible(personId: number, movies: Map<number, M>): number[] {
    const onRecord = this.record(personId);
    const marked = new Set((this.db.prepare('SELECT movie_id FROM discover_mark WHERE person_id = ?').all(personId) as { movie_id: number }[]).map((r) => r.movie_id));
    const year = new Date().getFullYear();
    return [...movies.values()].filter((m) => m.votes >= MIN_VOTES && m.poster && m.year && m.year <= year && !marked.has(m.id) && !onRecord.has(m.id)).map((m) => m.id);
  }

  // Plenty of unseen candidates: the most-voted movies, what's popular now, the genres and languages they lean to,
  // and TMDB's recommendations for what they've seen.
  async grow(personId: number): Promise<void> {
    const { lift, movies, seen } = this.model(personId);
    const fresh = new Set(this.eligible(personId, movies));
    const inPool = (keys: string[]) => new Set((this.db.prepare(`SELECT movie_id FROM discover_pool WHERE key IN (${keys.map(() => '?').join(',')})`).all(...keys) as { movie_id: number }[]).map((r) => r.movie_id));
    const count = (s: Set<number>) => [...s].filter((i) => fresh.has(i)).length;
    if (count(inPool(['top', 'now'])) < 300) {
      const p = this.pagesDone('top');
      await this.fetchPages('top', '/discover/movie', range(p + 1, p + (p === 0 ? 15 : 6)), { sort_by: 'vote_count.desc', include_adult: 'false' });
    }
    if (!this.pagesDone('now')) await this.fetchPages('now', '/discover/movie', range(1, 6), { sort_by: 'popularity.desc', include_adult: 'false', 'vote_count.gte': 300 });
    if (seen.size >= 10) {
      const top = (prefix: string, min: number, n: number, skip: string[] = []) => [...lift].filter(([f, v]) => f[0] === prefix && v > min && !skip.includes(f))
        .sort((a, b) => b[1] - a[1]).slice(0, n).map(([f]) => f.slice(1));
      for (const g of top('g', 0.1, 4)) {
        if (count(inPool([`g${g}`])) < 60) {
          const p = this.pagesDone(`g${g}`);
          await this.fetchPages(`g${g}`, '/discover/movie', range(p + 1, p + 4), { sort_by: 'vote_count.desc', with_genres: g, include_adult: 'false', 'vote_count.gte': 150 });
        }
      }
      for (const l of top('l', 0.3, 2, ['len', 'lother'])) {
        if (count(inPool([`l${l}`])) < 40) {
          const p = this.pagesDone(`l${l}`);
          await this.fetchPages(`l${l}`, '/discover/movie', range(p + 1, p + 3), { sort_by: 'vote_count.desc', with_original_language: l, include_adult: 'false', 'vote_count.gte': 100 });
        }
      }
    }
    // Recommendations: best-rated seen movies first, 30 a round.
    const done = new Set((this.db.prepare('SELECT src FROM discover_recdone').all() as { src: number }[]).map((r) => r.src));
    const srcs = [...seen].filter(([i]) => !done.has(i)).sort((a, b) => (b[1] ?? 3.5) - (a[1] ?? 3.5)).slice(0, 30).map(([i]) => i);
    await pool(srcs, 6, async (i) => {
      let res: any;
      try { res = await this.tmdb.get(`/movie/${i}/recommendations`); } catch { res = { results: [] }; }
      const ids = this.store(res.results || []);
      tx(this.db, () => {
        for (const x of ids) this.db.prepare('INSERT OR IGNORE INTO discover_rec (src, movie_id) VALUES (?, ?)').run(i, x);
        this.db.prepare('INSERT OR IGNORE INTO discover_recdone (src) VALUES (?)').run(i);
      });
    });
  }
  growLater(personId: number): void {
    if (this.growing.has(personId)) return;
    this.growing.add(personId);
    this.grow(personId).catch((e) => console.warn(`discover grow: ${(e as Error).message}`)).finally(() => this.growing.delete(personId));
  }

  async makeBatch(personId: number): Promise<void> {
    let m = this.model(personId);
    if (this.eligible(personId, m.movies).length < 250) { await this.grow(personId); m = this.model(personId); }
    const fresh = this.eligible(personId, m.movies);
    const cands = fresh.map((i) => m.movies.get(i)!).filter((x) => !(x.genres || '').split(',').some((g) => GENRE_BLOCK.has(g)))
      .map((x) => ({ x, ...m.score(x) })).sort((a, b) => b.s - a.s);
    const done = (this.db.prepare('SELECT count(*) AS n FROM discover_batch WHERE person_id = ? AND closed IS NOT NULL').get(personId) as { n: number }).n;
    const nNiche = Math.round(BATCH * Math.min(0.45, 0.10 + 0.035 * done));
    const picked: number[] = [], why: Record<number, string> = {}, perGenre = new Map<string, number>();
    const take = (x: M, kind: string) => {
      const g = (x.genres || 'x').split(',')[0];
      if ((perGenre.get(g) || 0) >= 7 || why[x.id]) return;
      perGenre.set(g, (perGenre.get(g) || 0) + 1);
      picked.push(x.id); why[x.id] = kind;
    };
    const n = (k: string) => Object.values(why).filter((v) => v === k).length;
    for (const c of cands) { if (n('niche') >= nNiche) break; if (c.x.votes < NICHE_VOTES && c.taste + c.rec > 0.3) take(c.x, 'niche'); }
    const topVoted = fresh.map((i) => m.movies.get(i)!).sort((a, b) => b.votes - a.votes).slice(0, 150);
    for (const x of shuffle(topVoted).slice(0, 12)) { if (n('explore') >= 2) break; take(x, 'explore'); }
    for (const c of cands) { if (picked.length >= BATCH) break; take(c.x, 'likely'); }
    this.db.prepare('INSERT INTO discover_batch (person_id, movie_ids, why, made) VALUES (?, ?, ?, ?)').run(personId, JSON.stringify(shuffle(picked)), JSON.stringify(why), now());
  }

  async openBatch(personId: number): Promise<{ id: number; movie_ids: string }> {
    const q = () => this.db.prepare('SELECT id, movie_ids FROM discover_batch WHERE person_id = ? AND closed IS NULL ORDER BY id DESC LIMIT 1').get(personId) as { id: number; movie_ids: string } | undefined;
    let b = q();
    if (!b) { await this.makeBatch(personId); b = q(); }
    return b!;
  }
  // Everything left untapped in the batch counts as not seen.
  closeBatch(personId: number, batchId: number): void {
    tx(this.db, () => {
      const b = this.db.prepare('SELECT movie_ids FROM discover_batch WHERE id = ? AND person_id = ? AND closed IS NULL').get(batchId, personId) as { movie_ids: string } | undefined;
      if (!b) return;
      for (const i of JSON.parse(b.movie_ids) as number[]) {
        this.db.prepare("INSERT OR IGNORE INTO discover_mark (person_id, movie_id, state, batch_id, at) VALUES (?, ?, 'skip', ?, ?)").run(personId, i, batchId, now());
      }
      this.db.prepare('UPDATE discover_batch SET closed = ? WHERE id = ?').run(now(), batchId);
    });
  }

  card(personId: number, m: M, rec = this.record(personId)) {
    const mk = this.db.prepare('SELECT state, rating FROM discover_mark WHERE person_id = ? AND movie_id = ?').get(personId, m.id) as { state: string; rating: number | null } | undefined;
    const r = rec.get(m.id);
    const seen = mk?.state === 'seen';
    return { id: m.id, title: m.title, year: m.year, poster: m.poster, seen, rating: seen ? (r?.rating ?? mk?.rating ?? null) : null,
      onList: !seen && r ? (r.watched ? 'watched' : 'list') : null };
  }
  counts(personId: number) {
    const rec = this.record(personId);
    return {
      seen: (this.db.prepare("SELECT count(*) AS n FROM discover_mark WHERE person_id = ? AND state = 'seen'").get(personId) as { n: number }).n,
      watched: [...rec.values()].filter((r) => r.watched).length,
      batches: (this.db.prepare('SELECT count(*) AS n FROM discover_batch WHERE person_id = ? AND closed IS NOT NULL').get(personId) as { n: number }).n,
    };
  }
  async state(me: Person) {
    const b = await this.openBatch(me.id);
    const rec = this.record(me.id);
    const movies = await Promise.all((JSON.parse(b.movie_ids) as number[]).map((i) => this.movie(i)));
    return { batch: b.id, movies: movies.map((m) => this.card(me.id, m, rec)), counts: this.counts(me.id) };
  }
  async search(me: Person, q: string) {
    const res = await this.tmdb.get('/search/movie', { query: q, include_adult: 'false' });
    const ids = this.store((res.results || []).slice(0, 24));
    const rec = this.record(me.id);
    return ids.map((i) => this.card(me.id, this.db.prepare('SELECT * FROM tmdb_movie WHERE id = ?').get(i) as unknown as M, rec));
  }
  seenList(me: Person) {
    const rows = this.db.prepare(`SELECT t.* FROM discover_mark k JOIN tmdb_movie t ON t.id = k.movie_id
      WHERE k.person_id = ? AND k.state = 'seen' ORDER BY k.at DESC`).all(me.id) as unknown as M[];
    const rec = this.record(me.id);
    return rows.map((m) => this.card(me.id, m, rec));
  }

  // Seen: onto my list as watched (date not recorded), with my rating; a movie already on my record is ticked there.
  // Not seen (undoing a tap): takes that back. Returns a title id that still needs TMDB details, if any.
  async mark(c: Ctx, movieId: number, seen: boolean, rating: number | null): Promise<{ link?: number }> {
    const { db, me } = c;
    const m = await this.movie(movieId);
    const stars = rating ? Math.max(0.5, Math.min(5, Math.round(rating * 2) / 2)) : null;
    let link: number | undefined;
    tx(db, () => {
      const cur = db.prepare('SELECT * FROM discover_mark WHERE person_id = ? AND movie_id = ?').get(me.id, movieId) as
        { state: string; entry_id: number | null; watch_id: number | null; batch_id: number | null } | undefined;
      const open = db.prepare('SELECT id, movie_ids FROM discover_batch WHERE person_id = ? AND closed IS NULL ORDER BY id DESC LIMIT 1').get(me.id) as { id: number; movie_ids: string } | undefined;
      const inBatch = open && (JSON.parse(open.movie_ids) as number[]).includes(movieId) ? open.id : null;
      if (seen) {
        let entryId = cur?.entry_id ?? null, watchId = cur?.watch_id ?? null;
        if (cur?.state !== 'seen') {
          const r = this.record(me.id).get(movieId);
          if (r && r.list === 'movies') {
            if (!r.watched) watchId = Number(db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, NULL)').run(r.entryId).lastInsertRowid);
            entryId = null;
            if (stars) setStars(db, r.entryId, me.id, stars);
          } else if (!r) {
            const t = titleFor(db, 'movies', m.title, { type: 'movie', id: m.id, year: m.year ? String(m.year) : '', poster: m.poster || '' });
            if (t.needsLink) link = t.id;
            const maxPos = (db.prepare("SELECT IFNULL(MAX(pos), 0) AS n FROM entry WHERE list = 'movies'").get() as { n: number }).n;
            entryId = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, pos) VALUES ('movies', ?, ?, ?, ?, ?, ?)`)
              .run(t.id, me.id, me.id, today(), me.id, maxPos + 1).lastInsertRowid);
            db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, NULL)').run(entryId);
            if (stars) setStars(db, entryId, me.id, stars);
          }
        } else {
          const target = entryId ?? this.record(me.id).get(movieId)?.entryId;
          if (target) setStars(db, target, me.id, stars);
        }
        db.prepare(`INSERT INTO discover_mark (person_id, movie_id, state, rating, batch_id, entry_id, watch_id, at) VALUES (?, ?, 'seen', ?, ?, ?, ?, ?)
          ON CONFLICT (person_id, movie_id) DO UPDATE SET state = 'seen', rating = excluded.rating, entry_id = excluded.entry_id, watch_id = excluded.watch_id,
          batch_id = IFNULL(discover_mark.batch_id, excluded.batch_id), at = excluded.at`)
          .run(me.id, movieId, stars, inBatch, entryId, watchId, now());
      } else if (cur) {
        if (cur.entry_id) db.prepare('DELETE FROM entry WHERE id = ?').run(cur.entry_id);
        if (cur.watch_id) db.prepare('DELETE FROM watch WHERE id = ?').run(cur.watch_id);
        // Still in this batch, or tapped in a search: forget it. From an older batch: back to "not seen".
        if (inBatch || !cur.batch_id) db.prepare('DELETE FROM discover_mark WHERE person_id = ? AND movie_id = ?').run(me.id, movieId);
        else db.prepare("UPDATE discover_mark SET state = 'skip', rating = NULL, entry_id = NULL, watch_id = NULL WHERE person_id = ? AND movie_id = ?").run(me.id, movieId);
      }
    });
    return { link };
  }
}

function setStars(db: DB, entryId: number, personId: number, stars: number | null): void {
  db.prepare('DELETE FROM rating WHERE entry_id = ? AND person_id = ?').run(entryId, personId);
  if (stars) db.prepare('INSERT INTO rating (entry_id, person_id, stars) VALUES (?, ?, ?)').run(entryId, personId, stars);
}
const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);
function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
