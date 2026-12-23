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

test('“My list” on a show in progress, dropped, or rated: the others keep theirs; one not touched yet moves over whole', () => {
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
  ops.move(as(ann), show('Untouched', {}), 'Ann');
  assert.equal(his('Untouched'), undefined);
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
