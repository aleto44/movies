// TMDB (themoviedb.org): search, details, credits, where to watch, posters. The key stays on the server.
// Ported from the Home Assistant integration (custom_components/watchlist), now writing into our own tables.
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.ts';
import { getSetting, noteWhole, setSetting, tx } from './db.ts';

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p';
const REGION = 'US';
export const PROV_KINDS = ['flatrate', 'free', 'ads', 'rent', 'buy'] as const;
const PROV_TTL = 3 * 86400_000;
const DETAILS_TTL = 90 * 86400_000;
const SEASONS_TTL = 7 * 86400_000;
const CAST_N = 8;
// Stores where you only rent or buy, and JustWatch's own channels: not services anyone subscribes to.
const NOT_SERVICES = new Set(['amazon video', 'apple tv store', 'google play movies', 'youtube', 'fandango at home', 'microsoft store',
  'spectrum on demand', 'justwatch tv free', 'justwatch tv plus', 'justwatch tv store', 'vudu', 'redbox', 'directv',
  'verizon fios on demand', 'dish']);
const CANON_ALIASES: Record<string, string> = { max: 'hbo max', 'amazon prime video': 'prime video', 'tubi tv': 'tubi' };
export const POSTER_RE = /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png)$/;
export const KEY_RE = /^(movie|tv)\/\d+$/;

export const norm = (t: string) => String(t || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// One key per service across TMDB's variants: "Netflix Standard with Ads", "Paramount+ Amazon Channel" -> netflix, paramount plus.
export function canon(name: string): string {
  let n = name.toLowerCase();
  n = n.replace(/\s+(amazon|apple tv|roku premium|youtube)\s+channel$/, '');
  n = n.replace(/\s+(standard|basic)?\s*with ads$/, '');
  n = norm(n.replace(/\+/g, ' plus '));
  n = n.replace(/\s+(premium plus|premium|essential|kids)$/, '');
  return CANON_ALIASES[n] || n;
}

export interface Result {
  type: 'movie' | 'tv'; id: number; title: string; original: string; year: string; overview: string; poster: string;
  thumb: string; votes: number; popularity: number;
}

export class Tmdb {
  keyFile: string;
  posterDir: string;
  fetcher: typeof fetch;
  constructor(keyFile: string, posterDir: string, fetcher: typeof fetch = fetch) {
    this.keyFile = keyFile;
    this.posterDir = posterDir;
    this.fetcher = fetcher;
  }
  key(): string {
    try { return readFileSync(this.keyFile, 'utf8').trim(); } catch { return ''; }
  }
  async get(path: string, params: Record<string, string | number | undefined> = {}): Promise<any> {
    const key = this.key();
    if (!key) throw new Error('No TMDB key');
    const u = new URL(API + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: 'application/json' };
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
    else u.searchParams.set('api_key', key);
    const r = await this.fetcher(u, { headers, signal: AbortSignal.timeout(15000) });
    if (r.status !== 200) throw new Error(`TMDB said ${r.status}`);
    return r.json();
  }
  static item(r: any, kind?: string): Result | null {
    const k = r.media_type || kind;
    if (k !== 'movie' && k !== 'tv') return null;
    const ov = String(r.overview || '').trim();
    const poster = r.poster_path || '';
    return { type: k, id: r.id, title: r.title || r.name || '', original: r.original_title || r.original_name || '',
      year: String(r.release_date || r.first_air_date || '').slice(0, 4), overview: ov.length > 160 ? `${ov.slice(0, 160)}…` : ov,
      poster, thumb: poster ? `${IMG}/w92${poster}` : '', votes: r.vote_count || 0, popularity: r.popularity || 0 };
  }
  async search(q: string, kind: 'movie' | 'tv' | 'multi' = 'movie', year = ''): Promise<Result[]> {
    const p = { query: q, include_adult: 'false' };
    const d = kind === 'multi' ? await this.get('/search/multi', p)
      : kind === 'tv' ? await this.get('/search/tv', { ...p, first_air_date_year: year })
        : await this.get('/search/movie', { ...p, primary_release_year: year });
    return (d.results || []).map((r: any) => Tmdb.item(r, kind === 'multi' ? undefined : kind)).filter(Boolean).slice(0, 10);
  }
  // Everything we keep about a title, in one call (credits appended).
  async details(kind: 'movie' | 'tv', id: number) {
    const d = await this.get(`/${kind}/${id}`, { append_to_response: kind === 'movie' ? 'credits' : 'aggregate_credits' });
    const base = Tmdb.item(d, kind)!;
    let runtime = 0;
    let seasons = 0;
    if (kind === 'tv') {
      seasons = seasonsOut(d) || d.number_of_seasons || 0;
      // A show's length is a typical episode's: the median of its latest season (a long finale doesn't count).
      let ep: number[] = [];
      const ss = (d.seasons || []).filter((s: any) => s.season_number).sort((a: any, b: any) => b.season_number - a.season_number);
      for (const s of ss) {
        try {
          const sd = await this.get(`/tv/${id}/season/${s.season_number}`);
          ep = (sd.episodes || []).map((e: any) => e.runtime).filter(Boolean);
        } catch { break; }
        if (ep.length) break;
      }
      if (!ep.length) ep = (d.episode_run_time || []).filter(Boolean);
      const last = d.last_episode_to_air || d.next_episode_to_air || {};
      runtime = (ep.length ? ep.sort((a, b) => a - b)[Math.floor(ep.length / 2)] : last.runtime) || 0;
    } else runtime = d.runtime || 0;
    const cr = d.credits || d.aggregate_credits || {};
    const directors: string[] = kind === 'movie'
      ? (cr.crew || []).filter((c: any) => c.job === 'Director' && c.name).map((c: any) => c.name)
      : (d.created_by || []).map((c: any) => c.name).filter(Boolean);
    const cast: string[] = [...(cr.cast || [])].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((c: any) => c.name).filter(Boolean).slice(0, CAST_N);
    const countries: string[] = ((d.production_countries || []).map((c: any) => c.iso_3166_1).filter(Boolean) as string[]).length
      ? (d.production_countries || []).map((c: any) => c.iso_3166_1).filter(Boolean) : d.origin_country || [];
    return { ...base, runtime, seasons, overviewFull: String(d.overview || '').trim(), genres: (d.genres || []).map((g: any) => g.name).filter(Boolean) as string[],
      directors: [...new Set(directors)].slice(0, 3), cast, countries: countries.slice(0, 3), language: d.original_language || '',
      score: Math.round((d.vote_average || 0) * 10) / 10, votes: d.vote_count || 0 };
  }
  // TMDB's title, plus "(year)" only when a well-known other one (200+ votes) has the very same title.
  async displayTitle(d: { type: 'movie' | 'tv'; id: number; title: string; year: string }): Promise<string> {
    if (!d.title) return '';
    let res: Result[] = [];
    try { res = await this.search(d.title, d.type); } catch { /* no year then */ }
    const twins = res.filter((r) => r.id !== d.id && norm(r.title) === norm(d.title) && r.votes >= 200);
    return twins.length && d.year ? `${d.title} (${d.year})` : d.title;
  }
  // Posters are cached on disk (not in the snapshot: they download again).
  async poster(path: string): Promise<string> {
    if (!POSTER_RE.test(path)) throw new Error('bad poster path');
    const dest = join(this.posterDir, path.slice(1));
    if (existsSync(dest)) return dest;
    const r = await this.fetcher(`${IMG}/w342${path}`, { signal: AbortSignal.timeout(20000) });
    if (r.status !== 200) throw new Error(`poster download failed (${r.status})`);
    mkdirSync(this.posterDir, { recursive: true });
    writeFileSync(`${dest}.part`, Buffer.from(await r.arrayBuffer()));
    renameSync(`${dest}.part`, dest);
    return dest;
  }
}

// ---------------------------------------------------------------- writing TMDB data into the tables

type Details = Awaited<ReturnType<Tmdb['details']>>;

function idOf(db: DB, table: 'genre' | 'talent', name: string): number {
  db.prepare(`INSERT INTO ${table} (name) VALUES (?) ON CONFLICT (name) DO NOTHING`).run(name);
  return (db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name) as { id: number }).id;
}

export function storeCredits(db: DB, titleId: number, c: { genres: string[]; directors: string[]; cast: string[]; countries: string[] }): void {
  db.prepare('DELETE FROM title_genre WHERE title_id = ?').run(titleId);
  db.prepare('DELETE FROM credit WHERE title_id = ?').run(titleId);
  db.prepare('DELETE FROM title_country WHERE title_id = ?').run(titleId);
  for (const g of new Set(c.genres)) db.prepare('INSERT OR IGNORE INTO title_genre (title_id, genre_id) VALUES (?, ?)').run(titleId, idOf(db, 'genre', g));
  c.directors.forEach((n, i) => db.prepare('INSERT INTO credit (title_id, role, ord, talent_id) VALUES (?, ?, ?, ?)').run(titleId, 'director', i, idOf(db, 'talent', n)));
  c.cast.forEach((n, i) => db.prepare('INSERT INTO credit (title_id, role, ord, talent_id) VALUES (?, ?, ?, ?)').run(titleId, 'cast', i, idOf(db, 'talent', n)));
  for (const k of new Set(c.countries)) db.prepare('INSERT OR IGNORE INTO title_country (title_id, country) VALUES (?, ?)').run(titleId, k);
}

// Finds or makes the title row for a TMDB id, filled from its details.
export function upsertTitle(db: DB, d: Details, name: string): number {
  const ex = db.prepare('SELECT id, seasons FROM title WHERE kind = ? AND tmdb_id = ?').get(d.type, d.id) as { id: number; seasons: number | null } | undefined;
  const vals = [name || d.title, d.original || null, d.year ? +d.year : null, d.poster || null, d.runtime || null,
    d.overviewFull || null, d.language || null, d.score, d.votes, new Date().toISOString()];
  let id: number;
  if (ex) {
    db.prepare(`UPDATE title SET name = ?, original_name = ?, year = ?, poster = ?, runtime = ?, overview = ?, language = ?,
      score = ?, votes = ?, details_at = ? WHERE id = ?`).run(...vals, ex.id);
    id = ex.id;
    if (!ex.seasons && d.seasons) db.prepare('UPDATE title SET seasons = ? WHERE id = ?').run(d.seasons, id);
  } else {
    id = Number(db.prepare(`INSERT INTO title (name, original_name, year, poster, runtime, overview, language, score, votes, details_at, kind, tmdb_id, seasons)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...vals, d.type, d.id, d.seasons || null).lastInsertRowid);
  }
  if (d.type === 'tv') noteShow(db, id);
  storeCredits(db, id, d);
  return id;
}

// ---------------------------------------------------------------- where to watch

function rememberProvider(db: DB, p: any): void {
  const name = p.provider_name || '';
  db.prepare(`INSERT INTO provider (id, name, logo, canon) VALUES (?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, logo = excluded.logo, canon = excluded.canon`)
    .run(p.provider_id, name, p.logo_path || '', canon(name));
}

export interface ProvTitle { flatrate: number[]; free: number[]; ads: number[]; rent: number[]; buy: number[]; link: string }

function readProv(db: DB, titleId: number, link: string | null): ProvTitle {
  const out: ProvTitle = { flatrate: [], free: [], ads: [], rent: [], buy: [], link: link || '' };
  for (const r of db.prepare('SELECT kind, provider_id FROM title_provider WHERE title_id = ? ORDER BY kind, ord').all(titleId) as { kind: keyof ProvTitle; provider_id: number }[]) {
    (out[r.kind] as number[]).push(r.provider_id);
  }
  return out;
}

// keys: "movie/603". Refreshes what's older than 3 days, then answers from the tables.
export async function providers(db: DB, tmdb: Tmdb, keys: string[]) {
  const rows = keys.filter((k) => KEY_RE.test(k)).map((k) => {
    const [kind, id] = k.split('/');
    const t = db.prepare('SELECT id, providers_at, providers_link FROM title WHERE kind = ? AND tmdb_id = ?').get(kind, +id) as
      { id: number; providers_at: string | null; providers_link: string | null } | undefined;
    return { k, kind, id: +id, t };
  }).filter((r) => r.t);
  const now = Date.now();
  const need = rows.filter((r) => !r.t!.providers_at || now - Date.parse(r.t!.providers_at) > PROV_TTL);
  await pool(need, 6, async (r) => {
    try {
      const d = await tmdb.get(`/${r.kind}/${r.id}/watch/providers`);
      const us = d.results?.[REGION] || {};
      tx(db, () => {
        db.prepare('DELETE FROM title_provider WHERE title_id = ?').run(r.t!.id);
        for (const kind of PROV_KINDS) {
          const ps = [...(us[kind] || [])].sort((a: any, b: any) => (a.display_priority ?? 999) - (b.display_priority ?? 999));
          ps.forEach((p: any, i: number) => {
            rememberProvider(db, p);
            db.prepare('INSERT OR IGNORE INTO title_provider (title_id, kind, provider_id, ord) VALUES (?, ?, ?, ?)').run(r.t!.id, kind, p.provider_id, i);
          });
        }
        db.prepare('UPDATE title SET providers_at = ?, providers_link = ? WHERE id = ?').run(new Date().toISOString(), us.link || '', r.t!.id);
      });
      r.t!.providers_link = us.link || '';
    } catch (e) {
      console.warn(`watch providers for ${r.k}: ${(e as Error).message}`);
    }
  });
  const titles: Record<string, ProvTitle> = {};
  for (const r of rows) {
    const t = db.prepare('SELECT providers_at, providers_link FROM title WHERE id = ?').get(r.t!.id) as { providers_at: string | null; providers_link: string | null };
    if (t.providers_at) titles[r.k] = readProv(db, r.t!.id, t.providers_link);
  }
  const ids = [...new Set(Object.values(titles).flatMap((p) => PROV_KINDS.flatMap((k) => p[k])))];
  const names: Record<string, { name: string; logo: string; canon: string }> = {};
  for (const id of ids) {
    const p = db.prepare('SELECT name, logo, canon FROM provider WHERE id = ?').get(id) as { name: string; logo: string; canon: string } | undefined;
    if (p) names[id] = p;
  }
  return { titles, providers: names };
}

// Every US streaming service, variants folded together, most popular first. Refreshed daily.
export async function catalog(db: DB, tmdb: Tmdb) {
  let cat = getSetting<{ t: number; list: { id: number; name: string; logo: string; canon: string; prio: number }[] }>(db, 'catalog');
  if (!cat || Date.now() - cat.t > 86400_000 || !cat.list.length) {
    const seen = new Map<string, { id: number; name: string; logo: string; canon: string; prio: number }>();
    for (const kind of ['movie', 'tv']) {
      const d = await tmdb.get(`/watch/providers/${kind}`, { watch_region: REGION });
      for (const p of d.results || []) {
        rememberProvider(db, p);
        const key = canon(p.provider_name || '');
        const prio = p.display_priorities?.[REGION] ?? p.display_priority ?? 999;
        const cur = seen.get(key);
        if (!cur || p.provider_name.length < cur.name.length) {
          seen.set(key, { id: p.provider_id, name: p.provider_name, logo: p.logo_path || '', canon: key, prio: cur ? Math.min(prio, cur.prio) : prio });
        } else cur.prio = Math.min(cur.prio, prio);
      }
    }
    cat = { t: Date.now(), list: [...seen.values()].sort((a, b) => a.prio - b.prio) };
    setSetting(db, 'catalog', cat);
  }
  return cat.list.filter((x) => !NOT_SERVICES.has(x.canon));
}

// ---------------------------------------------------------------- credits for the Stats tab

export interface Credits { genres: string[]; directors: string[]; cast: string[]; countries: string[]; lang: string; score: number; votes: number }

export function readCredits(db: DB, titleId: number): Credits {
  const t = db.prepare('SELECT language, score, votes FROM title WHERE id = ?').get(titleId) as { language: string | null; score: number | null; votes: number | null };
  const col = (sql: string) => (db.prepare(sql).all(titleId) as { n: string }[]).map((r) => r.n);
  return {
    genres: col('SELECT g.name AS n FROM title_genre tg JOIN genre g ON g.id = tg.genre_id WHERE tg.title_id = ? ORDER BY g.name'),
    directors: col(`SELECT t.name AS n FROM credit c JOIN talent t ON t.id = c.talent_id WHERE c.title_id = ? AND c.role = 'director' ORDER BY c.ord`),
    cast: col(`SELECT t.name AS n FROM credit c JOIN talent t ON t.id = c.talent_id WHERE c.title_id = ? AND c.role = 'cast' ORDER BY c.ord`),
    countries: col('SELECT country AS n FROM title_country WHERE title_id = ?'),
    lang: t.language || '', score: t.score || 0, votes: t.votes || 0,
  };
}

// Fills in details for linked titles that have none yet, or that are older than 90 days.
export async function refreshDetails(db: DB, tmdb: Tmdb, titleIds: number[], limit = 300, ttl = DETAILS_TTL): Promise<number> {
  const now = Date.now();
  const need = titleIds.map((id) => db.prepare('SELECT id, kind, tmdb_id, name, details_at FROM title WHERE id = ? AND tmdb_id IS NOT NULL').get(id) as
    { id: number; kind: 'movie' | 'tv'; tmdb_id: number; name: string; details_at: string | null } | undefined)
    .filter((t) => t && (!t.details_at || now - Date.parse(t.details_at) > ttl)).slice(0, limit);
  let n = 0;
  await pool(need, 6, async (t) => {
    try {
      const d = await tmdb.details(t!.kind, t!.tmdb_id);
      tx(db, () => upsertTitle(db, d, t!.name));
      n++;
    } catch (e) {
      console.warn(`details for ${t!.kind}/${t!.tmdb_id}: ${(e as Error).message}`);
    }
  });
  return n;
}

// A show can be marked finished before we know how many seasons it has.
function noteShow(db: DB, titleId: number): void {
  for (const e of db.prepare("SELECT id FROM entry WHERE title_id = ? AND list = 'shows'").all(titleId) as { id: number }[]) noteWhole(db, e.id);
}

// How many seasons of a show are out: TMDB's own count includes ones that are only announced.
export function seasonsOut(d: any, today = new Date().toISOString().slice(0, 10)): number {
  return (d.seasons || []).filter((s: any) => s.season_number > 0 && s.air_date && s.air_date <= today).length;
}

// Looks up which shows on our lists have a new season, each about once a week, a few at a time. Only the count is
// touched, and only when TMDB's goes up: one that was set lower by hand stays.
export async function checkSeasons(db: DB, tmdb: Tmdb, limit = 20): Promise<number> {
  const old = new Date(Date.now() - SEASONS_TTL).toISOString();
  const due = db.prepare(`SELECT id, tmdb_id FROM title WHERE kind = 'tv' AND tmdb_id IS NOT NULL AND (seasons_at IS NULL OR seasons_at < ?)
    AND EXISTS (SELECT 1 FROM entry WHERE title_id = title.id AND NOT dropped) ORDER BY seasons_at LIMIT ?`).all(old, limit) as { id: number; tmdb_id: number }[];
  let n = 0;
  await pool(due, 3, async (t) => {
    let out = 0, at = Date.now();
    try { out = seasonsOut(await tmdb.get(`/tv/${t.tmdb_id}`)); } catch (e) {
      console.warn(`seasons of tv/${t.tmdb_id}: ${(e as Error).message}`);
      at -= SEASONS_TTL - 86400_000; // again tomorrow
    }
    noteShow(db, t.id); // what was finished until now
    if (out) n += Number(db.prepare('UPDATE title SET seasons = MAX(IFNULL(seasons, 0), ?) WHERE id = ? AND ? > IFNULL(tmdb_seasons, IFNULL(seasons, 0))').run(out, t.id, out).changes);
    db.prepare('UPDATE title SET seasons_at = ?, tmdb_seasons = IFNULL(?, tmdb_seasons) WHERE id = ?').run(new Date(at).toISOString(), out || null, t.id);
    noteShow(db, t.id); // and one whose count we didn't know
  });
  return n;
}

export async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}
