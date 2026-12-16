// Discover (<mv-discover kind=movie|tv>): fill in what you've already seen. Batches of 20 posters picked for you; tap
// the ones you've seen (they go straight onto your list as watched; a show as finished) and rate them if you like.
// Anything left untapped when you press Next batch counts as not seen and won't come back. Search finds anything the
// batches haven't shown.
import { store, api } from './store.js';

const IMG = 'https://image.tmdb.org/t/p/w342';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (r) => (r == null ? '' : r % 1 ? r.toFixed(1) : String(r));
const STAR = 'M12 2.6l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.3 1.3-6.6L2.5 9.5l6.6-.8z';

const STYLE = `
  :host { display: block; --bg: var(--page); --panel: var(--card-background-color); --line: var(--divider-color);
    --text: var(--primary-text-color); --dim: var(--secondary-text-color); --accent: #ec4899; --star: #fbbf24; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  .wrap { max-width: 860px; margin: 0 auto; padding: 8px 0 calc(110px + env(safe-area-inset-bottom)); }
  .hero { margin: 4px 12px 0; padding: 18px 18px 14px; border-radius: 24px; color: #fff;
    background: linear-gradient(135deg, #3b0764 0%, #9d174d 55%, #ea580c 100%); }
  .hero h1 { margin: 0; font-size: 26px; font-weight: 800; letter-spacing: -.02em; }
  .hero.tv { background: linear-gradient(135deg, #0c4a6e 0%, #4338ca 55%, #9333ea 100%); }
  .hero p { margin: 4px 0 0; opacity: .85; font-size: 14.5px; }
  .kinds { display: inline-flex; gap: 4px; padding: 3px; border-radius: 999px; background: rgba(0,0,0,.25); margin-bottom: 12px; }
  .kinds button { border: 0; border-radius: 999px; padding: 6px 14px; font: inherit; font-size: 14px; font-weight: 700; color: rgba(255,255,255,.8); background: none; cursor: pointer; }
  .kinds button.on { background: #fff; color: #111; }
  .hero .n { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
  .hero .n span { background: rgba(255,255,255,.15); border-radius: 12px; padding: 6px 10px; font-size: 13px; }
  .hero .n b { font-size: 17px; margin-right: 3px; }
  nav { display: flex; gap: 6px; padding: 12px 12px 6px; }
  nav button { flex: 1; border: 1px solid var(--line); background: var(--panel); color: var(--dim); border-radius: 999px;
    padding: 9px 0; font: inherit; font-size: 15px; font-weight: 650; cursor: pointer; }
  nav button.on { background: var(--accent); border-color: var(--accent); color: #fff; }
  .hint { color: var(--dim); font-size: 14px; line-height: 1.4; padding: 4px 16px 10px; margin: 0; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px 10px; padding: 0 12px; }
  @media (min-width: 600px) { .grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); } }
  .tile { position: relative; cursor: pointer; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .tile img { -webkit-touch-callout: none; pointer-events: none; }
  .tile.held .poster { transform: scale(.94); }
  .poster { position: relative; aspect-ratio: 2 / 3; border-radius: 10px; overflow: hidden; background: var(--panel);
    outline: 3px solid transparent; transition: outline-color .15s, transform .1s; }
  .tile:active .poster { transform: scale(.97); }
  .poster img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .noimg { display: grid; place-items: center; height: 100%; padding: 8px; text-align: center; color: var(--dim); font-size: 13px; }
  .tile.seen .poster { outline-color: var(--accent); }
  .tile.seen .poster img { filter: brightness(.82); }
  .check { position: absolute; top: 6px; right: 6px; width: 28px; height: 28px; border-radius: 50%; background: var(--accent);
    display: none; place-items: center; box-shadow: 0 2px 8px rgba(0,0,0,.4); }
  .tile.seen .check { display: grid; }
  .badge { position: absolute; left: 6px; bottom: 6px; background: rgba(0,0,0,.72); color: var(--star); border-radius: 999px;
    padding: 3px 8px; font-size: 13px; font-weight: 700; display: none; }
  .tile.seen .badge.has { display: block; }
  .on-list { position: absolute; inset: auto 0 0 0; background: rgba(0,0,0,.75); color: #fff; font-size: 12px; text-align: center; padding: 5px; }
  .tile.listed .poster img { filter: grayscale(.6) brightness(.6); }
  .t { font-size: 13px; line-height: 1.25; margin-top: 6px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--text); }
  .y { font-size: 12px; color: var(--dim); }
  .bar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
    background: var(--tabbar); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
    border-top: 1px solid var(--line); display: flex; align-items: center; gap: 12px; }
  .bar[hidden] { display: none; }
  .bar .info { flex: 1; font-size: 14px; color: var(--dim); line-height: 1.3; } .bar .info b { color: var(--text); }
  .big { border: 0; border-radius: 14px; background: var(--accent); color: #fff; font: inherit; font-size: 17px; font-weight: 800; padding: 14px 20px; cursor: pointer; }
  .big:disabled { opacity: .5; }
  .sm { border: 1px solid var(--line); border-radius: 12px; background: transparent; color: var(--text); font: inherit; font-size: 15px; font-weight: 700;
    padding: 12px 12px; cursor: pointer; white-space: nowrap; }
  .sm[hidden], .big[hidden] { display: none; }
  .sm:disabled { opacity: .5; }
  #prev { order: -1; }
  .search { padding: 4px 12px 14px; }
  .search input { width: 100%; font: inherit; font-size: 17px; padding: 13px 14px; border-radius: 12px; border: 1px solid var(--line);
    background: var(--panel); color: var(--text); outline: none; }
  .search input:focus { border-color: var(--accent); }
  .empty { color: var(--dim); text-align: center; padding: 40px 24px; font-size: 15px; line-height: 1.5; }
  .loading { display: grid; place-items: center; gap: 14px; padding: 70px 20px; color: var(--dim); }
  .spin { width: 34px; height: 34px; border-radius: 50%; border: 3px solid var(--line); border-top-color: var(--accent); animation: s 1s linear infinite; }
  @keyframes s { to { transform: rotate(360deg); } }
  .back { position: fixed; inset: 0; background: rgba(0,0,0,.55); z-index: 20; opacity: 0; pointer-events: none; transition: opacity .2s; }
  .back.on { opacity: 1; pointer-events: auto; }
  .sheet { position: fixed; left: 0; right: 0; bottom: 0; z-index: 21; background: var(--panel); color: var(--text); border-radius: 20px 20px 0 0;
    padding: 18px 18px calc(18px + env(safe-area-inset-bottom)); transform: translateY(105%); transition: transform .22s ease-out; max-width: 560px; margin: 0 auto; }
  .sheet.on { transform: none; }
  .sheet .head { display: flex; gap: 14px; align-items: center; }
  .sheet .head img { width: 58px; aspect-ratio: 2/3; object-fit: cover; border-radius: 8px; background: var(--bg); }
  .sheet .head h2 { margin: 0; font-size: 18px; line-height: 1.25; }
  .sheet .q { text-align: center; color: var(--dim); font-size: 14px; margin: 18px 0 8px; }
  .stars { display: flex; justify-content: center; gap: 4px; touch-action: none; padding: 4px 0; user-select: none; -webkit-user-select: none; }
  .star { position: relative; width: 54px; height: 54px; }
  .star svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .star .fill { clip-path: inset(0 100% 0 0); }
  .val { text-align: center; font-size: 20px; font-weight: 800; color: var(--star); height: 28px; margin-top: 6px; }
  .row { display: flex; gap: 10px; margin-top: 14px; }
  .row button { flex: 1; border-radius: 12px; padding: 13px 8px; font: inherit; font-size: 15px; font-weight: 650; border: 1px solid var(--line);
    background: transparent; color: var(--text); cursor: pointer; }
  .row button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .ss { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; }
  .ss button { min-width: 44px; border-radius: 999px; padding: 8px 12px; font: inherit; font-size: 14px; font-weight: 650; border: 1px solid var(--line);
    background: transparent; color: var(--text); cursor: pointer; }
  .ss button.on { background: var(--accent); border-color: var(--accent); color: #fff; }
  .ss .wait { color: var(--dim); font-size: 14px; padding: 8px; }
  .prog { position: absolute; left: 6px; top: 6px; background: rgba(0,0,0,.72); color: #fff; border-radius: 999px; padding: 3px 8px; font-size: 12px; font-weight: 700; }
  .acts { display: grid; gap: 8px; margin-top: 16px; }
  .acts button { border-radius: 12px; padding: 14px; font: inherit; font-size: 16px; font-weight: 650; border: 1px solid var(--line);
    background: transparent; color: var(--text); cursor: pointer; text-align: left; }
  .acts button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .acts button:disabled { opacity: .55; }
  .acts .cancel { text-align: center; color: var(--dim); }
  .toast { position: fixed; left: 50%; bottom: calc(100px + env(safe-area-inset-bottom)); transform: translateX(-50%); z-index: 30;
    background: #000; color: #fff; padding: 10px 16px; border-radius: 999px; font-size: 14px; opacity: 0; transition: opacity .2s; pointer-events: none; }
  .toast.on { opacity: .9; }
  .credit { color: var(--dim); font-size: 11px; text-align: center; padding: 26px 20px 4px; opacity: .8; }
`;

const WORDS = {
  movie: { one: 'movie', many: 'movies', Many: 'Movies', seen: 'seen', watched: 'watched', list: 'Movies' },
  tv: { one: 'show', many: 'shows', Many: 'Shows', seen: 'watched', watched: 'finished', list: 'Shows' },
};

const upTo = (n) => (n === 1 ? 'S1' : `S1–${n}`);
class MvDiscover extends HTMLElement {
  setConfig(c) { this.kind = c?.kind === 'tv' ? 'tv' : 'movie'; this.w = WORDS[this.kind]; }
  connectedCallback() {
    if (this.shadowRoot) return;
    if (!this.kind) this.setConfig({});
    const w = this.w;
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${STYLE}</style><div class="wrap">
      <div class="hero ${this.kind}"><div class="kinds"><button class="${this.kind === 'movie' ? 'on' : ''}" data-kind="discover/movies">🍿 Movies</button><button class="${this.kind === 'tv' ? 'on' : ''}" data-kind="discover/shows">🛋️ Shows</button></div>
        <h1>${w.Many} you’ve ${w.seen}</h1><p>Tap the ones you’ve ${w.seen}: they go straight onto your ${w.list} list as ${w.watched}${this.kind === 'tv' ? ' (or as far as the season you’ve got to)' : ''}. Picked for you, getting better with every batch.</p><div class="n" id="count"></div></div>
      <nav><button data-tab="pick" class="on">Pick</button><button data-tab="search">Search</button><button data-tab="seen">Marked</button></nav>
      <main id="main"></main>
      <div class="credit">Posters and data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</div></div>
      <div class="bar" id="bar"><div class="info" id="barinfo"></div><button class="sm" id="prev" hidden>← Back</button><button class="sm" id="newer" hidden>Newer →</button><button class="big" id="next">Next batch →</button></div>
      <div class="back" id="back"></div>
      <div class="sheet" id="sheet"><div class="head"><img id="sh-img" alt=""><div><h2 id="sh-title"></h2><div class="y" id="sh-year"></div></div></div>
        <div id="sh-seasons" hidden><div class="q">How far have you got?</div><div class="ss" id="ss"></div></div>
        <div class="q">Your rating (optional) · left half of a star = ½</div><div class="stars" id="stars"></div><div class="val" id="val"></div>
        <div class="row"><button id="sh-undo">Not ${w.seen}</button><button class="primary" id="sh-done">Done</button></div></div>
      <div class="sheet" id="menu"><div class="head"><img id="mn-img" alt=""><div><h2 id="mn-title"></h2><div class="y" id="mn-year"></div></div></div>
        <div class="acts" id="acts"></div></div>
      <div class="toast" id="toast"></div>`;
    this.$ = (s) => root.querySelector(s);
    this.tab = 'pick'; this.batch = null; this.movies = []; this.byId = new Map(); this.counts = {}; this.term = '';
    root.querySelector('nav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) this.show(b.dataset.tab); });
    root.querySelector('.kinds').addEventListener('click', (e) => { const b = e.target.closest('[data-kind]'); if (b && !b.classList.contains('on')) window.mvGo?.(b.dataset.kind); });
    this.$('#next').onclick = () => this.next();
    this.$('#prev').onclick = () => this.goPast('prev');
    this.$('#newer').onclick = () => this.goPast('next');
    this.$('#main').addEventListener('click', (e) => this.tap(e));
    this.holdable();
    this.$('#acts').addEventListener('click', (e) => this.act(e));
    this.$('#back').onclick = () => this.closeSheet();
    this.$('#sh-done').onclick = () => this.closeSheet();
    this.$('#sh-undo').onclick = () => this.unsee();
    this.$('#ss').addEventListener('click', (e) => this.pickSeasons(e));
    this.stars();
    this.show('pick');
  }
  url(path, q = {}) { return `${path}?${new URLSearchParams({ kind: this.kind, ...q })}`; }
  toast(msg) { const t = this.$('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 1800); }
  setCounts(c) {
    this.counts = c || this.counts;
    const k = this.counts;
    this.$('#count').innerHTML = `<span><b>${k.watched ?? 0}</b> ${this.w.watched} on your list</span><span><b>${k.seen ?? 0}</b> marked here</span><span><b>${k.batches ?? 0}</b> batches</span>`;
    if (this.tab === 'pick') {
      const n = this.shown().filter((m) => m.seen).length, P = this.past, total = k.batches ?? 0;
      const seen = n ? `<b>${n}</b> ${this.w.seen}` : 'none tapped';
      this.$('#barinfo').innerHTML = P ? `Batch ${P.n} of ${total} · ${seen}` : n ? `<b>${n}</b> ${this.w.seen} in this batch` : `Tap the ones you’ve ${this.w.seen}`;
      const prev = this.$('#prev'), newer = this.$('#newer');
      prev.hidden = P ? P.n <= 1 : !total; prev.textContent = P ? '← Older' : '← Back';
      prev.title = P ? 'The batch before this one' : 'Go back to your last batch';
      newer.hidden = !P; newer.textContent = P && P.n >= total ? 'Current →' : 'Newer →';
      this.$('#next').hidden = !!P;
    }
  }
  shown() { return this.past ? this.past.movies : this.movies; }
  // Back through earlier batches and forward again; forward from the newest closed batch is the current one.
  async goPast(dir) {
    const from = this.past ? this.past.batch : this.batch;
    for (const b of this.shadowRoot.querySelectorAll('.bar button')) b.disabled = true;
    try {
      const d = await api('GET', this.url('/api/discover/past', { from, dir }));
      if (d.past) { this.past = d.past; this.setCounts(d.past.counts); }
      else if (dir === 'next') this.past = null;
      else this.toast('That’s the first batch');
    } catch (e) { this.toast(`Couldn’t load: ${e.message}`); }
    for (const b of this.shadowRoot.querySelectorAll('.bar button')) b.disabled = false;
    window.scrollTo(0, 0);
    this.showPick();
  }
  tile(m) {
    this.byId.set(m.id, m);
    const listed = !m.seen && m.onList;
    return `<div class="tile ${m.seen ? 'seen' : ''} ${listed ? 'listed' : ''}" data-id="${m.id}">
      <div class="poster">${m.poster ? `<img loading="lazy" src="${IMG}${esc(m.poster)}" alt="">` : `<div class="noimg">${esc(m.title)}</div>`}
        <div class="check"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
        <div class="badge ${m.rating ? 'has' : ''}">★ ${fmt(m.rating)}</div>
        ${m.seen && m.seasons ? `<div class="prog">${upTo(m.seasons)}</div>` : ''}
        ${listed ? `<div class="on-list">${m.onList === 'watched' ? `Already ${this.w.watched}` : 'On your watchlist'}</div>` : ''}</div>
      <div class="t">${esc(m.title)}</div><div class="y">${m.year || ''}</div></div>`;
  }
  refreshTile(m) {
    this.byId.set(m.id, m);
    this.shadowRoot.querySelectorAll(`.tile[data-id="${m.id}"]`).forEach((el) => {
      el.classList.toggle('seen', m.seen);
      const b = el.querySelector('.badge'); b.textContent = `★ ${fmt(m.rating)}`; b.classList.toggle('has', !!m.rating);
      el.querySelector('.prog')?.remove();
      if (m.seen && m.seasons) el.querySelector('.poster').insertAdjacentHTML('beforeend', `<div class="prog">${upTo(m.seasons)}</div>`);
    });
    for (const L of [this.movies, this.past?.movies || []]) { const i = L.findIndex((x) => x.id === m.id); if (i >= 0) L[i] = m; }
  }
  loading(msg) { this.$('#main').innerHTML = `<div class="loading"><div class="spin"></div>${esc(msg)}</div>`; }
  show(t) {
    this.tab = t;
    this.shadowRoot.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    this.$('#bar').hidden = t !== 'pick';
    ({ pick: () => this.showPick(), search: () => this.showSearch(), seen: () => this.showSeen() })[t]().catch((e) => {
      this.$('#main').innerHTML = `<div class="empty">Couldn’t load: ${esc(e.message)}</div>`;
    });
  }
  async showPick() {
    if (!this.batch) {
      this.loading(`Picking ${this.w.many} for you…`);
      const d = await api('GET', this.url('/api/discover'));
      this.batch = d.batch; this.movies = d.movies; this.setCounts(d.counts);
    }
    if (this.tab !== 'pick') return;
    if (this.past) {
      this.$('#main').innerHTML = `<p class="hint">An earlier batch (${this.past.n} of ${this.counts.batches}). Tap one you missed to mark it ${this.w.seen}; tap a marked one to change it or take it back.</p>
        <div class="grid">${this.past.movies.map((m) => this.tile(m)).join('')}</div>`;
      this.setCounts();
      return;
    }
    this.$('#main').innerHTML = `<p class="hint">Tap every ${this.w.one} you’ve ${this.w.seen}; rate it if you like${this.kind === 'tv' ? ', and pick how many seasons if you haven’t finished it' : ''}. Anything you don’t tap counts as not ${this.w.seen} and won’t come back. Want to watch one? Press and hold it.</p>
      <div class="grid">${this.movies.map((m) => this.tile(m)).join('')}</div>`;
    this.setCounts();
  }
  async next() {
    const btn = this.$('#next'); btn.disabled = true;
    const n = this.movies.filter((m) => m.seen).length;
    this.loading('Picking the next 20…'); window.scrollTo(0, 0);
    try {
      const d = await api('POST', this.url('/api/discover/next'), { batch: this.batch });
      this.batch = d.batch; this.movies = d.movies; this.setCounts(d.counts);
      if (n) this.toast(`${n} on your ${this.w.list} list as ${this.w.watched}`);
    } catch (e) { this.toast(`Couldn’t load: ${e.message}`); }
    btn.disabled = false;
    this.showPick();
  }
  async showSearch() {
    this.$('#main').innerHTML = `<div class="search"><input id="q" type="search" placeholder="Search any ${this.w.one}…" autocomplete="off" enterkeyhint="search" value="${esc(this.term)}"></div><div id="res"></div>`;
    const q = this.$('#q');
    q.oninput = () => { clearTimeout(this._st); this._st = setTimeout(() => this.runSearch(q.value), 350); };
    q.onkeydown = (e) => { if (e.key === 'Enter') { q.blur(); this.runSearch(q.value); } };
    if (this.term) this.runSearch(this.term); else { this.$('#res').innerHTML = '<div class="empty">Remember one that didn’t come up? Find it here and tap it.</div>'; setTimeout(() => q.focus(), 50); }
  }
  async runSearch(v) {
    this.term = v.trim();
    if (!this.term) { this.$('#res').innerHTML = ''; return; }
    const asked = this.term;
    const d = await api('GET', this.url('/api/discover/search', { q: asked }));
    if (asked !== this.term || !this.$('#res')) return;
    this.$('#res').innerHTML = d.movies.length ? `<div class="grid">${d.movies.map((m) => this.tile(m)).join('')}</div>` : `<div class="empty">Nothing found for “${esc(asked)}”.</div>`;
  }
  async showSeen() {
    this.loading('');
    const d = await api('GET', this.url('/api/discover/seen'));
    if (this.tab !== 'seen') return;
    this.$('#main').innerHTML = d.movies.length
      ? `<p class="hint">Everything you’ve marked here, newest first. Tap one to change its rating or take it back.</p><div class="grid">${d.movies.map((m) => this.tile(m)).join('')}</div>`
      : `<div class="empty">Nothing yet. ${this.w.Many} you tap in Pick or Search show up here.</div>`;
  }
  // Press and hold a poster (or right-click it) for "add to watchlist". The tap that ends a hold doesn't count as a tap.
  holdable() {
    const main = this.$('#main');
    let timer = 0, x = 0, y = 0, el = null;
    const stop = () => { clearTimeout(timer); timer = 0; el?.classList.remove('held'); el = null; };
    main.addEventListener('pointerdown', (e) => {
      this.held = false; stop();
      el = e.target.closest('.tile'); if (!el || e.button > 0) { el = null; return; }
      x = e.clientX; y = e.clientY; el.classList.add('held');
      const t = el;
      timer = setTimeout(() => { this.held = true; stop(); navigator.vibrate?.(15); this.openMenu(t); }, 480);
    });
    main.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) main.addEventListener(ev, stop);
    main.addEventListener('scroll', stop, { passive: true });
    main.addEventListener('contextmenu', (e) => {
      const t = e.target.closest('.tile'); if (!t) return;
      e.preventDefault();
      if (!this.held) { this.held = true; stop(); this.openMenu(t); }
    });
  }
  openMenu(el) {
    const m = this.byId.get(Number(el.dataset.id)); if (!m) return;
    this.cur = m;
    this.$('#mn-img').src = m.poster ? IMG + m.poster : '';
    this.$('#mn-title').textContent = m.title; this.$('#mn-year').textContent = m.year || '';
    const w = this.w;
    const on = m.seen || m.onList;
    this.$('#acts').innerHTML = on
      ? `<button disabled>${m.seen || m.onList === 'watched' ? `Already ${w.watched} on your list` : 'Already on your watchlist'}</button>`
      : `<button class="primary" data-want="me">＋ Add to my watchlist</button><button data-want="us">＋ Add to Together’s watchlist</button>
         <button data-act="seen">✓ I’ve ${w.seen} it</button>`;
    this.$('#acts').insertAdjacentHTML('beforeend', '<button class="cancel" data-act="close">Cancel</button>');
    this.$('#back').classList.add('on'); this.$('#menu').classList.add('on');
  }
  async act(e) {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const m = this.cur; if (!m) return this.closeSheet();
    if (b.dataset.act === 'close') return this.closeSheet();
    if (b.dataset.act === 'seen') {
      this.$('#menu').classList.remove('on');
      m.seen = true; this.refreshTile(m); this.setCounts(); this.save(m, null); this.openSheet(m);
      return;
    }
    const together = b.dataset.want === 'us';
    this.closeSheet();
    try {
      const d = await api('POST', this.url('/api/discover/want'), { id: m.id, together });
      this.markListed(d.movie);
      this.toast(d.already ? 'Already on your list' : `On ${together ? 'Together’s' : 'your'} watchlist ✓`);
    } catch (err) { this.toast(`Not added: ${err.message}`); }
  }
  // Redraw a tile that just went onto a watchlist (greyed, "On your watchlist").
  markListed(m) {
    this.byId.set(m.id, m);
    for (const L of [this.movies, this.past?.movies || []]) { const i = L.findIndex((x) => x.id === m.id); if (i >= 0) L[i] = m; }
    this.shadowRoot.querySelectorAll(`.tile[data-id="${m.id}"]`).forEach((el) => {
      const tmp = document.createElement('div'); tmp.innerHTML = this.tile(m); el.replaceWith(tmp.firstElementChild);
    });
  }
  tap(e) {
    if (this.held) { this.held = false; return; }
    const el = e.target.closest('.tile'); if (!el) return;
    const m = this.byId.get(Number(el.dataset.id)); if (!m) return;
    if (!m.seen && m.onList === 'watched') return this.toast(`Already ${this.w.watched} on your list`);
    if (!m.seen) { m.seen = true; this.refreshTile(m); this.setCounts(); this.save(m, null); }
    this.openSheet(m);
  }
  // Saves go one after another, so a quick tap then a season pick arrive in that order.
  save(m, rating, seen = true, seasons) { return (this._q = (this._q || Promise.resolve()).then(() => this.send(m, rating, seen, seasons))); }
  async send(m, rating, seen, seasons) {
    try { const d = await api('POST', this.url('/api/discover/mark'), { id: m.id, seen, rating, seasons }); this.refreshTile({ ...d.movie, onList: m.onList && !d.movie.seen ? m.onList : d.movie.onList }); this.setCounts(d.counts); }
    catch (err) { this.toast(`Not saved: ${err.message}`); }
  }
  stars() {
    this.$('#stars').innerHTML = [0, 1, 2, 3, 4].map(() => `<div class="star">
      <svg viewBox="0 0 24 24"><path d="${STAR}" fill="none" stroke="#8a7f93" stroke-width="1.4" stroke-linejoin="round"/></svg>
      <svg class="fill" viewBox="0 0 24 24"><path d="${STAR}" fill="var(--star)" stroke="var(--star)" stroke-width="1.4" stroke-linejoin="round"/></svg></div>`).join('');
    const st = this.$('#stars');
    const valueAt = (x) => {
      const ss = [...st.querySelectorAll('.star')];
      for (let i = 0; i < 5; i++) { const b = ss[i].getBoundingClientRect(); if (x <= b.right + 2) return Math.max(0.5, i + (x < b.left + b.width / 2 ? 0.5 : 1)); }
      return 5;
    };
    st.addEventListener('pointerdown', (e) => { this.drag = true; st.setPointerCapture(e.pointerId); this.r = valueAt(e.clientX); this.paint(this.r); });
    st.addEventListener('pointermove', (e) => { if (this.drag) { this.r = valueAt(e.clientX); this.paint(this.r); } });
    st.addEventListener('pointerup', () => {
      if (!this.drag) return; this.drag = false;
      const m = this.cur; m.rating = this.r; this.refreshTile(m); this.save(m, this.r);
      setTimeout(() => this.closeSheet(), 280);
    });
  }
  paint(r) {
    this.shadowRoot.querySelectorAll('.star .fill').forEach((f, i) => { const part = Math.max(0, Math.min(1, (r || 0) - i)); f.style.clipPath = `inset(0 ${100 - part * 100}% 0 0)`; });
    this.$('#val').textContent = r ? `${fmt(r)} / 5` : '';
  }
  openSheet(m) {
    this.cur = m; this.r = m.rating;
    this.$('#sh-img').src = m.poster ? IMG + m.poster : '';
    this.$('#sh-title').textContent = m.title; this.$('#sh-year').textContent = m.year || '';
    this.paint(this.r);
    this.$('#sh-seasons').hidden = this.kind !== 'tv';
    if (this.kind === 'tv') this.drawSeasons(m);
    this.$('#back').classList.add('on'); this.$('#sheet').classList.add('on');
  }
  // Shows: the whole thing (finished), or up to season N (still watching; seasons 1..N go in its season log).
  async drawSeasons(m) {
    const ss = this.$('#ss');
    this.nSeasons ??= new Map();
    let n = this.nSeasons.get(m.id);
    if (n === undefined) {
      ss.innerHTML = '<span class="wait">…</span>';
      try { n = (await api('GET', this.url('/api/discover/seasons', { id: m.id }))).seasons; } catch (e) { n = 0; }
      this.nSeasons.set(m.id, n);
      if (this.cur !== m) return;
    }
    const k = Math.max(n || 0, m.seasons || 0);
    ss.innerHTML = `<button data-s="" class="${m.seasons ? '' : 'on'}">${k === 1 ? 'Watched it' : 'All of it'}</button>`
      + (k > 1 ? Array.from({ length: k }, (_, i) => `<button data-s="${i + 1}" class="${m.seasons === i + 1 ? 'on' : ''}">${i === 0 ? 'Season 1' : `1–${i + 1}`}</button>`).join('') : '');
  }
  pickSeasons(e) {
    const b = e.target.closest('button[data-s]'); const m = this.cur; if (!b || !m) return;
    m.seasons = b.dataset.s ? +b.dataset.s : null;
    this.$('#ss').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    this.refreshTile(m); this.save(m, m.rating ?? null, true, m.seasons);
  }
  closeSheet() { this.$('#back').classList.remove('on'); this.$('#sheet').classList.remove('on'); this.$('#menu').classList.remove('on'); this.cur = null; }
  unsee() {
    const m = this.cur; if (!m) return;
    m.seen = false; m.rating = null; m.seasons = null; this.refreshTile(m); this.setCounts();
    this.save(m, null, false); this.closeSheet();
    if (this.tab === 'seen') this.shadowRoot.querySelector(`.tile[data-id="${m.id}"]`)?.remove();
  }
}
customElements.define('mv-discover', MvDiscover);
export { store };
