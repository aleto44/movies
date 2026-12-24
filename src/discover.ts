// Discover: batches of 20 posters, movies or shows; tap the ones you've seen (and rate them), the rest count as not
// seen and never come back. Seen ones go straight onto your list as watched (a show: finished; date not recorded).
// Each person has their own batches, separately for movies and shows; the candidate cache is shared.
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
import type { DB, Person, ListId } from './db.ts';
import { noteWhole, tx } from './db.ts';
import type { Tmdb } from './tmdb.ts';
import { pool } from './tmdb.ts';
import type { Ctx } from './ops.ts';
import { Bad, today, titleFor, create } from './ops.ts';

export const BATCH = 20;
export type Kind = 'movie' | 'tv';
// Shows get far fewer TMDB votes than movies, so their thresholds are lower.
const K = {
  movie: { list: 'movies' as ListId, lists: "('movies', 'christmas', 'halloween')", niche: 2500, min: 80, topMin: 150, langMin: 100, nowMin: 300,
    block: new Set(['10770']),                         // TV Movie: mostly noise
    buckets: [[20000, 0.5], [10000, 0.35], [5000, 0.24], [2500, 0.15], [1000, 0.09], [300, 0.05], [0, 0.03]] as [number, number][] },
  tv: { list: 'shows' as ListId, lists: "('shows')", niche: 700, min: 40, topMin: 60, langMin: 40, nowMin: 100,
    block: new Set(['10763', '10766', '10767']),       // news, soaps, talk shows
    buckets: [[8000, 0.45], [3000, 0.3], [1500, 0.2], [700, 0.12], [300, 0.07], [100, 0.04], [0, 0.02]] as [number, number][] },
};
const COMMON_LANGS = new Set(['en', 'fr', 'es', 'ja', 'ko', 'it', 'de', 'zh', 'cn', 'hi', 'pt', 'sv', 'da']);

interface M { id: number; title: string; year: number | null; poster: string | null; genres: string | null; lang: string | null; votes: number; avg: number | null }
type Rec = Map<number, { watched: boolean; rating: number | null; entryId: number; list: string }>;

const bucket = (kind: Kind, votes: number) => { const b = K[kind].buckets; const i = b.findIndex(([f]) => votes >= f); return i < 0 ? b.length - 1 : i; };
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
  growing = new Set<string>();
  constructor(db: DB, tmdb: Tmdb) { this.db = db; this.tmdb = tmdb; }

  // ------------------------------------------------------------ the candidate cache

  store(kind: Kind, results: any[]): number[] {
    const ids: number[] = [];
    tx(this.db, () => {
      for (const r of results) {
        if (!r?.id || r.adult) continue;
        const genres = r.genre_ids ?? (r.genres || []).map((g: any) => g.id);
        const y = String(r.release_date || r.first_air_date || '').slice(0, 4);
        this.db.prepare(`INSERT INTO tmdb_cand (kind, id, title, year, poster, genres, lang, votes, avg, pop) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (kind, id) DO UPDATE SET title = excluded.title, year = excluded.year, poster = excluded.poster, genres = excluded.genres,
          lang = excluded.lang, votes = excluded.votes, avg = excluded.avg, pop = excluded.pop`)
          .run(kind, r.id, r.title || r.name || r.original_title || r.original_name || '', /^\d{4}$/.test(y) ? +y : null, r.poster_path || '', genres.join(','),
            r.original_language || '', r.vote_count || 0, r.vote_average || 0, r.popularity || 0);
        ids.push(r.id);
      }
    });
    return ids;
  }
  pagesDone(kind: Kind, key: string): number {
    return (this.db.prepare('SELECT count(*) AS n FROM discover_page WHERE key LIKE ?').get(`${kind}:${key}:%`) as { n: number }).n;
  }
  async fetchPages(kind: Kind, key: string, pages: number[], params: Record<string, string | number>): Promise<void> {
    const todo = pages.filter((p) => !this.db.prepare('SELECT 1 FROM discover_page WHERE key = ?').get(`${kind}:${key}:${p}`));
    await pool(todo, 6, async (p) => {
      let res: any;
      try { res = await this.tmdb.get(`/discover/${kind}`, { ...params, page: p }); } catch (e) { console.warn(`discover ${kind}:${key}:${p}: ${(e as Error).message}`); return; }
      const ids = this.store(kind, res.results || []);
      tx(this.db, () => {
        for (const i of ids) this.db.prepare('INSERT OR IGNORE INTO discover_pool (kind, key, tmdb_id) VALUES (?, ?, ?)').run(kind, key, i);
        this.db.prepare('INSERT OR REPLACE INTO discover_page (key, at) VALUES (?, ?)').run(`${kind}:${key}:${p}`, now());
      });
    });
  }
  async movie(kind: Kind, id: number): Promise<M> {
    const q = () => this.db.prepare('SELECT * FROM tmdb_cand WHERE kind = ? AND id = ?').get(kind, id) as M | undefined;
    let m = q();
    if (!m) { this.store(kind, [await this.tmdb.get(`/${kind}/${id}`)]); m = q(); }
    if (!m) throw new Bad(`TMDB doesn’t know that ${kind === 'tv' ? 'show' : 'movie'}`);
    return m;
  }

  // ------------------------------------------------------------ one person's record

  // Titles on their record (their own list, or Together), with whether watched (a show: finished) and their rating.
  record(personId: number, kind: Kind): Rec {
    const rows = this.db.prepare(`SELECT e.id, e.list, e.owner_id, t.tmdb_id,
        EXISTS (SELECT 1 FROM watch w WHERE w.entry_id = e.id) AS watched,
        (SELECT stars FROM rating r WHERE r.entry_id = e.id AND (r.person_id = ? OR (r.person_id IS NULL AND e.list IN ('christmas', 'halloween')))) AS rating
      FROM entry e JOIN title t ON t.id = e.title_id
      WHERE t.kind = ? AND t.tmdb_id IS NOT NULL AND e.list IN ${K[kind].lists} AND (e.owner_id = ? OR e.owner_id IS NULL)
      ORDER BY e.list = ? DESC, e.owner_id IS NULL`).all(personId, kind, personId, K[kind].list) as { id: number; list: string; tmdb_id: number; watched: number; rating: number | null }[];
    const out: Rec = new Map();
    for (const r of rows) {
      const cur = out.get(r.tmdb_id);
      if (!cur) out.set(r.tmdb_id, { watched: !!r.watched, rating: r.rating, entryId: r.id, list: r.list });
      else if (r.watched && !cur.watched) Object.assign(cur, { watched: true, rating: cur.rating ?? r.rating });
    }
    return out;
  }
  seenRows(personId: number, kind: Kind): Map<number, number | null> {
    const out = new Map<number, number | null>();
    for (const [id, r] of this.record(personId, kind)) if (r.watched) out.set(id, r.rating);
    for (const r of this.db.prepare("SELECT tmdb_id, rating FROM discover_mark WHERE person_id = ? AND kind = ? AND state = 'seen'").all(personId, kind) as { tmdb_id: number; rating: number | null }[]) {
      if (!out.has(r.tmdb_id) || out.get(r.tmdb_id) == null) out.set(r.tmdb_id, r.rating);
    }
    return out;
  }

  model(personId: number, kind: Kind) {
    const seen = this.seenRows(personId, kind);
    const movies = new Map((this.db.prepare('SELECT * FROM tmdb_cand WHERE kind = ?').all(kind) as unknown as M[]).map((m) => [m.id, m]));
    const skipped = (this.db.prepare("SELECT tmdb_id FROM discover_mark WHERE person_id = ? AND kind = ? AND state = 'skip'").all(personId, kind) as { tmdb_id: number }[]).map((r) => r.tmdb_id);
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
    const buckets = K[kind].buckets;
    const hits = buckets.map(() => 0), shown = buckets.map(() => 0);
    for (const r of this.db.prepare("SELECT tmdb_id, state FROM discover_mark WHERE person_id = ? AND kind = ? AND (batch_id IS NOT NULL OR state = 'skip')").all(personId, kind) as { tmdb_id: number; state: string }[]) {
      const m = movies.get(r.tmdb_id); if (!m) continue;
      const b = bucket(kind, m.votes); shown[b]++; if (r.state === 'seen') hits[b]++;
    }
    const PRIOR = 12;
    const rate = buckets.map(([, p], i) => (hits[i] + PRIOR * p) / (shown[i] + PRIOR));
    const popLogit = rate.map((r) => Math.log(r / (1 - r)));
    const recw = new Map<number, number>();
    for (const r of this.db.prepare('SELECT src, tmdb_id FROM discover_rec WHERE kind = ?').all(kind) as { src: number; tmdb_id: number }[]) {
      if (!seen.has(r.src)) continue;
      const rt = seen.get(r.src)!;
      const w = rt == null ? 1 : rt <= 2 ? 0.2 : 0.5 + (rt - 2.5) * 0.4;
      recw.set(r.tmdb_id, (recw.get(r.tmdb_id) || 0) + w);
    }
    const score = (m: M) => {
      const taste = feats(m).reduce((n, [f, w]) => n + (lift.get(f) || 0) * w, 0);
      const rec = 0.8 * Math.log1p(recw.get(m.id) || 0);
      const quality = 0.25 * ((m.avg || 6) - 6.5);
      return { s: popLogit[bucket(kind, m.votes)] + taste + rec + quality, taste, rec };
    };
    return { score, lift, movies, seen, info: { seen: seen.size, skipped: skipped.length, pool: movies.size, popRate: rate.map((r) => +r.toFixed(3)) } };
  }

  eligible(personId: number, kind: Kind, movies: Map<number, M>): number[] {
    const onRecord = this.record(personId, kind);
    const marked = new Set((this.db.prepare('SELECT tmdb_id FROM discover_mark WHERE person_id = ? AND kind = ?').all(personId, kind) as { tmdb_id: number }[]).map((r) => r.tmdb_id));
    const year = new Date().getFullYear();
    return [...movies.values()].filter((m) => m.votes >= K[kind].min && m.poster && m.year && m.year <= year && !marked.has(m.id) && !onRecord.has(m.id)).map((m) => m.id);
  }

  // Plenty of unseen candidates: the most-voted movies, what's popular now, the genres and languages they lean to,
  // and TMDB's recommendations for what they've seen.
  async grow(personId: number, kind: Kind): Promise<void> {
    const { lift, movies, seen } = this.model(personId, kind);
    const k = K[kind];
    const fresh = new Set(this.eligible(personId, kind, movies));
    const inPool = (keys: string[]) => new Set((this.db.prepare(`SELECT tmdb_id FROM discover_pool WHERE kind = ? AND key IN (${keys.map(() => '?').join(',')})`).all(kind, ...keys) as { tmdb_id: number }[]).map((r) => r.tmdb_id));
    const count = (s: Set<number>) => [...s].filter((i) => fresh.has(i)).length;
    if (count(inPool(['top', 'now'])) < 300) {
      const p = this.pagesDone(kind, 'top');
      await this.fetchPages(kind, 'top', range(p + 1, p + (p === 0 ? 15 : 6)), { sort_by: 'vote_count.desc', include_adult: 'false' });
    }
    if (!this.pagesDone(kind, 'now')) await this.fetchPages(kind, 'now', range(1, 6), { sort_by: 'popularity.desc', include_adult: 'false', 'vote_count.gte': k.nowMin });
    if (seen.size >= 10) {
      const top = (prefix: string, min: number, n: number, skip: string[] = []) => [...lift].filter(([f, v]) => f[0] === prefix && v > min && !skip.includes(f))
        .sort((a, b) => b[1] - a[1]).slice(0, n).map(([f]) => f.slice(1));
      for (const g of top('g', 0.1, 4)) {
        if (count(inPool([`g${g}`])) < 60) {
          const p = this.pagesDone(kind, `g${g}`);
          await this.fetchPages(kind, `g${g}`, range(p + 1, p + 4), { sort_by: 'vote_count.desc', with_genres: g, include_adult: 'false', 'vote_count.gte': k.topMin });
        }
      }
      for (const l of top('l', 0.3, 2, ['len', 'lother'])) {
        if (count(inPool([`l${l}`])) < 40) {
          const p = this.pagesDone(kind, `l${l}`);
          await this.fetchPages(kind, `l${l}`, range(p + 1, p + 3), { sort_by: 'vote_count.desc', with_original_language: l, include_adult: 'false', 'vote_count.gte': k.langMin });
        }
      }
    }
    // Recommendations: best-rated seen movies first, 30 a round.
    const done = new Set((this.db.prepare('SELECT src FROM discover_recdone WHERE kind = ?').all(kind) as { src: number }[]).map((r) => r.src));
    const srcs = [...seen].filter(([i]) => !done.has(i)).sort((a, b) => (b[1] ?? 3.5) - (a[1] ?? 3.5)).slice(0, 30).map(([i]) => i);
    await pool(srcs, 6, async (i) => {
      let res: any;
      try { res = await this.tmdb.get(`/${kind}/${i}/recommendations`); } catch { res = { results: [] }; }
      const ids = this.store(kind, res.results || []);
      tx(this.db, () => {
        for (const x of ids) this.db.prepare('INSERT OR IGNORE INTO discover_rec (kind, src, tmdb_id) VALUES (?, ?, ?)').run(kind, i, x);
        this.db.prepare('INSERT OR IGNORE INTO discover_recdone (kind, src) VALUES (?, ?)').run(kind, i);
      });
    });
  }
  growLater(personId: number, kind: Kind): void {
    const key = `${personId}:${kind}`;
    if (this.growing.has(key)) return;
    this.growing.add(key);
    this.grow(personId, kind).catch((e) => console.warn(`discover grow: ${(e as Error).message}`)).finally(() => this.growing.delete(key));
  }

  async makeBatch(personId: number, kind: Kind): Promise<void> {
    let m = this.model(personId, kind);
    if (this.eligible(personId, kind, m.movies).length < 250) { await this.grow(personId, kind); m = this.model(personId, kind); }
    const fresh = this.eligible(personId, kind, m.movies).filter((i) => !(m.movies.get(i)!.genres || '').split(',').some((g) => K[kind].block.has(g)));
    const cands = fresh.map((i) => m.movies.get(i)!).map((x) => ({ x, ...m.score(x) })).sort((a, b) => b.s - a.s);
    const done = (this.db.prepare('SELECT count(*) AS n FROM discover_batch WHERE person_id = ? AND kind = ? AND closed IS NOT NULL').get(personId, kind) as { n: number }).n;
    const nNiche = Math.round(BATCH * Math.min(0.45, 0.10 + 0.035 * done));
    const picked: number[] = [], why: Record<number, string> = {}, perGenre = new Map<string, number>();
    const take = (x: M, kind: string) => {
      const g = (x.genres || 'x').split(',')[0];
      if ((perGenre.get(g) || 0) >= 7 || why[x.id]) return;
      perGenre.set(g, (perGenre.get(g) || 0) + 1);
      picked.push(x.id); why[x.id] = kind;
    };
    const n = (k: string) => Object.values(why).filter((v) => v === k).length;
    for (const c of cands) { if (n('niche') >= nNiche) break; if (c.x.votes < K[kind].niche && c.taste + c.rec > 0.3) take(c.x, 'niche'); }
    const topVoted = fresh.map((i) => m.movies.get(i)!).sort((a, b) => b.votes - a.votes).slice(0, 150);
    for (const x of shuffle(topVoted).slice(0, 12)) { if (n('explore') >= 2) break; take(x, 'explore'); }
    for (const c of cands) { if (picked.length >= BATCH) break; take(c.x, 'likely'); }
    this.db.prepare('INSERT INTO discover_batch (person_id, kind, ids, why, made) VALUES (?, ?, ?, ?, ?)').run(personId, kind, JSON.stringify(shuffle(picked)), JSON.stringify(why), now());
  }

  openBatchRow(personId: number, kind: Kind) {
    return this.db.prepare('SELECT id, ids FROM discover_batch WHERE person_id = ? AND kind = ? AND closed IS NULL ORDER BY id DESC LIMIT 1').get(personId, kind) as { id: number; ids: string } | undefined;
  }
  async openBatch(personId: number, kind: Kind): Promise<{ id: number; ids: string }> {
    let b = this.openBatchRow(personId, kind);
    if (!b) { await this.makeBatch(personId, kind); b = this.openBatchRow(personId, kind); }
    return b!;
  }
  // Everything left untapped in the batch counts as not seen.
  closeBatch(personId: number, batchId: number): Kind | undefined {
    return tx(this.db, () => {
      const b = this.db.prepare('SELECT ids, kind FROM discover_batch WHERE id = ? AND person_id = ? AND closed IS NULL').get(batchId, personId) as { ids: string; kind: Kind } | undefined;
      if (!b) return undefined;
      for (const i of JSON.parse(b.ids) as number[]) {
        this.db.prepare("INSERT OR IGNORE INTO discover_mark (person_id, kind, tmdb_id, state, batch_id, at) VALUES (?, ?, ?, 'skip', ?, ?)").run(personId, b.kind, i, batchId, now());
      }
      this.db.prepare('UPDATE discover_batch SET closed = ? WHERE id = ?').run(now(), batchId);
      return b.kind;
    });
  }

  card(personId: number, kind: Kind, m: M, rec = this.record(personId, kind)) {
    const mk = this.db.prepare('SELECT state, rating, seasons FROM discover_mark WHERE person_id = ? AND kind = ? AND tmdb_id = ?').get(personId, kind, m.id) as { state: string; rating: number | null; seasons: number | null } | undefined;
    const r = rec.get(m.id);
    const seen = mk?.state === 'seen';
    return { id: m.id, title: m.title, year: m.year, poster: m.poster, seen, rating: seen ? (r?.rating ?? mk?.rating ?? null) : null,
      seasons: seen ? mk?.seasons ?? null : null,
      onList: !seen && r ? (r.watched ? 'watched' : 'list') : null };
  }
  counts(personId: number, kind: Kind) {
    const rec = this.record(personId, kind);
    return {
      seen: (this.db.prepare("SELECT count(*) AS n FROM discover_mark WHERE person_id = ? AND kind = ? AND state = 'seen'").get(personId, kind) as { n: number }).n,
      watched: [...rec.values()].filter((r) => r.watched).length,
      batches: (this.db.prepare('SELECT count(*) AS n FROM discover_batch WHERE person_id = ? AND kind = ? AND closed IS NOT NULL').get(personId, kind) as { n: number }).n,
    };
  }
  async state(me: Person, kind: Kind) {
    const b = await this.openBatch(me.id, kind);
    const rec = this.record(me.id, kind);
    const movies = await Promise.all((JSON.parse(b.ids) as number[]).map((i) => this.movie(kind, i)));
    return { kind, batch: b.id, movies: movies.map((m) => this.card(me.id, kind, m, rec)), counts: this.counts(me.id, kind) };
  }
  // Going back through earlier batches (to fix a slip): the closed batch just before (or after) a batch id. null after the
  // newest closed one: back to the open batch. Marking there works as anywhere: seen, or back to not seen.
  async past(me: Person, kind: Kind, from: number, dir: 'prev' | 'next') {
    const b = this.db.prepare(`SELECT id, ids FROM discover_batch WHERE person_id = ? AND kind = ? AND closed IS NOT NULL AND id ${dir === 'prev' ? '< ? ORDER BY id DESC' : '> ? ORDER BY id'} LIMIT 1`)
      .get(me.id, kind, from) as { id: number; ids: string } | undefined;
    if (!b) return null;
    const n = (this.db.prepare('SELECT count(*) AS n FROM discover_batch WHERE person_id = ? AND kind = ? AND closed IS NOT NULL AND id <= ?').get(me.id, kind, b.id) as { n: number }).n;
    const rec = this.record(me.id, kind);
    const movies = await Promise.all((JSON.parse(b.ids) as number[]).map((i) => this.movie(kind, i)));
    return { batch: b.id, n, movies: movies.map((m) => this.card(me.id, kind, m, rec)), counts: this.counts(me.id, kind) };
  }
  async search(me: Person, kind: Kind, q: string) {
    const res = await this.tmdb.get(`/search/${kind}`, { query: q, include_adult: 'false' });
    const ids = this.store(kind, (res.results || []).slice(0, 24));
    const rec = this.record(me.id, kind);
    return ids.map((i) => this.card(me.id, kind, this.db.prepare('SELECT * FROM tmdb_cand WHERE kind = ? AND id = ?').get(kind, i) as unknown as M, rec));
  }
  seenList(me: Person, kind: Kind) {
    const rows = this.db.prepare(`SELECT t.* FROM discover_mark k JOIN tmdb_cand t ON t.kind = k.kind AND t.id = k.tmdb_id
      WHERE k.person_id = ? AND k.kind = ? AND k.state = 'seen' ORDER BY k.at DESC`).all(me.id, kind) as unknown as M[];
    const rec = this.record(me.id, kind);
    return rows.map((m) => this.card(me.id, kind, m, rec));
  }

  // Seen: onto my list as watched (a show: finished; date not recorded), with my rating; a title already on my record is
  // ticked there. A show can instead be seen "up to season N": seasons 1..N logged as finished, the show itself still
  // being watched. seasons: undefined = leave as it is (or the whole show, the first time), null = the whole show.
  // Not seen (undoing a tap): takes back what Discover added. Returns a title id that still needs TMDB details, if any.
  async mark(c: Ctx, kind: Kind, movieId: number, seen: boolean, rating: number | null, seasons?: number | null): Promise<{ link?: number }> {
    const { db, me } = c;
    const m = await this.movie(kind, movieId);
    const list = K[kind].list;
    const stars = rating ? Math.max(0.5, Math.min(5, Math.round(rating * 2) / 2)) : null;
    const upTo = kind === 'tv' && seasons != null ? Math.max(1, Math.min(99, Math.round(+seasons))) || null : null;
    let link: number | undefined;
    tx(db, () => {
      const cur = db.prepare('SELECT * FROM discover_mark WHERE person_id = ? AND kind = ? AND tmdb_id = ?').get(me.id, kind, movieId) as
        { state: string; entry_id: number | null; watch_id: number | null; batch_id: number | null; seasons: number | null; added_seasons: string | null } | undefined;
      const open = this.openBatchRow(me.id, kind);
      const inBatch = open && (JSON.parse(open.ids) as number[]).includes(movieId) ? open.id : null;
      // The entry it made may be Together's or someone else's by now: then nothing there is Discover's to change or take back.
      const owner = (id: number) => (db.prepare('SELECT owner_id FROM entry WHERE id = ?').get(id) as { owner_id: number | null }).owner_id;
      if (cur?.entry_id && owner(cur.entry_id) !== me.id) cur.entry_id = cur.watch_id = cur.added_seasons = null;
      // The same for a watch it ticked, except that one of Together's is ours to untick.
      if (cur?.watch_id && ![me.id, null].includes(owner((db.prepare('SELECT entry_id FROM watch WHERE id = ?').get(cur.watch_id) as { entry_id: number }).entry_id))) cur.watch_id = null;
      const wasSeen = cur?.state === 'seen';
      let entryId = wasSeen ? cur!.entry_id : null, watchId = wasSeen ? cur!.watch_id : null;
      let added: number[] = wasSeen && cur!.added_seasons ? JSON.parse(cur!.added_seasons) : [];
      const want = seasons === undefined ? (wasSeen ? cur!.seasons : null) : upTo;
      if (seen) {
        // The entry this mark lives on: the one Discover made, the one already on my record, or a new one.
        let target = entryId;
        if (!target) {
          const r = this.record(me.id, kind).get(movieId);
          if (r && r.list === list) target = r.entryId;
          else if (!r) {
            const t = titleFor(db, list, m.title, { type: kind, id: m.id, year: m.year ? String(m.year) : '', poster: m.poster || '' });
            if (t.needsLink) link = t.id;
            const maxPos = (db.prepare('SELECT IFNULL(MAX(pos), 0) AS n FROM entry WHERE list = ?').get(list) as { n: number }).n;
            target = entryId = Number(db.prepare(`INSERT INTO entry (list, title_id, owner_id, recommended_by, added_on, added_by, pos) VALUES (?, ?, ?, ?, ?, ?, ?)`)
              .run(list, t.id, me.id, me.id, today(), me.id, maxPos + 1).lastInsertRowid);
          }
        }
        if (target) {
          const hasWatch = !!db.prepare('SELECT 1 FROM watch WHERE entry_id = ?').get(target);
          if (want == null) {
            // The whole show: finished (unless it already was); the seasons Discover logged go.
            if (!hasWatch) watchId = Number(db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, NULL)').run(target).lastInsertRowid);
            for (const n of added) db.prepare('DELETE FROM season_done WHERE entry_id = ? AND season = ?').run(target, n);
            added = [];
          } else {
            // Up to season N: not finished; seasons 1..N logged (those beyond N that Discover logged go).
            if (watchId) { db.prepare('DELETE FROM watch WHERE id = ?').run(watchId); watchId = null; }
            for (const n of added.filter((x) => x > want)) db.prepare('DELETE FROM season_done WHERE entry_id = ? AND season = ?').run(target, n);
            added = added.filter((x) => x <= want);
            for (let n = 1; n <= want; n++) {
              if (db.prepare('INSERT OR IGNORE INTO season_done (entry_id, season, finished_on) VALUES (?, ?, NULL)').run(target, n).changes) added.push(n);
            }
          }
          noteWhole(db, target);
          // The first tap leaves a rating I'd already given on my list alone unless I rate here.
          if (wasSeen || stars) setStars(db, target, me.id, stars);
        }
        db.prepare(`INSERT INTO discover_mark (person_id, kind, tmdb_id, state, rating, batch_id, entry_id, watch_id, at, seasons, added_seasons)
          VALUES (?, ?, ?, 'seen', ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (person_id, kind, tmdb_id) DO UPDATE SET state = 'seen', rating = excluded.rating, entry_id = excluded.entry_id, watch_id = excluded.watch_id,
          batch_id = IFNULL(discover_mark.batch_id, excluded.batch_id), at = excluded.at, seasons = excluded.seasons, added_seasons = excluded.added_seasons`)
          .run(me.id, kind, movieId, stars, inBatch, entryId, watchId, now(), want, added.length ? JSON.stringify(added.sort((x, y) => x - y)) : null);
      } else if (cur) {
        if (cur.entry_id) db.prepare('DELETE FROM entry WHERE id = ?').run(cur.entry_id);
        else {
          if (cur.watch_id) db.prepare('DELETE FROM watch WHERE id = ?').run(cur.watch_id);
          const target = this.record(me.id, kind).get(movieId)?.entryId;
          if (target) noteWhole(db, target);
          if (target) for (const n of added) db.prepare('DELETE FROM season_done WHERE entry_id = ? AND season = ?').run(target, n);
        }
        // Still in this batch, or tapped in a search: forget it. From an older batch: back to "not seen".
        if (inBatch || !cur.batch_id) db.prepare('DELETE FROM discover_mark WHERE person_id = ? AND kind = ? AND tmdb_id = ?').run(me.id, kind, movieId);
        else db.prepare("UPDATE discover_mark SET state = 'skip', rating = NULL, entry_id = NULL, watch_id = NULL, seasons = NULL, added_seasons = NULL WHERE person_id = ? AND kind = ? AND tmdb_id = ?").run(me.id, kind, movieId);
      }
    });
    return { link };
  }

  // How many seasons a show has (for "up to season N"): from TMDB, remembered in the candidate cache's title row if linked.
  async seasonCount(id: number): Promise<number> {
    const t = this.db.prepare("SELECT seasons FROM title WHERE kind = 'tv' AND tmdb_id = ?").get(id) as { seasons: number | null } | undefined;
    if (t?.seasons) return t.seasons;
    const d = await this.tmdb.get(`/tv/${id}`);
    return Math.max(0, Math.min(99, Number(d?.number_of_seasons) || 0));
  }

  // Long-press "want to watch": onto my watchlist (or Together's), not watched. Not a Discover answer: left in a batch it
  // still counts as not seen, which it is.
  async want(c: Ctx, kind: Kind, movieId: number, together: boolean): Promise<{ link?: number; already?: boolean }> {
    const m = await this.movie(kind, movieId);
    if (this.record(c.me.id, kind).has(movieId)) return { already: true };
    const r = create(c, { list: K[kind].list, title: m.title, to: together ? '' : c.me.name,
      tmdb: { type: kind, id: m.id, year: m.year ? String(m.year) : '', poster: m.poster || '' } });
    return { link: r.link };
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
