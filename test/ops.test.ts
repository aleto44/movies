import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openMemory, seedPeople, people } from '../src/db.ts';
import { allLists, getEntry } from '../src/model.ts';
import * as ops from '../src/ops.ts';
import { importHa, parse } from '../src/import-ha.ts';

function setup() {
  const db = openMemory();
  seedPeople(db, [{ name: 'Ann', login: 'ann@example.com' }, { name: 'Ben', login: 'ben@example.com' }]);
  const [ann, ben] = people(db);
  const as = (p: typeof ann) => ({ db, me: p, notices: [] as ops.Notice[] });
  return { db, ann, ben, as };
}
const movie = (id: number, title = `Film ${id}`) => ({ list: 'movies' as const, title, tmdb: { type: 'movie' as const, id } });

test('parse reads the dashboard description lines', () => {
  const m = parse('Added: 2026-12-01 · Ann\nSuggestion: Ben → Ann\nWatched: 2026-12-05, ?\nRating: Ann 4.5, Ben 3\nComment: 2026-12-01 20:15 · Ben · so good · really\nNote: old');
  assert.equal(m.added, '2026-12-01'); assert.equal(m.by, 'Ann');
  assert.equal(m.from, 'Ben'); assert.equal(m.to, 'Ann');
  assert.deepEqual(m.watched, ['2026-12-05']); assert.equal(m.wq, true);
  assert.deepEqual(m.ratings, { Ann: 4.5, Ben: 3 });
  assert.deepEqual(m.comments, [{ ts: '2026-12-01 20:15', who: 'Ben', text: 'so good · really' }]);
  assert.equal(m.note, 'old');
});

test('import: ratings belong to people, undated watches stay watched', () => {
  const { db } = setup();
  const r = importHa(db, { lists: {
    movies: [
      { uid: 'a', summary: 'Own', status: 'completed', description: 'Suggestion: Ann → Ann\nTMDB: movie/1\nRating: 4' },
      { uid: 'b', summary: 'Together bare', status: 'completed', description: 'TMDB: movie/2\nRating: 3' },
      { uid: 'c', summary: 'Ticked long ago', status: 'completed', description: '' },
      { uid: 'd', summary: 'Own', status: 'needs_action', description: 'Suggestion: Ann → Ben\nTMDB: movie/1' },
    ],
    shows: [], christmas: [{ uid: 'e', summary: 'Elf', status: 'completed', description: 'Watched: 2025-12-20, 2026-12-01\nRating: 5' }], halloween: [],
  } } as any);
  assert.deepEqual(r.counts, { movies: 4, shows: 0, christmas: 1, halloween: 0 });
  const L = allLists(db);
  const own = L.movies.find((e) => e.to === 'Ann')!;
  assert.equal(own.rating, 4); assert.ok(own.wq);
  assert.deepEqual(L.movies.find((e) => e.title === 'Together bare')!.ratings, { Ann: 3, Ben: 3 });
  assert.ok(L.movies.find((e) => e.title === 'Ticked long ago')!.wq);
  const rec = L.movies.find((e) => e.to === 'Ben')!;
  assert.equal(rec.from, 'Ann'); assert.equal(rec.titleId, own.titleId, 'same TMDB id, one title row');
  assert.deepEqual(L.christmas[0].watched, ['2025-12-20', '2026-12-01']); assert.equal(L.christmas[0].rating, 5);
});

test('moving an own pick to Together keeps its owner’s rating and merges the other’s copy', () => {
  const { db, ann, ben, as } = setup();
  const a = ops.create(as(ann), { ...movie(7), to: 'Ann', watched: ['2026-01-02'], rating: 4 }).id;
  const b = ops.create(as(ben), { ...movie(7), to: 'Ben', watched: ['2026-01-03'], rating: 2.5 }).id;
  const r = ops.move(as(ann), a, 'us');
  const e = getEntry(db, a)!;
  assert.equal(e.to, ''); assert.deepEqual(e.ratings, { Ann: 4, Ben: 2.5 }, 'Ben’s watched copy gives his rating');
  assert.equal(getEntry(db, b), undefined, 'Ben’s copy is merged away');
  ops.undo(db, r.undo);
  assert.equal(getEntry(db, a)!.to, 'Ann'); assert.equal(getEntry(db, b)!.rating, 2.5, 'undo brings the merged copy back');
});

test('both want it: moves to Together and tells the other person', () => {
  const { db, ann, ben, as } = setup();
  const b = ops.create(as(ben), { ...movie(9), to: 'Ben' }).id;
  const c = as(ann);
  ops.move(c, b, 'us', true);
  assert.equal(getEntry(db, b)!.to, '');
  assert.equal(c.notices.length, 1); assert.equal(c.notices[0].to, ben.id);
});

test('recommending notifies the recipient; your own pick does not', () => {
  const { ann, as } = setup();
  const c = as(ann);
  ops.create(c, { ...movie(1), to: 'Ben' });
  ops.create(c, { ...movie(2), to: 'Ann' });
  assert.equal(c.notices.length, 1);
});

test('recommending something I’ve watched keeps it on my list and puts a fresh copy on their watchlist', () => {
  const { db, ann, ben, as } = setup();
  const mine = ops.create(as(ann), { ...movie(7), to: 'Ann', watched: ['2026-12-01'], rating: 4 }).id;
  const c = as(ann);
  const r = ops.move(c, mine, 'Ben');
  const L = allLists(db).movies;
  const a = L.find((e) => e.id === mine)!, b = L.find((e) => e.to === 'Ben')!;
  assert.equal(a.to, 'Ann'); assert.deepEqual(a.watched, ['2026-12-01']); assert.equal(a.rating, 4);
  assert.equal(b.from, 'Ann'); assert.deepEqual(b.watched, []); assert.ok(!b.wq); assert.equal(b.rating, 0);
  assert.equal(c.notices.length, 1); assert.equal(c.notices[0].to, ben.id);
  assert.throws(() => ops.move(as(ann), mine, 'Ben'), /already on Ben/);
  ops.undo(db, r.undo);
  assert.equal(allLists(db).movies.length, 1);
  // Not watched yet: it moves over whole, as before.
  const want = ops.create(as(ann), { ...movie(8), to: 'Ann' }).id;
  ops.move(as(ann), want, 'Ben');
  assert.equal(getEntry(db, want)!.to, 'Ben');
});

test('“My list” on something watched together: the other person keeps it, with date, stars and comments', () => {
  const { db, ann, ben, as } = setup();
  const id = ops.create(as(ann), { ...movie(20), watched: ['2026-12-01'], ratings: { Ann: 4, Ben: 5 } }).id;
  ops.addComment(as(ben), id, 'again soon');
  const before = getEntry(db, id)!;
  const c = as(ann);
  const r = ops.move(c, id, 'Ann');
  const L = allLists(db).movies, mine = getEntry(db, id)!, his = L.find((e) => e.to === 'Ben')!;
  assert.equal(L.length, 2); assert.equal(c.notices.length, 0);
  assert.equal(mine.to, 'Ann'); assert.equal(mine.rating, 4); assert.deepEqual(mine.watched, ['2026-12-01']);
  assert.equal(his.from, 'Ben'); assert.equal(his.rating, 5); assert.deepEqual(his.watched, ['2026-12-01']);
  assert.equal(his.added, before.added); assert.equal(his.comments[0].text, 'again soon'); assert.equal(mine.comments.length, 1);
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).movies, [before], 'undo: one Together title again, as it was');
  // And back to Together by hand: one title again, both ratings.
  ops.move(as(ann), id, 'Ann'); ops.move(as(ann), id, 'us');
  assert.equal(allLists(db).movies.length, 1); assert.deepEqual(getEntry(db, id)!.ratings, { Ann: 4, Ben: 5 });
});

test('“My list” on a show in progress, dropped, or rated: the others keep theirs', () => {
  const { db, ann, ben, as } = setup();
  const show = (title: string, p: ops.Patch) => { const id = ops.create(as(ann), { list: 'shows', title }).id; ops.patch(as(ann), id, p); return id; };
  const his = (title: string) => allLists(db).shows.find((e) => e.to === 'Ben' && e.title === title);
  ops.move(as(ann), show('Going', { started: '2026-11-01', progress: 'S2 E3', log: { 1: '2026-11-20' } }), 'Ann');
  const g = his('Going')!;
  assert.equal(g.started, '2026-11-01'); assert.equal(g.progress, 'S2 E3'); assert.deepEqual(g.log, { 1: '2026-11-20' });
  ops.move(as(ann), show('Stopped', { dropped: '2026-11-05' }), 'Ann');
  assert.equal(his('Stopped')!.dropped, '2026-11-05');
  ops.move(as(ann), show('Rated', { ratings: { Ben: 2 } }), 'Ann');
  assert.equal(his('Rated')!.rating, 2);
  // Ben has his own copy already: no second one.
  const t = ops.create(as(ann), { ...movie(21), watched: ['2026-12-01'] }).id;
  const own = ops.create(as(ben), { ...movie(21), to: 'Ben' }).id;
  ops.move(as(ann), t, 'Ann');
  assert.deepEqual(allLists(db).movies.filter((e) => e.to === 'Ben').map((e) => e.id), [own]);
});

test('“My list” on something the other person watched, dropped or rated on their own puts a fresh copy on my watchlist', () => {
  const { db, ann, ben, as } = setup();
  const his = ops.create(as(ben), { ...movie(22), to: 'Ben', watched: ['2026-12-01'], rating: 5 }).id;
  const before = getEntry(db, his)!, c = as(ann);
  const r = ops.move(c, his, 'Ann');
  assert.deepEqual(getEntry(db, his), before);
  const mine = allLists(db).movies.find((e) => e.to === 'Ann')!;
  assert.equal(mine.from, 'Ann'); assert.deepEqual(mine.watched, []); assert.ok(!mine.wq); assert.equal(mine.rating, 0);
  assert.equal(c.notices.length, 0);
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).movies, [before]);
  const show = ops.create(as(ben), { list: 'shows', title: 'Stopped', to: 'Ben' }).id;
  ops.patch(as(ben), show, { dropped: '2026-11-05' });
  ops.move(as(ann), show, 'Ann');
  assert.equal(getEntry(db, show)!.to, 'Ben'); assert.equal(allLists(db).shows.find((e) => e.to === 'Ann')!.dropped, '');
});

test('just me: a watched copy for me, the Together title becomes the other’s to-watch', () => {
  const { db, ann, as } = setup();
  const t = ops.create(as(ann), movie(5)).id;
  ops.patch(as(ann), t, { ratings: { Ann: 3.5 } });
  ops.justMe(as(ann), t, 'Ann', { watched: ['2026-12-10'] });
  const L = allLists(db).movies;
  const mine = L.find((e) => e.to === 'Ann')!;
  assert.deepEqual(mine.watched, ['2026-12-10']); assert.equal(mine.rating, 3.5);
  const theirs = getEntry(db, t)!;
  assert.equal(theirs.to, 'Ben'); assert.equal(theirs.from, 'Ben'); assert.equal(theirs.watched.length, 0);
});

test('seen it too: a watched copy, or marks my existing one', () => {
  const { db, ann, ben, as } = setup();
  const b = ops.create(as(ben), { ...movie(11), to: 'Ben', watched: ['2026-05-01'] }).id;
  const r = ops.seenToo(as(ann), b, { watched: [], wq: true, rating: 4 });
  const mine = getEntry(db, r.id)!;
  assert.equal(mine.to, 'Ann'); assert.ok(mine.wq); assert.equal(mine.rating, 4);
  assert.ok(ops.seenToo(as(ann), b, {}).already);
});

test('ticking a Together title merges our own copies; holiday lists keep every year', () => {
  const { db, ann, as } = setup();
  const own = ops.create(as(ann), { ...movie(3), to: 'Ann' }).id;
  const t = ops.create(as(ann), movie(3)).id;
  ops.patch(as(ann), t, { watched: ['2026-12-01'], ratings: { Ann: 5 } });
  assert.equal(getEntry(db, own), undefined);
  const x = ops.create(as(ann), { list: 'christmas', title: 'Elf' }).id;
  ops.patch(as(ann), x, { watched: ['2025-12-24'] });
  ops.patch(as(ann), x, { watched: ['2025-12-24', '2026-12-20'], rating: 4.5 });
  const e = getEntry(db, x)!;
  assert.deepEqual(e.watched, ['2025-12-24', '2026-12-20']); assert.equal(e.rating, 4.5); assert.deepEqual(e.ratings, {});
});

test('delete and undo bring back comments too; only your own comments can be deleted', () => {
  const { db, ann, ben, as } = setup();
  const id = ops.create(as(ann), movie(4)).id;
  const cid = ops.addComment(as(ben), id, 'yes please').id;
  assert.throws(() => ops.deleteComment(as(ann), cid), /own comments/);
  const r = ops.remove(as(ann), id);
  assert.equal(getEntry(db, id), undefined);
  ops.undo(db, r.undo);
  assert.equal(getEntry(db, id)!.comments[0].text, 'yes please');
});

test('ratings are half stars, 0 clears', () => {
  const { db, ann, as } = setup();
  const id = ops.create(as(ann), { ...movie(8), to: 'Ann' }).id;
  ops.patch(as(ann), id, { rating: 3.7 });
  assert.equal(getEntry(db, id)!.rating, 3.5);
  ops.patch(as(ann), id, { rating: 0 });
  assert.equal(getEntry(db, id)!.rating, 0);
});

test('ratings change only for the people named; off Together, only the owner’s counts', () => {
  const { db, ann, ben, as } = setup();
  const id = ops.create(as(ann), { ...movie(12), watched: ['2026-12-01'] }).id;
  ops.patch(as(ann), id, { ratings: { Ann: 3 } });
  ops.patch(as(ben), id, { ratings: { Ben: 4.5 } });
  assert.deepEqual(getEntry(db, id)!.ratings, { Ann: 3, Ben: 4.5 });
  // Ann's page still shows it on Together, but it's on Ben's list by now.
  const his = ops.create(as(ben), { ...movie(13), to: 'Ben', watched: ['2026-12-01'], rating: 5 }).id;
  ops.patch(as(ann), his, { ratings: { Ann: 3 } });
  ops.patch(as(ann), his, { ratings: { Ann: 3, Ben: 5 }, rating: 0 });
  assert.equal(getEntry(db, his)!.rating, 5);
});

// A phone can keep a page from before 2026-12-23 open for days; it sends whole lists where the page now sends one change.
test('requests from the page before still work: every rating, date and season at once', () => {
  const { db, ann, as } = setup();
  const m = ops.create(as(ann), movie(14)).id;
  ops.patch(as(ann), m, { watched: ['2026-12-01'], wq: false, dropped: '', started: '', ratings: { Ann: 3, Ben: 4 }, rating: 0 });
  assert.deepEqual(getEntry(db, m)!.ratings, { Ann: 3, Ben: 4 });
  ops.patch(as(ann), m, { ratings: { Ann: 0, Ben: 4 }, rating: 0 });
  assert.deepEqual(getEntry(db, m)!.ratings, { Ben: 4 });
  ops.patch(as(ann), m, { watched: [], wq: true });
  assert.ok(getEntry(db, m)!.wq); assert.deepEqual(getEntry(db, m)!.watched, []);
  const x = ops.create(as(ann), { list: 'halloween', title: 'Spooky' }).id;
  ops.patch(as(ann), x, { watched: ['2025-10-31', '2026-10-31'], rating: 4 });
  ops.patch(as(ann), x, { watched: ['2026-10-31'] });
  assert.deepEqual(getEntry(db, x)!.watched, ['2026-10-31']); assert.equal(getEntry(db, x)!.rating, 4);
  const s = ops.create(as(ann), { list: 'shows', title: 'Serial' }).id;
  ops.patch(as(ann), s, { log: { 1: '2026-11-01', 2: '' }, started: '2026-10-01', progress: '', dropped: '', watched: [], wq: false });
  ops.patch(as(ann), s, { log: { 2: '' } });
  assert.deepEqual(getEntry(db, s)!.log, { 2: '' }); assert.equal(getEntry(db, s)!.started, '2026-10-01');
});

// ---------------------------------------------------------------- nobody's record goes missing (second review, 2026-12-23)

const of = (db: any, list: 'movies' | 'shows', who: string) => allLists(db)[list].filter((e) => e.to === (who === 'us' ? '' : who));

test('Move to Together leaves what the other person watched on their own; it joins once we’ve watched it together', () => {
  const { db, ann, ben, as } = setup();
  const his = ops.create(as(ben), { ...movie(30), to: 'Ben', watched: ['2024-05-01'], rating: 5 }).id;
  ops.addComment(as(ben), his, 'seen at the lake');
  const before = getEntry(db, his)!;
  const hers = ops.create(as(ann), { ...movie(30), to: 'Ann' }).id;
  ops.move(as(ann), hers, 'us');
  assert.deepEqual(getEntry(db, his), before);
  const r = ops.patch(as(ann), hers, { watched: ['2026-12-20'], ratings: { Ann: 4 } });
  const t = getEntry(db, hers)!;
  assert.equal(getEntry(db, his), undefined);
  assert.deepEqual(t.ratings, { Ann: 4, Ben: 5 }); assert.equal(t.comments[0].text, 'seen at the lake'); assert.deepEqual(t.watched, ['2026-12-20']);
  ops.undo(db, r.undo);
  assert.deepEqual(getEntry(db, his), before);
});

test('an own copy that goes into Together brings stars, seasons, comments, note, start date and progress', () => {
  const { db, ann, ben, as } = setup();
  const t = ops.create(as(ann), { list: 'shows', title: 'S' }).id;
  ops.patch(as(ann), t, { started: '2026-11-01', log: { 1: '', 2: '2026-11-20' }, note: 'ours', progress: '' });
  ops.addComment(as(ben), t, 'both have this');
  ops.move(as(ann), t, 'Ann');
  const b = of(db, 'shows', 'Ben')[0].id;
  ops.patch(as(ben), b, { log: { 1: '2026-11-10', 2: '2026-11-21', 3: '2026-12-01' }, progress: 'S4 E3', rating: 4, note: 'his' });
  ops.addComment(as(ben), b, 'great finale');
  const r = ops.move(as(ann), t, 'us');
  const e = getEntry(db, t)!;
  assert.equal(allLists(db).shows.length, 1);
  assert.deepEqual(e.log, { 1: '2026-11-10', 2: '2026-11-20', 3: '2026-12-01' });
  assert.equal(e.progress, 'S4 E3'); assert.equal(e.started, '2026-11-01'); assert.equal(e.note, 'ours'); assert.deepEqual(e.ratings, { Ben: 4 });
  assert.deepEqual(e.comments.map((c) => c.text).sort(), ['both have this', 'great finale']);
  ops.undo(db, r.undo);
  assert.equal(getEntry(db, b)!.progress, 'S4 E3'); assert.equal(getEntry(db, b)!.comments.length, 2);
});

test('with an own copy beside the Together title, no move or “Just me” leaves anyone with it twice, or without theirs', () => {
  const { db, ann, ben, as } = setup();
  const make = (n: number) => {
    const own = ops.create(as(ben), { ...movie(n), to: 'Ben', watched: ['2024-05-01'], rating: 5 }).id;
    return { own, t: ops.create(as(ann), movie(n)).id };
  };
  const a = make(31), before = allLists(db).movies;
  assert.throws(() => ops.move(as(ann), a.t, 'Ben'), /already on Ben’s list/);
  assert.throws(() => ops.move(as(ann), a.own, 'Ann'), /already on your list/); // through Together
  assert.deepEqual(allLists(db).movies, before);
  // Ben's watched one goes to Together: one Together title, watched.
  let r = ops.move(as(ben), a.own, 'us');
  assert.deepEqual(allLists(db).movies.map((e) => [e.id, e.to, e.watched, e.ratings]), [[a.own, '', ['2024-05-01'], { Ben: 5 }]]);
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).movies, before);
  // Ben ticks it, just him: both dates. Then the Together one is Ann's.
  r = ops.justMe(as(ben), a.t, 'Ben', { watched: ['2026-12-20'] });
  assert.deepEqual(of(db, 'movies', 'Ben').map((e) => [e.id, e.watched, e.rating]), [[a.own, ['2024-05-01', '2026-12-20'], 5]]);
  assert.deepEqual(of(db, 'movies', 'Ann').map((e) => e.id), [a.t]);
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).movies, before);
  // Ann ticks it, just her: Ben has his already.
  ops.addComment(as(ann), a.t, 'finally');
  r = ops.justMe(as(ann), a.t, 'Ann', { watched: ['2026-12-20'], rating: 3 });
  assert.deepEqual(of(db, 'movies', 'Ben').map((e) => [e.id, e.watched, e.rating, e.comments.length]), [[a.own, ['2024-05-01'], 5, 1]]);
  assert.deepEqual(of(db, 'movies', 'Ann').map((e) => [e.watched, e.rating, e.comments.length]), [[['2026-12-20'], 3, 1]]);
  assert.equal(allLists(db).movies.length, 2);
});

test('“Just me” on a show we were watching: my seasons, start date and comments come along', () => {
  const { db, ann, as } = setup();
  const id = ops.create(as(ann), { list: 'shows', title: 'S' }).id;
  ops.patch(as(ann), id, { started: '2026-11-01', log: { 1: '2026-11-10', 2: '2026-11-20' }, ratings: { Ann: 3, Ben: 2 } });
  ops.addComment(as(ann), id, 'my words');
  const before = allLists(db).shows;
  const r = ops.justMe(as(ann), id, 'Ann', { watched: ['2026-12-20'], rating: 4 });
  const mine = of(db, 'shows', 'Ann')[0], his = of(db, 'shows', 'Ben')[0];
  assert.deepEqual(mine.log, { 1: '2026-11-10', 2: '2026-11-20' }); assert.equal(mine.started, '2026-11-01'); assert.equal(mine.comments[0].text, 'my words');
  assert.deepEqual(mine.watched, ['2026-12-20']); assert.equal(mine.rating, 4);
  assert.deepEqual(his.log, mine.log); assert.deepEqual(his.watched, []); assert.equal(his.rating, 2);
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).shows, before);
});

test('undo right after adding, recommending or “seen it too” takes the new one away again', () => {
  const { db, ann, ben, as } = setup();
  for (const x of [{}, { to: 'Ann' }, { to: 'Ben' }, { watched: ['2026-12-01'] }]) {
    ops.undo(db, ops.create(as(ann), { ...movie(40), ...x }).undo);
    assert.deepEqual(allLists(db).movies, []);
  }
  const his = ops.create(as(ben), { ...movie(41), to: 'Ben', watched: ['2026-05-01'] }).id;
  ops.undo(db, ops.seenToo(as(ann), his, { wq: true }).undo);
  assert.deepEqual(allLists(db).movies.map((e) => e.id), [his]);
});

test('one rating for a title that went to Together meanwhile is mine', () => {
  const { db, ann, ben, as } = setup();
  const id = ops.create(as(ann), { ...movie(42), to: 'Ann' }).id;
  ops.move(as(ben), id, 'us', true);
  ops.patch(as(ann), id, { watched: ['2026-12-20'], rating: 4 });
  assert.deepEqual(getEntry(db, id)!.ratings, { Ann: 4 });
});

test('undo refuses once something else changed on what it would put back', () => {
  const { db, ann, ben, as } = setup();
  const again = /changed since/;
  const cases: [string, (id: number) => string, (id: number) => void][] = [
    ['stars', (id) => ops.patch(as(ann), id, { watched: ['2026-12-21'] }).undo, (id) => ops.patch(as(ben), id, { ratings: { Ben: 5 } })],
    ['comment', (id) => ops.patch(as(ann), id, { watched: ['2026-12-21'] }).undo, (id) => ops.addComment(as(ben), id, 'loved it')],
    ['my list', (id) => ops.patch(as(ann), id, { watched: ['2026-12-21'] }).undo, (id) => ops.move(as(ben), id, 'Ben')],
    ['deleted', (id) => ops.patch(as(ann), id, { watched: ['2026-12-21'] }).undo, (id) => ops.remove(as(ben), id)],
    ['his copy', (id) => { ops.patch(as(ann), id, { watched: ['2026-12-01'] }); return ops.move(as(ann), id, 'Ann').undo; },
      () => ops.patch(as(ben), of(db, 'movies', 'Ben').at(-1)!.id, { rating: 2 })],
    ['added again', (id) => ops.remove(as(ann), id).undo, (id) => ops.create(as(ben), movie(50))],
    // The newest one deleted, so the next one added gets its number.
    ['another title in its place', (id) => ops.remove(as(ann), id).undo, () => ops.create(as(ben), { ...movie(99), watched: ['2026-12-20'] })],
  ];
  for (const [what, mine, his] of cases) {
    for (const e of allLists(db).movies) ops.remove(as(ann), e.id);
    const id = ops.create(as(ann), movie(50)).id, token = mine(id);
    his(id);
    const now = allLists(db).movies;
    assert.throws(() => ops.undo(db, token), again, what);
    assert.deepEqual(allLists(db).movies, now, what);
  }
  // Changes to other titles don't matter.
  const id = ops.create(as(ann), movie(51)).id, other = ops.create(as(ann), movie(52)).id;
  const r = ops.patch(as(ann), id, { watched: ['2026-12-21'] });
  ops.patch(as(ben), other, { watched: ['2026-12-21'] });
  ops.undo(db, r.undo);
  assert.deepEqual(getEntry(db, id)!.watched, []); assert.deepEqual(getEntry(db, other)!.watched, ['2026-12-21']);
});

test('“My list” on a Together title nobody watched yet: it stays to watch on the other person’s own list', () => {
  const { db, ann, ben, as } = setup();
  const id = ops.create(as(ben), movie(60)).id;
  ops.patch(as(ben), id, { note: 'on Nora’s tip', added: '2026-10-01' });
  ops.addComment(as(ben), id, 'must see');
  const before = allLists(db).movies, c = as(ann);
  const r = ops.move(c, id, 'Ann');
  const mine = of(db, 'movies', 'Ann'), his = of(db, 'movies', 'Ben');
  assert.equal(allLists(db).movies.length, 2); assert.equal(mine.length, 1); assert.equal(c.notices.length, 0);
  for (const e of [mine[0], his[0]]) {
    assert.deepEqual([e.note, e.added, e.by, e.watched, e.wq, e.comments.map((x) => x.text)], ['on Nora’s tip', '2026-10-01', 'Ben', [], false, ['must see']]);
  }
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).movies, before);
});

test('“My list” on the other person’s watchlist: theirs stays as it is, and I get my own', () => {
  const { db, ann, ben, as } = setup();
  const his = ops.create(as(ann), { ...movie(61), to: 'Ben' }).id; // Ann recommended it once
  ops.patch(as(ben), his, { note: 'soon' }); ops.addComment(as(ben), his, 'thanks');
  const before = allLists(db).movies;
  const r = ops.move(as(ann), his, 'Ann');
  assert.deepEqual(of(db, 'movies', 'Ben'), before);
  assert.deepEqual(of(db, 'movies', 'Ann').map((e) => [e.from, e.watched, e.wq]), [['Ann', [], false]]);
  assert.throws(() => ops.move(as(ann), his, 'Ann'), /already on your list/);
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).movies, before);
});

test('“My list” on a Together title when someone has their own copy: that one is used, nobody gets two', () => {
  for (const watched of [undefined, ['2026-12-01']]) {
    const { db, ann, ben, as } = setup();
    const hers = ops.create(as(ann), { ...movie(62), to: 'Ann', watched: ['2024-01-01'], rating: 4 }).id;
    const his = ops.create(as(ben), { ...movie(62), to: 'Ben' }).id;
    const t = ops.create(as(ann), movie(62)).id;
    // Put straight in: ticking it would have merged the own copies.
    if (watched) db.prepare('INSERT INTO watch (entry_id, watched_on) VALUES (?, ?)').run(t, watched[0]);
    ops.addComment(as(ben), t, 'popcorn');
    const before = allLists(db).movies;
    const r = ops.move(as(ann), t, 'Ann');
    assert.deepEqual(allLists(db).movies.map((e) => [e.id, e.to, e.watched, e.comments.length]),
      [[hers, 'Ann', ['2024-01-01'], 1], [his, 'Ben', watched ?? [], 1]]);
    ops.undo(db, r.undo);
    assert.deepEqual(allLists(db).movies, before);
  }
});

test('recommending a title nobody watched yet still moves it over', () => {
  const { db, ann, as } = setup();
  for (const to of ['Ann', undefined]) {
    const id = ops.create(as(ann), { ...movie(63), to }).id;
    const r = ops.move(as(ann), id, 'Ben');
    assert.deepEqual(allLists(db).movies.map((e) => [e.id, e.to, e.from]), [[id, 'Ben', 'Ann']]);
    ops.undo(db, r.undo); ops.remove(as(ann), id);
  }
});

test('undo works when a watch added since has taken the old one’s number', () => {
  const { db, ann, ben, as } = setup();
  const a = ops.create(as(ann), { ...movie(64), watched: ['2026-12-01'] }).id, b = ops.create(as(ann), movie(65)).id;
  ops.addComment(as(ann), a, 'one');
  const r = ops.remove(as(ann), a);
  ops.patch(as(ben), b, { watched: ['2026-12-20'] }); ops.addComment(as(ben), b, 'two');
  ops.undo(db, r.undo);
  assert.deepEqual([a, b].map((id) => [getEntry(db, id)!.watched, getEntry(db, id)!.comments.map((c) => c.text)]), [[['2026-12-01'], ['one']], [['2026-12-20'], ['two']]]);
});

test('“I’ve seen it too” on a title that went to Together meanwhile: no second copy, and my stars count', () => {
  const { db, ann, ben, as } = setup();
  const id = ops.create(as(ann), { ...movie(66), to: 'Ann', watched: ['2026-12-01'], rating: 5 }).id;
  ops.move(as(ann), id, 'us');
  const before = allLists(db).movies;
  const r = ops.seenToo(as(ben), id, { watched: ['2026-12-20'], rating: 3 });
  assert.ok(r.already);
  assert.deepEqual(allLists(db).movies.map((e) => [e.id, e.watched, e.ratings]), [[id, ['2026-12-01'], { Ann: 5, Ben: 3 }]]);
  ops.undo(db, r.undo);
  assert.deepEqual(allLists(db).movies, before);
});
