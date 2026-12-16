// Managing the household in Settings: add someone, rename, recolour, link a Tailscale login, remove (and bring back).
// No permissions: it's a closed network, anyone can change anyone.
import type { DB } from './db.ts';
import { tx, everyone, addPerson, COLORS } from './db.ts';
import { Bad } from './ops.ts';

const RESERVED = new Set(['us', 'together', 'compare', 'everyone']);   // words the app uses for views

function cleanName(db: DB, raw: unknown, id?: number): string {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Bad('A name, please');
  if (name.length > 24) throw new Bad('That name is too long (24 letters at most)');
  if (RESERVED.has(name.toLowerCase())) throw new Bad(`“${name}” is a word the app uses; pick another name`);
  const clash = everyone(db).find((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new Bad(clash.hidden ? `${clash.name} was removed earlier: bring them back instead` : `There’s already a ${clash.name}`);
  return name;
}
function cleanColor(raw: unknown): string {
  const c = String(raw ?? '').trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(c)) throw new Bad('Pick a colour');
  return c;
}
function cleanLogin(db: DB, raw: unknown, id: number): string | null {
  const login = String(raw ?? '').trim().toLowerCase();
  if (!login) return null;
  if (login.length > 200 || /\s/.test(login)) throw new Bad('That doesn’t look like a Tailscale login');
  const clash = everyone(db).find((p) => p.id !== id && p.login === login);
  if (clash) throw new Bad(`That login is already ${clash.name}’s`);
  return login;
}

export function add(db: DB, b: { name?: unknown; color?: unknown; login?: unknown }): number {
  return tx(db, () => {
    const name = cleanName(db, b.name);
    const id = addPerson(db, { name, color: b.color ? cleanColor(b.color) : undefined });
    if (b.login) db.prepare('UPDATE person SET login = ? WHERE id = ?').run(cleanLogin(db, b.login, id), id);
    return id;
  });
}

export function update(db: DB, id: number, b: { name?: unknown; color?: unknown; login?: unknown }): void {
  tx(db, () => {
    const p = everyone(db).find((x) => x.id === id && !x.hidden);
    if (!p) throw new Bad('Who?');
    if (b.name !== undefined) db.prepare('UPDATE person SET name = ? WHERE id = ?').run(cleanName(db, b.name, id), id);
    if (b.color !== undefined) db.prepare('UPDATE person SET color = ? WHERE id = ?').run(cleanColor(b.color), id);
    if (b.login !== undefined) db.prepare('UPDATE person SET login = ? WHERE id = ?').run(cleanLogin(db, b.login, id), id);
  });
}

// Someone with history (lists, ratings, comments, Discover answers) is hidden, not deleted, so nothing is lost and they
// can be brought back; someone added by mistake is simply deleted. Their login is freed either way.
export function remove(db: DB, id: number): { hidden: boolean } {
  return tx(db, () => {
    const all = everyone(db);
    const p = all.find((x) => x.id === id && !x.hidden);
    if (!p) throw new Bad('Who?');
    if (all.filter((x) => !x.hidden).length <= 1) throw new Bad('There has to be at least one person');
    const any = (sql: string, ...args: number[]) => !!db.prepare(sql).get(...args);
    const history = any('SELECT 1 FROM entry WHERE owner_id = ? OR recommended_by = ? OR added_by = ? LIMIT 1', id, id, id)
      || any('SELECT 1 FROM rating WHERE person_id = ? LIMIT 1', id) || any('SELECT 1 FROM comment WHERE person_id = ? LIMIT 1', id)
      || any('SELECT 1 FROM discover_mark WHERE person_id = ? LIMIT 1', id);
    if (history) {
      db.prepare('UPDATE person SET hidden = 1, login = NULL WHERE id = ?').run(id);
      db.prepare('DELETE FROM push_sub WHERE person_id = ?').run(id);
      return { hidden: true };
    }
    db.prepare('DELETE FROM person WHERE id = ?').run(id);
    return { hidden: false };
  });
}

export function restore(db: DB, id: number): void {
  tx(db, () => {
    const p = everyone(db).find((x) => x.id === id && x.hidden);
    if (!p) throw new Bad('Who?');
    const taken = new Set(everyone(db).filter((x) => !x.hidden).map((x) => x.color));
    const color = taken.has(p.color) ? COLORS.find((c) => !taken.has(c)) || p.color : p.color;
    db.prepare('UPDATE person SET hidden = 0, color = ? WHERE id = ?').run(color, id);
  });
}

// A phone signed in to a Tailscale account the app doesn't know yet: "I'm <someone without a login>" or "I'm new".
export function claim(db: DB, login: string, b: { id?: unknown; name?: unknown }): void {
  tx(db, () => {
    if (everyone(db).some((p) => p.login === login)) throw new Bad('This Tailscale account is already someone');
    if (b.id != null) {
      const p = everyone(db).find((x) => x.id === Number(b.id) && !x.hidden);
      if (!p) throw new Bad('Who?');
      if (p.login) throw new Bad(`${p.name} is already linked to another Tailscale account; unlink it in Settings first`);
      db.prepare('UPDATE person SET login = ? WHERE id = ?').run(login, p.id);
    } else {
      const id = addPerson(db, { name: cleanName(db, b.name) });
      db.prepare('UPDATE person SET login = ? WHERE id = ?').run(login, id);
    }
  });
}
