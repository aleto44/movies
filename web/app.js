// The page: a top bar with the everyday lists (Movies, Shows, and a holiday list in its season), a sidebar with
// everything (holiday lists, Discover, People, Settings), who's using it, notifications. Pages have addresses
// (#/movies, #/discover/shows, …) so the phone's back button works.
import { store, api, refresh, live } from './store.js';
import './lists.js';
import './discover.js';
import './settings.js';

// The holiday traditions are their own lists (every year's watches, one shared rating); in season one gets a dot and a
// place in the top bar.
const [, MONTH, DAY] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()).split('-').map(Number);
const inSeason = { christmas: (MONTH === 11 && DAY >= 15) || MONTH === 12 || (MONTH === 1 && DAY <= 6), halloween: (MONTH === 9 && DAY >= 15) || MONTH === 10 };
const PAGES = {
  movies: { label: 'Movies', icon: '🎬', make: () => list('movies') },
  shows: { label: 'Shows', icon: '📺', make: () => list('shows') },
  christmas: { label: 'Christmas', icon: '🎄', make: () => list('christmas') },
  halloween: { label: 'Halloween', icon: '🎃', make: () => list('halloween') },
  'discover/movies': { label: 'Movies I’ve seen', icon: '🍿', make: () => discover('movie') },
  'discover/shows': { label: 'Shows I’ve seen', icon: '🛋️', make: () => discover('tv') },
  people: { label: 'People', icon: '👥', make: () => { const el = document.createElement('mv-people'); el.setConfig({}); return el; } },
  settings: { label: 'Settings', icon: '⚙️', make: () => document.createElement('mv-settings') },
};
function list(id) { const el = document.createElement('mv-list'); el.setConfig({ list: id, theme: id }); return el; }
function discover(kind) { const el = document.createElement('mv-discover'); el.setConfig({ kind }); return el; }
const TOP = ['movies', 'shows', ...Object.keys(inSeason).filter((k) => inSeason[k])];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = (n) => [...String(n || '?')][0].toUpperCase();
const els = {};
let current = '';
const wide = matchMedia('(min-width: 1000px)');

// ---------------------------------------------------------------- pages
function show(id) {
  if (!PAGES[id]) id = 'movies';
  if (location.hash !== `#/${id}`) history.replaceState(null, '', `#/${id}`);
  current = id;
  try { localStorage.setItem('mv-route', id); } catch (e) { /* private mode */ }
  if (!els[id]) { els[id] = PAGES[id].make(); $('#main').append(els[id]); }
  for (const [k, el] of Object.entries(els)) el.hidden = k !== id;
  els[id].shown?.(); // pages don't redraw while hidden
  drawTop(); drawSide();
  window.scrollTo(0, 0);
  return els[id];
}
export function go(id) {
  closeDrawer();
  if (id === current) { window.scrollTo({ top: 0, behavior: 'smooth' }); return els[id]; }
  history.pushState(null, '', `#/${id}`);
  return show(id);
}
window.mvGo = go;
const routeFromHash = () => decodeURIComponent(location.hash.replace(/^#\/?/, ''));
window.addEventListener('popstate', () => { closeDrawer(); show(routeFromHash()); });

function drawTop() {
  // The everyday lists stay one tap away from every page (the other pages have their own headings).
  $('#top').innerHTML = `<button class="ib" id="menu" title="Menu" aria-label="Menu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
    <div class="seg">${TOP.map((k) => `<button data-go="${k}" class="${k === current ? 'on' : ''}">${PAGES[k].icon} ${PAGES[k].label}</button>`).join('')}</div>
    <button class="ib" id="bell" hidden title="Notifications">🔔</button>`;
  updateBell();
}
function drawSide() {
  const me = store.me || {};
  // Still to watch, on Together or my own list: a quiet count beside Movies and Shows.
  const count = (l) => {
    const n = (store.lists?.[l] || []).filter((i) => (!i.to || i.to === me.name) && !i.dropped && !i.watched?.length && !i.wq).length;
    return n ? `<span class="ct">${n}</span>` : '';
  };
  const dot = (l) => (inSeason[l] ? '<span class="dot" title="In season"></span>' : '');
  const item = (id, extra = '') => `<a class="nav ${id === current ? 'on' : ''}" href="#/${id}" data-go="${id}" title="${esc(PAGES[id].label)}"><span class="ic">${PAGES[id].icon}</span><span class="lb">${esc(PAGES[id].label)}</span>${extra}</a>`;
  $('#side').innerHTML = `<div class="sh"><span class="logo">🍿</span><b>Movies</b><button class="ib" id="fold" title="Fold the menu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></button></div>
    <button class="me" data-go="settings" title="${esc(me.name)}"><span class="av" style="--c:${esc(me.color)}">${esc(initial(me.name))}</span><span>You’re <b>${esc(me.name)}</b></span></button>
    <div class="grp">Lists</div>${item('movies', count('movies'))}${item('shows', count('shows'))}${item('christmas', dot('christmas'))}${item('halloween', dot('halloween'))}
    <div class="grp">Discover</div>${item('discover/movies')}${item('discover/shows')}
    <div class="grp">Us</div>${item('people')}
    <div class="side-foot">${item('settings')}</div>`;
  $('#fold svg').style.transform = document.body.classList.contains('folded') ? 'rotate(180deg)' : '';
}

// ---------------------------------------------------------------- the drawer (phones) / folding (wide screens)
function openDrawer() { document.body.classList.add('drawer'); }
function closeDrawer() { document.body.classList.remove('drawer'); }
function fold(on) {
  document.body.classList.toggle('folded', on);
  try { localStorage.setItem('mv-folded', on ? '1' : ''); } catch (e) { /* */ }
  drawSide();
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-go], #menu, #fold, #bell, #scrim');
  if (!t) return;
  if (t.dataset.go) { e.preventDefault(); go(t.dataset.go); return; }
  if (t.id === 'menu') openDrawer();
  if (t.id === 'scrim') closeDrawer();
  if (t.id === 'fold') fold(!document.body.classList.contains('folded'));
  if (t.id === 'bell') bell();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
// Swipe in from the left edge to open, swipe left to close.
let sx = null, sy = 0, from = '';
document.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  sx = null;
  if (wide.matches) return;
  if (document.body.classList.contains('drawer')) from = 'open';
  else if (t.clientX < 24) from = 'edge';
  else return;
  sx = t.clientX; sy = t.clientY;
}, { passive: true });
document.addEventListener('touchend', (e) => {
  if (sx == null) return;
  const t = e.changedTouches[0], dx = t.clientX - sx, dy = Math.abs(t.clientY - sy);
  if (from === 'edge' && dx > 50 && dy < 60) openDrawer();
  if (from === 'open' && dx < -50 && dy < 60) closeDrawer();
  sx = null;
}, { passive: true });

// A link from a notification: /?list=movies&view=Sam&e=123&open=1
function follow(url) {
  const q = new URL(url, location.href).searchParams;
  const l = q.get('list') || 'movies';
  history.replaceState(null, '', `/#/${current || 'movies'}`);
  const el = go(PAGES[l] ? l : 'movies');
  if (q.get('view') && el.setView) el.setView(q.get('view'));
  const e = q.get('e');
  if (e && el.highlight) setTimeout(() => (q.get('open') ? el.openItem(e) : el.highlight(e)), 50);
}

// Someone added, renamed, recoloured or removed in Settings: rebuild the pages that were made with the old names.
let roster = '';
function peopleChanged() {
  const sig = JSON.stringify(store.people.map((p) => [p.id, p.name, p.color]));
  if (sig === roster) { if (current) drawSide(); return; }
  const first = !roster; roster = sig;
  const mine = store.people.find((p) => p.id === store.me?.id);
  if (mine) store.me = { ...store.me, name: mine.name, color: mine.color };
  document.documentElement.style.setProperty('--me', store.me?.color || '#ec4899');
  if (first || !current) return;
  for (const [k, el] of Object.entries(els)) { if (k !== 'settings') { el.remove(); delete els[k]; } }
  show(current);
}

// ---------------------------------------------------------------- notifications (Web Push)
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const ios = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
export async function pushState() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return ios() && !standalone() ? 'install' : 'none';
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}
window.mvPushState = pushState;
async function updateBell() {
  const s = await pushState().catch(() => 'none');
  const b = $('#bell'); if (!b) return;
  b.hidden = s === 'none';
  b.classList.toggle('on', s === 'on');
  b.title = s === 'on' ? 'Notifications are on' : 'Turn on notifications';
}
function b64(s) {
  const p = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
}
async function bell() {
  const state = await pushState().catch(() => 'none');
  const sheet = $('#notify');
  const say = (html) => { $('#nbody').innerHTML = html; sheet.hidden = false; };
  if (state === 'none') return say('<p>This browser can’t do notifications.</p>');
  if (state === 'install') return say(`<p>On an iPhone, notifications need the app on your Home Screen first:</p><ol><li>Tap Safari’s <b>Share</b> button</li><li><b>Add to Home Screen</b></li><li>Open <b>Movies</b> from the Home Screen and tap 🔔 again</li></ol>`);
  if (state === 'on') {
    return say(`<p>Notifications are on for this phone. You’ll hear about recommendations to you, comments, and when you all want the same thing.</p>
      <div class="acts"><button class="b" id="ntest">Send a test</button><button class="b" id="noff">Turn off</button></div>`);
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return say('<p>Notifications are blocked for this site. Allow them in the browser’s site settings, then tap 🔔 again.</p>');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(store.vapid) });
    await api('POST', '/api/push/subscribe', { sub: sub.toJSON() });
    await api('POST', '/api/push/test', {});
    say('<p>Done: notifications are on. A test one is on its way.</p>');
  } catch (e) { say(`<p>Couldn’t turn them on: ${esc(e.message || e)}</p>`); }
  updateBell(); store.emit();
}
window.mvBell = bell;
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button'); if (!t) return;
  if (t.id === 'ntest') { await api('POST', '/api/push/test', {}).catch(() => {}); $('#nbody').innerHTML = '<p>Sent. It should arrive in a few seconds.</p>'; }
  if (t.id === 'noff') {
    const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    $('#notify').hidden = true; updateBell(); store.emit();
  }
  if (t.id === 'nx') $('#notify').hidden = true;
});

// ---------------------------------------------------------------- who's this?
// A phone whose Tailscale account the app doesn't know yet (or a browser on the server itself, without Tailscale):
// pick who you are, or add yourself.
function whoPage(me) {
  const free = me.tailscale ? me.people.filter((p) => !p.login) : me.people;
  $('#main').innerHTML = `<div class="who"><h2>Who’s this?</h2>
    ${me.tailscale ? `<p>This phone is signed in to Tailscale as <b>${esc(me.login)}</b>, which the app hasn’t met yet.</p>` : ''}
    ${free.map((p) => `<button class="b p" data-who="${p.id}">I’m ${esc(p.name)}</button>`).join('')}
    <div class="or">${free.length ? 'Someone new?' : 'Add yourself:'}</div>
    <form id="newp" class="acts" style="justify-content:center"><input id="nn" placeholder="Your name" maxlength="24" autocomplete="given-name"><button class="b p">I’m new</button></form>
    <p id="werr" style="color:#f87171"></p></div>`;
  const send = async (b) => { try { await api('POST', '/api/whoami', b); location.reload(); } catch (e) { $('#werr').textContent = e.message; } };
  $('#main').addEventListener('click', (e) => { const w = e.target.closest('[data-who]'); if (w) send({ id: +w.dataset.who }); });
  $('#newp').addEventListener('submit', (e) => { e.preventDefault(); send({ name: $('#nn').value }); });
}

// ---------------------------------------------------------------- start
async function start() {
  const me = await api('GET', '/api/me');
  Object.assign(store, { me: me.me, people: me.people, vapid: me.vapid, tailscale: me.tailscale });
  if (!me.me) return whoPage(me);
  try { if (localStorage.getItem('mv-folded')) document.body.classList.add('folded'); } catch (e) { /* */ }
  peopleChanged();
  store.on(peopleChanged);
  await refresh();
  live((ok) => document.body.classList.toggle('offline', !ok));
  let route = routeFromHash();
  if (!PAGES[route]) {
    try {
      // The last page, or where the older tab layout was.
      route = localStorage.getItem('mv-route') || '';
      if (!route) { const t = localStorage.getItem('mv-tab'); route = t === 'movies' ? localStorage.getItem('mv-section') || 'movies' : t === 'discover' ? 'discover/movies' : t || 'movies'; }
    } catch (e) { route = 'movies'; }
  }
  show(route);
  if (location.search) follow(location.href);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then(() => updateBell()).catch(() => {});
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'open') follow(e.data.url); });
  }
}
start().catch((e) => { $('#main').innerHTML = `<div class="who"><h2>Couldn’t load</h2><p>${esc(e.message || e)}</p><button class="b p" onclick="location.reload()">Try again</button></div>`; });
