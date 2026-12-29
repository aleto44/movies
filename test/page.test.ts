// The list page itself (web/lists.js) against a real server on an in-memory database: what a tap saves when the other
// person changed the same title a moment ago. No browser: the page's code runs with stand-ins for the few browser
// things it needs, and nothing is drawn.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { openMemory, seedPeople, people, type ListId } from '../src/db.ts';
import { getEntry } from '../src/model.ts';
import * as ops from '../src/ops.ts';
import { makeServer } from '../src/server.ts';

const db = openMemory();
seedPeople(db, [{ name: 'Ann' }, { name: 'Ben' }]);
const [ann, ben] = people(db);
const as = (p: typeof ann) => ({ db, me: p, notices: [] as ops.Notice[] });
const server = makeServer({ db, tmdb: { get() { throw new Error('no TMDB in tests'); } } as any, web: '/nowhere', roku: '' });
let List: any;

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const g = globalThis as any, realFetch = fetch;
  g.fetch = (path: string, o: any = {}) => realFetch(base + path, { ...o, headers: { ...o.headers, cookie: 'who=Ann' } });
  g.HTMLElement = class {};
  g.customElements = { define(name: string, c: unknown) { if (name === 'mv-list') List = c; } };
  g.localStorage = { getItem: () => null, setItem() {} };
  const { store } = await import('../web/store.js' as string);
  await import('../web/lists.js' as string);
  Object.assign(store, { me: { id: ann.id, name: 'Ann' }, people: people(db) });
});
after(() => { server.closeAllConnections(); server.close(); });

// Ann's page showing one title. It keeps the copy it has until look() (a live update) is called.
function page(list: ListId, id: number) {
  const el = new List();
  el.setConfig({ list, theme: list });
  const parts: Record<string, any> = {};
  el.$ = (k: string) => (parts[k] ??= {});
  el.toast = () => {};
  const look = () => { el._items = [getEntry(db, id)]; };
  look();
  return { el, look, tap: (a: string, x?: string) => el.act(a, String(id), x, {}), star: (k: number, who = '') => el.act('wrate', String(k), who),
    mode: (m: string) => el.act('wmode', m), date: async (d: string) => { if (d) el.$('wd').value = d; else await el.act('when', 'none'); await el.act('when', 'save'); } };
}
let n = 0;
const add = (list: ListId, x: Partial<ops.NewEntry> = {}) => ops.create(as(ann), { list, title: `Title ${++n}`, ...x }).id;
const byBen = (id: number, p: ops.Patch) => ops.patch(as(ben), id, p);
const entry = (id: number) => getEntry(db, id)!;

test('my stars leave the other person’s alone, tapped on the card or in the date sheet', async () => {
  const card = add('movies', { watched: ['2026-12-01'] }), p = page('movies', card);
  byBen(card, { ratings: { Ben: 4.5 } });
  await p.tap('prate', '3:Ann');
  assert.deepEqual(entry(card).ratings, { Ann: 3, Ben: 4.5 });

  const sheet = add('movies'), q = page('movies', sheet);
  await q.tap('toggle');
  byBen(sheet, { ratings: { Ben: 4.5 } });
  q.look();
  q.star(3, 'Ann');
  await q.date('2026-12-20');
  assert.deepEqual(entry(sheet).ratings, { Ann: 3, Ben: 4.5 });
  assert.deepEqual(entry(sheet).watched, ['2026-12-20']);
});

test('the date sheet: today unless changed, nothing saved before Save, and “I don’t remember” can be taken back', async () => {
  const id = add('movies'), p = page('movies', id);
  await p.tap('toggle');
  p.star(4, 'Ann');
  await p.el.act('when', 'none'); await p.el.act('when', 'none');
  assert.ok(!entry(id).wq); assert.deepEqual(entry(id).watched, []); assert.deepEqual(entry(id).ratings, {});
  for (const bad of ['', '9999-01-01', '0002-12-25']) {
    p.el.$('wd').value = bad;
    await p.el.act('when', 'save');
    assert.deepEqual(entry(id).watched, [], `“${bad}” saves nothing`);
  }
  p.el.$('wd').value = p.el.today();
  await p.el.act('when', 'save');
  assert.deepEqual(entry(id).watched, [p.el.today()]); assert.deepEqual(entry(id).ratings, { Ann: 4 });

  const other = add('movies'), q = page('movies', other);
  await q.tap('toggle'); await q.el.act('when', 'none'); q.el.$('when').hidden = true; // closed without saving
  await q.tap('toggle'); await q.el.act('when', 'save');
  assert.deepEqual(entry(other).watched, [q.el.today()]);
});

test('switching the date sheet to “Just me” and back forgets the stars tapped before', async () => {
  const id = add('movies'), p = page('movies', id);
  p.el._view = 'Ann';
  await p.tap('toggle');
  p.star(2, 'Ben'); p.mode('me'); p.mode('us'); p.star(3, 'Ann');
  byBen(id, { ratings: { Ben: 5 } });
  await p.date('2026-12-20');
  assert.deepEqual(entry(id).ratings, { Ann: 3, Ben: 5 });
});

test('“Just me” keeps the stars the other person gave while the sheet was open', async () => {
  const id = add('movies'), p = page('movies', id);
  p.el._view = 'Ann';
  await p.tap('toggle');
  p.mode('me');
  byBen(id, { watched: ['2026-12-19'], ratings: { Ben: 5 } });
  await p.date('2026-12-20');
  const e = entry(id);
  assert.equal(e.to, 'Ben'); assert.equal(e.rating, 5); assert.deepEqual(e.watched, ['2026-12-19']);
});

test('a holiday tick, “watched it again” and removing a date keep dates the other person added meanwhile', async () => {
  const id = add('christmas', { watched: ['2024-12-24'] }), p = page('christmas', id), year = String(p.el.season);
  p.el.today = () => `${year}-12-31`;
  await p.tap('toggle');
  byBen(id, { watched: ['2023-12-25', '2024-12-24'] });
  await p.date('');
  assert.deepEqual(entry(id).watched, ['2023-12-25', '2024-12-24', year]);

  p.look();
  await p.tap('again');
  byBen(id, { watched: ['2022-12-25', ...entry(id).watched] });
  await p.date(`${year}-12-02`);
  assert.deepEqual(entry(id).watched, ['2022-12-25', '2023-12-25', '2024-12-24', year, `${year}-12-02`]);

  // Ann's page hasn't heard of 2021 yet.
  p.look();
  byBen(id, { watched: ['2021-12-25', ...entry(id).watched] });
  await p.tap('rmdate', '2022-12-25');
  assert.deepEqual(entry(id).watched, ['2021-12-25', '2023-12-25', '2024-12-24', year, `${year}-12-02`]);
  await p.el.field('date', String(id), '2023-12-25', '2023-12-26');
  assert.deepEqual(entry(id).watched, ['2021-12-25', '2023-12-26', '2024-12-24', year, `${year}-12-02`]);
  await p.tap('unseason');
  assert.deepEqual(entry(id).watched, ['2021-12-25', '2023-12-26', '2024-12-24']);
});

test('finishing, dating or removing a season keeps seasons the other person logged meanwhile', async () => {
  const id = add('shows'), p = page('shows', id);
  byBen(id, { started: '2026-11-01' });
  p.look();
  await p.tap('season');
  byBen(id, { log: { 2: '2026-12-10', 3: '2026-12-15' } });
  await p.date('2026-12-05');
  assert.deepEqual(entry(id).log, { 1: '2026-12-05', 2: '2026-12-10', 3: '2026-12-15' });

  p.look();
  byBen(id, { log: { ...entry(id).log, 4: '2026-12-20' } });
  await p.el.field('sdate', String(id), '1', '2026-12-06');
  await p.tap('rmseason', '2');
  assert.deepEqual(entry(id).log, { 1: '2026-12-06', 3: '2026-12-15', 4: '2026-12-20' });
});

test('a season finished with an old copy open doesn’t undo “finished the whole show”, a start date or a known date', async () => {
  const id = add('shows'), p = page('shows', id);
  await p.tap('season');
  byBen(id, { started: '2026-11-01', watched: ['2026-12-20'], log: { 1: '2026-12-01' } });
  await p.date('');
  const e = entry(id);
  assert.deepEqual(e.watched, ['2026-12-20']); assert.equal(e.started, '2026-11-01'); assert.deepEqual(e.log, { 1: '2026-12-01' });
});

test('“Date not recorded” doesn’t wipe the date the other person just gave', async () => {
  for (const list of ['movies', 'shows'] as const) {
    const id = add(list), p = page(list, id);
    await p.tap('toggle');
    byBen(id, { watched: ['2026-12-20'], started: '2026-11-01' });
    await p.date('');
    assert.deepEqual(entry(id).watched, ['2026-12-20']); assert.equal(entry(id).started, '2026-11-01');
  }
});

test('the buttons still do the plain thing: tick, date, last season finishes the show, clear stars', async () => {
  const m = add('movies'), p = page('movies', m);
  await p.tap('toggle'); await p.date('');
  assert.ok(entry(m).wq);
  p.look();
  await p.el.field('date', String(m), '', '2026-12-11');
  assert.deepEqual(entry(m).watched, ['2026-12-11']); assert.ok(!entry(m).wq);
  p.look();
  await p.el.field('date', String(m), '', '2026-12-12');
  assert.deepEqual(entry(m).watched, ['2026-12-12'], 'a movie keeps one date');
  for (const want of [{ Ben: 1 }, { Ben: 0.5 }, {}]) { p.look(); await p.tap('prate', '1:Ben'); assert.deepEqual(entry(m).ratings, want); }

  const s = add('shows'), q = page('shows', s);
  ops.patch(as(ann), s, { seasons: 2 });
  for (const d of ['2026-12-01', '2026-12-08']) { q.look(); await q.tap('season'); await q.date(d); }
  const e = entry(s);
  assert.equal(e.started, '2026-12-01'); assert.deepEqual(e.log, { 1: '2026-12-01', 2: '2026-12-08' }); assert.deepEqual(e.watched, ['2026-12-08']);
});

test('a holiday tick without a date adds nothing when the other person just gave this season’s date', async () => {
  for (const list of ['christmas', 'halloween'] as const) {
    const id = add(list, { watched: ['2020-12-24'] }), p = page(list, id), day = list === 'christmas' ? `${p.el.season + 1}-01-02` : `${p.el.season}-10-30`;
    await p.tap('toggle');
    byBen(id, { watchedAdd: [day] });
    p.star(4);
    await p.date('');
    assert.deepEqual(entry(id).watched, ['2020-12-24', day]); assert.equal(entry(id).rating, 4);
    // "Watched it again", day not known: that one does count.
    p.look();
    await p.tap('again'); await p.date('');
    assert.equal(entry(id).watched.length, 3);
  }
});

test('stars on someone’s own title stay theirs when it goes to Together meanwhile', async () => {
  const id = add('movies', { to: 'Ben', watched: ['2026-12-01'] }), p = page('movies', id);
  ops.move(as(ben), id, 'us');
  await p.tap('rate', '4');
  assert.deepEqual(entry(id).ratings, { Ben: 4 });
});

test('Undo says so when the other person changed it meanwhile, and leaves it alone', async () => {
  const id = add('movies'), p = page('movies', id), said: string[] = [];
  p.el.toast = (m: string) => said.push(m); p.el.hideToast = () => {};
  await p.tap('toggle'); await p.date('2026-12-20');
  byBen(id, { ratings: { Ben: 5 } });
  await p.el.undo();
  assert.match(said.at(-1)!, /^Couldn’t undo: .*changed since/);
  assert.deepEqual(entry(id).ratings, { Ben: 5 }); assert.deepEqual(entry(id).watched, ['2026-12-20']);
});

test('a finished show with a new season: a tap puts it back to watching, with the seasons we saw and when', async () => {
  const id = add('shows', { watched: ['2026-05-05'] }), title = entry(id).titleId;
  ops.patch(as(ann), id, { seasons: 3, logSet: { 1: '2026-01-01' } });
  db.prepare('UPDATE title SET seasons = 4, tmdb_seasons = 4 WHERE id = ?').run(title);
  const p = page('shows', id), list = () => p.el.showsHTML(p.el.model()).join('');
  for (const k of ['_views', '_open', '_people']) p.el[k] ??= k === '_open' ? new Set() : ['Ann', 'Ben'];
  assert.match(p.el.itemHTML(p.el.model()[0]), /3 seasons<\/span>.*Season 4 is out/);
  assert.match(list(), /New season out/);
  p.el.hideToast = () => {};
  await p.tap('leave'); p.look();
  assert.doesNotMatch(list(), /New season out|is out/);
  await p.el.undo(); p.look();
  await p.tap('next'); p.look();
  assert.deepEqual([entry(id).log, entry(id).watched, entry(id).seasons], [{ 1: '2026-01-01', 2: '', 3: '2026-05-05' }, [], 4]);
  assert.match(list(), /Watching now/);
  await p.tap('season'); await p.date('2026-12-20'); p.look();
  assert.deepEqual([entry(id).watched, entry(id).seasons, entry(id).newSeasons], [['2026-12-20'], 4, 0]);
});
