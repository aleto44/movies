// The page: tabs (Movies, Shows, Discover, People), who's using it, notifications.
import { store, api, refresh, live } from './store.js';
import './lists.js';
import './discover.js';

const TABS = [
  { id: 'movies', label: 'Movies', icon: '🎬' },
  { id: 'shows', label: 'Shows', icon: '📺' },
  { id: 'discover', label: 'Discover', icon: '✨' },
  { id: 'people', label: 'People', icon: '👥' },
];
// The Movies tab's sections: all movies, and the two holiday traditions (their own lists: every year's watches, one
// shared rating). The one whose season it is gets a dot.
const SECTIONS = [
  { id: 'movies', label: 'All movies', icon: '🎬' },
  { id: 'christmas', label: 'Christmas', icon: '🎄', season: (m, d) => (m === 11 && d >= 15) || m === 12 || (m === 1 && d <= 6) },
  { id: 'halloween', label: 'Halloween', icon: '🎃', season: (m, d) => (m === 9 && d >= 15) || m === 10 },
];
const $ = (s) => document.querySelector(s);
const els = {};
let current = '';

class MvMovies extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const [, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()).split('-').map(Number);
    this.innerHTML = `<div class="sections">${SECTIONS.map((x) => `<button data-sec="${x.id}">${x.icon} ${x.label}${x.season?.(m, d) ? '<i></i>' : ''}</button>`).join('')}</div>`;
    this.lists = {};
    this.querySelector('.sections').addEventListener('click', (e) => { const b = e.target.closest('[data-sec]'); if (b) this.section(b.dataset.sec); });
    let sec = 'movies'; try { sec = localStorage.getItem('mv-section') || 'movies'; } catch (e) { /* */ }
    this.section(sec);
  }
  section(id) {
    if (!SECTIONS.some((x) => x.id === id)) id = 'movies';
    this.current = id;
    try { localStorage.setItem('mv-section', id); } catch (e) { /* */ }
    for (const b of this.querySelectorAll('[data-sec]')) b.classList.toggle('on', b.dataset.sec === id);
    if (!this.lists[id]) {
      const el = document.createElement('mv-list');
      el.setConfig({ list: id, theme: id });
      this.lists[id] = el; this.append(el);
    }
    for (const [k, el] of Object.entries(this.lists)) el.hidden = k !== id;
    return this.lists[id];
  }
  get list() { return this.lists[this.current]; }
}
customElements.define('mv-movies', MvMovies);

function show(id) {
  if (!TABS.some((t) => t.id === id)) id = 'movies';
  current = id;
  try { localStorage.setItem('mv-tab', id); } catch (e) { /* private mode */ }
  for (const b of document.querySelectorAll('#tabs button[data-tab]')) b.classList.toggle('on', b.dataset.tab === id);
  if (!els[id]) {
    const el = document.createElement({ movies: 'mv-movies', shows: 'mv-list', discover: 'mv-discover', people: 'mv-people' }[id]);
    if (id === 'shows') el.setConfig({ list: 'shows', theme: 'shows' });
    if (id === 'people') el.setConfig({});
    els[id] = el;
    $('#main').append(el);
  }
  for (const [k, el] of Object.entries(els)) el.hidden = k !== id;
  window.scrollTo(0, 0);
  return els[id];
}

// A link from a notification: /?list=movies&view=Sam&e=123&open=1
function follow(url) {
  const q = new URL(url, location.href).searchParams;
  const list = q.get('list') || 'movies';
  let el;
  if (list === 'shows') el = show('shows');
  else { show('movies'); el = els.movies.section(list); }
  if (q.get('view') && el.setView) el.setView(q.get('view'));
  const e = q.get('e');
  if (e && el.highlight) setTimeout(() => (q.get('open') ? el.openItem(e) : el.highlight(e)), 50);
  history.replaceState(null, '', '/');
}

// ---------------------------------------------------------------- notifications (Web Push)
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const ios = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
async function pushState() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return ios() && !standalone() ? 'install' : 'none';
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}
async function updateBell() {
  const s = await pushState().catch(() => 'none');
  const b = $('#bell');
  b.hidden = s === 'none';
  b.classList.toggle('on', s === 'on');
  b.title = s === 'on' ? 'Notifications are on' : 'Turn on notifications';
  b.dataset.state = s;
}
function b64(s) {
  const p = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
}
async function bell() {
  const state = $('#bell').dataset.state;
  const sheet = $('#notify');
  const say = (html) => { $('#nbody').innerHTML = html; sheet.hidden = false; };
  if (state === 'install') return say(`<p>On an iPhone, notifications need the app on your Home Screen first:</p><ol><li>Tap Safari’s <b>Share</b> button</li><li><b>Add to Home Screen</b></li><li>Open <b>Movies</b> from the Home Screen and tap 🔔 again</li></ol>`);
  if (state === 'on') {
    return say(`<p>Notifications are on for this phone. You’ll hear about recommendations to you, comments, and when you both want the same thing.</p>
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
  updateBell();
}
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button'); if (!t) return;
  if (t.id === 'ntest') { await api('POST', '/api/push/test', {}).catch(() => {}); $('#nbody').innerHTML = '<p>Sent. It should arrive in a few seconds.</p>'; }
  if (t.id === 'noff') {
    const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    $('#notify').hidden = true; updateBell();
  }
  if (t.id === 'nx') $('#notify').hidden = true;
});
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- start
async function start() {
  const me = await api('GET', '/api/me');
  Object.assign(store, { me: me.me, people: me.people, vapid: me.vapid, tailscale: me.tailscale });
  if (!me.me) {
    // Only when there's no Tailscale identity (opened on the server itself): pick who you are, once per browser.
    $('#main').innerHTML = me.tailscale
      ? '<div class="who"><h2>This Tailscale account isn’t one of us</h2><p>Add its login to people.json on the server.</p></div>'
      : `<div class="who"><h2>Who’s this?</h2>${me.people.map((p) => `<button class="b p" data-who="${esc(p.name)}">${esc(p.name)}</button>`).join('')}</div>`;
    $('#main').addEventListener('click', async (e) => {
      const w = e.target.closest('[data-who]'); if (!w) return;
      await api('POST', '/api/whoami', { name: w.dataset.who }); location.reload();
    });
    return;
  }
  document.documentElement.style.setProperty('--me', me.me.color);
  $('#tabs').innerHTML = TABS.map((t) => `<button data-tab="${t.id}"><span>${t.icon}</span><b>${t.label}</b></button>`).join('')
    + '<button id="bell" hidden title="Notifications">🔔</button>';
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'bell') return bell();
    show(b.dataset.tab);
  });
  await refresh();
  live((ok) => document.body.classList.toggle('offline', !ok));
  let tab = 'movies'; try { tab = localStorage.getItem('mv-tab') || 'movies'; } catch (e) { /* */ }
  if (location.search) follow(location.href); else show(tab);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then(() => updateBell()).catch(() => {});
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'open') follow(e.data.url); });
  } else updateBell();
}
start().catch((e) => { $('#main').innerHTML = `<div class="who"><h2>Couldn’t load</h2><p>${esc(e.message || e)}</p><button class="b p" onclick="location.reload()">Try again</button></div>`; });
