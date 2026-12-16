// Phone notifications (Web Push), straight from this app; no Home Assistant in between. On an iPhone they need
// the app added to the Home Screen first (Safari's Share, Add to Home Screen), then "Turn on notifications".
import webpush from 'web-push';
import type { DB } from './db.ts';
import { getSetting, setSetting } from './db.ts';
import type { Notice } from './ops.ts';

interface Keys { publicKey: string; privateKey: string }

export function vapidKeys(db: DB): Keys {
  let k = getSetting<Keys>(db, 'vapid');
  if (!k) {
    k = webpush.generateVAPIDKeys();
    setSetting(db, 'vapid', k);
  }
  return k;
}

export function subscribe(db: DB, personId: number, sub: { endpoint: string; keys: { p256dh: string; auth: string } }): void {
  if (!/^https:\/\//.test(sub?.endpoint || '') || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('bad subscription');
  db.prepare(`INSERT INTO push_sub (endpoint, person_id, data, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (endpoint) DO UPDATE SET person_id = excluded.person_id, data = excluded.data`)
    .run(sub.endpoint, personId, JSON.stringify(sub), new Date().toISOString());
}

export function unsubscribe(db: DB, endpoint: string): void {
  db.prepare('DELETE FROM push_sub WHERE endpoint = ?').run(endpoint);
}

export async function send(db: DB, notices: Notice[]): Promise<void> {
  if (!notices.length) return;
  const keys = vapidKeys(db);
  const vapidDetails = { subject: 'mailto:movies@localhost.invalid', publicKey: keys.publicKey, privateKey: keys.privateKey };
  for (const n of notices) {
    const subs = db.prepare('SELECT endpoint, data FROM push_sub WHERE person_id = ?').all(n.to) as { endpoint: string; data: string }[];
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification(JSON.parse(s.data), JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: `movies-${n.url}` }),
          { TTL: 24 * 3600, urgency: 'normal', vapidDetails });
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) unsubscribe(db, s.endpoint); // the phone dropped it
        else console.warn(`push failed (${code ?? (e as Error).message})`);
      }
    }));
  }
}
