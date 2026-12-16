// Settings (<mv-settings>): the household (add someone, rename, recolour, link their phone, remove, bring back), our
// streaming services, and this phone's notifications. No permissions: anyone can change anything (a closed network).
import { store, api } from './store.js';

const COLORS = ['#38bdf8', '#f472b6', '#a3e635', '#fbbf24', '#a78bfa', '#2dd4bf', '#fb923c', '#f87171'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = (n) => [...String(n || '?')][0].toUpperCase();
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

const STYLE = `
  :host { display: block; --bg: var(--page); --panel: var(--card-background-color); --line: var(--divider-color);
    --text: var(--primary-text-color); --dim: var(--secondary-text-color); --accent: var(--me, #ec4899); }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  .wrap { max-width: 640px; margin: 0 auto; padding: 14px 12px 60px; }
  h1 { font-size: 26px; font-weight: 800; letter-spacing: -.02em; margin: 6px 6px 14px; }
  section { background: var(--panel); border: 1px solid var(--line); border-radius: 20px; padding: 16px; margin-bottom: 16px; }
  h2 { margin: 0 0 4px; font-size: 18px; font-weight: 750; }
  .sub { color: var(--dim); font-size: 14px; line-height: 1.4; margin: 0 0 12px; }
  .p { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
  .p:first-of-type { border-top: 0; }
  .av { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; font-weight: 800; font-size: 17px; color: #111; background: var(--c); }
  .who { flex: 1; min-width: 0; }
  .who b { font-size: 16px; } .who .you { font-size: 12px; font-weight: 700; color: var(--dim); margin-left: 6px; }
  .who div { font-size: 13px; color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button { font: inherit; cursor: pointer; }
  .b { padding: 10px 14px; border-radius: 12px; border: 1px solid var(--line); background: transparent; color: var(--text); font-weight: 650; font-size: 14.5px; }
  .b.pr { background: var(--accent); border-color: var(--accent); color: #fff; }
  .b.warn { color: #f87171; border-color: color-mix(in srgb, #f87171 50%, transparent); }
  .b.warn.sure { background: #dc2626; border-color: #dc2626; color: #fff; }
  .b:disabled { opacity: .5; }
  .edit { padding: 6px 0 14px 52px; display: grid; gap: 12px; }
  label { display: grid; gap: 5px; font-size: 13px; font-weight: 650; color: var(--dim); }
  input[type=text] { font: inherit; font-size: 16px; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--bg); color: var(--text); width: 100%; outline: none; }
  input[type=text]:focus { border-color: var(--accent); }
  .sw { display: flex; flex-wrap: wrap; gap: 8px; }
  .sw button { width: 34px; height: 34px; border-radius: 50%; border: 3px solid transparent; background: var(--c); }
  .sw button.on { border-color: var(--text); }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .add { display: flex; gap: 8px; margin-top: 12px; }
  .add input { flex: 1; }
  .err { color: #f87171; font-size: 14px; min-height: 0; margin: 6px 0 0; }
  .gone { margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--line); font-size: 14px; color: var(--dim); display: grid; gap: 8px; }
  .gone .row span { flex: 1; }
  .hint { font-size: 12.5px; color: var(--dim); font-weight: 400; line-height: 1.35; }
  .svgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; margin-top: 10px; }
  .svopt { display: flex; align-items: center; gap: 8px; padding: 8px; border-radius: 12px; border: 1px solid var(--line); background: transparent; color: var(--text); text-align: left; font-size: 13.5px; }
  .svopt.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); font-weight: 650; }
  .svopt img, .svopt .tx { width: 30px; height: 30px; border-radius: 8px; flex: 0 0 auto; object-fit: cover; background: var(--bg); }
  .credit { color: var(--dim); font-size: 12px; margin-top: 10px; }
`;

class MvSettings extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${STYLE}</style><div class="wrap"><h1>Settings</h1>
      <section><h2>People</h2><p class="sub">Everyone here gets their own list, Discover and profile, and Together means all of you.</p>
        <div id="people"></div>
        <form class="add" id="addf"><input type="text" id="newname" placeholder="Add someone: their name" maxlength="24" autocomplete="off"><button class="b pr">Add</button></form>
        <p class="err" id="perr"></p><div id="gone"></div></section>
      <section><h2>Our streaming services</h2><p class="sub">Tick what you have (shared by everyone). Each movie and show then shows only these, and the lists can hide what you can’t stream.</p>
        <input type="text" id="svq" placeholder="Search services…" autocomplete="off"><div class="svgrid" id="svlist"></div>
        <div class="credit">Where-to-watch data: JustWatch, via TMDB (US).</div></section>
      <section><h2>Notifications</h2><p class="sub" id="nstate">Checking…</p><button class="b" id="nbtn">Set up</button></section>
      <section><h2>About</h2><p class="sub">Movie and show data and posters from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p></section></div>`;
    this.$ = (s) => root.querySelector(s);
    this.editing = null; this.sure = null;
    root.addEventListener('click', (e) => this.click(e));
    this.$('#addf').addEventListener('submit', (e) => { e.preventDefault(); this.add(); });
    this.$('#svq').addEventListener('input', () => this.renderCatalog());
    this.$('#nbtn').onclick = () => window.mvBell?.();
    this._off = store.on(() => { if (this.editing == null && !this.shadowRoot.activeElement) this.render(); this.renderCatalog(); this.notif(); });
    this.render(); this.loadCatalog(); this.notif();
  }
  disconnectedCallback() { /* kept: Settings is never rebuilt */ }

  // ---------- people
  render() {
    const me = store.me?.id;
    this.$('#people').innerHTML = store.people.map((p) => {
      const open = this.editing === p.id;
      const line = p.login ? `Their phone: ${esc(p.login)}` : 'Phone not linked yet: they pick their name the first time they open the app';
      return `<div class="p"><span class="av" style="--c:${esc(p.color)}">${esc(initial(p.name))}</span>
        <div class="who"><b>${esc(p.name)}</b>${p.id === me ? '<span class="you">YOU</span>' : ''}<div>${line}</div></div>
        <button class="b" data-a="edit|${p.id}">${open ? 'Close' : 'Edit'}</button></div>
        ${open ? this.editHTML(p) : ''}`;
    }).join('');
    const gone = store.removed || [];
    this.$('#gone').innerHTML = gone.length ? `<div class="gone"><div>Removed (their lists and ratings are kept):</div>${gone.map((p) => `<div class="row"><span>${esc(p.name)}</span><button class="b" data-a="restore|${p.id}">Bring back</button></div>`).join('')}</div>` : '';
  }
  editHTML(p) {
    const colors = COLORS.includes(p.color) ? COLORS : [...COLORS, p.color];
    return `<div class="edit" data-id="${p.id}">
      <label>Name<input type="text" id="en" value="${esc(p.name)}" maxlength="24" autocomplete="off"></label>
      <label>Colour<div class="sw">${colors.map((c) => `<button type="button" style="--c:${c}" class="${c === p.color ? 'on' : ''}" data-a="color|${c}" title="${c}"></button>`).join('')}</div></label>
      <label>Tailscale login <span class="hint">The account their phone signs in to Tailscale with; that’s how the app knows who’s who. Leave it empty and they’ll pick their name the first time they open the app.</span>
        <input type="text" id="el" value="${esc(p.login)}" placeholder="name@example.com" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <div class="row"><button class="b pr" data-a="save|${p.id}">Save</button>
        <button class="b warn ${this.sure === p.id ? 'sure' : ''}" data-a="remove|${p.id}">${this.sure === p.id ? `Tap again to remove ${esc(p.name)}` : 'Remove'}</button></div>
      <p class="err" id="eerr"></p></div>`;
  }
  async click(e) {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const [a, v] = b.dataset.a.split('|');
    const id = +v;
    if (a === 'edit') { this.editing = this.editing === id ? null : id; this.sure = null; this.pick = null; this.render(); if (this.editing) this.$('#en')?.focus(); }
    if (a === 'color') { this.pick = v; this.shadowRoot.querySelectorAll('.sw button').forEach((x) => x.classList.toggle('on', x === b)); }
    if (a === 'save') {
      const body = { name: this.$('#en').value, login: this.$('#el').value };
      if (this.pick) body.color = this.pick;
      await this.send('PATCH', `/api/people/${id}`, body, '#eerr', () => { this.editing = null; this.pick = null; });
    }
    if (a === 'remove') {
      if (this.sure !== id) { this.sure = id; this.render(); return; }
      this.sure = null;
      await this.send('DELETE', `/api/people/${id}`, undefined, '#eerr', () => { this.editing = null; });
    }
    if (a === 'restore') await this.send('POST', `/api/people/${id}/restore`, {}, '#perr');
    if (a === 'svc') this.toggleSvc(v);
  }
  async add() {
    const name = this.$('#newname').value.trim();
    if (!name) return this.$('#newname').focus();
    await this.send('POST', '/api/people', { name }, '#perr', () => { this.$('#newname').value = ''; });
  }
  async send(method, path, body, errSel, ok) {
    const err = this.$(errSel); if (err) err.textContent = '';
    try { await api(method, path, body); ok?.(); this.$('#perr').textContent = ''; this.shadowRoot.activeElement?.blur(); this.render(); }
    catch (e) { const el = this.$(errSel) || this.$('#perr'); el.textContent = e.message; }
  }

  // ---------- streaming services (kept by their canonical name, so "Netflix" covers "Netflix Standard with Ads")
  async loadCatalog() {
    this.$('#svlist').innerHTML = '<div class="sub">Loading…</div>';
    try { this.catalog = (await api('GET', '/api/catalog')).list || []; } catch (e) { this.catalog = []; }
    this.renderCatalog();
  }
  renderCatalog() {
    if (!this.catalog) return;
    const ours = new Set(store.ours || []);
    const q = norm(this.$('#svq').value);
    const list = this.catalog.filter((x) => !q || norm(x.name).includes(q));
    const top = q ? list : [...list.filter((x) => ours.has(x.canon)), ...list.filter((x) => !ours.has(x.canon)).slice(0, 24)];
    const logo = (x) => (x.logo ? `<img src="https://image.tmdb.org/t/p/w92${esc(x.logo)}" alt="" loading="lazy">` : '<span class="tx"></span>');
    this.$('#svlist').innerHTML = top.length ? top.map((x) => `<button class="svopt ${ours.has(x.canon) ? 'on' : ''}" data-a="svc|${esc(x.canon)}">${logo(x)}<span>${esc(x.name)}</span></button>`).join('')
      : `<div class="sub">${this.catalog.length ? 'No service by that name.' : 'Couldn’t load the services (is the TMDB key set?).'}</div>`;
  }
  async toggleSvc(canon) {
    const sel = new Set(store.ours || []);
    if (sel.has(canon)) sel.delete(canon); else sel.add(canon);
    try { const r = await api('POST', '/api/settings', { canon: [...sel] }); store.ours = r.canon; store.emit(); } catch (e) { this.$('#perr').textContent = 'Couldn’t save the services'; }
  }

  // ---------- notifications on this phone
  async notif() {
    const s = await (window.mvPushState?.() || Promise.resolve('none')).catch(() => 'none');
    const t = { on: 'On for this phone: recommendations to you, comments, and when you all want the same thing.', off: 'Off on this phone.',
      install: 'On an iPhone, add the app to your Home Screen first (Safari, Share, Add to Home Screen), then open it from there.', none: 'This browser can’t do notifications.' }[s];
    this.$('#nstate').textContent = t;
    this.$('#nbtn').textContent = s === 'on' ? 'Test or turn off' : s === 'off' ? 'Turn on' : 'How?';
    this.$('#nbtn').hidden = s === 'none';
  }
}
customElements.define('mv-settings', MvSettings);
