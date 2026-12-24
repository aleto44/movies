// New seasons: noticed at TMDB, shown on a finished show without saying we've seen them, and put back to watching with a tap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openMemory, seedPeople, people } from '../src/db.ts';
import { getEntry } from '../src/model.ts';
import * as ops from '../src/ops.ts';
import { Tmdb, checkSeasons, seasonsOut, upsertTitle } from '../src/tmdb.ts';

const show = (out: number, announced = 0) => ({ number_of_seasons: out + announced, seasons: [{ season_number: 0, air_date: '2001-01-01' },
  ...Array.from({ length: out + announced }, (_, i) => ({ season_number: i + 1, air_date: i < out ? `20${10 + i}-01-01` : i % 2 ? null : '2999-01-01' }))] });

function setup() {
  const db = openMemory();
  seedPeople(db, [{ name: 'Ann' }, { name: 'Ben' }]);
  const [ann, ben] = people(db);
  const at: Record<number, any> = {}, asked: number[] = [];
  const tmdb = { async get(path: string) { const id = +path.split('/')[2]; asked.push(id); if (!at[id]) throw new Error('TMDB said 404'); return at[id]; } } as unknown as Tmdb;
  let n = 0;
  const as = (p: typeof ann) => ({ db, me: p, notices: [] as ops.Notice[] });
  const add = (seasons: number, x: Partial<ops.NewEntry> = {}, p: ops.Patch = {}) => {
    const tid = ++n;
    at[tid] = show(seasons);
    const id = ops.create(as(ann), { list: 'shows', title: `Show ${tid}`, tmdb: { type: 'tv', id: tid }, ...x }).id;
    db.prepare('UPDATE title SET seasons = ? WHERE tmdb_id = ?').run(seasons || null, tid);
    if (Object.keys(p).length) ops.patch(as(ann), id, p);
    return { id, tid };
  };
  const later = () => db.exec("UPDATE title SET seasons_at = '2020-01-01T00:00:00.000Z'"); // a week goes by
  const has = (id: number) => { const e = getEntry(db, id)!; return [e.seasons, e.newSeasons]; };
  return { db, ann, ben, as, at, asked, tmdb, add, later, has };
}

test('only seasons that have started count', () => {
  assert.equal(seasonsOut(show(3)), 3);
  assert.equal(seasonsOut(show(2, 2)), 2);
  assert.equal(seasonsOut({}), 0);
  assert.equal(seasonsOut({ seasons: [{ season_number: 1, air_date: '2026-05-05' }] }, '2026-05-04'), 0);
  assert.equal(seasonsOut({ seasons: [{ season_number: 1, air_date: '2026-05-05' }] }, '2026-05-05'), 1);
});

test('a show we are watching gets the new season; a finished one keeps its count and says there is more', async () => {
  const s = setup();
  const watching = s.add(2, {}, { logSet: { 1: '2026-01-01' } }), done = s.add(2, {}, { watched: ['2026-02-02'] }), wished = s.add(1);
  assert.equal(await checkSeasons(s.db, s.tmdb), 0);
  for (const x of [watching, done, wished]) s.at[x.tid] = show(3, 1);
  assert.equal(await checkSeasons(s.db, s.tmdb), 0, 'looked at today already');
  s.later();
  assert.equal(await checkSeasons(s.db, s.tmdb), 3);
  assert.deepEqual([s.has(watching.id), s.has(done.id), s.has(wished.id)], [[3, 0], [2, 3], [3, 0]]);
  // Changing the date, or a second look, doesn't make it forget.
  ops.patch(s.as(s.ann), done.id, { watched: ['2026-02-03'] });
  s.later(); await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.has(done.id), [2, 3]);
});

test('a new season that came out before we first looked is noticed too', async () => {
  const s = setup(), done = s.add(2, {}, { wq: true });
  s.at[done.tid] = show(3);
  await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.has(done.id), [2, 3]);
});

test('a count set lower by hand stays, until there is another season', async () => {
  const s = setup(), x = s.add(4);
  await checkSeasons(s.db, s.tmdb);
  ops.patch(s.as(s.ann), x.id, { seasons: 2 });
  s.later(); await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.has(x.id), [2, 0]);
  s.at[x.tid] = show(5);
  s.later(); await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.has(x.id), [5, 0]);
  s.at[x.tid] = show(3); // fewer: left alone
  s.later(); await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.has(x.id), [5, 0]);
});

test('going on with it, finishing it again, and leaving it finished', async () => {
  const s = setup(), c = s.as(s.ann);
  const a = s.add(2, {}, { watched: ['2026-02-02'] }), b = s.add(2, {}, { wq: true });
  for (const x of [a, b]) s.at[x.tid] = show(3);
  await checkSeasons(s.db, s.tmdb);
  const { undo } = ops.patch(c, a.id, { watched: [], wq: false, logSet: { 1: '', 2: '2026-02-02' } });
  assert.deepEqual([...s.has(a.id), getEntry(s.db, a.id)!.log], [3, 0, { 1: '', 2: '2026-02-02' }]);
  ops.undo(s.db, undo);
  assert.deepEqual(s.has(a.id), [2, 3]);
  ops.patch(c, a.id, { watched: [], wq: false, logSet: { 1: '', 2: '2026-02-02' } });
  ops.patch(c, a.id, { logSet: { 3: '2026-12-01' }, watched: ['2026-12-01'], wq: false });
  assert.deepEqual(s.has(a.id), [3, 0]);

  const left = ops.patch(c, b.id, { skipSeasons: true });
  assert.deepEqual(s.has(b.id), [2, 0]);
  ops.undo(s.db, left.undo);
  assert.deepEqual(s.has(b.id), [2, 3]);
  ops.patch(c, b.id, { skipSeasons: true });
  s.at[b.tid] = show(4);
  s.later(); await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.has(b.id), [2, 4], 'the one after that');
  ops.patch(c, b.id, { seasons: 4 }); // "it has 4, and we've seen them all"
  assert.deepEqual(s.has(b.id), [4, 0]);
});

test('each person keeps their own: my copy of what we finished, and someone who finished later', async () => {
  const s = setup();
  const us = s.add(2, {}, { watched: ['2026-02-02'] });
  s.at[us.tid] = show(3);
  await checkSeasons(s.db, s.tmdb);
  ops.move(s.as(s.ann), us.id, 'Ann');
  const all = s.db.prepare('SELECT id FROM entry ORDER BY id').all() as { id: number }[];
  assert.deepEqual(all.map((e) => s.has(e.id)), [[2, 3], [2, 3]]);
  const bens = all.find((e) => getEntry(s.db, e.id)!.to === 'Ben')!.id;
  ops.patch(s.as(s.ben), bens, { watched: [], wq: false, logSet: { 1: '', 2: '' } });
  ops.patch(s.as(s.ben), bens, { logSet: { 3: '' }, wq: true });
  assert.deepEqual(all.map((e) => [getEntry(s.db, e.id)!.to, ...s.has(e.id)]).sort(), [['Ann', 2, 3], ['Ben', 3, 0]]);
});

test('TMDB down or a show it no longer has: nothing changes, and the others still get their turn', async () => {
  const s = setup(), xs = Array.from({ length: 25 }, () => s.add(1));
  for (const x of xs.slice(0, 20)) delete s.at[x.tid];
  for (const x of xs.slice(20)) s.at[x.tid] = show(2);
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(await checkSeasons(s.db, s.tmdb), 0); assert.equal(await checkSeasons(s.db, s.tmdb), 5); } finally { console.warn = warn; }
  assert.equal(new Set(s.asked).size, 25);
  assert.equal(await checkSeasons(s.db, s.tmdb), 0);
  assert.equal(s.asked.length, 25, 'not again today');
  // Dropped shows aren't looked up.
  ops.patch(s.as(s.ann), xs[24].id, { dropped: '2026-12-01' });
  s.later(); s.asked.length = 0;
  s.db.exec(`UPDATE title SET seasons_at = '2999' WHERE tmdb_id <= 20`);
  await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.asked.sort((a, b) => a - b), [21, 22, 23, 24]);
});

test('marked finished before we knew how many seasons it has', async () => {
  const s = setup(), x = s.add(0, {}, { wq: true });
  assert.deepEqual(s.has(x.id), [0, 0]);
  upsertTitle(s.db, { type: 'tv', id: x.tid, title: 'Show', original: '', year: '2010', poster: '', runtime: 0, seasons: 2, overviewFull: '', genres: [], directors: [], cast: [], countries: [], language: '', score: 0, votes: 0 } as any, 'Show');
  assert.deepEqual(s.has(x.id), [2, 0]);
  s.at[x.tid] = show(3);
  await checkSeasons(s.db, s.tmdb);
  assert.deepEqual(s.has(x.id), [2, 3]);
});

test('a database from before gets its finished shows\' counts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'movies-'));
  try {
    const db = open(dir);
    db.exec(`INSERT INTO title (id, kind, tmdb_id, name, seasons) VALUES (1, 'tv', 1, 'A', 4), (2, 'tv', 2, 'B', 2);
      INSERT INTO entry (id, list, title_id) VALUES (1, 'shows', 1), (2, 'shows', 2); INSERT INTO watch (entry_id) VALUES (1);
      ALTER TABLE title DROP COLUMN tmdb_seasons; ALTER TABLE title DROP COLUMN seasons_at;
      ALTER TABLE entry DROP COLUMN whole_seasons; ALTER TABLE entry DROP COLUMN skip_seasons; PRAGMA user_version = 3`);
    db.close();
    open(dir).close();
    const again = new DatabaseSync(join(dir, 'movies.db'));
    assert.deepEqual(again.prepare('SELECT whole_seasons FROM entry ORDER BY id').all().map((r: any) => r.whole_seasons), [4, null]);
    again.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
