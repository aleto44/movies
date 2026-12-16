// Tapping a streaming logo opens that app on the living-room Roku TV, talking to the TV directly (Roku's External
// Control Protocol on the home network, port 8060) instead of through Home Assistant. It opens the app, not the
// title: Roku can't deep-link without each app's own content ids.
import { norm } from './tmdb.ts';

// A service's key (canon()) -> the same key for a Roku app's name. Stores open their app.
const APP_ALIAS: Record<string, string> = { 'amazon video': 'prime video', 'amazon prime video free': 'prime video', 'apple tv store': 'apple tv',
  'fandango at home': 'fandango', 'spectrum on demand': 'spectrum tv', 'fandango at home free': 'fandango', 'amc plus': 'amc',
  'youtube free': 'youtube', hoopla: 'hoopla digital', plex: 'plex', tubi: 'tubi' };
const appKey = (t: string) => norm(String(t || '').replace(/\+/g, ' plus ')).replace(/\s+(premium plus|premium|essential|kids)$/, '');
const loose = (k: string) => k.replace(/\s+(tv|digital|app)$/, '');

async function ecp(host: string, path: string, method = 'GET'): Promise<string> {
  const r = await fetch(`http://${host}:8060${path}`, { method, signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`TV said ${r.status}`);
  return r.text();
}

export function matchApp(apps: { id: string; name: string }[], canonKey: string, name: string) {
  const want = APP_ALIAS[canonKey] || canonKey || appKey(name);
  const list = apps.map((a) => ({ ...a, k: appKey(a.name), b: loose(appKey(a.name.split(' - ')[0])) }));
  return list.find((a) => a.k === want) || list.find((a) => a.b === want) || list.find((a) => a.b === loose(want));
}

export async function openApp(host: string, canonKey: string, name: string): Promise<string> {
  if (!host) return 'No TV set up';
  let info: string;
  try { info = await ecp(host, '/query/device-info'); } catch { return 'Turn the TV on first (it isn’t answering)'; }
  const power = info.match(/<power-mode>([^<]*)<\/power-mode>/)?.[1] || '';
  if (power && power !== 'PowerOn') return 'Turn the TV on first';
  const xml = await ecp(host, '/query/apps');
  const apps = [...xml.matchAll(/<app id="([^"]+)"[^>]*>([^<]*)<\/app>/g)].map((m) => ({ id: m[1], name: decode(m[2]) }));
  const app = matchApp(apps, canonKey, name);
  if (!app) return `${name} isn’t on the Roku`;
  const active = await ecp(host, '/query/active-app').catch(() => '');
  if (active.includes(`id="${app.id}"`)) return `${app.name} is already open`;
  await ecp(host, `/launch/${encodeURIComponent(app.id)}`, 'POST');
  return `Opening ${app.name} on the TV`;
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
