import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openMemory, seedPeople, people, everyone } from '../src/db.ts';
import { allLists } from '../src/model.ts';
import * as ops from '../src/ops.ts';
import * as household from '../src/people.ts';

function setup() {
  const db = openMemory();
  seedPeople(db, [{ name: 'Ann', login: 'ann@example.com' }, { name: 'Ben', login: 'ben@example.com' }]);
  return db;
}

test('people.json only seeds an empty database', () => {
  const db = setup();
  assert.equal(seedPeople(db, [{ name: 'Zed' }]), false);
  assert.deepEqual(people(db).map((p) => p.name), ['Ann', 'Ben']);
});

test('add, rename, recolour; names are unique and not words the app uses', () => {
  const db = setup();
  const id = household.add(db, { name: '  Cal ' });
  const cal = people(db).find((p) => p.id === id)!;
  assert.equal(cal.name, 'Cal');
  assert.ok(!people(db).filter((p) => p.id !== id).some((p) => p.color === cal.color), 'a colour nobody has');
  assert.throws(() => household.add(db, { name: 'ann' }), /already/);
  assert.throws(() => household.add(db, { name: 'Together' }), /word the app uses/);
  household.update(db, id, { name: 'Callie', color: '#123456' });
  assert.deepEqual({ ...people(db).find((p) => p.id === id) }, { id, name: 'Callie', login: null, color: '#123456' });
  assert.throws(() => household.update(db, id, { login: 'ANN@example.com' }), /already Ann’s/);
});

test('removing: someone with history is hidden (and can come back); someone new is deleted', () => {
  const db = setup();
  const [ann, ben] = people(db);
  const c = { db, me: ann, notices: [] as ops.Notice[] };
  ops.create(c, { list: 'movies', title: 'Film 1', to: 'Ben' });
  assert.deepEqual(household.remove(db, ben.id), { hidden: true });
  assert.deepEqual(people(db).map((p) => p.name), ['Ann']);
  assert.equal(allLists(db).movies.length, 0, 'their list is out of sight');
  assert.equal(everyone(db).find((p) => p.id === ben.id)!.login, null, 'their login is freed');
  assert.throws(() => household.remove(db, ann.id), /at least one/);
  household.restore(db, ben.id);
  assert.equal(allLists(db).movies.length, 1);
  const id = household.add(db, { name: 'Oops' });
  assert.deepEqual(household.remove(db, id), { hidden: false });
  assert.ok(!everyone(db).some((p) => p.id === id));
});

test('a new Tailscale account claims someone without a login, or adds a new person', () => {
  const db = setup();
  const id = household.add(db, { name: 'Cal' });
  household.claim(db, 'cal@example.com', { id });
  assert.equal(people(db).find((p) => p.id === id)!.login, 'cal@example.com');
  assert.throws(() => household.claim(db, 'x@example.com', { id: people(db)[0].id }), /already linked/);
  household.claim(db, 'dee@example.com', { name: 'Dee' });
  assert.equal(people(db).find((p) => p.name === 'Dee')!.login, 'dee@example.com');
  assert.throws(() => household.claim(db, 'dee@example.com', { name: 'Dee2' }), /already someone/);
});
