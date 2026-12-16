// movies serve | backup PATH | import-ha FILE | import-picker FILE NAME | refresh-details | people
import { readFileSync } from 'node:fs';
import { open, backup, syncPeople, people } from './db.ts';
import { makeServer } from './server.ts';
import { Tmdb, refreshDetails } from './tmdb.ts';
import { importHa, importPicker } from './import-ha.ts';

const DATA = process.env.MOVIES_DATA || '/data';
const CACHE = process.env.MOVIES_CACHE || '/cache';
const KEY = process.env.TMDB_KEY_FILE || '/secrets/tmdb_key';
const PEOPLE = process.env.MOVIES_PEOPLE || '/config/people.json';
const WEB = process.env.MOVIES_WEB || new URL('../web', import.meta.url).pathname;

const [cmd = 'serve', ...args] = process.argv.slice(2);
const db = open(DATA);
try { syncPeople(db, JSON.parse(readFileSync(PEOPLE, 'utf8'))); } catch (e) { console.warn(`people.json: ${(e as Error).message}`); }
const tmdb = new Tmdb(KEY, `${CACHE}/posters`);

if (cmd === 'serve') {
  const port = +(args[args.indexOf('--port') + 1] || 8795);
  makeServer({ db, tmdb, web: WEB, roku: process.env.ROKU_HOST || '' }).listen(port, () => console.log(`movies on :${port}`));
} else if (cmd === 'backup') {
  if (!args[0]) throw new Error('backup PATH');
  backup(db, args[0]);
  console.log(`backed up to ${args[0]}`);
} else if (cmd === 'import-ha') {
  const r = importHa(db, JSON.parse(readFileSync(args[0], 'utf8')));
  console.log(JSON.stringify(r));
} else if (cmd === 'import-picker') {
  // The earlier stand-alone "Seen it" picker's database: its TMDB cache, and one person's batches and answers.
  const { DatabaseSync } = await import('node:sqlite');
  const old = new DatabaseSync(args[0], { readOnly: true });
  const person = people(db).find((p) => p.name === args[1]);
  if (!person) throw new Error(`who is ${args[1]}?`);
  const r = importPicker(db, old, person.id);
  console.log(JSON.stringify(r));
} else if (cmd === 'refresh-details') {
  const ids = (db.prepare('SELECT id FROM title WHERE tmdb_id IS NOT NULL').all() as { id: number }[]).map((r) => r.id);
  console.log(`refreshed ${await refreshDetails(db, tmdb, ids, 5000)}`);
} else if (cmd === 'people') {
  console.log(people(db).map((p) => `${p.id} ${p.name} ${p.login ? '(Tailscale login set)' : '(no login)'}`).join('\n'));
} else {
  console.error('movies serve | backup PATH | import-ha FILE | import-picker FILE NAME | refresh-details | people');
  process.exit(2);
}
