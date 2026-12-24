// The HTTP server: the JSON API, live updates (server-sent events), posters, and the web app's files.
// Who's asking comes from Tailscale: `tailscale serve` adds the signed-in person's login to each request.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { DB, ListId, Person } from './db.ts';
import { LISTS, people, everyone, tx } from './db.ts';
import { allLists, getEntry } from './model.ts';
import * as ops from './ops.ts';
import { Bad } from './ops.ts';
import { Tmdb, checkSeasons, KEY_RE, POSTER_RE, providers, catalog, readCredits, refreshDetails, upsertTitle } from './tmdb.ts';
import * as push from './push.ts';
import { openApp } from './roku.ts';
import { Discover, type Kind } from './discover.ts';
import * as household from './people.ts';

export interface Options { db: DB; tmdb: Tmdb; web: string; roku: string }

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

export function makeServer(o: Options) {
  const { db, tmdb } = o;
  const discover = new Discover(db, tmdb);
  let version = Date.now();
  const listeners = new Set<ServerResponse>();
  const bump = () => {
    version++;
    for (const r of listeners) r.write(`data: ${version}\n\n`);
  };
  setInterval(() => { for (const r of listeners) r.write(': ping\n\n'); }, 25000).unref();

  const who = (req: IncomingMessage): Person | undefined => {
    const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
    const ps = people(db);
    if (login) return ps.find((p) => p.login === login);
    // No Tailscale identity (a request from the server itself): the name this browser picked.
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)who=([^;]+)/);
    return m ? ps.find((p) => p.name === decodeURIComponent(m[1])) : undefined;
  };

  const json = (req: IncomingMessage, res: ServerResponse, code: number, body: unknown) => {
    let buf: Buffer = Buffer.from(JSON.stringify(body));
    const headers: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    if (buf.length > 2048 && /gzip/.test(String(req.headers['accept-encoding'] || ''))) { buf = gzipSync(buf); headers['content-encoding'] = 'gzip'; }
    res.writeHead(code, headers);
    res.end(buf);
  };
  const body = (req: IncomingMessage): Promise<any> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > 1_000_000) { reject(new Bad('Too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Bad('Bad JSON')); } });
    req.on('error', reject);
  });

  // TMDB details for a new title (its runtime, genres, cast; TMDB's own title), after the entry is already saved.
  const linking = new Set<number>();
  const linkTitle = async (titleId: number) => {
    if (linking.has(titleId)) return;
    linking.add(titleId);
    try {
      const t = db.prepare('SELECT kind, tmdb_id FROM title WHERE id = ?').get(titleId) as { kind: 'movie' | 'tv'; tmdb_id: number } | undefined;
      if (!t?.tmdb_id) return;
      const d = await tmdb.details(t.kind, t.tmdb_id);
      const name = await tmdb.displayTitle(d);
      tx(db, () => upsertTitle(db, d, name));
      if (d.poster) tmdb.poster(d.poster).catch(() => {});
      bump();
    } catch (e) {
      console.warn(`linking title ${titleId}: ${(e as Error).message}`);
    } finally {
      linking.delete(titleId);
    }
  };
  // Titles imported or added without details get them in the background, a few at a time.
  const backfill = async () => {
    const ids = (db.prepare('SELECT id FROM title WHERE tmdb_id IS NOT NULL AND details_at IS NULL LIMIT 50').all() as { id: number }[]).map((r) => r.id);
    if (ids.length && await refreshDetails(db, tmdb, ids)) bump();
  };
  // New seasons of the shows on our lists.
  const newSeasons = async () => { if (await checkSeasons(db, tmdb)) bump(); };
  const hourly = () => { backfill().catch(() => {}); newSeasons().catch((e) => console.warn(`new seasons: ${(e as Error).message}`)); };
  setTimeout(hourly, 5000).unref();
  setInterval(hourly, 3600_000).unref();

  const api = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const p = url.pathname;
    const m = req.method || 'GET';
    if (p === '/api/ping') return json(req, res, 200, { ok: true, commit: process.env.MOVIES_COMMIT || '' });
    const me = who(req);
    const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
    if (p === '/api/me') {
      return json(req, res, 200, { me: me ? { id: me.id, name: me.name, color: me.color } : null, people: roster(),
        vapid: push.vapidKeys(db).publicKey, tailscale: !!login, login: me ? '' : login });
    }
    // Who's this? A Tailscale account the app doesn't know claims a person (or adds a new one); without Tailscale (on the
    // server itself) the browser just remembers a name.
    if (p === '/api/whoami' && m === 'POST') {
      const b = await body(req);
      if (login) { household.claim(db, login, b); bump(); return json(req, res, 200, { ok: true }); }
      let x = b.id != null ? people(db).find((q) => q.id === Number(b.id)) : undefined;
      if (b.id == null) { const id = household.add(db, { name: b.name }); x = people(db).find((q) => q.id === id); bump(); }
      if (!x) throw new Bad('Who?');
      res.setHeader('set-cookie', `who=${encodeURIComponent(x.name)}; Path=/; Max-Age=31536000; SameSite=Strict; Secure; HttpOnly`);
      return json(req, res, 200, { ok: true });
    }
    if (!me) return json(req, res, 403, { error: 'This app doesn’t know who you are yet.' });
    const c: ops.Ctx = { db, me, notices: [] };
    const done = (r: unknown) => {
      bump();
      push.send(db, c.notices).catch((e) => console.warn('push', e));
      return json(req, res, 200, r);
    };

    if (p === '/api/state') return json(req, res, 200, { v: version, lists: allLists(db), ours: ours(), people: roster(), removed: removed() });
    // The household (Settings).
    if (p === '/api/people' && m === 'POST') return done({ id: household.add(db, await body(req)) });
    const pm = p.match(/^\/api\/people\/(\d+)(\/restore)?$/);
    if (pm) {
      const id = +pm[1];
      if (pm[2] && m === 'POST') { household.restore(db, id); return done({ ok: true }); }
      if (!pm[2] && m === 'PATCH') {
        household.update(db, id, await body(req));
        // Renaming yourself on a browser without Tailscale: keep the remembered name in step.
        const x = people(db).find((q) => q.id === id);
        if (!login && x && id === me.id) res.setHeader('set-cookie', `who=${encodeURIComponent(x.name)}; Path=/; Max-Age=31536000; SameSite=Strict; Secure; HttpOnly`);
        return done({ ok: true });
      }
      if (!pm[2] && m === 'DELETE') return done(household.remove(db, id));
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`retry: 3000\ndata: ${version}\n\n`);
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
    if (p === '/api/entries' && m === 'POST') {
      const b = await body(req);
      const r = ops.create(c, b);
      if (r.link) linkTitle(r.link);
      return done({ id: r.id, undo: r.undo });
    }
    const em = p.match(/^\/api\/entries\/(\d+)(?:\/([a-z-]+))?$/);
    if (em) {
      const id = +em[1], action = em[2] || '';
      if (!action && m === 'GET') { const e = getEntry(db, id); return e ? json(req, res, 200, e) : json(req, res, 404, { error: 'gone' }); }
      if (!action && m === 'PATCH') return done(ops.patch(c, id, await body(req)));
      if (!action && m === 'DELETE') return done(ops.remove(c, id));
      const b = await body(req);
      if (action === 'move') return done(ops.move(c, id, String(b.to || 'us'), !!b.both));
      if (action === 'just-me') return done(ops.justMe(c, id, String(b.who || me.name), b));
      if (action === 'seen-too') return done(ops.seenToo(c, id, b));
      if (action === 'comments') return done(ops.addComment(c, id, b.text));
      if (action === 'link') {
        if (!['movie', 'tv'].includes(b.type) || !Number.isInteger(b.id)) throw new Bad('Which one?');
        const d = await tmdb.details(b.type, b.id);
        const name = await tmdb.displayTitle(d);
        const tid = tx(db, () => upsertTitle(db, d, name));
        ops.relink(db, id, tid);
        if (d.poster) tmdb.poster(d.poster).catch(() => {});
        return done({ ok: true, title: name });
      }
    }
    const cm = p.match(/^\/api\/comments\/(\d+)$/);
    if (cm && m === 'DELETE') return done(ops.deleteComment(c, +cm[1]));
    if (p === '/api/undo' && m === 'POST') { const b = await body(req); ops.undo(db, String(b.token || '')); return done({ ok: true }); }

    if (p === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
      const type = (['movie', 'tv', 'multi'].includes(url.searchParams.get('type') || '') ? url.searchParams.get('type') : 'movie') as 'movie' | 'tv' | 'multi';
      if (q.length < 2) return json(req, res, 200, { results: [] });
      try { return json(req, res, 200, { results: await tmdb.search(q, type) }); } catch (e) { return json(req, res, 200, { results: [], error: (e as Error).message }); }
    }
    if (p === '/api/overview') {
      const key = url.searchParams.get('key') || '';
      if (!KEY_RE.test(key)) throw new Bad('bad key');
      const [kind, tid] = key.split('/');
      let t = db.prepare('SELECT id, overview FROM title WHERE kind = ? AND tmdb_id = ?').get(kind, +tid) as { id: number; overview: string | null } | undefined;
      if (t && !t.overview) {
        try {
          const d = await tmdb.details(kind as 'movie' | 'tv', +tid);
          const cur = db.prepare('SELECT name FROM title WHERE id = ?').get(t.id) as { name: string };
          tx(db, () => upsertTitle(db, d, cur.name));
          t = { id: t.id, overview: d.overviewFull };
        } catch (e) { return json(req, res, 200, { error: (e as Error).message }); }
      }
      return json(req, res, 200, { overview: t?.overview || '', genres: t ? readCredits(db, t.id).genres : [] });
    }
    if (p === '/api/providers' && m === 'POST') {
      const b = await body(req);
      const keys = (Array.isArray(b.keys) ? b.keys : []).filter((k: unknown) => typeof k === 'string' && KEY_RE.test(k)).slice(0, 2000);
      try { return json(req, res, 200, await providers(db, tmdb, keys)); } catch (e) { return json(req, res, 200, { titles: {}, providers: {}, error: (e as Error).message }); }
    }
    if (p === '/api/catalog') {
      try { return json(req, res, 200, { list: await catalog(db, tmdb) }); } catch (e) { return json(req, res, 200, { list: [], error: (e as Error).message }); }
    }
    if (p === '/api/settings' && m === 'POST') {
      const b = await body(req);
      const list = (Array.isArray(b.canon) ? b.canon : []).filter((x: unknown) => typeof x === 'string').slice(0, 80);
      tx(db, () => { db.exec('DELETE FROM our_service'); for (const x of list) db.prepare('INSERT OR IGNORE INTO our_service (canon) VALUES (?)').run(x); });
      return done({ canon: ours() });
    }
    if (p === '/api/credits' && m === 'POST') {
      const b = await body(req);
      const keys: string[] = (Array.isArray(b.keys) ? b.keys : []).filter((k: unknown) => typeof k === 'string' && KEY_RE.test(k as string));
      const titles: Record<string, unknown> = {};
      const missing: number[] = [];
      for (const k of new Set(keys)) {
        const [kind, tid] = k.split('/');
        const t = db.prepare('SELECT id, details_at FROM title WHERE kind = ? AND tmdb_id = ?').get(kind, +tid) as { id: number; details_at: string | null } | undefined;
        if (!t) continue;
        if (t.details_at) titles[k] = readCredits(db, t.id); else missing.push(t.id);
      }
      if (missing.length) refreshDetails(db, tmdb, missing).then((n) => n && bump()).catch(() => {});
      return json(req, res, 200, { titles });
    }
    if (p === '/api/roku' && m === 'POST') {
      const b = await body(req);
      try { return json(req, res, 200, { msg: await openApp(o.roku, String(b.canon || ''), String(b.name || '')) }); } catch (e) { return json(req, res, 200, { msg: `Couldn’t open it: ${(e as Error).message}` }); }
    }
    // Discover (?kind=movie|tv): my batch of 20, marking seen/not seen, search, what I've marked.
    const kind: Kind = url.searchParams.get('kind') === 'tv' ? 'tv' : 'movie';
    if (p === '/api/discover') return json(req, res, 200, await discover.state(me, kind));
    if (p === '/api/discover/next' && m === 'POST') {
      discover.closeBatch(me.id, +(await body(req)).batch);
      const out = await discover.state(me, kind);
      discover.growLater(me.id, kind);
      return json(req, res, 200, out);
    }
    if (p === '/api/discover/mark' && m === 'POST') {
      const b = await body(req);
      const id = Math.round(+b.id);
      if (!(id > 0)) throw new Bad('Which one?');
      const r = await discover.mark(c, kind, id, !!b.seen, b.rating ?? null, b.seasons === undefined ? undefined : b.seasons === null ? null : +b.seasons);
      if (r.link) linkTitle(r.link);
      bump();
      return json(req, res, 200, { movie: discover.card(me.id, kind, await discover.movie(kind, id)), counts: discover.counts(me.id, kind) });
    }
    if (p === '/api/discover/want' && m === 'POST') {
      const b = await body(req);
      const id = Math.round(+b.id);
      if (!(id > 0)) throw new Bad('Which one?');
      const r = await discover.want(c, kind, id, !!b.together);
      if (r.link) linkTitle(r.link);
      return done({ already: !!r.already, movie: discover.card(me.id, kind, await discover.movie(kind, id)) });
    }
    if (p === '/api/discover/past') {
      const from = Math.round(+(url.searchParams.get('from') || 0));
      return json(req, res, 200, { past: await discover.past(me, kind, from, url.searchParams.get('dir') === 'next' ? 'next' : 'prev') });
    }
    if (p === '/api/discover/seasons') {
      const id = Math.round(+(url.searchParams.get('id') || 0));
      if (!(id > 0)) throw new Bad('Which one?');
      return json(req, res, 200, { seasons: await discover.seasonCount(id) });
    }
    if (p === '/api/discover/search') {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
      return json(req, res, 200, { movies: q ? await discover.search(me, kind, q) : [] });
    }
    if (p === '/api/discover/seen') return json(req, res, 200, { movies: discover.seenList(me, kind) });
    if (p === '/api/push/subscribe' && m === 'POST') { push.subscribe(db, me.id, (await body(req)).sub); return json(req, res, 200, { ok: true }); }
    if (p === '/api/push/unsubscribe' && m === 'POST') { push.unsubscribe(db, String((await body(req)).endpoint || '')); return json(req, res, 200, { ok: true }); }
    if (p === '/api/push/test' && m === 'POST') {
      await push.send(db, [{ to: me.id, title: '🍿 Notifications are on', body: 'This is how recommendations, comments and “we both want it” will arrive.', url: '/' }]);
      return json(req, res, 200, { ok: true });
    }
    return json(req, res, 404, { error: 'not found' });
  };
  const ours = () => (db.prepare('SELECT canon FROM our_service ORDER BY canon').all() as { canon: string }[]).map((r) => r.canon);
  // Everyone's name, colour and Tailscale login (a closed network: no secrets between us), and who was removed.
  const roster = () => people(db).map((x) => ({ id: x.id, name: x.name, color: x.color, login: x.login || '' }));
  const removed = () => everyone(db).filter((x) => x.hidden).map((x) => ({ id: x.id, name: x.name }));

  const poster = async (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (!POSTER_RE.test(path)) { res.writeHead(404); res.end(); return; }
    try {
      const file = await tmdb.poster(path);
      res.writeHead(200, { 'content-type': path.endsWith('.png') ? 'image/png' : 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable', 'content-length': statSync(file).size });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404, { 'cache-control': 'no-store' }); res.end();
    }
  };

  const files = (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (path === '/' || !extname(path)) path = '/index.html';
    const file = normalize(join(o.web, path));
    if (!file.startsWith(normalize(o.web)) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
    let buf = readFileSync(file);
    const headers: Record<string, string> = { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' };
    if (/\.(html|js|css|json|webmanifest|svg)$/.test(file) && /gzip/.test(String(req.headers['accept-encoding'] || ''))) { buf = gzipSync(buf); headers['content-encoding'] = 'gzip'; }
    if (path === '/sw.js') headers['service-worker-allowed'] = '/';
    res.writeHead(200, headers);
    res.end(buf);
  };

  return createServer(async (req, res) => {
    try {
      const url = URL.parse(req.url || '/', 'http://x');
      if (!url) throw new Bad('Not an address'); // 'GET //'
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else if (url.pathname.startsWith('/poster/')) await poster(req, res, url.pathname.slice('/poster'.length));
      else files(req, res, url.pathname);
    } catch (e) {
      if (!(e instanceof Bad)) console.error(e);
      if (!res.headersSent) json(req, res, e instanceof Bad ? 400 : 500, { error: e instanceof Bad ? e.message : `Something went wrong: ${(e as Error).message}` });
      else res.end();
    }
  });
}

export type { ListId };
export { LISTS };
