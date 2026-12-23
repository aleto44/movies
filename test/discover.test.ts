import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openMemory, seedPeople, people } from '../src/db.ts';
import { allLists, getEntry } from '../src/model.ts';
import * as ops from '../src/ops.ts';
import { Discover, BATCH } from '../src/discover.ts';

// A TMDB stand-in: 600 movies and 600 shows (the same ids, as on TMDB), with vote counts falling off, served as
// discover pages and details.
function fakeTmdb() {
  const movies = Array.from({ length: 600 }, (_, i) => ({ id: i + 1, title: `Film ${i + 1}`, release_date: `${1980 + (i % 45)}-01-01`,
    poster_path: `/p${i + 1}.jpg`, genre_ids: [[28, 35, 18, 27, 878][i % 5]], original_language: 'en', vote_count: 30000 - i * 45, vote_average: 7, popularity: 10 }));
  const shows = Array.from({ length: 600 }, (_, i) => ({ id: i + 1, name: `Show ${i + 1}`, first_air_date: `${1990 + (i % 35)}-01-01`,
    poster_path: `/s${i + 1}.jpg`, genre_ids: [[18, 35, 80, 10765, 10763][i % 5]], original_language: 'en', vote_count: 9000 - i * 14, vote_average: 7.5, popularity: 10 }));
  const all = { movie: movies, tv: shows } as Record<string, any[]>;
  return {
    calls: 0,
    async get(path: string, params: Record<string, any> = {}) {
      this.calls++;
      let m = path.match(/^\/discover\/(movie|tv)$/);
      if (m) { const p = +params.page || 1; return { results: all[m[1]].slice((p - 1) * 20, p * 20) }; }
      if ((m = path.match(/^\/(movie|tv)\/\d+\/recommendations$/))) return { results: all[m[1]].slice(300, 310) };
      if ((m = path.match(/^\/search\/(movie|tv)$/))) return { results: all[m[1]].filter((x) => (x.title || x.name) === params.query) };
      if ((m = path.match(/^\/(movie|tv)\/(\d+)$/))) return all[m[1]][+m[2] - 1];
      return { results: [] };
    },
  };
}
function setup(n = 2) {
  const db = openMemory();
  seedPeople(db, ['Ann', 'Ben', 'Cal', 'Dee'].slice(0, n).map((name) => ({ name, login: `${name.toLowerCase()}@example.com` })));
  const ps = people(db);
  const d = new Discover(db, fakeTmdb() as any);
  return { db, ps, d, ctx: (p: typeof ps[0]) => ({ db, me: p, notices: [] as ops.Notice[] }) };
}

test('a batch is 20 unseen movies, and marking one seen puts it on my list as watched', async () => {
  const { db, ps: [ann], d, ctx } = setup();
  const s = await d.state(ann, 'movie');
  assert.equal(s.movies.length, BATCH);
  const pick = s.movies[0];
  await d.mark(ctx(ann), 'movie', pick.id, true, 4.5);
  const e = allLists(db).movies.find((x) => x.tmdb === `movie/${pick.id}`)!;
  assert.equal(e.to, 'Ann'); assert.ok(e.wq); assert.equal(e.rating, 4.5);
  assert.equal(d.card(ann.id, 'movie', await d.movie('movie', pick.id)).seen, true);
  // taking it back removes the entry Discover made
  await d.mark(ctx(ann), 'movie', pick.id, false, null);
  assert.equal(allLists(db).movies.length, 0);
});

test('press and hold: "add to watchlist" puts it on my list (or Together) unwatched, only once', async () => {
  const { db, ps: [ann], d, ctx } = setup(2);
  const [a, b] = (await d.state(ann, 'movie')).movies;
  assert.ok(!(await d.want(ctx(ann), 'movie', a.id, false)).already);
  assert.ok(!(await d.want(ctx(ann), 'movie', b.id, true)).already);
  assert.ok((await d.want(ctx(ann), 'movie', a.id, true)).already);
  const ms = allLists(db).movies;
  assert.equal(ms.length, 2);
  const ea = ms.find((x) => x.tmdb === `movie/${a.id}`)!, eb = ms.find((x) => x.tmdb === `movie/${b.id}`)!;
  assert.equal(ea.to, 'Ann'); assert.ok(!ea.wq); assert.equal(eb.to, '');
  assert.equal(d.card(ann.id, 'movie', await d.movie('movie', a.id)).onList, 'list');
});

test('next batch: the untapped ones are skipped and never come back; each person has their own batches', async () => {
  const { ps: [ann, ben], d, ctx } = setup();
  const first = await d.state(ann, 'movie');
  await d.mark(ctx(ann), 'movie', first.movies[0].id, true, null);
  d.closeBatch(ann.id, first.batch);
  const second = await d.state(ann, 'movie');
  const firstIds = new Set(first.movies.map((m) => m.id));
  assert.ok(second.movies.every((m) => !firstIds.has(m.id)), 'nothing repeats');
  assert.equal(d.counts(ann.id, 'movie').batches, 1);
  const bens = await d.state(ben, 'movie');
  assert.notEqual(bens.batch, second.batch);
  assert.equal(d.counts(ben.id, 'movie').batches, 0);
});

test('movies already on my record (own or Together) are never suggested, and are ticked rather than duplicated', async () => {
  const { db, ps: [ann], d, ctx } = setup();
  const t = ops.create(ctx(ann), { list: 'movies', title: 'Film 1', tmdb: { type: 'movie', id: 1 } }).id;   // Together, unwatched
  ops.create(ctx(ann), { list: 'movies', title: 'Film 2', tmdb: { type: 'movie', id: 2 }, to: 'Ann', watched: ['2026-01-01'] });
  const s = await d.state(ann, 'movie');
  assert.ok(s.movies.every((m) => m.id !== 1 && m.id !== 2));
  await d.mark(ctx(ann), 'movie', 1, true, 3);   // e.g. found by search
  const e = getEntry(db, t)!;
  assert.ok(e.wq, 'the Together entry is ticked'); assert.deepEqual(e.ratings, { Ann: 3 });
  assert.equal(allLists(db).movies.length, 2, 'no copy made');
  await d.mark(ctx(ann), 'movie', 1, false, null);
  assert.equal(getEntry(db, t)!.wq, false, 'taking it back unticks it');
});

test('three people: Together is everyone; "just me" leaves it Together for the rest', () => {
  const { db, ps: [ann, ben, cal], ctx } = setup(3);
  const id = ops.create(ctx(ann), { list: 'movies', title: 'Film 9', tmdb: { type: 'movie', id: 9 } }).id;
  ops.patch(ctx(ann), id, { ratings: { Ann: 4, Ben: 2 } });
  ops.justMe(ctx(ann), id, 'Ann', { watched: ['2026-02-02'] });
  const tog = getEntry(db, id)!;
  assert.equal(tog.to, ''); assert.deepEqual(tog.ratings, { Ben: 2 }, 'Ann’s rating moved to her copy');
  const mine = allLists(db).movies.find((e) => e.to === 'Ann')!;
  assert.equal(mine.rating, 4);
  const c = ctx(cal);
  ops.addComment(c, id, 'hi');
  assert.deepEqual(c.notices.map((n) => n.to).sort(), [ann.id, ben.id], 'a comment tells everyone else');
});

test('shows have their own Discover: a seen show goes onto my Shows list as finished, apart from movies with the same id', async () => {
  const { db, ps: [ann], d, ctx } = setup();
  const s = await d.state(ann, 'tv');
  assert.equal(s.movies.length, BATCH);
  assert.ok(s.movies.every((m) => m.title.startsWith('Show ')), 'shows only');
  const pick = s.movies[0];
  await d.mark(ctx(ann), 'tv', pick.id, true, 4);
  const lists = allLists(db);
  const e = lists.shows.find((x) => x.tmdb === `tv/${pick.id}`)!;
  assert.equal(e.to, 'Ann'); assert.ok(e.wq, 'finished, date not recorded'); assert.equal(e.rating, 4);
  assert.equal(lists.movies.length, 0, 'nothing on Movies');
  // the movie with the same TMDB id is still unseen there
  assert.equal(d.card(ann.id, 'movie', await d.movie('movie', pick.id)).seen, false);
  assert.equal(d.counts(ann.id, 'tv').seen, 1); assert.equal(d.counts(ann.id, 'movie').seen, 0);
  // news shows (genre 10763) are never suggested
  const cands = (db.prepare("SELECT genres FROM tmdb_cand WHERE kind = 'tv' AND id IN (" + s.movies.map((m) => m.id).join(',') + ')').all() as { genres: string }[]);
  assert.ok(cands.every((c) => !c.genres.split(',').includes('10763')));
});

test('a show can be seen "up to season N" (still watching), changed, made the whole show, and taken back', async () => {
  const { db, ps: [ann], d, ctx } = setup();
  const [a, b] = (await d.state(ann, 'tv')).movies;
  const show = (id: number) => allLists(db).shows.find((x) => x.tmdb === `tv/${id}`);
  await d.mark(ctx(ann), 'tv', a.id, true, null);                 // a tap: the whole show
  assert.ok(show(a.id)!.wq); assert.deepEqual(Object.keys(show(a.id)!.log), []);
  await d.mark(ctx(ann), 'tv', a.id, true, 3.5, 2);               // up to season 2
  assert.ok(!show(a.id)!.wq, 'still watching'); assert.deepEqual(Object.keys(show(a.id)!.log), ['1', '2']); assert.equal(show(a.id)!.rating, 3.5);
  assert.equal(d.card(ann.id, 'tv', await d.movie('tv', a.id)).seasons, 2);
  await d.mark(ctx(ann), 'tv', a.id, true, 3.5);                  // re-rating keeps the seasons
  assert.deepEqual(Object.keys(show(a.id)!.log), ['1', '2']);
  await d.mark(ctx(ann), 'tv', a.id, true, 3.5, 1);
  assert.deepEqual(Object.keys(show(a.id)!.log), ['1']);
  await d.mark(ctx(ann), 'tv', a.id, true, 3.5, null);            // the whole show after all
  assert.ok(show(a.id)!.wq); assert.deepEqual(Object.keys(show(a.id)!.log), []);
  await d.mark(ctx(ann), 'tv', a.id, false, null);
  assert.equal(show(a.id), undefined);

  // A show I already have, with season 1 logged on the Shows list: Discover adds 2 and 3, and taking it back removes only those.
  const id = ops.create(ctx(ann), { list: 'shows', title: 'Mine', tmdb: { type: 'tv', id: b.id }, to: 'Ann' }).id;
  ops.patch(ctx(ann), id, { log: { 1: '2026-01-05' } });
  await d.mark(ctx(ann), 'tv', b.id, true, null, 3);
  assert.deepEqual(show(b.id)!.log, { 1: '2026-01-05', 2: '', 3: '' }); assert.ok(!show(b.id)!.wq);
  await d.mark(ctx(ann), 'tv', b.id, false, null);
  assert.deepEqual(show(b.id)!.log, { 1: '2026-01-05' });
});

test('after “My list” on a title watched together, taking my own Discover mark back leaves the other person’s record alone', async () => {
  const { db, ps: [ann, ben], d, ctx } = setup();
  const [a, b] = (await d.state(ben, 'movie')).movies;
  // One Discover put on Ben's list, that then went to Together; one it ticked on Together.
  await d.mark(ctx(ben), 'movie', a.id, true, 5);
  const ea = allLists(db).movies[0].id;
  ops.move(ctx(ben), ea, 'us');
  const eb = ops.create(ctx(ann), { list: 'movies', title: b.title, tmdb: { type: 'movie', id: b.id } }).id;
  await d.mark(ctx(ben), 'movie', b.id, true, null);
  for (const e of [ea, eb]) ops.move(ctx(ann), e, 'Ann');
  for (const m of [a, b]) await d.mark(ctx(ben), 'movie', m.id, false, null);
  for (const e of [ea, eb]) { assert.equal(getEntry(db, e)?.to, 'Ann'); assert.ok(getEntry(db, e)!.wq); }
  // Ben's own copies: what Discover ticked is unticked; the one that had gone to Together isn't Discover's to delete anymore.
  assert.deepEqual(allLists(db).movies.filter((e) => e.to === 'Ben').map((e) => e.wq), [true, false]);
});

test('Discover only changes what’s mine: not a title that went to Together or to the other person', async () => {
  const { db, ps: [ann, ben], d, ctx } = setup();
  const [a, b, c] = (await d.state(ben, 'movie')).movies;
  const at = (id: number) => allLists(db).movies.filter((x) => x.tmdb === `movie/${id}`);
  // Put on Ben's list by Discover, then on Together, where Ann rates it.
  await d.mark(ctx(ben), 'movie', a.id, true, 4);
  ops.move(ctx(ann), at(a.id)[0].id, 'us');
  ops.patch(ctx(ann), at(a.id)[0].id, { ratings: { Ann: 5 } });
  // Ben had it already, Discover only ticked it; then Together.
  const own = ops.create(ctx(ben), { list: 'movies', title: b.title, tmdb: { type: 'movie', id: b.id }, to: 'Ben' }).id;
  await d.mark(ctx(ben), 'movie', b.id, true, null);
  ops.move(ctx(ben), own, 'us');
  // Unwatched again and recommended to Ann, who watches it.
  await d.mark(ctx(ben), 'movie', c.id, true, null);
  const ec = at(c.id)[0].id;
  ops.patch(ctx(ben), ec, { watched: [], wq: false });
  ops.move(ctx(ben), ec, 'Ann');
  ops.patch(ctx(ann), ec, { watched: ['2026-12-20'], rating: 5 });
  const before = [...at(a.id), ...at(b.id), ...at(c.id)];
  assert.deepEqual(before.map((e) => e.to), ['', '', 'Ann']);
  await d.mark(ctx(ben), 'movie', a.id, true, 3);
  assert.deepEqual(at(a.id)[0].ratings, { Ann: 5, Ben: 3 }, 'rating it again: only his stars');
  await d.mark(ctx(ben), 'movie', a.id, true, 4);
  for (const m of [a, b, c]) await d.mark(ctx(ben), 'movie', m.id, false, null);
  assert.deepEqual([...at(a.id), ...at(b.id), ...at(c.id)], before);
  // Seen after all: his own this time.
  await d.mark(ctx(ben), 'movie', c.id, true, 2);
  assert.deepEqual(at(c.id).map((e) => [e.to, e.rating]), [['Ann', 5], ['Ben', 2]]);
});

test('Discover: seasons it logged stay on Together; after “Just me” the mark is about my copy', async () => {
  const { db, ps: [ann, ben], d, ctx } = setup();
  const [a, b, c] = (await d.state(ben, 'tv')).movies;
  const at = (id: number, to: string) => allLists(db).shows.find((x) => x.tmdb === `tv/${id}` && x.to === to);
  const own = ops.create(ctx(ben), { list: 'shows', title: b.title, tmdb: { type: 'tv', id: b.id }, to: 'Ben' }).id;
  for (const x of [a, b, c]) await d.mark(ctx(ben), 'tv', x.id, true, null, 2);
  ops.move(ctx(ann), own, 'us');                                                       // his own entry moves
  const hers = ops.create(ctx(ann), { list: 'shows', title: c.title, tmdb: { type: 'tv', id: c.id }, to: 'Ann' }).id;
  ops.move(ctx(ann), hers, 'us');                                                      // his own copy is merged in
  for (const x of [b, c]) {
    await d.mark(ctx(ben), 'tv', x.id, true, null, 1);
    await d.mark(ctx(ben), 'tv', x.id, false, null);
    assert.deepEqual(at(x.id, '')!.log, { 1: '', 2: '' });
  }
  const id = at(a.id, 'Ben')!.id;
  ops.move(ctx(ann), id, 'us');
  ops.patch(ctx(ann), id, { started: '2026-11-01', log: { 1: '', 2: '', 3: '2026-12-01' } });
  ops.justMe(ctx(ben), id, 'Ben', { watched: ['2026-12-20'], rating: 4 });
  const ann1 = getEntry(db, id)!;
  assert.equal(ann1.to, 'Ann');
  await d.mark(ctx(ben), 'tv', a.id, true, 5, null);
  assert.equal(at(a.id, 'Ben')!.rating, 5); assert.deepEqual(at(a.id, 'Ben')!.watched, ['2026-12-20']);
  await d.mark(ctx(ben), 'tv', a.id, false, null);
  assert.deepEqual(getEntry(db, id), ann1);
});

test('undo brings back what Discover knew too: which entry, watch and seasons are its own', async () => {
  const { db, ps: [ann, ben], d, ctx } = setup();
  const [a, b] = (await d.state(ben, 'tv')).movies;
  const t = ops.create(ctx(ann), { list: 'shows', title: b.title, tmdb: { type: 'tv', id: b.id } }).id;
  await d.mark(ctx(ben), 'tv', a.id, true, 4, 2);
  await d.mark(ctx(ben), 'tv', b.id, true, null);
  const own = allLists(db).shows.find((e) => e.to === 'Ben')!.id;
  const all = () => ['discover_mark', 'entry', 'watch', 'rating', 'season_done', 'comment'].map((x) => db.prepare(`SELECT * FROM ${x} ORDER BY 1, 2, 3`).all());
  const before = all();
  for (const change of [
    () => ops.move(ctx(ann), own, 'us'), () => ops.move(ctx(ann), own, 'Ann'), () => ops.move(ctx(ann), t, 'Ann'), () => ops.move(ctx(ben), t, 'Ben'),
    () => ops.justMe(ctx(ben), t, 'Ben', { watched: ['2026-12-20'] }), () => ops.remove(ctx(ben), own), () => ops.patch(ctx(ben), t, { watched: ['2026-12-01'] }),
  ]) {
    ops.undo(db, change().undo);
    assert.deepEqual(all(), before, String(change));
  }
});
