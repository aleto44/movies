// The app's data on the phone: everything from GET /api/state, refreshed whenever the server says something changed
// (server-sent events from /api/events), so both phones always show the same lists.
export const store = {
  me: null, people: [], removed: [], lists: {}, ours: [], v: 0, vapid: '', tailscale: false,
  subs: new Set(),
  on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); },
  emit() { for (const f of this.subs) { try { f(); } catch (e) { console.error(e); } } },
};

export async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let j = {};
  try { j = await r.json(); } catch (e) { /* not JSON */ }
  if (!r.ok) throw new Error(j.error || `the server said ${r.status}`);
  return j;
}

let loading = null, again = false;
export function refresh() {
  if (loading) { again = true; return loading; }
  loading = (async () => {
    do {
      again = false;
      const s = await api('GET', '/api/state');
      store.lists = s.lists; store.ours = s.ours || []; store.v = s.v;
      if (s.people) { store.people = s.people; store.removed = s.removed || []; }
      store.emit();
    } while (again);
  })().finally(() => { loading = null; });
  return loading;
}

export function live(onState) {
  let es;
  const connect = () => {
    es = new EventSource('/api/events');
    es.onopen = () => onState?.(true);
    es.onmessage = (e) => { if (+e.data !== store.v) refresh().catch(() => {}); };
    es.onerror = () => onState?.(false); // EventSource reconnects by itself
  };
  connect();
  // Phones freeze background tabs: catch up when the app comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (es.readyState === 2) connect();
    refresh().catch(() => {});
  });
}
