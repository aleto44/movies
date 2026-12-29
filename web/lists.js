// The lists: Movies, Shows, Christmas and Halloween (custom element <mv-list>), and the Stats tab (<mv-stats>).
// Ported from the Home Assistant Movies dashboard's card (watchlist.js, 2026-11-30 to 12-15). The look and the rules
// are the same; what changed is underneath: the data is the server's database (store.js), changes are single API
// calls the server applies in one go (merges, "just me", "seen it too", undo), and every phone updates live.
// Plain custom elements, no build step.
import { store, api } from './store.js';

const THEMES = {
  movies: { title: 'Movies', sub: 'Our movie watchlist', noun: 'movie', deco: ['🎬', '🍿', '🎞️', '⭐'],
    a: '#f43f5e', b: '#f59e0b', bg: 'linear-gradient(135deg,#3f0713 0%,#881337 50%,#b45309 100%)' },
  shows: { title: 'Shows', sub: 'Series we’re watching together', noun: 'show', deco: ['📺', '🛋️', '🍿', '✨'],
    a: '#8b5cf6', b: '#06b6d4', bg: 'linear-gradient(135deg,#1e1b4b 0%,#5b21b6 50%,#0e7490 100%)' },
  christmas: { title: 'Christmas Movies', sub: 'Our Christmas tradition', noun: 'movie', season: 'Christmas', snow: true,
    deco: ['🎄', '🎁', '❄️', '⛄'], a: '#ef4444', b: '#22c55e', bg: 'linear-gradient(135deg,#052e16 0%,#166534 45%,#991b1b 100%)' },
  halloween: { title: 'Halloween Movies', sub: 'Our spooky season tradition', noun: 'movie', season: 'Halloween',
    deco: ['🎃', '🦇', '👻', '🕸️'], a: '#f97316', b: '#a855f7', bg: 'linear-gradient(135deg,#120724 0%,#4c1d95 50%,#9a3412 100%)' },
};

// Each person's color (people.json on the server; these are the fallbacks).
const PCOL = ['#38bdf8', '#f472b6'];
const TZ = 'America/New_York';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const norm = (t) => String(t || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const posterUrl = (p) => `/poster${p}`;

// Date formatters are slow to make and a long list shows hundreds of dates, so each kind is made once.
const DTF = new Map();
const dtf = (lang, o) => {
  const k = lang + JSON.stringify(o);
  if (!DTF.has(k)) DTF.set(k, new Intl.DateTimeFormat(lang, o));
  return DTF.get(k);
};
const fmtD = (d, o = { month: 'short', day: 'numeric', year: 'numeric' }) => {
  if (!d) return '';
  if (/^\d{4}$/.test(d)) return d; // only the year known
  if (/^\d{4}-\d{2}$/.test(d)) o = { month: 'short', year: 'numeric' }; // day not known
  const [y, mo, dd = 1] = d.split('-').map(Number);
  return dtf('en-US', { ...o, timeZone: 'UTC' }).format(new Date(Date.UTC(y, mo - 1, dd)));
};
const monthKey = (d) => d.slice(0, 7);
const fmtLen = (min) => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}` : `${min}m`); // 112 -> 1h 52m
const fmtMonth = (k) => fmtD(`${k}-01`, { month: 'long', year: 'numeric' });

function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
// Redraws an open card (from `fresh`) around the comment being typed in it: the box itself never leaves the page, so the
// words, the cursor and the phone's keyboard stay.
function redrawAround(card, fresh) {
  let a = card.querySelector('[data-cmt]'), b = fresh.querySelector('[data-cmt]');
  if (!b) return fresh; // closed by now
  for (; a !== card; a = a.parentNode, b = b.parentNode) {
    for (const x of [...a.parentNode.childNodes]) if (x !== a) x.remove();
    const xs = [...b.parentNode.childNodes], n = xs.indexOf(b);
    a.before(...xs.slice(0, n)); a.after(...xs.slice(n + 1));
  }
  card.className = fresh.className;
  return card;
}
function initial(t) { const s = t.replace(/^(the|a|an)\s+/i, ''); return (s.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase(); }

const STYLE = `
  :host { display:block; --card-bg: var(--ha-card-background, var(--card-background-color, #fff)); --line: var(--divider-color, rgba(127,127,127,.2));
    --fg: var(--primary-text-color); --fg2: var(--secondary-text-color); }
  * { box-sizing: border-box; }
  button { font: inherit; border: none; cursor: pointer; -webkit-tap-highlight-color: transparent; background: none; color: inherit; padding: 0; }
  input { font: inherit; font-size: 16px; color: var(--fg); }
  .wrap { max-width: 860px; margin: 0 auto; padding: 12px 12px 96px; }

  .hero { position: relative; overflow: hidden; border-radius: 28px; padding: 26px 22px 20px; color: #fff; background: var(--bg);
    box-shadow: 0 18px 40px -20px color-mix(in srgb, var(--a) 70%, transparent); isolation: isolate; }
  .hero .deco { position: absolute; font-size: 62px; opacity: .2; z-index: -1; filter: saturate(1.2); user-select: none; }
  .hero .d0 { right: 14px; top: 6px; transform: rotate(12deg); font-size: 84px; opacity: .28; }
  .hero .d1 { right: 120px; top: 70px; transform: rotate(-14deg); font-size: 40px; }
  .hero .d2 { right: 40px; bottom: -8px; transform: rotate(-6deg); }
  .hero .d3 { right: 190px; top: 2px; font-size: 30px; transform: rotate(18deg); }
  .hero.snow::before { content: ''; position: absolute; inset: -200px 0 0 0; z-index: -1; pointer-events: none; opacity: .55;
    background-image: radial-gradient(2.5px 2.5px at 20px 30px, #fff, transparent), radial-gradient(2px 2px at 90px 120px, #fff, transparent),
      radial-gradient(3px 3px at 160px 60px, #fff, transparent), radial-gradient(1.5px 1.5px at 60px 170px, #fff, transparent),
      radial-gradient(2px 2px at 140px 190px, #fff, transparent);
    background-size: 200px 200px; animation: snow 14s linear infinite; }
  @keyframes snow { to { transform: translateY(200px); } }
  .kicker { font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; opacity: .75; }
  .hero h1 { margin: 4px 0 0; font-size: 32px; line-height: 1.05; font-weight: 800; letter-spacing: -.02em; }
  .hero p { margin: 6px 0 0; opacity: .85; font-size: 15px; }
  .chips { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 18px; align-items: stretch; }
  .chip { background: rgba(255,255,255,.14); border: 1px solid rgba(255,255,255,.16); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
    border-radius: 16px; padding: 8px 13px; min-width: 78px; }
  .chip b { display: block; font-size: 22px; font-weight: 800; line-height: 1.1; }
  .chip span { font-size: 12px; opacity: .8; }
  .pick { margin-left: auto; display: flex; align-items: center; gap: 8px; padding: 0 16px; border-radius: 16px; font-weight: 700; font-size: 14px;
    background: #fff; color: #111; box-shadow: 0 6px 16px -6px rgba(0,0,0,.5); transition: transform .1s; min-height: 48px; }
  .pick:active { transform: scale(.95); }
  .bar { height: 8px; border-radius: 4px; background: rgba(255,255,255,.18); margin-top: 16px; overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 4px; background: linear-gradient(90deg, #fff, color-mix(in srgb, var(--b) 40%, #fff)); transition: width .5s; }
  .barlbl { font-size: 13px; margin-top: 6px; opacity: .85; }

  .views { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(118px, 1fr); gap: 8px; margin: 14px -12px 0; padding: 0 12px 4px;
    overflow-x: auto; scrollbar-width: none; scroll-snap-type: x proximity; } .views::-webkit-scrollbar { display: none; } .view { scroll-snap-align: start; }
  .view { position: relative; border-radius: 18px; padding: 10px 12px 11px; background: var(--card-bg); border: 1px solid var(--line); text-align: left;
    display: grid; gap: 4px; align-content: start; box-shadow: var(--ha-card-box-shadow, none); transition: transform .1s, border-color .2s; min-width: 0; }
  .view:active { transform: scale(.97); }
  .view.on { border-color: var(--vc, var(--a)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--vc, var(--a)) 28%, transparent);
    background: color-mix(in srgb, var(--vc, var(--a)) 9%, var(--card-bg)); }
  .view .top { display: flex; align-items: center; gap: 4px; }
  .view .top .n { margin-left: auto; font-size: 12px; font-weight: 800; min-width: 22px; text-align: center; padding: 2px 7px; border-radius: 999px;
    background: color-mix(in srgb, var(--vc, var(--a)) 16%, transparent); color: var(--fg); }
  .view .top .n.z { opacity: .45; }
  .view .nm { font-weight: 750; font-size: 15px; color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .view .sub { font-size: 12px; color: var(--fg2); line-height: 1.25; }
  .av { width: 24px; height: 24px; border-radius: 50%; flex: none; display: grid; place-items: center; font-size: 12px; font-weight: 800; color: #fff;
    background: var(--c); box-shadow: 0 0 0 2px var(--card-bg); }
  .av.emo { background: none; box-shadow: none; font-size: 19px; }
  .arr { font-weight: 900; font-size: 15px; color: var(--fg2); }
  .flow { display: inline-flex; align-items: center; gap: 8px; padding: 5px 12px 5px 5px; border-radius: 999px; background: rgba(0,0,0,.22);
    border: 1px solid rgba(255,255,255,.18); font-weight: 750; font-size: 14px; }
  .flow .av { box-shadow: 0 0 0 2px rgba(255,255,255,.5); }
  .flow .arr { color: #fff; opacity: .85; letter-spacing: -2px; }
  .flow small { font-weight: 600; opacity: .8; font-size: 12px; }
  .add { display: flex; gap: 8px; margin: 14px 0 4px; padding: 6px 6px 6px 14px; border-radius: 20px; background: var(--card-bg);
    border: 1px solid var(--line); align-items: center; box-shadow: var(--ha-card-box-shadow, none); }
  .add:focus-within { border-color: var(--a); box-shadow: 0 0 0 3px color-mix(in srgb, var(--a) 25%, transparent); }
  .add .ico { font-size: 20px; }
  .add input { flex: 1; min-width: 0; border: none; background: transparent; outline: none; padding: 10px 4px; }
  .add button { height: 44px; padding: 0 18px; border-radius: 15px; font-weight: 700; color: #fff; background: linear-gradient(135deg, var(--a), var(--b)); }
  .add button.dim { opacity: .45; }
  .hint { font-size: 13px; color: var(--fg2); margin: 6px 8px 0; min-height: 18px; }

  .sec { display: flex; align-items: baseline; gap: 8px; margin: 24px 6px 10px; }
  .sec h2 { margin: 0; font-size: 19px; font-weight: 750; color: var(--fg); letter-spacing: -.01em; }
  .sec .n { font-size: 13px; font-weight: 700; color: var(--a); background: color-mix(in srgb, var(--a) 14%, transparent); padding: 2px 9px; border-radius: 999px; }
  .sec .r { margin-left: auto; font-size: 13px; color: var(--fg2); }
  .month { font-size: 13px; font-weight: 700; color: var(--fg2); text-transform: uppercase; letter-spacing: .08em; margin: 16px 8px 8px; display: flex; gap: 8px; }
  .month::after { content: ''; flex: 1; height: 1px; background: var(--line); align-self: center; }

  /* Cards off screen aren't laid out or painted until they're near: with 800 of them that was most of the wait when switching lists. */
  .item { content-visibility: auto; contain-intrinsic-height: auto 105px; }
  .item { scroll-margin-top: calc(env(safe-area-inset-top) + 84px); border-radius: 20px; background: var(--card-bg); border: 1px solid var(--line); margin-bottom: 8px; overflow: hidden;
    box-shadow: var(--ha-card-box-shadow, none); transition: box-shadow .3s, border-color .3s; }
  .item.hl { border-color: var(--b); box-shadow: 0 0 0 3px color-mix(in srgb, var(--b) 45%, transparent); animation: glow 1.2s ease 2; }
  @keyframes glow { 50% { box-shadow: 0 0 0 7px color-mix(in srgb, var(--b) 25%, transparent); } }
  .main { display: flex; gap: 12px; align-items: center; padding: 10px 10px 10px 10px; cursor: pointer; }
  .poster img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
  .poster em { z-index: 1; }
  .add { scroll-margin-top: 64px; }
  .wrap.typing { padding-bottom: 100vh; } /* room to scroll the add box to the top even when the list is short */
  .drop { margin: 6px 0 0; border-radius: 18px; background: var(--card-bg); border: 1px solid var(--line); overflow: hidden auto; overscroll-behavior: contain;
    box-shadow: 0 16px 36px -18px rgba(0,0,0,.45); position: relative; z-index: 5; }
  .res { display: flex; gap: 12px; width: 100%; text-align: left; padding: 9px 12px; border-top: 1px solid var(--line); align-items: center; }
  .res:first-child { border-top: none; }
  .res:active, .res:hover { background: color-mix(in srgb, var(--a) 10%, transparent); }
  .res img, .res .noimg { width: 40px; height: 60px; border-radius: 7px; object-fit: cover; flex: none; background: color-mix(in srgb, var(--fg) 10%, transparent);
    display: grid; place-items: center; font-weight: 800; color: var(--fg2); }
  .res .rt { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
  .res b { font-size: 15px; color: var(--fg); } .res small { font-size: 12.5px; color: var(--fg2); }
  .res .ov { font-size: 12.5px; color: var(--fg2); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .res.plain { font-weight: 650; color: var(--a); padding: 14px; }
  .modal { position: fixed; inset: 0; z-index: 20; background: rgba(0,0,0,.45); display: flex; align-items: flex-start; justify-content: center; padding: calc(env(safe-area-inset-top) + 70px) 12px 40px; }
  .modal[hidden], .drop[hidden] { display: none; }
  .sheet { width: 100%; max-width: 520px; max-height: 100%; overflow: auto; background: var(--card-bg); border-radius: 22px; padding: 14px; }
  .sheet .mh { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; color: var(--fg); } .sheet .mh b { flex: 1; font-size: 16px; }
  .sheet input { width: 100%; padding: 11px 13px; border-radius: 13px; border: 1px solid var(--line); background: color-mix(in srgb, var(--fg) 4%, transparent); outline: none; margin-bottom: 8px; }
  .poster { width: 46px; height: 69px; border-radius: 9px; flex: none; display: grid; place-items: center; font-weight: 800; font-size: 23px; color: #fff;
    position: relative; text-shadow: 0 1px 3px rgba(0,0,0,.35); box-shadow: inset 0 0 0 1px rgba(255,255,255,.15), 0 4px 10px -4px rgba(0,0,0,.4); }
  .poster em { position: absolute; bottom: -3px; right: -5px; font-style: normal; font-size: 15px; text-shadow: none; }
  .item.done .poster { filter: saturate(.75); }
  .info { flex: 1; min-width: 0; }
  .t { font-size: 16px; font-weight: 650; color: var(--fg); line-height: 1.25; overflow-wrap: anywhere; }
  .meta { font-size: 12.5px; color: var(--fg2); margin-top: 4px; display: flex; flex-wrap: wrap; gap: 3px 10px; line-height: 1.35; }
  .meta .ok { color: color-mix(in srgb, var(--b) 75%, var(--fg)); font-weight: 600; }
  .meta .nt { width: 100%; font-style: italic; }
  .wpick { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 10px 0; } .wpick input { flex: 1; min-width: 150px; }
  .where { display: flex; flex-direction: column; gap: 10px; } .b.wh { display: flex; align-items: center; gap: 12px; text-align: left; padding: 14px; width: 100%; }
  .b.wh .wi { font-size: 22px; width: 28px; text-align: center; } .b.wh b { display: block; font-size: 15.5px; } .b.wh small { display: block; opacity: .75; font-weight: 500; margin-top: 2px; }
  .sheet .acts { margin-top: 4px; } .wseg { display: flex; gap: 8px; margin: 0 0 12px; } .wseg .b { flex: 1; }
  .rec.tog { font-weight: 650; } .det .unw { justify-self: start; margin-top: 4px; } #wr .f { margin: 2px 0 12px; display: flex; flex-direction: column; gap: 6px; } #wr label { font-size: 12px; font-weight: 700; color: var(--fg2); text-transform: uppercase; letter-spacing: .06em; } .sheet .wpick input { width: auto; margin: 0; } .wsave { width: 100%; text-align: center; justify-content: center; padding: 14px; font-size: 16px; } #wd.off { opacity: .4; }
  .poster .by { position: absolute; top: -5px; left: -6px; z-index: 1; } .poster .by .av { width: 20px; height: 20px; font-size: 10.5px; box-shadow: 0 0 0 2px var(--card-bg); }
  .rec { display: inline-flex; align-items: center; gap: 4px; } .rec .av { width: 16px; height: 16px; font-size: 9.5px; }
  .cmts { display: grid; gap: 8px; }
  .cmt { display: flex; gap: 8px; align-items: flex-start; } .cmt .av { margin-top: 2px; }
  .cmt .cb { flex: 1; min-width: 0; background: color-mix(in srgb, var(--fg) 6%, transparent); border-radius: 4px 14px 14px 14px; padding: 7px 11px; }
  .cmt.me .cb { background: color-mix(in srgb, var(--a) 14%, transparent); }
  .cmt .ch { display: flex; gap: 8px; align-items: baseline; font-size: 13px; color: var(--fg); } .cmt .ch small { color: var(--fg2); font-size: 12px; }
  .cmt .ct { font-size: 14.5px; color: var(--fg); overflow-wrap: anywhere; margin-top: 1px; }
  .x.sm { width: 24px; height: 24px; font-size: 15px; margin-left: auto; border-radius: 8px; }
  .cadd { display: flex; gap: 8px; margin-top: 8px; } .cadd input { flex: 1; min-width: 0; }
  .meta .cm { display: inline-flex; align-items: center; gap: 5px; font-style: normal; } .meta .cm .av { width: 16px; height: 16px; font-size: 9.5px; }
  .meta .cm span { font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; } .meta .cm small { color: var(--fg2); flex: none; }
  .svc { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; align-items: center; }
  .lg { width: 24px; height: 24px; border-radius: 6px; object-fit: cover; flex: none; }
  .svc.big .lg { width: 34px; height: 34px; border-radius: 9px; }
  .lg[data-act] { cursor: pointer; }
  .lg.our { box-shadow: 0 0 0 2px var(--b); }
  .lg.tx { width: auto; height: auto; padding: 3px 7px; font-size: 11px; font-weight: 700; background: color-mix(in srgb, var(--fg) 10%, transparent); color: var(--fg); }
  .nos { font-size: 12px; color: var(--fg2); font-style: italic; }
  .wg { display: grid; gap: 3px; margin-bottom: 6px; } .wg small { font-size: 12px; color: var(--fg2); }
  .wlink { font-size: 13px; color: var(--a); text-decoration: none; font-weight: 650; }
  .gear { position: absolute; top: 12px; right: 12px; z-index: 2; width: 38px; height: 38px; border-radius: 12px; font-size: 18px;
    background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.2); backdrop-filter: blur(6px); }
  .frow { display: flex; align-items: center; gap: 10px; margin: 16px 6px 0; }
  .fchip { display: flex; align-items: center; gap: 9px; padding: 8px 13px 8px 9px; border-radius: 999px; font-size: 13.5px; font-weight: 650;
    background: color-mix(in srgb, var(--fg) 7%, transparent); color: var(--fg); }
  .fchip .sw { width: 30px; height: 18px; border-radius: 9px; background: color-mix(in srgb, var(--fg) 22%, transparent); position: relative; transition: background .2s; }
  .fchip .sw::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; transition: left .2s; }
  .fchip.on .sw { background: var(--a); } .fchip.on .sw::after { left: 14px; }
  .hid { font-size: 13px; color: var(--fg2); }
  .svgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
  .svopt { display: flex; align-items: center; gap: 9px; padding: 7px 9px; border-radius: 12px; text-align: left; font-size: 13.5px; font-weight: 600;
    color: var(--fg); background: color-mix(in srgb, var(--fg) 5%, transparent); border: 2px solid transparent; }
  .svopt .lg { width: 30px; height: 30px; } .svopt span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .svopt.on { border-color: var(--a); background: color-mix(in srgb, var(--a) 14%, transparent); }
  .credit { font-size: 11.5px; color: var(--fg2); margin-top: 12px; text-align: center; }
  .stars { letter-spacing: 1px; } .stars i { font-style: normal; color: color-mix(in srgb, var(--fg) 25%, transparent); }
  .stars i.f { color: #f59e0b; }
  .stars i.h, .rate button.half { background: linear-gradient(90deg, #f59e0b 50%, color-mix(in srgb, var(--fg) 25%, transparent) 50%);
    -webkit-background-clip: text; background-clip: text; color: transparent; }
  .yrs { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 5px; }
  .yr { font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: color-mix(in srgb, var(--b) 16%, transparent); color: color-mix(in srgb, var(--b) 70%, var(--fg)); }
  .yr.now { background: linear-gradient(135deg, var(--a), var(--b)); color: #fff; }
  .check { width: 46px; height: 46px; border-radius: 50%; flex: none; display: grid; place-items: center; font-size: 22px; font-weight: 800;
    border: 2.5px solid color-mix(in srgb, var(--a) 55%, transparent); color: transparent; transition: transform .12s, background .2s; }
  .check:active { transform: scale(.88); }
  .check.on { background: linear-gradient(135deg, var(--a), var(--b)); border-color: transparent; color: #fff; animation: pop .35s ease; }
  .check.play { color: var(--a); font-size: 18px; }
  .check.season { width: auto; min-width: 58px; padding: 0 12px; border-radius: 23px; color: var(--a); font-size: 14px; }
  .item.dropped { opacity: .72; } .item.dropped .poster { filter: grayscale(1); }
  .pips { display: flex; gap: 3px; margin-top: 7px; max-width: 220px; }
  .pips i { flex: 1; height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--fg) 12%, transparent); }
  .pips i.on { background: linear-gradient(90deg, var(--a), var(--b)); }
  .step { display: flex; align-items: center; gap: 10px; color: var(--fg); } .step b { min-width: 24px; text-align: center; font-size: 18px; } .step span { color: var(--fg2); font-size: 13px; }
  .sn { font-size: 14px; color: var(--fg); min-width: 28px; }
  @keyframes pop { 40% { transform: scale(1.18); } }

  .det { padding: 4px 14px 14px; display: grid; gap: 12px; border-top: 1px dashed var(--line); margin: 0 10px; }
  .det .f { display: grid; gap: 5px; }
  .det label { font-size: 12px; font-weight: 700; color: var(--fg2); text-transform: uppercase; letter-spacing: .06em; padding-top: 10px; }
  .det input { width: 100%; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--line); background: color-mix(in srgb, var(--fg) 4%, transparent); outline: none; }
  .det input:focus { border-color: var(--a); }
  .det .rtime { font-size: 17px; font-weight: 600; }
  .det .ovl { justify-self: start; padding: 10px 0 0; font-size: 15px; font-weight: 650; color: var(--a); background: none; border: 0; cursor: pointer; }
  .det .ovt { font-size: 15px; line-height: 1.45; }
  .det .ovg { font-size: 12px; color: var(--fg2); }
  .det .dim { color: var(--fg2); }
  .det .dates { display: flex; flex-wrap: wrap; gap: 8px; }
  .det .dates span { display: flex; gap: 4px; align-items: center; }
  .det .dates input { width: auto; }
  .rate { display: flex; gap: 2px; }
  .rate button { font-size: 30px; line-height: 1; color: color-mix(in srgb, var(--fg) 22%, transparent); padding: 2px; }
  .rate button.on { color: #f59e0b; }
  .acts { display: flex; gap: 8px; flex-wrap: wrap; }
  .b { display: inline-flex; align-items: center; gap: 4px; padding: 10px 14px; border-radius: 13px; font-size: 14px; font-weight: 650; background: color-mix(in srgb, var(--fg) 7%, transparent); color: var(--fg); }
  .b .av { width: 20px; height: 20px; font-size: 11px; }
  .seen { font-size: 12.5px; font-weight: 700; color: var(--a); background: color-mix(in srgb, var(--a) 12%, transparent);
    border: 0; border-radius: 999px; padding: 3px 10px; cursor: pointer; }
  .pr { display: inline-flex; align-items: center; gap: 4px; } .pr .av { width: 16px; height: 16px; font-size: 9.5px; }
  .prow { display: flex; align-items: center; gap: 10px; } .prow .pn { min-width: 84px; font-weight: 650; color: var(--fg); font-size: 14px; }
  .b.p { background: linear-gradient(135deg, var(--a), var(--b)); color: #fff; }
  .b.del { color: #dc2626; }
  .b.del.sure { background: #dc2626; color: #fff; }
  .x { width: 34px; height: 34px; border-radius: 10px; font-size: 18px; color: var(--fg2); background: color-mix(in srgb, var(--fg) 6%, transparent); }

  .hist { border-radius: 20px; background: var(--card-bg); border: 1px solid var(--line); overflow: hidden; margin-bottom: 10px; box-shadow: var(--ha-card-box-shadow, none); }
  .hist .hh { display: flex; align-items: center; gap: 10px; padding: 14px 16px; font-weight: 750; color: var(--fg); font-size: 16px;
    background: linear-gradient(90deg, color-mix(in srgb, var(--a) 12%, transparent), transparent); }
  .hist .hh small { margin-left: auto; font-weight: 600; color: var(--fg2); font-size: 13px; }
  .hrow { display: flex; gap: 10px; padding: 10px 16px; border-top: 1px solid var(--line); font-size: 15px; color: var(--fg); align-items: center; }
  .hrow .d { margin-left: auto; color: var(--fg2); font-size: 13px; white-space: nowrap; }

  .empty { text-align: center; padding: 26px 16px; color: var(--fg2); border: 2px dashed var(--line); border-radius: 20px; font-size: 14.5px; }
  .empty b { display: block; font-size: 34px; margin-bottom: 6px; }
  .toast { position: fixed; left: 50%; bottom: 24px; transform: translate(-50%, 140%); opacity: 0; transition: transform .3s, opacity .3s; z-index: 10;
    background: #111827; color: #fff; padding: 12px 14px 12px 18px; border-radius: 16px; display: flex; gap: 14px; align-items: center; font-size: 14.5px;
    box-shadow: 0 12px 30px -10px rgba(0,0,0,.6); max-width: calc(100vw - 24px); }
  .toast.show { transform: translate(-50%, 0); opacity: 1; }
  .toast button { color: var(--b); font-weight: 800; padding: 4px 6px; }
  @media (max-width: 520px) { .view { padding: 9px 9px 10px; } .view .nm { font-size: 14px; } .view .sub { font-size: 11.5px; } }
  @media (max-width: 520px) { .hero h1 { font-size: 27px; } .chip { flex: 1 1 0; min-width: 0; padding: 8px 9px; } .chip span { display: block; line-height: 1.2; } .pick { margin-left: 0; flex: 1 0 100%; justify-content: center; } .hero .d1, .hero .d3 { display: none; } }
`;

class MvList extends HTMLElement {
  setConfig(c) {
    if (!c?.list) throw new Error('list is required');
    this._config = c;
    this._t = THEMES[c.theme] || THEMES.movies;
    this._kind = this._t.season ? 'holiday' : c.theme === 'shows' ? 'shows' : 'movies';
    this._open = new Set();
    const pp = store.people.map((p) => p.name);
    this._people = pp;
    // Views: 'us' (Together: everyone) and one list per person, holding their own picks and others' recommendations
    // for them; each item shows who recommended it.
    this._views = this._kind === 'holiday' ? ['us'] : ['us', ...pp];
    let v = 'us'; try { v = localStorage.getItem(this.viewKey) || 'us'; } catch (e) { /* private mode */ }
    if (v.includes('>')) v = v.split('>')[1]; // saved by the older five-list version
    this._view = this._views.includes(v) ? v : 'us';
  }
  get viewKey() { return `mv-view:${this._config.list}`; }
  setView(v) {
    if (!this._views.includes(v) || v === this._view) return;
    this._view = v; this._open.clear(); this._confirm = null;
    try { localStorage.setItem(this.viewKey, v); } catch (e) { /* private mode */ }
    this.$('q').placeholder = this.placeholder(); this.onQuery();
    this._renderLists(true);
  }
  // The current view's direction: null together, else { from, to }.
  // The current view as { from, to }: things added here are from me (my own pick, or my recommendation for the other).
  get dir() {
    if (this._view === 'us') return null;
    const to = this._view, me = this.person(this.me());
    return { from: this._people.includes(me) ? me : to, to };
  }
  person(name) { return this._people.find((p) => p.toLowerCase() === String(name).toLowerCase()) || String(name); }
  pcol(name) { const i = this._people.findIndex((p) => p.toLowerCase() === String(name).toLowerCase()); return store.people[i]?.color || PCOL[i < 0 ? 0 : i]; }
  av(name) { return `<span class="av" style="--c:${this.pcol(name)}">${esc(initial(name))}</span>`; }
  isMe(name) { return !!name && this.me().toLowerCase() === String(name).toLowerCase(); }
  viewName(v) { return v === 'us' ? 'Together' : this.isMe(v) ? 'your list' : `${v}’s list`; }
  get own() { const d = this.dir; return !!d && d.from === d.to; } // the current view is someone's own list
  addedMsg(title) {
    const d = this.dir;
    if (!d) return `Added “${title}” ${this._t.deco[1]}`;
    return d.from === d.to ? `Added “${title}” to ${this.isMe(d.to) ? 'your' : `${d.to}’s`} list ${this._t.deco[1]}` : `Recommended “${title}” to ${d.to} ${this._t.deco[1]}`;
  }
  placeholder() {
    const t = this._t, d = this.dir;
    if (d && d.from === d.to) return `Add a ${t.noun} to ${this.isMe(d.to) ? 'your' : `${d.to}’s`} list…`;
    if (d) return `Recommend a ${t.noun} to ${d.to}…`;
    return `Add a ${t.noun}${t.season ? ' to the list' : ' we want to watch'}…`;
  }
  // Words for the current view: "we" together, the recipient's name in a suggestion view.
  get w() {
    const d = this.dir;
    return d ? { who: d.to, whos: `${d.to}’s`, has: `${d.to} has`, is: `${d.to} is` } : { who: 'We', whos: 'Our', has: 'We’ve', is: 'We’re' };
  }
  // Mounted by the page (app.js) once the store has loaded; re-renders whenever any phone changes something.
  connectedCallback() {
    if (!this.shadowRoot) this._build();
    if (!this._off) this._off = store.on(() => { this._items = store.lists[this._config.list]; this._ours = new Set(store.ours || []); this._renderLists(); });
    this._items = store.lists[this._config.list];
    this._renderLists();
  }
  disconnectedCallback() { this._off?.(); this._off = null; }

  // ---------- dates ----------
  get tz() { return TZ; }
  today() { return dtf('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  // A holiday season's year. Christmas movies watched in January still count for the Christmas just gone.
  seasonOf(d) { const y = +d.slice(0, 4); return this._config.theme === 'christmas' && +d.slice(5, 7) === 1 ? y - 1 : y; }
  get season() { return this.seasonOf(this.today()); }
  me() { return store.me?.name || ''; }

  // ---------- model ----------
  model() {
    return (this._items || []).map((e) => {
      const m = e;
      const dropped = !!m.dropped;
      const wq = this._kind !== 'holiday' && !dropped && !m.watched.length && m.wq;
      const done = !dropped && (m.watched.length > 0 || wq);
      const now = m.watched.filter((d) => this.seasonOf(d) === this.season);
      const logN = Object.keys(m.log).map(Number).sort((a, b) => a - b);
      const lastS = logN.length ? logN[logN.length - 1] : 0;
      return { ...m, wq, view: m.from && m.to ? this.person(m.to) : 'us', uid: String(e.id), title: e.title, pos: e.pos, done, seasonDates: now, thisSeason: now.length > 0,
        logN, lastS, lastSDate: lastS ? m.log[lastS] : '',
        watching: this._kind === 'shows' && !done && !dropped && !!(m.started || m.progress || logN.length), last: m.watched[m.watched.length - 1] || '' };
    });
  }
  // One change to one entry. The server applies it (and any merge it implies) in one go; undo is its token.
  async save(it, patch = {}, rename) {
    const body = { ...patch };
    for (const k of ['comments', 'from', 'to', 'uid', 'view']) delete body[k];
    if (rename) body.title = rename;
    // On someone's own list, say whose stars: it may have gone to Together by now.
    if (it.to && body.rating !== undefined) { body.ratings = { [it.to]: body.rating }; delete body.rating; }
    try { const r = await api('PATCH', `/api/entries/${it.id}`, body); this._undo = r.undo; }
    catch (e) { this.toast(`Couldn’t save: ${e.message || e}`); throw e; }
  }
  async call(method, path, body, okMsg) {
    try { const r = await api(method, path, body); this._undo = r.undo || null; if (okMsg) this.toast(okMsg, !!r.undo); return r; }
    catch (e) { this.toast(`Couldn’t save: ${e.message || e}`); throw e; }
  }
  moveTo(it, to, both = false) { return api('POST', `/api/entries/${it.id}/move`, { to, both }).then((r) => { this._undo = r.undo; return r; }); }

  // ---------- static frame (the add box keeps focus across updates) ----------
  _build() {
    const t = this._t;
    this.style.setProperty('--a', t.a); this.style.setProperty('--b', t.b); this.style.setProperty('--bg', t.bg);
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${STYLE}</style><div class="wrap">
      <div id="hero"></div><div id="views"></div>
      <form class="add" id="addf" autocomplete="off"><span class="ico">${t.deco[0]}</span>
        <input id="q" enterkeyhint="done" placeholder="${esc(this.placeholder())}" maxlength="120">
        <button id="addb" type="submit">Add</button></form>
      <div class="drop" id="drop" hidden></div>
      <div class="hint" id="hint"></div>
      <div id="lists"></div></div>
      <div class="modal" id="modal" hidden><div class="sheet"><div class="mh"><b id="mt">Find the poster</b><button class="x" id="mx">✕</button></div>
        <input id="mq" placeholder="Search…" enterkeyhint="search" autocomplete="off"><div id="mres"></div></div></div>
      <div class="modal" id="svcm" hidden><div class="sheet"><div class="mh"><b>Our streaming services</b><button class="x" data-act="svcx|">✕</button></div>
        <div class="hint" style="margin:0 0 8px">Tick what you have. Shared by both of you; each title then shows only these.</div>
        <input id="svq" placeholder="Search services…" autocomplete="off"><div class="svgrid" id="svlist"></div>
        <div class="credit">Where-to-watch data: JustWatch, via TMDB (US).</div></div></div>
      <div class="modal" id="when" hidden><div class="sheet"><div class="mh"><b id="wt"></b><button class="x" data-act="whenx|">✕</button></div>
        <div class="wpick"><input type="date" id="wd" aria-label="Date"><button class="b" id="wn" data-act="when|none">I don’t remember</button></div>
        <div id="wr"></div>
        <button class="b p wsave" data-act="when|save">Save</button></div></div>
      <div class="modal" id="where" hidden><div class="sheet"><div class="mh"><b id="wht"></b><button class="x" data-act="wherex|">✕</button></div>
        <div class="where"><button class="b wh" data-act="where|list"><span class="wi">📋</span><span><b id="whl"></b><small id="whls"></small></span></button>
        <button class="b wh" data-act="where|seen"><span class="wi">✓</span><span><b id="whs"></b><small>Pick when, and rate it</small></span></button></div></div></div>
      <div class="toast" id="toast"><span id="tmsg"></span><button id="tundo" hidden>Undo</button></div>`;
    this.$ = (id) => root.getElementById(id);
    this.$('addf').addEventListener('submit', (e) => { e.preventDefault(); this.add(); });
    // iOS (keyboard suggestions, dictation, autocorrect) doesn't always send 'input', so listen for the others too.
    for (const ev of ['input', 'keyup', 'change', 'compositionend', 'paste']) this.$('q').addEventListener(ev, () => setTimeout(() => this.onQuery(), 0));
    this.$('q').addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closeDrop(); });
    this.$('q').addEventListener('blur', () => setTimeout(() => {
      if (this.shadowRoot.activeElement?.id !== 'q') { this.closeDrop(); this.shadowRoot.querySelector('.wrap').classList.remove('typing'); }
    }, 600));
    // Phones: the keyboard covers the bottom half, so bring the add box to the top and fit the suggestions above the keyboard.
    // Only while the keyboard is opening (1.5 s after focus), and never once a finger moves: iOS fires 'resize' while
    // you scroll too, and pulling the box back up each time fought the scroll (seen on iPhones).
    this.$('q').addEventListener('focus', () => {
      this.shadowRoot.querySelector('.wrap').classList.add('typing');
      this._pinUntil = Date.now() + 1500;
      setTimeout(() => { if (Date.now() < this._pinUntil) this.toTop(); }, 350);
    });
    window.addEventListener('touchmove', () => { this._pinUntil = 0; }, { passive: true });
    window.addEventListener('wheel', () => { this._pinUntil = 0; }, { passive: true });
    window.visualViewport?.addEventListener('resize', () => {
      if (this.shadowRoot.activeElement?.id !== 'q') return;
      if (Date.now() < this._pinUntil) this.toTop(); else this.fitDrop();
    });
    for (const ev of ['mousedown', 'pointerdown']) this.$('drop').addEventListener(ev, (e) => e.preventDefault()); // keep focus so a tap lands
    this.$('mx').addEventListener('click', () => this.closeFind());
    this.$('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') this.closeFind(); });
    this.$('mq').addEventListener('input', () => this.findSearch());
    this.$('svq').addEventListener('input', () => this.renderCatalog());
    this.$('svcm').addEventListener('click', (e) => { if (e.target.id === 'svcm') this.$('svcm').hidden = true; });
    for (const ev of ['input', 'change', 'click']) this.$('wd').addEventListener(ev, () => this.noDate(false));
    this.$('when').addEventListener('click', (e) => { if (e.target.id === 'when') { this.$('when').hidden = true; this._whenCb = null; this._wr = null; } });
    this.$('where').addEventListener('click', (e) => { if (e.target.id === 'where') this.whereDone(null); });
    root.addEventListener('error', (e) => this.posterError(e.target), true);
    this._lookup = true;
    this._prov = {}; this._pn = {}; this._asked = new Set();
    try { this._onlyOurs = localStorage.getItem('mv-only-ours') === '1'; } catch (e) { /* private mode */ }
    this.loadSettings();
    this.$('tundo').addEventListener('click', () => this.undo());
    root.addEventListener('click', (ev) => {
      const el = ev.composedPath().find((n) => n.dataset?.act);
      if (!el) return;
      ev.preventDefault();
      const [a, uid, x] = el.dataset.act.split('|');
      this.act(a, uid, x, el);
    });
    root.addEventListener('change', (ev) => {
      const el = ev.target; if (!el.dataset?.f) return;
      const [f, uid, x] = el.dataset.f.split('|');
      this.field(f, uid, x, el.value.trim());
    });
    root.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      if (ev.target.dataset?.cmt) { ev.preventDefault(); this.act('cmt', ev.target.dataset.cmt); } else if (ev.target.dataset?.f) ev.target.blur();
    });
    root.addEventListener('focusout', () => setTimeout(() => { if (this._pending && !this.editing()) this._renderLists(); }, 0));
    this._renderLists();
  }
  editing() { const a = this.shadowRoot?.activeElement; return a && a.tagName === 'INPUT' && !['q', 'mq', 'wd', 'svq'].includes(a.id) && !a.dataset.cmt; }

  // ---------- TMDB lookup (through the server): suggestions while typing, posters ----------
  get searchType() { return this._kind === 'shows' ? 'tv' : this._kind === 'holiday' ? 'multi' : 'movie'; }
  async search(q, type = this.searchType) {
    const key = `${type}|${q.toLowerCase()}`;
    this._cache = this._cache || new Map();
    if (!this._cache.has(key)) {
      this._cache.set(key, api('GET', `/api/search?type=${type}&q=${encodeURIComponent(q)}`).then((r) => r.results || []).catch(() => []));
    }
    return this._cache.get(key);
  }
  resultHTML(r, n, act, type) {
    return `<button class="res" data-act="${act}|${n}">${r.thumb ? `<img src="${esc(r.thumb)}" alt="" loading="lazy">` : `<span class="noimg">${esc(initial(r.title))}</span>`}
      <span class="rt"><b>${esc(r.title)}</b><small>${[r.year, type === 'multi' ? (r.type === 'tv' ? 'TV show' : 'Movie') : ''].filter(Boolean).join(' · ')}</small>
      ${r.overview ? `<span class="ov">${esc(r.overview)}</span>` : ''}</span></button>`;
  }
  toTop() {
    // Leave room for HA's header, measured: in the phone apps it's taller (status bar / notch), and a fixed guess
    // put the add box, Add button included, behind the tabs, where it couldn't be tapped.
    const f = this.$('addf');
    f.style.scrollMarginTop = `${this.headerBottom() + 10}px`;
    f.scrollIntoView({ block: 'start', behavior: 'smooth' });
    clearTimeout(this._fitT); this._fitT = setTimeout(() => this.fitDrop(), 400);
  }
  headerBottom() {
    const b = document.getElementById('tabs')?.getBoundingClientRect().bottom;
    return b > 0 && b < 400 ? b : 56;
  }
  fitDrop() {
    const d = this.$('drop'); if (d.hidden) return;
    const vv = window.visualViewport;
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    d.style.maxHeight = `${Math.max(140, bottom - d.getBoundingClientRect().top - 8)}px`;
  }
  closeDrop() { const d = this.$('drop'); if (d) d.hidden = true; } // keeps _results: a tap can land just after the keyboard closes
  async suggest(q) {
    const seq = (this._seq = (this._seq || 0) + 1);
    const res = await this.search(q);
    if (seq !== this._seq || this.$('q').value.trim() !== q) return;
    this._results = res.slice(0, 6);
    const d = this.$('drop');
    d.innerHTML = this._results.map((r, n) => this.resultHTML(r, n, 'pickadd', this.searchType)).join('')
      + `<button class="res plain" data-act="addplain|">＋ Add “${esc(q)}” as typed</button>`;
    d.hidden = false;
    this.fitDrop();
  }
  // Adding a title that's already somewhere. True when handled (nothing new to add). Each person's list is their own
  // record, so the other person having watched it (or it being recommended to them) doesn't stop me adding it.
  async dupe(hits) {
    if (!hits.length) return false;
    const here = hits.find((i) => this.inView(i, this._view));
    if (here) { this.toast(`“${here.title}” is already here${here.done ? ' (watched)' : ''}`); this.highlight(here.uid); return true; }
    const both = hits.find((i) => this.bothWant(i));
    if (both) { await this.mergeToTogether(both); return true; }
    if (this._view === 'us') {
      // Adding to Together something one of us had on our own watchlist: it moves to Together.
      const own = hits.find((i) => !i.done && !i.watching && !i.dropped && i.from === i.to);
      if (own) {
        try { await this.moveTo(own, 'us'); } catch (e) { this.toast(`Couldn’t move it: ${e.message || e}`); return true; }
        this.highlight(own.uid); this.toast(`“${own.title}” moved from ${this.isMe(own.to) ? 'your' : `${own.to}’s`} list to Together`); return true;
      }
    }
    return false;
  }
  // Adding to my own list something that's already on the other person's list (not watched or started yet):
  // we both want it, so it goes to Together, and the other person gets a phone notification.
  bothWant(hit) {
    const d = this.dir;
    if (!d || d.from !== d.to || hit.view === 'us' || hit.view === d.to) return false;
    return !hit.done && !hit.dropped && !hit.watching;
  }
  // The server moves it and sends the other person a phone notification.
  async mergeToTogether(hit) {
    const other = hit.view;
    try { await this.moveTo(hit, 'us', true); } catch (e) { return this.toast(`Couldn’t move it: ${e.message || e}`); }
    this.setView('us'); this.highlight(hit.uid);
    this.toast(`🎉 ${other} wants to watch “${hit.title}” too, so it moved to Together`, true);
  }
  // Title for a picked result: TMDB's, with "(year)" only when a well-known other version has the same title.
  titleFor(r, all) {
    const twins = all.filter((x) => x.id !== r.id && norm(x.title) === norm(r.title) && x.votes >= 200); // same rule as the server
    return twins.length && r.year ? `${r.title} (${r.year})` : r.title;
  }
  link(uid, r) { return api('POST', `/api/entries/${uid}/link`, { type: r.type, id: r.id }); }
  async pickAdd(n) {
    const r = this._results?.[+n]; if (!r) return;
    const all = this._results;
    this.closeDrop();
    const hits = this.model().filter((i) => i.tmdb === `${r.type}/${r.id}` || (!i.tmdb && norm(i.title) === norm(r.title)));
    this.$('q').value = ''; this.onQuery();
    return this.addFlow(this.titleFor(r, all), r, hits);
  }
  // Adding asks where it goes: the watchlist, or already watched (date and rating then and there), so something
  // already seen isn't added and then ticked. Recommendations go straight on the list.
  async addFlow(title, r, hits) {
    const here = hits.find((i) => this.inView(i, this._view));
    if (here) { this.toast(`“${here.title}” is already here${here.done ? ' (watched)' : ''}`); this.highlight(here.uid); return; }
    const d = this.dir;
    if (d && d.from !== d.to) { if (!(await this.dupe(hits))) await this.addNew(title, r); return; }
    const where = await this.askWhere(title);
    if (!where) return;
    if (where === 'list') { if (!(await this.dupe(hits))) await this.addNew(title, r); return; }
    const shows = this._kind === 'shows', holiday = this._kind === 'holiday';
    const who = !d ? 'we' : this.isMe(d.to) ? 'you' : d.to;
    const base = { title, rating: 0, ratings: {}, to: d ? d.to : '' };
    this.askWhen(`When did ${who} ${shows ? 'finish' : 'watch'} “${title}”?`, async (day, rp) => {
      const w = holiday ? { watched: [day || String(this.season)] } : { watched: day ? [day] : [], wq: !day };
      await this.addNew(title, r, { ...w, ...rp });
    }, base);
  }
  askWhere(title) {
    // Close the keyboard first: while it's open the phone shifts the page, and the sheet (pinned to the top) sat
    // above the visible part of the screen (seen on Android).
    this.$('q').blur(); this._pinUntil = 0;
    const t = this._t, shows = this._kind === 'shows', holiday = this._kind === 'holiday', d = this.dir;
    this.$('wht').textContent = `“${title}”`;
    this.$('whl').textContent = holiday ? 'Add it to the list' : 'Want to watch';
    this.$('whls').textContent = holiday ? `Not watched this ${t.season} yet` : `Goes on ${d ? (this.isMe(d.to) ? 'your' : `${d.to}’s`) : 'our'} watchlist`;
    this.$('whs').textContent = holiday ? `Already watched this ${t.season}` : shows ? 'Already finished it' : 'Already watched it';
    this.$('where').hidden = false;
    return new Promise((res) => { this._whereCb = res; });
  }
  whereDone(k) { this.$('where').hidden = true; const cb = this._whereCb; this._whereCb = null; cb?.(k); }
  // A new item. `watched` ({watched, wq, rating(s)}) adds it as already watched.
  async addNew(title, r, watched) {
    const d = this.dir;
    const body = { list: this._config.list, title, tmdb: r ? { type: r.type, id: r.id, year: r.year, poster: r.poster } : null, to: d ? d.to : '', ...(watched || {}) };
    try {
      const res = await api('POST', '/api/entries', body);
      this._undo = res.undo;
      this._newId = String(res.id);
      if (watched) this.toast(`Added “${title}” as ${this._kind === 'shows' ? 'finished' : 'watched'}${watched.watched?.[0] && ISO.test(watched.watched[0]) ? ` · ${fmtD(watched.watched[0])}` : ''} ✓`, true);
      else this.toast(this.addedMsg(title), true);
    } catch (e) { this.toast(`Couldn’t add: ${e.message || e}`); }
  }
  // Marking something watched asks when: today unless you change it, and "I don't remember" leaves it without a date.
  // Given the item, the sheet also takes the rating then and there. Nothing counts until Save is tapped; the callback gets them as a save patch ({} when untouched). Only the people whose stars were
  // tapped go in it: the others' may have changed since the sheet opened.
  // split: a Together movie ticked in person p's list asks "Together" or "Just p".
  askWhen(title, cb, it, split) {
    this._whenCb = cb;
    this._wr = it ? { per: this.perPerson(it), to: it.to, rating: it.rating || 0, ratings: Object.fromEntries(this.personRatings(it)), touched: new Set() } : null;
    if (it && split) Object.assign(this._wr, { split, mode: 'us', it });
    this.renderWr();
    const t = this.today();
    this.$('wt').textContent = title;
    this.$('wd').value = t; this.$('wd').max = t;
    this.noDate(false);
    this.$('when').hidden = false;
  }
  // "I don't remember", on or off. Touching the date turns it off again (choosing the day already shown sends no change).
  noDate(on) {
    this._noDate = on;
    this.$('wd').className = on ? 'off' : '';
    this.$('wn').className = on ? 'b p' : 'b';
    this.$('wn').ariaPressed = String(on);
  }
  renderWr() {
    const w = this._wr, el = this.$('wr');
    if (!w) { el.innerHTML = ''; return; }
    const seg = w.split ? `<div class="wseg"><button class="b ${w.mode === 'us' ? 'p' : ''}" data-act="wmode|us">${this._t.deco[1]} Together</button><button class="b ${w.mode === 'me' ? 'p' : ''}" data-act="wmode|me">Just ${this.isMe(w.split) ? 'me' : esc(w.split)}</button></div>` : '';
    el.innerHTML = seg + (w.per
      ? `<div class="f"><label>Ratings (optional)</label>${Object.entries(w.ratings).map(([p, cur]) =>
        `<div class="prow">${this.av(p)}<span class="pn">${esc(this.isMe(p) ? `${p} (you)` : p)}</span><div class="rate">${this.rateBtns(cur, (k) => `wrate|${k}|${esc(p)}`)}</div></div>`).join('')}</div>`
      : `<div class="f"><label>${w.to ? (this.isMe(w.to) ? 'Your' : `${esc(w.to)}’s`) : 'Our'} rating (optional)</label><div class="rate">${this.rateBtns(w.rating, (k) => `wrate|${k}|`)}</div></div>`);
  }
  wmode(mode) {
    const w = this._wr; if (!w?.split || w.mode === mode) return;
    w.mode = mode; w.touched.clear();
    if (mode === 'me') Object.assign(w, { per: false, to: w.split, rating: this.ratingOf(w.it, w.split) });
    else Object.assign(w, { per: true, to: '', ratings: Object.fromEntries(this.personRatings(w.it)) });
    this.renderWr();
  }
  wrate(k, who) {
    const w = this._wr; if (!w) return;
    if (w.per) w.ratings[who] = this.nextRating(w.ratings[who] || 0, +k);
    else w.rating = this.nextRating(w.rating, +k);
    w.touched.add(who);
    this.renderWr();
  }
  async whenPick(k) {
    if (k === 'none') return this.noDate(!this._noDate);
    const d = this._noDate ? '' : this.$('wd').value;
    if (!this._noDate && !ISO.test(d)) return this.toast('Pick a date, or tap “I don’t remember”');
    if (d > this.today()) return this.toast('That date hasn’t happened yet');
    if (d && d < '1900') return this.toast('Check the year');
    const cb = this._whenCb, w = this._wr; this._whenCb = null; this._wr = null;
    this.$('when').hidden = true;
    const rp = !w?.touched.size ? {} : w.per ? { ratings: Object.fromEntries([...w.touched].map((p) => [p, w.ratings[p]])) } : { rating: w.rating };
    if (cb) await cb(d, rp, w?.mode);
  }
  openItem(uid) {
    this._open.add(uid); this._renderLists(true);
    this.goTo(uid, true);
  }
  openFind(uid) {
    const it = this.find(uid); if (!it) return;
    this._finding = uid;
    this.$('mt').textContent = `Which one is “${it.title}”?`;
    this.$('mq').value = it.title.replace(/\s*\(\d{4}\)$/, ''); this.$('mres').innerHTML = '';
    this.$('modal').hidden = false;
    this.findSearch();
  }
  closeFind() { this.$('modal').hidden = true; this._finding = null; }
  findSearch() {
    clearTimeout(this._fT);
    this._fT = setTimeout(async () => {
      const q = this.$('mq').value.trim();
      if (q.length < 2) { this.$('mres').innerHTML = ''; return; }
      const type = this._kind === 'shows' ? 'tv' : 'multi';
      const res = await this.search(q, type);
      if (this.$('mq').value.trim() !== q) return;
      this._fres = res;
      this.$('mres').innerHTML = res.length ? res.map((r, n) => this.resultHTML(r, n, 'pickfind', type)).join('') : '<div class="hint">Nothing found. Try fewer words.</div>';
    }, 250);
  }
  async pickFind(n) {
    const r = this._fres?.[+n], uid = this._finding; if (!r || !uid) return;
    this.closeFind();
    try { await this.link(uid, r); this.toast(`Poster set: ${r.title}${r.year ? ` (${r.year})` : ''}`); } catch (e) { this.toast(`Couldn’t set it: ${e.message || e}`); }
  }
  posterError(img) {
    if (img?.tagName !== 'IMG') return;
    const card = img.closest('.item'); if (card) card._html = null; // drawn afresh next time, so the picture gets another try
    if (img.closest('.poster')) img.remove();
  }

  onQuery() {
    const q = this.$('q').value.trim();
    clearTimeout(this._qT);
    if (this._lookup && q.length >= 2) this._qT = setTimeout(() => this.suggest(q), 250); else this.closeDrop();
    this.$('addb').classList.toggle('dim', !q); // looks faded when empty, but always tappable
    const hit = q && this.model().find((i) => this.inView(i, this._view) && i.title.toLowerCase() === q.toLowerCase());
    this.$('hint').textContent = hit ? `“${hit.title}” is already here${hit.done ? ' (watched)' : ''}.` : '';
  }
  async add() {
    this.closeDrop();
    const inp = this.$('q'); const title = inp.value.trim();
    if (!title) { inp.focus(); return this.toast(`Type a ${this._t.noun} name first`); }
    const hits = this.model().filter((i) => i.title.toLowerCase() === title.toLowerCase());
    inp.value = ''; this.onQuery();
    return this.addFlow(title, null, hits);
  }

  // ---------- actions ----------
  find(uid) { return this.model().find((i) => i.uid === uid); }
  async act(a, uid, x, el) {
    if (a === 'pick') return this.pick();
    if (a === 'when') return this.whenPick(uid);
    if (a === 'settings') return this.openSettings();
    if (a === 'svcx') { this.$('svcm').hidden = true; return; }
    if (a === 'svc') return this.toggleSvc(uid);
    if (a === 'app') return this.openApp(uid, x);
    if (a === 'about') return this.about(uid, x);
    if (a === 'onlyours') { this._onlyOurs = !this._onlyOurs; try { localStorage.setItem('mv-only-ours', this._onlyOurs ? '1' : '0'); } catch (e) { /* */ } return this._renderLists(true); }
    if (a === 'where') return this.whereDone(uid);
    if (a === 'wherex') return this.whereDone(null);
    if (a === 'whenx') { this.$('when').hidden = true; this._whenCb = null; this._wr = null; return; }
    if (a === 'wrate') return this.wrate(uid, x);
    if (a === 'wmode') return this.wmode(uid);
    if (a === 'seen') { const it = this.find(uid); return it && this.seenToo(it); }
    if (a === 'pickadd') return this.pickAdd(uid);
    if (a === 'addplain') return this.add();
    if (a === 'pickfind') return this.pickFind(uid);
    if (a === 'view') return this.setView(uid);
    const it = this.find(uid); if (!it) return;
    const today = this.today();
    if (a === 'open') { this._open.has(uid) ? this._open.delete(uid) : this._open.add(uid); this._confirm = null; return this._renderLists(true); }
    if (a === 'toggle') {
      // Already watched: the ✓ only opens the details. Un-watching takes an explicit button there (stray taps
      // must never move a watched movie back to Up next).
      if (this._kind === 'holiday' ? it.thisSeason : it.done) return this.openItem(uid);
      const verb = this._kind === 'shows' ? 'finished' : 'watched';
      const split = it.view === 'us' && this._view !== 'us' ? this._view : '';
      const who = split ? (this.isMe(split) ? 'you' : split) : this.w.who === 'We' ? 'we' : this.w.who;
      return this.askWhen(`When did ${who} ${this._kind === 'shows' ? 'finish' : 'watch'} “${it.title}”?`, async (d, rp, mode) => {
        if (mode === 'me') {
          // Just this person: a watched copy in their own list; the Together movie becomes the other's own to-watch.
          const rest = this._people.filter((x) => x !== split);
          try { await this.call('POST', `/api/entries/${it.id}/just-me`, { who: split, watched: d ? [d] : [], wq: !d, rating: rp.rating }); } catch (e) { return; }
          return this.toast(`${verb[0].toUpperCase() + verb.slice(1)} “${it.title}”${d ? ` · ${fmtD(d)}` : ''}. ${rest.length === 1 ? `It’s still on ${rest[0]}’s watchlist` : 'It stays on Together for the others'}`, true);
        }
        if (this._kind === 'holiday') await this.save(it, { ...(d ? { watchedAdd: [d] } : { seasonSeen: String(this.season) }), ...rp });
        // On Together, the server merges our own copies of it in.
        else await this.save(it, { ...this.finished(d), dropped: '', ...(this._kind === 'shows' ? this.startedBy(uid, d) : {}), ...rp });
        this.toast(`${verb[0].toUpperCase() + verb.slice(1)} “${it.title}”${d ? ` · ${fmtD(d)}` : ''} 🎉`, !this._undo ? false : true);
      }, it, split);
    }
    if (a === 'unwatch') {
      this._open.delete(uid);
      await this.save(it, { watched: [], wq: false });
      return this.toast(`“${it.title}” ${this._kind === 'shows' && (it.started || it.logN.length) ? 'back to watching' : 'is back on the watchlist'}`, true);
    }
    if (a === 'unseason') {
      await this.save(it, { watchedDrop: it.seasonDates });
      return this.toast(`“${it.title}” unmarked for ${this._t.season} ${this.season}`, true);
    }
    if (a === 'nodate') return this.save(it, { watched: [], wq: true }); // watched, date not recorded
    if (a === 'start') { await this.save(it, { started: today }); return this.toast(`Started “${it.title}” · ${fmtD(today)} 📺`, true); }
    if (a === 'unstart') { await this.save(it, { started: '', progress: '', watched: [], wq: false, log: {}, dropped: '' }); return this.toast(`“${it.title}” is back on the watchlist`, true); }
    if (a === 'season') {
      const n = it.lastS + 1;
      const all = it.seasons && n >= it.seasons;
      return this.askWhen(`When ${this.w.who === 'We' ? 'did we' : `did ${this.w.who}`} finish season ${n} of “${it.title}”?`, async (d, rp) => {
        await this.save(it, { logSet: { [n]: d || '' }, ...this.startedBy(uid, d), progress: '', dropped: '', ...(all ? this.finished(d) : {}), ...rp });
        this.toast(all ? `Finished “${it.title}”, all ${Math.max(n, it.seasons)} seasons! 🎉` : `Finished season ${n}${it.seasons ? ` of ${it.seasons}` : ''} of “${it.title}” 📺`, true);
      }, all ? it : null);
    }
    if (a === 'rmseason') return this.save(it, { logDrop: [+x] });
    if (a === 'next') { // a finished show with a new season: back to watching, with the ones we'd seen done
      const seen = {};
      for (let n = 1; n <= it.seasons; n++) if (it.log[n] === undefined || (n === it.seasons && !it.log[n])) seen[n] = n === it.seasons ? it.last : '';
      await this.save(it, { watched: [], wq: false, logSet: seen });
      return this.toast(`“${it.title}” is under Watching now, for season ${it.seasons + 1} 📺`, true);
    }
    if (a === 'leave') { await this.save(it, { skipSeasons: true }); return this.toast(`“${it.title}” stays finished`, true); }
    if (a === 'seasons') { return this.save(it, { seasons: Math.max(0, Math.min(99, (it.seasons || it.lastS) + +x)) }); }
    if (a === 'drop') { await this.save(it, { dropped: today, watched: [], wq: false }); return this.toast(`Dropped “${it.title}”`, true); }
    if (a === 'resume') { await this.save(it, { dropped: '', watched: [], wq: false }); return this.toast(`“${it.title}” is back on`, true); }
    if (a === 'move') {
      // To a person's list: from me (my own pick, or my recommendation for them).
      const me = this.person(this.me()), to = x === 'us' ? '' : x;
      const from = x === 'us' ? '' : this._people.includes(me) ? me : to;
      this._open.delete(uid);
      try { await this.moveTo(it, x); } catch (e) { return this.toast(`Couldn’t move it: ${e.message || e}`); }
      return this.toast(x === 'us' ? `“${it.title}” moved to Together` : from === to ? `“${it.title}” is on ${this.isMe(to) ? 'your' : `${to}’s`} own list now`
        : `Recommended “${it.title}” to ${to}`, true);
    }
    if (a === 'cmt') {
      const inp = this.shadowRoot.getElementById(`c-${uid}`), text = inp?.value.trim();
      if (!text) return inp?.focus();
      inp.value = ''; inp.blur();
      try { await api('POST', `/api/entries/${it.id}/comments`, { text }); } catch (e) { inp.value = text; this.toast(`Couldn’t post: ${e.message || e}`); }
      return;
    }
    if (a === 'rmcmt') { const c = it.comments[+x]; if (c) await this.call('DELETE', `/api/comments/${c.id}`, null, 'Comment deleted'); return; }
    if (a === 'rmnote') { await this.save(it, { note: '' }); return this.toast('Note deleted', true); }
    if (a === 'find') return this.openFind(uid);
    if (a === 'unlink') { await this.save(it, { tmdb: '', poster: '', year: '', runtime: 0 }); return this.toast('Poster removed', true); }
    if (a === 'prate') {
      const [n, who] = [+x.split(':')[0], x.split(':').slice(1).join(':')];
      return this.save(it, { ratings: { [who]: this.nextRating(this.ratingOf(it, who), n) } }); // only theirs
    }
    if (a === 'rate') return this.save(it, { rating: this.nextRating(it.rating, +x) });
    if (a === 'again') {
      return this.askWhen(`When did you watch “${it.title}” again?`, async (d, rp) => {
        await this.save(it, { watchedAdd: [d || String(this.season)], ...rp });
        this.toast(`Watched “${it.title}” again${d ? ` · ${fmtD(d)}` : ''}`, true);
      }, it);
    }
    if (a === 'rmdate') return this.save(it, { watchedDrop: [x] });
    if (a === 'del') {
      if (this._confirm !== uid) { this._confirm = uid; return this._renderLists(true); }
      this._confirm = null; this._open.delete(uid);
      return this.call('DELETE', `/api/entries/${it.id}`, null, `Deleted “${it.title}”`); // undo brings it back, comments and all
    }
  }
  // Watched or finished on d. Without a date it only says so: a date already there stays.
  finished(d) { return d ? { watched: [d], wq: false } : { wq: true }; }
  // A show's start date, if it has none by now (the sheet may have been open a while).
  startedBy(uid, d) { return d && !this.find(uid)?.started ? { started: d } : {}; }
  async field(f, uid, x, v) {
    const it = this.find(uid); if (!it) return;
    if (f === 'note') return this.save(it, { note: v });
    if (f === 'progress') return this.save(it, { progress: v, started: it.started || (v ? this.today() : '') });
    if (f === 'title') return v && v !== it.title ? this.save(it, {}, v) : this._renderLists(true);
    if (f === 'started' && (ISO.test(v) || !v)) return this.save(it, { started: v });
    if (f === 'added' && ISO.test(v)) return this.save(it, { added: v });
    if (f === 'sdate' && ISO.test(v)) return this.save(it, { logSet: { [x]: v } });
    if (f === 'dropped' && ISO.test(v)) return this.save(it, { dropped: v });
    if (f === 'date' && ISO.test(v)) {
      if (this._kind === 'holiday') return this.save(it, { watchedDrop: [x], watchedAdd: [v] }); // one of many: x is the old date
      return this.save(it, { watched: [...it.watched.slice(0, -1), v] });
    }
  }
  async undo() {
    const u = this._undo; if (!u) return;
    this._undo = null; this.hideToast();
    try { await api('POST', '/api/undo', { token: u }); } catch (e) { this.toast(`Couldn’t undo: ${e.message || e}`); }
  }
  pick() {
    const m = this.model().filter((i) => this.inView(i, this._view)), d = this.dir;
    const pool = this._kind === 'holiday' ? m.filter((i) => !i.thisSeason) : this._kind === 'shows' ? m.filter((i) => !i.done && !i.dropped) : m.filter((i) => !i.done);
    if (!pool.length) return this.toast(m.length ? `Nothing left to pick, ${d ? `${d.to}’s` : 'you’ve'} watched them all! 🎉` : `${d ? 'Suggest' : 'Add'} a ${this._t.noun} first`);
    const prev = this._picked;
    let p = pool[Math.floor(Math.random() * pool.length)];
    if (pool.length > 1 && p.uid === prev) p = pool.find((i) => i.uid !== prev);
    this._picked = p.uid;
    this.highlight(p.uid);
    this.toast(d ? `${d.to}, try “${p.title}”${p.from && p.from !== p.to ? ` (${p.from}’s pick)` : ''} ${this._t.deco[1]}` : `Tonight: “${p.title}” ${this._t.deco[1]}`);
  }
  highlight(uid) {
    this.light(uid); this._renderLists(true);
    this.goTo(uid);
  }
  // Scrolls to a card, below the tabs: to the middle, or (whole) just as far as it takes to show all of it, its top first.
  // Smoothly when it's near. Cards far off only have a guessed height until they're on screen (content-visibility), so
  // for those it jumps, and aims again as the ones around it get their real one.
  goTo(uid, whole = false, tries = 5) {
    const el = this.shadowRoot.querySelector(`[data-uid="${CSS.escape(uid)}"]`); if (!el) return;
    el.style.contentVisibility = 'visible'; // its own real height, from here on
    const { top, bottom, height } = el.getBoundingClientRect(), first = this.headerBottom() + 10, last = window.innerHeight - 10;
    const toTop = top - first;
    const by = !whole ? Math.min(toTop, top - (window.innerHeight - height) / 2) : toTop < 0 ? toTop : Math.max(0, Math.min(toTop, bottom - last));
    const near = tries === 5 && Math.abs(by) < 2 * window.innerHeight;
    window.scrollBy({ top: by, behavior: near ? 'smooth' : 'instant' });
    if (!near && tries > 1) requestAnimationFrame(() => this.goTo(uid, whole, tries - 1));
  }
  // Lights a card up for a few seconds. Not part of the card's HTML: showLit() puts it on after each redraw.
  light(uid) {
    this._hl = uid;
    clearTimeout(this._hlT); this._hlT = setTimeout(() => { this._hl = null; this.showLit(); }, 3500);
  }
  showLit() {
    const was = this.shadowRoot.querySelector('.item.hl'), el = this._hl && this.shadowRoot.querySelector(`[data-uid="${CSS.escape(this._hl)}"]`);
    if (was === el) return;
    was?.classList.remove('hl'); el?.classList.add('hl');
  }
  toast(msg, undo = false) {
    this.$('tmsg').textContent = msg; this.$('tundo').hidden = !undo || !this._undo;
    this.$('toast').classList.add('show');
    clearTimeout(this._toastT); this._toastT = setTimeout(() => this.hideToast(), undo ? 6000 : 3200);
  }
  hideToast() { this.$('toast')?.classList.remove('show'); }

  // ---------- rendering ----------
  // ---------- streaming services (where to watch: JustWatch data via TMDB, custom_components/watchlist) ----------
  loadSettings() {
    this._ours = new Set(store.ours || []);
  }
  loadProviders() {
    const keys = [...new Set((this._items || []).map((i) => i.tmdb).filter((k) => k && !this._asked.has(k)))];
    if (!keys.length) return;
    keys.forEach((k) => this._asked.add(k));
    api('POST', '/api/providers', { keys }).then((r) => {
      Object.assign(this._prov, r.titles || {}); Object.assign(this._pn, r.providers || {});
      this._renderLists();
    }).catch(() => keys.forEach((k) => this._asked.delete(k)));
  }
  // Where an item streams: { ours: [providers we have], others: [streaming elsewhere] } or null (not known).
  avail(i) {
    const p = i.tmdb && this._prov[i.tmdb];
    if (!p) return null;
    const seen = new Set(), stream = [];
    for (const id of [...p.flatrate, ...p.free, ...p.ads]) {
      const n = this._pn[id]; if (!n || seen.has(n.canon)) continue;
      seen.add(n.canon); stream.push({ id, ...n, free: !p.flatrate.includes(id) });
    }
    const ours = stream.filter((x) => this._ours?.has(x.canon));
    return { ours, others: stream.filter((x) => !this._ours?.has(x.canon)), p };
  }
  logo(x, cls = '', tap = true) {
    const act = tap ? ` data-act="app|${esc(x.canon || '')}|${esc(x.name)}"` : '';
    return x.logo ? `<img class="lg ${cls}"${act} src="https://image.tmdb.org/t/p/w92${esc(x.logo)}" alt="${esc(x.name)}" title="${esc(x.name)}${x.free ? ' (free)' : ''}" loading="lazy">` : `<span class="lg ${cls} tx"${act}>${esc(x.name)}</span>`;
  }
  // Opens that service's app on the living-room Roku (the server talks to the TV).
  async openApp(canon, name) {
    try { const r = await api('POST', '/api/roku', { canon, name }); this.toast(r.msg); } catch (e) { this.toast(`Couldn’t reach the TV: ${e.message || e}`); }
  }
  svcRow(i) {
    const a = this.avail(i); if (!a) return '';
    if (!this._ours?.size) return a.others.length ? `<div class="svc">${a.others.slice(0, 5).map((x) => this.logo(x)).join('')}</div>` : '';
    if (a.ours.length) return `<div class="svc">${a.ours.map((x) => this.logo(x, 'our')).join('')}</div>`;
    return `<div class="svc"><span class="nos">Not on your services</span></div>`;
  }
  // "Only what we can stream": hides to-watch items we know aren't on our services (unknown ones stay).
  streamable(list) {
    if (!this._onlyOurs || !this._ours?.size) return [list, 0];
    const keep = list.filter((i) => { const a = this.avail(i); return !a || a.ours.length; });
    return [keep, list.length - keep.length];
  }
  filterRow(hidden) {
    if (!this._ours?.size) return '';
    return `<div class="frow"><button class="fchip ${this._onlyOurs ? 'on' : ''}" data-act="onlyours|"><span class="sw"></span>Only what we can stream</button>${hidden ? `<span class="hid">${hidden} hidden</span>` : ''}</div>`;
  }
  async openSettings() {
    this.$('svcm').hidden = false; this.$('svq').value = '';
    if (!this._catalog) {
      this.$('svlist').innerHTML = '<div class="hint">Loading…</div>';
      try { this._catalog = (await api('GET', '/api/catalog')).list || []; } catch (e) { this._catalog = []; }
    }
    this.renderCatalog();
  }
  renderCatalog() {
    const q = norm(this.$('svq').value);
    const mine = (x) => this._ours?.has(x.canon);
    const list = (this._catalog || []).filter((x) => !q || norm(x.name).includes(q));
    const top = q ? list : [...list.filter(mine), ...list.filter((x) => !mine(x)).slice(0, 36)];
    this.$('svlist').innerHTML = top.length ? top.map((x) => `<button class="svopt ${mine(x) ? 'on' : ''}" data-act="svc|${esc(x.canon)}">${this.logo(x, '', false)}<span>${esc(x.name)}</span></button>`).join('')
      : `<div class="hint">${this._catalog?.length ? 'No service by that name.' : 'Couldn’t load the services (is the TMDB key set?).'}</div>`;
  }
  // Our services are kept by their canonical name, so "Netflix" covers "Netflix Standard with Ads" too.
  async toggleSvc(canon) {
    const sel = new Set(this._ours || []);
    if (sel.has(canon)) sel.delete(canon); else sel.add(canon);
    try { const r = await api('POST', '/api/settings', { canon: [...sel] }); store.ours = r.canon; this._ours = new Set(r.canon); } catch (e) { return this.toast('Couldn’t save'); }
    this.renderCatalog(); this._renderLists(true);
  }

  _renderLists(force) {
    if (!this.shadowRoot) return;
    if (this.hidden && !force) { this._stale = true; return; } // another page is on screen: shown() catches up
    this._stale = false;
    this.loadProviders();
    if (!force && this.editing()) { this._pending = true; return; }
    this._pending = false;
    const all = this.model();
    this._all = all;
    const m = all.filter((i) => this.inView(i, this._view));
    if (this._newId) { const n = m.find((i) => i.uid === this._newId); if (n) { this._newId = null; this.light(n.uid); } }
    try { this.put('hero', this.heroHTML(m)); } catch (e) { console.error('hc-watchlist', e); }
    try { this.put('views', this.viewsHTML(all)); } catch (e) { console.error('hc-watchlist', e); }
    let parts;
    if (this._loadErr) parts = [`<div class="empty"><b>⚠️</b>Couldn’t load ${esc(this._config.list)}: ${esc(this._loadErr)}</div>`];
    else if (!this._items) parts = ['<div class="empty"><b>⏳</b>Loading…</div>'];
    else {
      try { parts = this._kind === 'holiday' ? this.holidayHTML(m) : this._kind === 'shows' ? this.showsHTML(m) : this.moviesHTML(m); }
      catch (e) { console.error('hc-watchlist', e); parts = [`<div class="empty"><b>⚠️</b>Something went wrong showing this list: ${esc(e.message)}</div>`]; }
    }
    this.draw(parts.filter(Boolean));
    this.showLit();
  }
  // Back on screen (app.js): draws what changed while another page was showing.
  shown() { if (this._stale) this._renderLists(); }
  put(id, html) { const el = this.$(id); if (el._html !== html) el.innerHTML = el._html = html; }
  // Puts the list on the page, changing only what's different: `parts` has the HTML of each element in it (a card, a
  // heading), and one drawn from the same HTML before stays as it is. In a list of 800 that's nearly all of them.
  // So anything that changes how a card looks has to be in its HTML (or, like the glow, be put back after).
  draw(parts) {
    const box = this.$('lists'), focus = this.shadowRoot.activeElement;
    const old = new Map([...box.children].map((el) => [el._html, el])), typing = new Map();
    for (const det of box.querySelectorAll('.det')) {
      const card = det.parentNode, c = det.querySelector('[data-cmt]');
      if (c.value || c === focus) typing.set(card.dataset.uid, card);
      // A field left with something that wasn't saved (an emptied title or date) goes back to what is.
      if ([...det.querySelectorAll('[data-f]')].some((f) => f.value !== f.defaultValue)) old.delete(card._html);
    }
    const tpl = document.createElement('template');
    tpl.innerHTML = parts.filter((html) => !old.has(html)).join('');
    const made = [...tpl.content.children];
    const els = parts.map((html) => {
      if (old.has(html)) return old.get(html);
      let el = made.shift();
      if (typing.has(el.dataset.uid)) el = redrawAround(typing.get(el.dataset.uid), el);
      el._html = html;
      return el;
    });
    const keep = new Set(els);
    for (const el of [...box.children]) if (!keep.has(el)) el.remove();
    let at = box.firstChild;
    for (const el of els) if (el === at) at = at.nextSibling; else box.insertBefore(el, at);
    if (focus?.isConnected && this.shadowRoot.activeElement !== focus) focus.focus({ preventScroll: true }); // its card moved
  }

  // The Together | each person's list switch. Each shows how many are still to watch there.
  viewsHTML(all) {
    if (this._views.length < 2) return '';
    const left = (v) => all.filter((i) => this.inView(i, v) && !i.done && !i.dropped).length;
    return `<div class="views" role="tablist">${this._views.map((v) => {
      const n = left(v), on = v === this._view;
      let top, nm, sub, vc = '';
      if (v === 'us') { top = `<span class="av emo">${this._t.deco[1]}</span>`; nm = 'Together'; sub = this._people.length === 2 ? 'for both of us' : 'for all of us'; }
      else {
        vc = `--vc:${this.pcol(v)}`;
        top = this.av(v); nm = `${esc(v)}’s list`;
        sub = this.isMe(v) ? `everything you’ve seen or want to` : `everything ${esc(v)}’s seen or wants to`;
      }
      return `<button class="view ${on ? 'on' : ''}" style="${vc}" role="tab" aria-selected="${on}" data-act="view|${esc(v)}">
        <div class="top">${top}<span class="n ${n ? '' : 'z'}" title="still to watch">${n}</span></div><div class="nm">${nm}</div><div class="sub">${sub}</div></button>`;
    }).join('')}</div>`;
  }

  heroHTML(m) {
    const t = this._t;
    const deco = t.deco.map((e, i) => `<span class="deco d${i}">${e}</span>`).join('');
    const y = this.today().slice(0, 4);
    let chips, extra = '', kicker, title = t.title, sub = t.sub, flow = '';
    const d = this.dir;
    if (this._kind === 'holiday') {
      const done = m.filter((i) => i.thisSeason).length;
      const years = new Set(m.flatMap((i) => i.watched.map((d) => this.seasonOf(d))));
      kicker = `${t.season} ${this.season}`;
      chips = [[m.length, 'on the list'], [done, `watched in ${this.season}`], [years.size || 0, years.size === 1 ? 'year tracked' : 'years tracked']];
      const pct = m.length ? Math.round((done / m.length) * 100) : 0;
      extra = `<div class="bar"><i style="width:${pct}%"></i></div><div class="barlbl">${m.length ? (done === m.length ? `All ${m.length} watched this ${t.season}! ${t.deco[0]}` : `${done} of ${m.length} watched this ${t.season}`) : 'Start the list below'}</div>`;
    } else {
      const up = m.filter((i) => !i.done && !i.watching && !i.dropped).length;
      const yr = m.filter((i) => i.done && i.last.startsWith(y)).length;
      kicker = this._kind === 'shows' ? 'TV night' : 'Movie night';
      if (d) {
        // A suggestion list: who it's from and who it's for, as an arrow, so the direction can't be missed.
        const rated = m.filter((i) => i.done && this.ratingOf(i, d.to));
        const avg = rated.length ? (rated.reduce((n, i) => n + this.ratingOf(i, d.to), 0) / rated.length).toFixed(1) : '';
        kicker = '';
        const others = this._people.filter((p) => p !== d.to);
        const other = others.length === 1 ? others[0] : '';
        flow = `<div class="flow">${this.av(d.to)}${esc(d.to)}</div>`;
        title = `${d.to}’s ${t.title}`;
        const picks = !other ? 'everyone’s picks' : this.isMe(other) ? 'your picks' : `${other}’s picks`;
        sub = this.isMe(d.to) ? `Everything you’ve watched or want to, with ${other ? `${other}’s picks for you` : 'picks from the others'} and Together` : `Everything ${d.to}’s watched or wants to, with ${picks} and Together`;
        chips = this._kind === 'shows'
          ? [[m.filter((i) => i.watching).length, `${d.to} watching`], [up, 'not started'], [m.filter((i) => i.done).length, 'finished']]
          : [[up, `for ${d.to} to watch`], [m.filter((i) => i.done).length, `${d.to} watched`]];
        if (avg) chips.push([`${avg}★`, `${d.to}’s avg rating`]);
      } else chips = this._kind === 'shows'
        ? [[m.filter((i) => i.watching).length, 'watching now'], [up, 'up next'],
          [m.reduce((n, i) => n + i.logN.filter((s) => (i.log[s] || '').startsWith(y)).length, 0), `seasons in ${y}`], [yr, `finished in ${y}`]]
        : [[up, 'to watch'], [m.filter((i) => i.done).length, 'watched'], [yr, `watched in ${y}`]];
    }
    return `<div class="hero ${t.snow ? 'snow' : ''}">${deco}${flow || `<div class="kicker">${esc(kicker)}</div>`}<h1>${esc(title)}</h1><p>${esc(sub)}</p>
      <div class="chips">${chips.map(([v, l]) => `<div class="chip"><b>${v}</b><span>${esc(l)}</span></div>`).join('')}
      <button class="pick" data-act="pick">🎲 ${d ? `Pick one for ${esc(d.to)}` : 'Pick for us'}</button></div>${extra}</div>`;
  }

  sec(title, n, right = '') { return `<div class="sec"><h2>${esc(title)}</h2>${n !== null ? `<span class="n">${n}</span>` : ''}${right ? `<span class="r">${right}</span>` : ''}</div>`; }
  empty(icon, text) { return `<div class="empty"><b>${icon}</b>${text}</div>`; }
  addedMeta(i) {
    if (i.from && i.from !== i.to) return `<span class="rec">${this.av(i.from)}${this.isMe(i.from) ? 'You' : esc(i.from)} recommended it${i.added ? ` · ${fmtD(i.added)}` : ''}</span>`;
    if (i.from) return `<span class="rec">${this.av(i.from)}${this.isMe(i.from) ? 'Your' : `${esc(i.from)}’s`} pick${i.added ? ` · ${fmtD(i.added)}` : ''}</span>`;
    return i.added ? `<span>Added ${fmtD(i.added)}${i.by ? ` · ${esc(i.by)}` : ''}</span>` : '';
  }
  // Each person's list is their whole record: their own picks, the other's recommendations for them,
  // AND everything in Together (to watch together, watched together). Together is a label on top, not a separate world.
  // Rule kept by the server (ops.ts absorb()): per person and title, at most one item covers them (their own, or a Together one).
  inView(i, v) { return i.view === v || (v !== 'us' && i.view === 'us' && this._kind !== 'holiday' && this._people.includes(v)); }
  // A person's rating of an item they're covered by: per-person on Together items, the single one on their own.
  ratingOf(i, p) {
    if (i.view === 'us') { const r = this.personRatings(i).find(([x]) => x === p); return r ? r[1] : 0; }
    return i.view === p ? i.rating : 0;
  }
  same(a, b) { return a.tmdb && b.tmdb ? a.tmdb === b.tmdb : norm(a.title) === norm(b.title); }
  // "Seen it too": looking through the other person's watched history, mark one you've seen
  // yourself. It asks when and your rating, and puts a watched copy in your own list (or marks the one already there).
  // twin(): the same title in person p's list (same TMDB id, or the same title when either isn't linked).
  twin(i, p) {
    if (this._byTitle?.all !== this._all) { // looked up for every watched card, so by TMDB id and by name
      const m = this._byTitle = new Map(); m.all = this._all;
      for (const x of this._all || []) for (const k of [x.tmdb, `=${norm(x.title)}`]) if (k) m.has(k) ? m.get(k).push(x) : m.set(k, [x]);
    }
    const like = (k) => {
      const xs = (this._byTitle.get(k) || []).filter((x) => x.uid !== i.uid && this.inView(x, p) && this.same(x, i));
      return xs.find((x) => x.view === p) || xs[0]; // their own before Together's
    };
    return like(i.tmdb) || like(`=${norm(i.title)}`);
  }
  canSeeToo(i) {
    const me = this.person(this.me());
    return (this._kind === 'movies' || this._kind === 'shows') && i.done && i.view !== 'us' && i.view !== me && this._people.includes(me);
  }
  async seenToo(it) {
    const me = this.person(this.me()), tw = this.twin(it, me);
    if (tw?.done) { this.setView(me); this.highlight(tw.uid); return this.toast(`“${tw.title}” is already in your watched list`); }
    const shows = this._kind === 'shows';
    const base = tw || { title: it.title, rating: 0, ratings: {}, to: me };
    this.askWhen(`When did you ${shows ? 'finish' : 'see'} “${it.title}”?`, async (d, rp) => {
      const rating = rp.ratings ? rp.ratings[me] : rp.rating;
      try { await this.call('POST', `/api/entries/${it.id}/seen-too`, { watched: d ? [d] : [], wq: !d, rating }); } catch (e) { return; }
      this.toast(`Added “${it.title}” to your watched list${d ? ` · ${fmtD(d)}` : ''} ✓`, true);
    }, base);
  }
  // Movies and Shows rate per person; holiday tabs and suggestions keep one shared rating.
  perPerson(i) { return this._kind !== 'holiday' && !i.to; }
  // Each person's rating of a together item ([[name, n]...]); an old single "Rating: 4" counts for both.
  personRatings(i) {
    return this._people.map((p) => {
      const k = Object.keys(i.ratings || {}).find((x) => x.toLowerCase() === p.toLowerCase());
      return [p, k ? i.ratings[k] : i.rating || 0];
    });
  }
  fmtTs(ts) {
    const [d, hm] = String(ts).split(' ');
    if (!ISO.test(d || '')) return '';
    let t = '';
    if (/^\d{2}:\d{2}$/.test(hm || '')) { const [h, m] = hm.split(':').map(Number); t = ` · ${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; }
    return `${d === this.today() ? 'Today' : fmtD(d, { month: 'short', day: 'numeric', ...(d.slice(0, 4) === this.today().slice(0, 4) ? {} : { year: 'numeric' }) })}${t}`;
  }
  stars(n) {
    if (!n) return '';
    return `<span class="stars" title="${n} stars">${[1, 2, 3, 4, 5].map((k) => `<i class="${n >= k ? 'f' : n >= k - 0.5 ? 'h' : ''}">★</i>`).join('')}</span>`;
  }
  // Tapping star k: sets k; tapping it again makes it k-½; once more clears it.
  nextRating(cur, k) { return cur === k ? k - 0.5 : cur === k - 0.5 ? 0 : k; }
  rateBtns(cur, act) {
    return [1, 2, 3, 4, 5].map((k) => `<button class="${cur >= k ? 'on' : cur >= k - 0.5 ? 'half' : ''}" data-act="${act(k)}">★</button>`).join('');
  }
  poster(i) {
    const h = hue(i.title);
    return `<div class="poster" style="background:linear-gradient(160deg,hsl(${h} 65% 52%),hsl(${(h + 45) % 360} 70% 28%))">${esc(initial(i.title))}${i.poster ? `<img src="${esc(posterUrl(i.poster))}" data-pp="${esc(i.poster)}" alt="" loading="lazy">` : ''}${i.done || i.thisSeason ? '<em>✅</em>' : ''}${i.from && i.to ? `<span class="by" title="${i.from === i.to ? `${esc(i.from)}’s pick` : `${esc(i.from)} recommended it`}">${this.av(i.from)}</span>` : ''}</div>`;
  }
  // The parts of the page's list (see draw()): each of these returns one piece of HTML per element.
  byMonth(list, dateOf) {
    const groups = new Map();
    for (const i of list) { const k = dateOf(i) ? monthKey(dateOf(i)) : 'unknown'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
    return [...groups].flatMap(([k, items]) => [`<div class="month">${k === 'unknown' ? 'Date not recorded' : fmtMonth(k)} · ${items.length}</div>`, ...items.map((i) => this.itemHTML(i))]);
  }
  sortAdded(a, b) { return (a.added || '9999').localeCompare(b.added || '9999') || a.pos - b.pos; }
  sortDone(a, b) { return (b.last || '').localeCompare(a.last || '') || b.pos - a.pos; }

  moviesHTML(m) {
    const [up, hid] = this.streamable(m.filter((i) => !i.done).sort((a, b) => this.sortAdded(a, b)));
    const done = m.filter((i) => i.done).sort((a, b) => this.sortDone(a, b));
    const d = this.dir;
    return [this.filterRow(hid), this.sec(d ? `For ${d.to} to watch` : 'Up next', up.length), ...(up.length ? up.map((i) => this.itemHTML(i))
      : [this.empty('🍿', d ? (done.length ? `${esc(d.to)}’s watched every one! Add another above.`
          : d.from === d.to ? 'Add movies you want to watch. “Move to Together” (tap one) moves it there.' : `Recommend a movie you think ${esc(d.to)} should see.`)
        : done.length ? 'All caught up! Add the next one above.' : 'Add a movie you both want to see.')]),
      ...(done.length ? [this.sec(d ? `${d.to} watched` : 'Watched', done.length, 'newest first'), ...this.byMonth(done, (i) => i.last)] : [])];
  }
  showsHTML(m) {
    const recent = (i) => i.lastSDate || i.started || '';
    const now = m.filter((i) => i.watching).sort((a, b) => recent(b).localeCompare(recent(a)) || a.pos - b.pos);
    const [up, hid] = this.streamable(m.filter((i) => !i.done && !i.watching && !i.dropped).sort((a, b) => this.sortAdded(a, b)));
    const more = m.filter((i) => i.done && i.newSeasons).sort((a, b) => this.sortDone(a, b));
    const done = m.filter((i) => i.done && !i.newSeasons).sort((a, b) => this.sortDone(a, b));
    const drop = m.filter((i) => i.dropped).sort((a, b) => b.dropped.localeCompare(a.dropped));
    const d = this.dir;
    return [this.filterRow(hid), ...(now.length ? [this.sec(d ? `${d.to} is watching` : 'Watching now', now.length), ...now.map((i) => this.itemHTML(i))] : []),
      ...(more.length ? [this.sec('New season out', more.length), ...more.map((i) => this.itemHTML(i))] : []),
      this.sec(d ? `For ${d.to} to start` : 'Up next', up.length), ...(up.length ? up.map((i) => this.itemHTML(i))
        : [this.empty('📺', d ? (d.from === d.to ? 'Add shows you want to watch. “Move to Together” (tap one) moves it there.' : `Recommend a show to ${esc(d.to)}. Tap ▶ when ${esc(d.to)} starts it.`) : 'Add a show you want to start. Tap ▶ when you begin it.')]),
      ...(done.length ? [this.sec(d ? `${d.to} finished` : 'Finished', done.length, 'newest first'), ...this.byMonth(done, (i) => i.last)] : []),
      ...(drop.length ? [this.sec('Dropped', drop.length, 'stopped before the end'), ...drop.map((i) => this.itemHTML(i))] : [])];
  }
  seasonsMeta(i) {
    if (!i.logN.length) return '';
    const n = i.logN.length === i.lastS ? i.lastS : i.logN.length;
    const what = i.logN.length === i.lastS ? (n === 1 ? 'Season 1' : `Seasons 1–${n}`) : `${n} seasons`;
    return `${what}${i.seasons ? ` of ${i.seasons}` : ''} done`;
  }
  newOnes(i) { return i.newSeasons === i.seasons + 1 ? `Season ${i.newSeasons} is` : `Seasons ${i.seasons + 1}–${i.newSeasons} are`; }
  pips(i) {
    const total = Math.max(i.seasons, i.lastS);
    if (!total || total > 30) return '';
    return `<div class="pips">${Array.from({ length: total }, (_, k) => `<i class="${i.log[k + 1] !== undefined ? 'on' : ''}"></i>`).join('')}</div>`;
  }
  holidayHTML(m) {
    const t = this._t, s = this.season;
    const sorted = [...m].sort((a, b) => (a.thisSeason - b.thisSeason) || (a.thisSeason ? (a.seasonDates[0] || '').localeCompare(b.seasonDates[0] || '') : this.sortAdded(a, b)));
    const [notYet, hid] = this.streamable(sorted.filter((i) => !i.thisSeason));
    const list = [...notYet, ...sorted.filter((i) => i.thisSeason)];
    const parts = [this.filterRow(hid), this.sec(`${t.season} ${s}`, null, `${m.filter((i) => i.thisSeason).length} of ${m.length} watched`),
      ...(list.length ? list.map((i) => this.itemHTML(i)) : [this.empty(t.deco[0], `Add your ${t.season} favorites above. They come back every year.`)])];
    // History: every year's watches, newest year first.
    const years = new Map();
    for (const i of m) for (const d of i.watched) { const y = this.seasonOf(d); if (!years.has(y)) years.set(y, []); years.get(y).push([d, i.title]); }
    const ys = [...years.keys()].sort((a, b) => b - a);
    if (ys.length) {
      parts.push(this.sec('History', null, 'every year we’ve watched'), ...ys.map((y) => {
        const rows = years.get(y).sort((a, b) => a[0].localeCompare(b[0]));
        return `<div class="hist"><div class="hh">${t.deco[0]} ${t.season} ${y}<small>${rows.length} ${rows.length === 1 ? 'movie' : 'movies'}</small></div>
          ${rows.map(([d, title]) => `<div class="hrow"><span>${esc(title)}</span><span class="d">${fmtD(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</span></div>`).join('')}</div>`;
      }));
    }
    return parts;
  }

  itemHTML(i) {
    const k = this._kind, u = esc(i.uid);
    const meta = [];
    let btn;
    if (k === 'holiday') {
      meta.push(i.thisSeason ? `<span class="ok">✓ Watched ${i.seasonDates.map((d) => fmtD(d)).join(' & ')}</span>` : `<span>Not watched yet this ${esc(this._t.season)}</span>`);
      btn = `<button class="check ${i.thisSeason ? 'on' : ''}" data-act="${i.thisSeason ? 'open' : 'toggle'}|${u}" title="${i.thisSeason ? 'Details' : 'Watched this year'}">✓</button>`;
    } else if (k === 'shows' && i.watching) {
      const sm = this.seasonsMeta(i);
      meta.push(`<span class="ok">▶ ${sm ? `${sm}${i.lastSDate ? ` · ${fmtD(i.lastSDate)}` : ''}` : i.started ? `Started ${fmtD(i.started)}` : 'Watching'}</span>`);
      if (i.progress) meta.push(`<span>Up to ${esc(i.progress)}</span>`);
      btn = `<button class="check season" data-act="season|${u}" title="${esc(this.w.who)} finished season ${i.lastS + 1}">✓ S${i.lastS + 1}</button>`;
    } else if (i.dropped) {
      const sm = this.seasonsMeta(i);
      meta.push(`<span>✕ Dropped ${i.dropped === '?' ? '' : fmtD(i.dropped)}${sm ? ` · after ${sm.replace(/ done$/, '').replace(/^S/, 's')}` : ''}</span>`);
      btn = '';
    } else if (i.done) {
      const who = i.to ? `${esc(i.to)} ${k === 'shows' ? 'finished' : 'watched'}` : `${k === 'shows' ? 'Finished' : 'Watched'}${this._view !== 'us' ? ' together' : ''}`;
      meta.push(`<span class="ok">✓ ${who} ${i.last ? fmtD(i.last) : '(date not recorded)'}</span>`);
      if (k === 'shows' && (i.seasons || i.logN.length)) meta.push(`<span>${i.seasons || i.logN.length} season${(i.seasons || i.logN.length) === 1 ? '' : 's'}</span>`);
      if (i.newSeasons) meta.push(`<span class="ok">${this.newOnes(i)} out</span>`);
      if (k === 'shows' && i.started) meta.push(`<span>Started ${fmtD(i.started)}</span>`);
      btn = i.newSeasons ? `<button class="check play" data-act="next|${u}" title="Watch season ${i.seasons + 1}">▶</button>`
        : `<button class="check on" data-act="open|${u}" title="Details">✓</button>`;
    } else {
      btn = k === 'shows' ? `<button class="check play" data-act="start|${u}" title="Start watching">▶</button>`
        : `<button class="check" data-act="toggle|${u}" title="Mark watched">✓</button>`;
    }
    if (i.year && !/\(\d{4}\)$/.test(i.title)) meta.unshift(`<span>${esc(i.year)}</span>`);
    if (i.view === 'us' && this._view !== 'us') meta.push(`<span class="rec tog">${this._t.deco[1]} Together</span>`);
    else if (!(k === 'holiday') || !i.thisSeason) meta.push(this.addedMeta(i));
    if (!this.perPerson(i)) { if (i.rating) meta.push(i.to && k !== 'holiday' ? `<span class="pr">${this.av(i.to)}${this.stars(i.rating)}</span>` : this.stars(i.rating)); }
    else for (const [p, n] of this.personRatings(i)) if (n) meta.push(`<span class="pr">${this.av(p)}${this.stars(n)}</span>`);
    if ((k === 'movies' || k === 'shows') && i.done && i.view !== 'us') {
      // Their own copy, if the other person has seen it too: their avatar and rating here as well.
      for (const p of this._people.filter((x) => x !== i.view)) {
        const tw = this.twin(i, p);
        if (tw?.done) meta.push(`<span class="pr" title="${esc(p)} has seen it too">${this.av(p)}${this.ratingOf(tw, p) ? this.stars(this.ratingOf(tw, p)) : '✓'}</span>`);
        else if (this.canSeeToo(i) && this.isMe(p)) meta.push(`<button class="seen" data-act="seen|${u}">👀 I’ve seen it too</button>`);
      }
    }
    const svc = (k === 'holiday' ? !i.thisSeason : !i.done && !i.dropped) ? this.svcRow(i) : '';
    const lastC = i.comments[i.comments.length - 1];
    if (lastC) meta.push(`<span class="nt cm">${this.av(lastC.who)}<span>“${esc(lastC.text)}”</span>${i.comments.length > 1 ? `<small>💬 ${i.comments.length}</small>` : ''}</span>`);
    else if (i.note) meta.push(`<span class="nt">“${esc(i.note)}”</span>`);
    let yrs = '';
    if (k === 'holiday') {
      const ys = [...new Set(i.watched.map((d) => this.seasonOf(d)))].sort();
      if (ys.length) yrs = `<div class="yrs">${ys.map((y) => `<span class="yr ${y === this.season ? 'now' : ''}">${y}</span>`).join('')}</div>`;
    }
    const open = this._open.has(i.uid);
    return `<div class="item ${i.done || i.thisSeason ? 'done' : ''} ${i.dropped ? 'dropped' : ''}" data-uid="${u}">
      <div class="main" data-act="open|${u}">${this.poster(i)}<div class="info"><div class="t">${esc(i.title)}</div>
        <div class="meta">${meta.filter(Boolean).join('')}</div>${svc}${k === 'shows' && !i.done ? this.pips(i) : ''}${yrs}</div>${btn}</div>
      ${open ? this.detailsHTML(i) : ''}</div>`;
  }

  // "What's it about?": TMDB's overview, fetched when first tapped and kept for this visit.
  async about(uid, key) {
    this._ovOpen = this._ovOpen || new Set(); this._ov = this._ov || new Map();
    if (this._ovOpen.has(uid)) { this._ovOpen.delete(uid); return this._renderLists(true); }
    this._ovOpen.add(uid);
    if (!this._ov.has(key) || this._ov.get(key).error) {
      this._ov.set(key, { loading: true }); this._renderLists(true);
      let r; try { r = await api('GET', `/api/overview?key=${encodeURIComponent(key)}`); } catch (e) { r = { error: e.message || String(e) }; }
      this._ov.set(key, r);
    }
    this._renderLists(true);
  }
  aboutHTML(i) {
    if (!i.tmdb) return '';
    const u = esc(i.uid), open = this._ovOpen?.has(i.uid), o = this._ov?.get(i.tmdb);
    let body = '';
    if (open) body = !o || o.loading ? '<div class="ovt dim">Loading…</div>'
      : o.error ? `<div class="ovt dim">Couldn’t load it (${esc(o.error)}). Tap again to retry.</div>`
      : `${o.genres?.length ? `<div class="ovg">${o.genres.map(esc).join(' · ')}</div>` : ''}<div class="ovt">${o.overview ? esc(o.overview) : '<span class="dim">TMDB has no overview for this one.</span>'}</div>`;
    return `<div class="f"><button class="ovl" data-act="about|${u}|${esc(i.tmdb)}">${open ? '▾' : '▸'} What’s it about?</button>${body}</div>`;
  }

  detailsHTML(i) {
    const k = this._kind, u = esc(i.uid), today = this.today();
    const f = [];
    if (i.runtime) f.push(`<div class="f"><label>${i.tmdb.startsWith('tv/') ? 'Episode length' : 'Runtime'}</label><div class="rtime">${i.tmdb.startsWith('tv/') ? 'About ' : ''}${fmtLen(i.runtime)}</div></div>`);
    f.push(this.aboutHTML(i));
    f.push(`<div class="f"><label>Comments</label><div class="cmts">${i.note ? `<div class="cmt"><span class="av emo">📝</span><div class="cb"><div class="ch"><b>Note</b><button class="x sm" data-act="rmnote|${u}" title="Delete">×</button></div><div class="ct">${esc(i.note)}</div></div></div>` : ''}${i.comments.map((c, n) =>
      `<div class="cmt ${this.isMe(c.who) ? 'me' : ''}">${this.av(c.who)}<div class="cb"><div class="ch"><b>${esc(this.isMe(c.who) ? 'You' : c.who)}</b><small>${esc(this.fmtTs(c.ts))}</small>${this.isMe(c.who) ? `<button class="x sm" data-act="rmcmt|${u}|${n}" title="Delete">×</button>` : ''}</div><div class="ct">${esc(c.text)}</div></div></div>`).join('')}</div>
      <div class="cadd"><input id="c-${u}" data-cmt="${u}" placeholder="Add a comment…" maxlength="300" enterkeyhint="send" autocomplete="off"><button class="b p" data-act="cmt|${u}">Post</button></div></div>`);
    if (k === 'shows') {
      const next = i.lastS + 1;
      f.push(`<div class="f"><label>Seasons it has</label><div class="step"><button class="x" data-act="seasons|${u}|-1">−</button>
        <b>${i.seasons || '?'}</b><button class="x" data-act="seasons|${u}|1">+</button><span>${i.seasons ? '' : 'not set'}</span></div></div>`);
      f.push(`<div class="f"><label>Seasons ${i.to ? `${esc(i.to)} has` : 'we’ve'} finished</label><div class="dates">${i.logN.map((n) =>
        `<span><b class="sn">S${n}</b><input type="date" max="${today}" data-f="sdate|${u}|${n}" value="${i.log[n] || ''}"><button class="x" data-act="rmseason|${u}|${n}" title="Remove">×</button></span>`).join('')
        || '<span style="color:var(--fg2)">None yet</span>'}</div>
        ${!i.done && (!i.seasons || next <= i.seasons) ? `<div class="acts"><button class="b" data-act="season|${u}">✓ ${i.to ? esc(i.to) : 'We'} finished season ${next}</button></div>` : ''}</div>`);
      if (i.dropped) f.push(`<div class="f"><label>Dropped on</label><input type="date" max="${today}" data-f="dropped|${u}" value="${i.dropped === '?' ? '' : i.dropped}"></div>`);
    }
    if (k === 'shows' && !i.done && !i.dropped) f.push(`<div class="f"><label>Where ${i.to ? `${esc(i.to)} is` : 'we’re'} up to</label><input data-f="progress|${u}" value="${esc(i.progress)}" placeholder="e.g. Season 2, episode 5"></div>`);
    if (k === 'shows' && (i.watching || i.done)) f.push(`<div class="f"><label>Started</label><input type="date" max="${today}" data-f="started|${u}" value="${esc(i.started)}"></div>`);
    if (k !== 'holiday' && i.done) f.push(`<div class="f"><label>${k === 'shows' ? 'Finished' : 'Watched'} on${i.last ? '' : ' (date not recorded)'}</label><div class="wpick"><input type="date" max="${today}" data-f="date|${u}|" value="${ISO.test(i.last) ? i.last : ''}">${i.last ? `<button class="b" data-act="nodate|${u}">Date not recorded</button>` : ''}</div>${k === 'movies'
      ? `<button class="b unw" data-act="unwatch|${u}">↩ Not watched yet? Move it back to the watchlist</button>` : ''}</div>`);
    if (k === 'holiday') {
      f.push(`<div class="f"><label>Every time we’ve watched it</label><div class="dates">${i.watched.map((d) =>
        `<span>${ISO.test(d) ? '' : `<b class="sn">${fmtD(d)}, day?</b>`}<input type="date" max="${today}" data-f="date|${u}|${d}" value="${ISO.test(d) ? d : ''}"><button class="x" data-act="rmdate|${u}|${d}" title="Remove">×</button></span>`).join('') || '<span style="color:var(--fg2)">Not yet</span>'}</div></div>`);
    }
    if ((i.done || i.watched.length) && !this.perPerson(i)) f.push(`<div class="f"><label>${i.to ? `${esc(i.to)}’s` : 'Our'} rating</label><div class="rate">${this.rateBtns(i.rating, (k) => `rate|${u}|${k}`)}</div></div>`);
    else if (i.done || i.watched.length) f.push(`<div class="f"><label>Our ratings</label>${this.personRatings(i).map(([p, cur]) =>
      `<div class="prow">${this.av(p)}<span class="pn">${esc(this.isMe(p) ? `${p} (you)` : p)}</span><div class="rate">${this.rateBtns(cur, (k) => `prate|${u}|${k}:${esc(p)}`)}</div></div>`).join('')}</div>`);
    const av = this.avail(i);
    if (av) {
      const grp = (label, xs) => (xs.length ? `<div class="wg"><small>${label}</small><div class="svc big">${xs.map((x) => this.logo(x, this._ours?.has(x.canon) ? 'our' : '')).join('')}</div></div>` : '');
      const names = (ids) => { const seen = new Set(); return ids.map((id) => this._pn[id]).filter((n) => n && !seen.has(n.canon) && seen.add(n.canon)); };
      f.push(`<div class="f"><label>Where to watch (US)</label>${grp('Streaming', names(av.p.flatrate))}${grp('Free', names([...av.p.free, ...av.p.ads]))}
        ${!av.p.flatrate.length && !av.p.free.length && !av.p.ads.length ? '<span class="nos">Not streaming anywhere in the US right now</span>' : ''}
        ${av.p.link ? `<a class="wlink" href="${esc(av.p.link)}" target="_blank" rel="noopener">All options ↗</a>` : ''}</div>`);
    }
    f.push(`<div class="f"><label>Title</label><input data-f="title|${u}" value="${esc(i.title)}" maxlength="120"></div>`);
    f.push(`<div class="f"><label>Added</label><input type="date" max="${today}" data-f="added|${u}" value="${esc(i.added)}"></div>`);
    const acts = [];
    if (k === 'holiday' && i.thisSeason) acts.push(`<button class="b p" data-act="again|${u}">Watched it again</button>`);
    if (k === 'shows' && !i.done && !i.watching && !i.dropped) acts.push(`<button class="b p" data-act="start|${u}">▶ Start watching</button>`);
    if (k === 'shows' && !i.done && !i.dropped) acts.push(`<button class="b" data-act="toggle|${u}">${i.to ? esc(i.to) : 'We'} finished the whole show</button>`, `<button class="b" data-act="drop|${u}">Drop it (not continuing)</button>`);
    if (k === 'shows' && i.dropped) acts.push(`<button class="b p" data-act="resume|${u}">Pick it back up</button>`);
    if (i.newSeasons) acts.push(`<button class="b p" data-act="next|${u}">▶ Watch season ${i.seasons + 1}</button>`, `<button class="b" data-act="leave|${u}">Leave it finished</button>`);
    if (k === 'shows' && i.done) acts.push(`<button class="b" data-act="unwatch|${u}">Not finished after all</button>`);
    if (k === 'shows' && (i.watching || i.done || i.dropped)) acts.push(`<button class="b" data-act="unstart|${u}">↩ Move it back to the watchlist</button>`);
    if (k === 'holiday' && i.thisSeason) acts.push(`<button class="b" data-act="unseason|${u}">Not watched this ${esc(this._t.season)}</button>`);
    acts.push(this._confirm === i.uid ? `<button class="b del sure" data-act="del|${u}">Tap again to delete</button>` : `<button class="b del" data-act="del|${u}">Delete</button>`);
    // Move between Together and the two people's lists (e.g. "let's watch it together after all").
    if (this._views.length > 1) {
      f.push(`<div class="f"><label>Whose list</label><div class="acts">${this._views.filter((v) => v !== i.view).map((v) => v === 'us'
        ? `<button class="b" data-act="move|${u}|us">${this._t.deco[1]} Move to Together</button>`
        : `<button class="b" data-act="move|${u}|${esc(v)}">${this.av(v)} ${this.isMe(v) ? 'My list' : `Recommend to ${esc(v)}`}</button>`).join('')}</div></div>`);
    }
    return `<div class="det">${f.join('')}<div class="acts">${acts.join('')}</div></div>`;
  }
}

customElements.define('mv-list', MvList);

// ======================================================================================================================
// hc-watch-stats: the Movies dashboard's 📊 Stats. Reads all four watchlists live and works the
// numbers out on the phone; genres, directors and cast come from POST /api/watchlist/credits (TMDB, cached on the
// server in /config/.watchlist_credits.json). Views: each person (their whole record: own items + Together) and Us.
// Chart colours (validated for colour-blind separation, light and dark): first person #0ea5e9, second #ec4899; values are always
// written as text beside the marks.
// ======================================================================================================================
const SCOL = ['#0ea5e9', '#ec4899'];
const SLISTS = ['movies', 'shows', 'christmas', 'halloween'];
const STATS_STYLE = `
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; margin-top: 18px; }
  .tiles .chip { min-width: 0; }
  .sc { background: var(--card-bg); border: 1px solid var(--line); border-radius: 20px; padding: 14px 16px 16px; margin: 10px 0 0;
    box-shadow: var(--ha-card-box-shadow, none); color: var(--fg); }
  .sc h3 { margin: 0; font-size: 16px; font-weight: 750; letter-spacing: -.01em; }
  .sc .hs { margin: 2px 0 12px; font-size: 13px; color: var(--fg2); }
  .xp { display: block; width: 100%; margin-top: 12px; padding: 10px; border-radius: 12px; border: 1px solid var(--line); background: transparent;
    color: var(--fg2); font: inherit; font-size: 14px; font-weight: 650; cursor: pointer; }
  .xp:hover { color: var(--fg); }
  .more { height: 1px; }
  .sgrid { align-items: start; display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 0 10px; }
  .hb { display: grid; grid-template-columns: minmax(84px, 38%) 1fr; gap: 6px 10px; align-items: center; font-size: 14px; }
  .hb .l { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hb .l small { color: var(--fg2); margin-left: 4px; }
  .hb .t { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .hb .bar { height: 14px; border-radius: 0 4px 4px 0; flex: none; min-width: 3px; }
  .hb .v { font-size: 13px; font-weight: 650; color: var(--fg); white-space: nowrap; }
  .hb .v small { color: var(--fg2); font-weight: 500; }
  .hb .pair { display: grid; gap: 2px; }
  .legend { display: flex; gap: 14px; font-size: 13px; color: var(--fg2); margin: -4px 0 10px; }
  .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 5px; vertical-align: -1px; }
  .cols { display: flex; align-items: flex-end; gap: 2px; height: 120px; border-bottom: 1px solid var(--line); position: relative; }
  .cols .c { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; height: 100%; cursor: pointer; }
  .cols .c i { display: block; width: 100%; max-width: 24px; border-radius: 4px 4px 0 0; min-height: 0; }
  .cols .c b { font-size: 11px; font-weight: 700; color: var(--fg); margin-bottom: 2px; }
  .cols .c.on i { outline: 2px solid var(--fg); outline-offset: 1px; }
  .clab { display: flex; gap: 2px; margin-top: 4px; } .clab span { flex: 1; text-align: center; font-size: 11px; color: var(--fg2); white-space: nowrap; overflow: hidden; }
  .tip { min-height: 18px; font-size: 13px; color: var(--fg2); margin-top: 6px; }
  .tl { display: grid; gap: 8px; }
  .tr { display: grid; grid-template-columns: 40px 1fr auto; gap: 10px; align-items: center; font-size: 14px; }
  .tr .ps { width: 40px; height: 60px; border-radius: 8px; overflow: hidden; position: relative; background: var(--line); color: #fff;
    display: grid; place-items: center; font-weight: 800; }
  .tr .ps img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .tr .tt { min-width: 0; } .tr .tt b { display: block; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tr .tt small { color: var(--fg2); font-size: 12.5px; }
  .tr .rr { display: grid; gap: 2px; justify-items: end; }
  .big { font-size: 40px; font-weight: 800; letter-spacing: -.02em; line-height: 1; }
  .big small { font-size: 15px; font-weight: 600; color: var(--fg2); margin-left: 6px; letter-spacing: 0; }
  .note { font-size: 12.5px; color: var(--fg2); margin-top: 10px; }
  .meter { height: 10px; border-radius: 5px; background: var(--line); overflow: hidden; margin: 10px 0 4px; }
  .meter i { display: block; height: 100%; border-radius: 0 5px 5px 0; }
  .pairs { display: flex; align-items: center; justify-content: center; gap: 10px; margin: 14px 0 4px; color: var(--fg2); font-weight: 700; }
  .kseg { display: flex; justify-content: center; gap: 4px; margin: 8px auto 4px; padding: 4px; width: fit-content; border-radius: 999px; background: var(--card-bg); border: 1px solid var(--line); }
  .kseg button { border: 0; border-radius: 999px; padding: 7px 14px; font: inherit; font-size: 14px; font-weight: 700; background: none; color: var(--fg2); cursor: pointer; }
  .kseg button.on { background: var(--a); color: #fff; }
  .psel { font: inherit; font-size: 16px; font-weight: 700; padding: 9px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--card-bg); color: var(--fg); }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .pills span { font-size: 13px; padding: 4px 10px; border-radius: 999px; background: color-mix(in srgb, var(--fg) 7%, transparent); }
`;

class MvStats extends HTMLElement {
  setConfig(c) {
    this._config = c || {};
    this._people = store.people.map((p) => p.name);
    let v = '', pair = []; try { v = localStorage.getItem('mv-people-view') || ''; pair = JSON.parse(localStorage.getItem('mv-people-pair') || '[]'); } catch (e) { /* */ }
    this._view = [...this._people, 'compare'].includes(v) ? v : '';
    // Compare: any two people (me and the next person to start with).
    const me = this.me(), other = this._people.find((p) => p !== me) || me;
    this._pair = pair.length === 2 && pair.every((p) => this._people.includes(p)) && pair[0] !== pair[1] ? pair : [me, other];
  }
  connectedCallback() {
    if (!this.shadowRoot) this._build();
    if (!this._off) this._off = store.on(() => this._changed());
    this._changed();
  }
  disconnectedCallback() { this._off?.(); this._off = null; }
  _build() {
    const root = this.attachShadow({ mode: 'open' });
    this.style.setProperty('--a', '#8b5cf6');
    this.style.setProperty('--bg', 'linear-gradient(135deg,#0c1a3a 0%,#4c1d95 50%,#9d174d 100%)');
    root.innerHTML = `<style>${STYLE}${STATS_STYLE}</style><div class="wrap"><div id="hero"></div><div id="views"></div><div id="body"></div></div>`;
    this.$ = (id) => root.getElementById(id);
    root.addEventListener('click', (ev) => {
      const xp = ev.composedPath().find((n) => n.dataset?.xp);
      if (xp) return this.toggleCmp(xp.dataset.xp);
      const ckb = ev.composedPath().find((n) => n.dataset?.ck);
      if (ckb) { this._cmpKind = ckb.dataset.ck; try { localStorage.setItem('mv-cmp-kind', this._cmpKind); } catch (e) { /* */ } this.render(); return; }
      const el = ev.composedPath().find((n) => n.dataset?.v || n.dataset?.tip);
      if (!el) return;
      if (el.dataset.v) { this._view = el.dataset.v; try { localStorage.setItem('mv-people-view', this._view); } catch (e) { /* */ } this.render(); return; }
      this.tip(el);
    });
    root.addEventListener('change', (ev) => {
      const k = ev.target.dataset?.pair; if (k === undefined) return;
      const p = [...this._pair]; p[+k] = ev.target.value;
      if (p[0] === p[1]) p[1 - +k] = this._pair[+k]; // picking the other side's person swaps them
      this._pair = p; try { localStorage.setItem('mv-people-pair', JSON.stringify(p)); } catch (e) { /* */ }
      this.render();
    });
    root.addEventListener('pointerover', (ev) => { const el = ev.composedPath().find((n) => n.dataset?.tip); if (el && ev.pointerType === 'mouse') this.tip(el); });
  }
  tip(el) {
    const ch = el.closest('.chart'); if (!ch) return;
    ch.querySelectorAll('.c.on').forEach((x) => x.classList.remove('on')); el.classList.add('on');
    ch.querySelector('.tip').textContent = el.dataset.tip;
  }
  me() { return this._people.find((p) => p.toLowerCase() === (store.me?.name || '').toLowerCase()) || this._people[0]; }
  today() { return dtf('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  person(n) { return this._people.find((p) => p.toLowerCase() === String(n).toLowerCase()) || String(n); }

  _changed() {
    if (!this.$) return;
    if (this.hidden) { this._stale = true; return; } // another page is on screen: shown() catches up
    this._stale = false;
    this._data = Object.fromEntries(SLISTS.map((k) => [k, (store.lists[k] || []).map((m) => {
      const dropped = !!m.dropped;
      const wq = !dropped && !m.watched.length && m.wq;
      return { ...m, uid: String(m.id), kind: k, view: m.from && m.to ? this.person(m.to) : 'us', done: !dropped && (m.watched.length > 0 || wq), dropped };
    })]));
    const keys = [...new Set(Object.values(this._data).flat().map((i) => i.tmdb).filter(Boolean))];
    const need = keys.filter((k) => !(this._cr || {})[k] && !(this._crAsked || new Set()).has(k));
    if (need.length && !this._crBusy) {
      this._crBusy = true;
      this._crAsked = new Set([...(this._crAsked || []), ...need]);
      api('POST', '/api/credits', { keys: need })
        .then((r) => { this._cr = { ...(this._cr || {}), ...(r.titles || {}) }; for (const k of need) if (!r.titles?.[k]) this._crAsked.delete(k); })
        .catch((e) => console.warn('mv-stats: credits', e))
        .finally(() => { this._crBusy = false; if (this.hidden) this._stale = true; else this.render(); });
    }
    this.render();
  }

  shown() { if (this._stale) this._changed(); }

  // ---------- numbers ----------
  rating(i, p) {
    if (i.view !== 'us') return i.view === p ? i.rating : 0;
    const k = Object.keys(i.ratings || {}).find((x) => x.toLowerCase() === p.toLowerCase());
    return k ? i.ratings[k] : i.rating || 0;
  }
  // A person's record on a list: their own items (picks and the other's recommendations for them) plus Together.
  record(kind, p) { return (this._data?.[kind] || []).filter((i) => i.view === p || (i.view === 'us' && kind !== 'christmas' && kind !== 'halloween')); }
  watchedIn(i, y) { return i.watched.some((d) => d.startsWith(y)); }
  cr(i) { return (this._cr || {})[i.tmdb] || null; }
  tally(list, keysOf, p) {
    const m = new Map();
    for (const i of list) for (const k of keysOf(i)) {
      const e = m.get(k) || { k, n: 0, rs: 0, rn: 0, titles: [] };
      e.n++; e.titles.push(i.title);
      const r = p ? this.rating(i, p) : 0; if (r) { e.rs += r; e.rn++; }
      m.set(k, e);
    }
    return [...m.values()].map((e) => ({ ...e, avg: e.rn ? e.rs / e.rn : 0 }));
  }
  profile(p) {
    const y = this.today().slice(0, 4);
    const movies = this.record('movies', p), shows = this.record('shows', p);
    const mw = movies.filter((i) => i.done), sw = shows.filter((i) => i.done);
    const rated = [...mw, ...sw].filter((i) => this.rating(i, p));
    const dist = Array(10).fill(0); for (const i of rated) dist[Math.round(this.rating(i, p) * 2) - 1]++;
    const withCr = [...mw, ...sw].filter((i) => this.cr(i));
    const crit = mw.filter((i) => this.rating(i, p) && this.cr(i)?.votes >= 50).map((i) => ({ i, r: this.rating(i, p), s: this.cr(i).score / 2, d: this.rating(i, p) - this.cr(i).score / 2 }));
    return {
      p, y, movies, shows, mw, sw, rated,
      minutes: mw.reduce((n, i) => n + (i.runtime || 0), 0),
      untimed: mw.filter((i) => !i.runtime).length,
      avg: rated.length ? rated.reduce((n, i) => n + this.rating(i, p), 0) / rated.length : 0,
      dist,
      thisYear: mw.filter((i) => this.watchedIn(i, y)).length + sw.filter((i) => this.watchedIn(i, y)).length,
      together: mw.filter((i) => i.view === 'us').length,
      undated: mw.filter((i) => !i.watched.some((d) => /^\d{4}-\d{2}/.test(d))).length,
      months: this.months(mw),
      genres: this.tally(withCr, (i) => this.cr(i).genres, p).sort((a, b) => b.n - a.n),
      directors: this.tally(mw.filter((i) => this.cr(i)), (i) => this.cr(i).directors, p).filter((e) => e.n >= 2).sort((a, b) => b.n - a.n || b.avg - a.avg),
      actors: this.tally(withCr, (i) => this.cr(i).cast.slice(0, 6), p).filter((e) => e.n >= 3).sort((a, b) => b.n - a.n || b.avg - a.avg),
      decades: this.tally(mw.filter((i) => /^\d{4}$/.test(i.year || '')), (i) => [`${i.year.slice(0, 3)}0s`]).sort((a, b) => a.k.localeCompare(b.k)),
      crit, critAvg: crit.length ? crit.reduce((n, x) => n + x.d, 0) / crit.length : 0,
      top: rated.filter((i) => i.kind === 'movies').sort((a, b) => this.rating(b, p) - this.rating(a, p) || (this.cr(b)?.votes || 0) - (this.cr(a)?.votes || 0)),
      toWatch: movies.filter((i) => !i.done),
      watchingShows: shows.filter((i) => !i.done && !i.dropped && (i.started || i.progress || Object.keys(i.log).length)),
    };
  }
  months(list) {
    const t = this.today(); let [yy, mm] = t.split('-').map(Number);
    const ks = []; for (let n = 0; n < 12; n++) { ks.unshift(`${yy}-${String(mm).padStart(2, '0')}`); if (--mm === 0) { mm = 12; yy--; } }
    const c = Object.fromEntries(ks.map((k) => [k, 0]));
    for (const i of list) for (const d of i.watched) { const k = d.slice(0, 7); if (k in c) c[k]++; }
    return ks.map((k) => [k, c[k]]);
  }
  // Titles both people have rated: a Together item with both ratings, or each person's own copy.
  pairs(A, B, kinds = ['movies', 'shows']) {
    const out = [];
    const same = (a, b) => (a.tmdb && b.tmdb ? a.tmdb === b.tmdb : norm(a.title) === norm(b.title));
    for (const kind of kinds) {
      const L = this._data?.[kind] || [];
      for (const i of L) {
        if (!i.done) continue;
        if (i.view === 'us') { const a = this.rating(i, A), b = this.rating(i, B); if (a && b) out.push({ i, a, b, tog: true }); }
        else if (i.view === A && i.rating) { const j = L.find((x) => x.view === B && x.done && x.rating && same(x, i)); if (j) out.push({ i, a: i.rating, b: j.rating, tog: false }); }
      }
    }
    return out;
  }
  recs(A, B, kinds = ['movies', 'shows']) {
    return [[A, B], [B, A]].map(([from, to]) => {
      const L = kinds.flatMap((k) => this._data?.[k] || []).filter((i) => i.from === from && i.to === to);
      const w = L.filter((i) => i.done), r = w.filter((i) => i.rating);
      return { from, to, n: L.length, watched: w.length, avg: r.length ? r.reduce((n, i) => n + i.rating, 0) / r.length : 0, rated: r.length, best: r.sort((a, b) => b.rating - a.rating)[0] };
    });
  }

  // ---------- drawing ----------
  stars(n) { return n ? `<span class="stars" title="${n} stars">${[1, 2, 3, 4, 5].map((k) => `<i class="${n >= k ? 'f' : n >= k - 0.5 ? 'h' : ''}">★</i>`).join('')}</span>` : ''; }
  av(p) { return `<span class="av" style="--c:${this.col(p)}">${esc(initial(p))}</span>`; }
  col(p) { return store.people.find((x) => x.name === p)?.color || SCOL[0]; }
  card(title, sub, body) { return `<div class="sc"><h3>${esc(title)}</h3>${sub ? `<div class="hs">${sub}</div>` : '<div class="hs"></div>'}${body}</div>`; }
  hbars(rows, color, fmt = (r) => `${r.n}`) {
    const max = Math.max(1, ...rows.map((r) => r.n));
    return `<div class="hb">${rows.map((r) => `<span class="l" title="${esc(r.k)}">${esc(r.k)}</span><span class="t"><i class="bar" style="width:calc(${(r.n / max) * 100}% - 64px);background:${color}"></i><span class="v">${fmt(r)}</span></span>`).join('')}</div>`;
  }
  // Two people side by side per row (share of each one's watched list), legend above.
  pairBars(rows, ps) {
    const max = Math.max(1, ...rows.flatMap((r) => r.v));
    const cs = ps.map((p) => this.col(p));
    return `<div class="legend">${ps.map((p, n) => `<span><i style="background:${cs[n]}"></i>${esc(p)}</span>`).join('')}</div>
      <div class="hb">${rows.map((r) => `<span class="l">${esc(r.k)}</span><span class="pair">${r.v.map((v, n) =>
        `<span class="t"><i class="bar" style="width:calc(${(v / max) * 100}% - 44px);background:${cs[n]}"></i><span class="v">${Math.round(v)}%</span></span>`).join('')}</span>`).join('')}</div>`;
  }
  cols(bins, color, labels, tipOf) {
    const max = Math.max(1, ...bins); const top = bins.indexOf(Math.max(...bins));
    return `<div class="chart"><div class="cols">${bins.map((v, n) => `<span class="c" data-tip="${esc(tipOf(n, v))}">${n === top && v ? `<b>${v}</b>` : ''}<i style="height:${(v / max) * 100}%;background:${color}"></i></span>`).join('')}</div>
      <div class="clab">${labels.map((l) => `<span>${esc(l)}</span>`).join('')}</div><div class="tip">Tap a bar for its number</div></div>`;
  }
  poster(i) {
    const h = hue(i.title);
    return `<span class="ps" style="background:linear-gradient(160deg,hsl(${h} 65% 52%),hsl(${(h + 45) % 360} 70% 28%))">${esc(initial(i.title))}${i.poster ? `<img src="${esc(posterUrl(i.poster))}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>`;
  }
  trow(i, sub, right) { return `<div class="tr">${this.poster(i)}<span class="tt"><b>${esc(i.title)}</b><small>${sub}</small></span><span class="rr">${right}</span></div>`; }
  fmtH(min) { const h = min / 60; return h >= 100 ? `${Math.round(h).toLocaleString()}` : h.toFixed(h >= 10 ? 0 : 1); }

  render() {
    if (!this.$) return;
    const views = [...this._people, ...(this._people.length > 1 ? ['compare'] : [])];
    if (!this._view) this._view = this.me();
    this.$('views').innerHTML = `<div class="views">${views.map((v) => {
      const on = v === this._view;
      const top = v === 'compare' ? '<span class="av emo">⚖️</span>' : this.av(v);
      const nm = v === 'compare' ? 'Compare' : this.me() === v ? `${esc(v)} (you)` : esc(v);
      const sub = v === 'compare' ? 'how two tastes match up' : `${esc(v)}’s viewing profile`;
      return `<button class="view ${on ? 'on' : ''}" data-v="${esc(v)}" style="${v === 'compare' ? '' : `--vc:${this.col(v)}`}"><span class="top">${top}</span><span class="nm">${nm}</span><span class="sub">${sub}</span></button>`;
    }).join('')}</div>`;
    if (!this._data) { this.$('hero').innerHTML = this.hero('People', 'Loading…', []); this.$('body').innerHTML = ''; return; }
    try { this.$('body').innerHTML = this._view === 'compare' ? this.pairPicker() + this.kindPicker() + this.usHTML(...this._pair) : this.personHTML(this._view); this.watchMore(); }
    catch (e) { console.error('mv-people', e); this.$('body').innerHTML = `<div class="empty"><b>⚠️</b>${esc(e.message)}</div>`; }
  }
  // Compare's long lists: expand/collapse, and load 30 more whenever the end of the list scrolls into view.
  toggleCmp(k) {
    if (this._cmpOpen.get(k)) this._cmpOpen.delete(k); else this._cmpOpen.set(k, 30);
    this.render();
    // Collapsing a long list: keep its card in view rather than leaving you far down the page.
    if (!this._cmpOpen.get(k)) this.shadowRoot.querySelector(`[data-xp="${k}"]`)?.closest('.sc')?.scrollIntoView({ block: 'nearest' });
  }
  watchMore() {
    this._io?.disconnect();
    const ms = this.shadowRoot.querySelectorAll('[data-more]'); if (!ms.length) return;
    this._io = new IntersectionObserver((es) => {
      for (const e of es) {
        if (!e.isIntersecting) continue;
        const k = e.target.dataset.more, c = this._cmp?.[k], n = this._cmpOpen.get(k); if (!c || !n) continue;
        const next = c.all.slice(n, n + 30);
        this.shadowRoot.querySelector(`[data-cl="${k}"]`)?.insertAdjacentHTML('beforeend', next.map(c.row).join(''));
        this._cmpOpen.set(k, n + next.length);
        if (n + next.length >= c.all.length) { this._io.unobserve(e.target); e.target.remove(); }
      }
    }, { rootMargin: '600px 0px' });
    ms.forEach((m) => this._io.observe(m));
  }
  pairPicker() {
    const sel = (k) => `<select class="psel" data-pair="${k}">${this._people.map((p) => `<option ${p === this._pair[k] ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>`;
    return `<div class="pairs">${sel(0)}<span>vs</span>${sel(1)}</div>`;
  }
  hero(title, sub, tiles) {
    return `<div class="hero"><span class="deco d0">📊</span><span class="deco d1">🍿</span><span class="deco d2">⭐</span><span class="deco d3">🎬</span>
      <div class="kicker">Stats</div><h1>${esc(title)}</h1><p>${esc(sub)}</p>
      <div class="tiles">${tiles.map(([v, l]) => `<div class="chip"><b>${v}</b><span>${esc(l)}</span></div>`).join('')}</div></div>`;
  }

  personHTML(p) {
    const s = this.profile(p), c = this.col(p), loading = !this._cr;
    this.$('hero').innerHTML = this.hero(`${p}’s profile`, this.me() === p ? 'Everything you’ve watched, on your own and together' : `Everything ${p}’s watched, alone and together`, [
      [s.mw.length.toLocaleString(), 'movies watched'],
      [`${this.fmtH(s.minutes)}h`, 'of movies'],
      [s.avg ? `${s.avg.toFixed(1)}★` : '–', 'average rating'],
      [s.thisYear, `watched in ${s.y}`],
      [s.sw.length, 'shows finished'],
      [s.together, 'movies together'],
    ]);
    const out = [];
    const labels = ['½', '1', '1½', '2', '2½', '3', '3½', '4', '4½', '5'];
    const harsh = s.avg ? (s.avg >= 3.8 ? 'a generous rater' : s.avg <= 2.9 ? 'a tough critic' : 'right down the middle') : '';
    out.push(this.card('How ' + (this.me() === p ? 'you rate' : `${p} rates`), s.rated.length ? `${s.rated.length} rated · average ${s.avg.toFixed(2)}★ · ${harsh}` : 'Nothing rated yet',
      this.cols(s.dist, c, labels, (n, v) => `${labels[n]}★: ${v} ${v === 1 ? 'title' : 'titles'}`)));
    const mx = s.months.reduce((a, b) => (b[1] > a[1] ? b : a), ['', 0]);
    out.push(this.card('Movies by month', `Last 12 months${mx[1] ? ` · busiest: ${fmtMonth(mx[0])} (${mx[1]})` : ''}`,
      this.cols(s.months.map((x) => x[1]), c, s.months.map(([k]) => fmtD(`${k}-01`, { month: 'narrow' })), (n) => `${fmtMonth(s.months[n][0])}: ${s.months[n][1]} ${s.months[n][1] === 1 ? 'movie' : 'movies'}`)
      + (s.undated ? `<div class="note">${s.undated} watched movies have no date (mostly the Letterboxd import), so they only count in the totals.</div>` : '')));
    const fmtAvg = (r) => `${r.n}${r.avg ? ` <small>· ${r.avg.toFixed(1)}★</small>` : ''}`;
    out.push(`<div class="sgrid">${this.card('Top genres', loading ? 'Loading genres…' : 'How many watched · average rating', this.hbars(s.genres.slice(0, 10), c, fmtAvg))}
      ${this.card('Decades', 'When the movies were made', this.hbars(s.decades, c))}</div>`);
    const fav = s.genres.filter((g) => g.rn >= 5).sort((a, b) => b.avg - a.avg).slice(0, 3);
    if (fav.length) out.push(this.card('Best-loved genres', 'Highest average rating (5+ rated)', `<div class="pills">${fav.map((g) => `<span>${esc(g.k)} · ${g.avg.toFixed(1)}★</span>`).join('')}</div>`));
    out.push(`<div class="sgrid">${this.card('Directors', loading ? 'Loading…' : '2+ movies watched · average rating', s.directors.length ? this.hbars(s.directors.slice(0, 10), c, fmtAvg) : '<div class="note">No director twice yet.</div>')}
      ${this.card('Actors', loading ? 'Loading…' : 'Seen in 3+ titles (top-billed cast) · average rating', s.actors.length ? this.hbars(s.actors.slice(0, 10), c, fmtAvg) : '<div class="note">No actor three times yet.</div>')}</div>`);
    if (s.top.length) out.push(this.card('Favourites', 'Highest rated movies', `<div class="tl">${s.top.slice(0, 8).map((i) => this.trow(i, `${esc(i.year || '')}${this.cr(i)?.directors?.[0] ? ` · ${esc(this.cr(i).directors[0])}` : ''}`, this.stars(this.rating(i, p)))).join('')}</div>`));
    if (s.crit.length >= 5) {
      const d = s.critAvg, hot = [...s.crit].sort((a, b) => b.d - a.d);
      const above = hot.filter((x) => x.d >= 1).slice(0, 3), below = hot.filter((x) => x.d <= -1).reverse().slice(0, 3);
      const row = (x) => this.trow(x.i, `Movie database: ${x.s.toFixed(1)}★`, this.stars(x.r));
      out.push(this.card(`${this.me() === p ? 'You' : p} vs the movie database`, `On ${s.crit.length} rated movies, ${Math.abs(d) < 0.15 ? 'right in line with everyone else' : `${Math.abs(d).toFixed(1)}★ ${d > 0 ? 'more generous' : 'harsher'} than average`} (TMDB users’ score, out of 5)`,
        `${above.length ? `<div class="hs" style="margin-top:0">Liked more than most</div><div class="tl">${above.map(row).join('')}</div>` : ''}
         ${below.length ? `<div class="hs" style="margin-top:14px">Liked less than most</div><div class="tl">${below.map(row).join('')}</div>` : ''}`));
    }
    const old = [...s.toWatch].filter((i) => i.added).sort((a, b) => a.added.localeCompare(b.added))[0];
    const tg = this.tally(s.toWatch.filter((i) => this.cr(i)), (i) => this.cr(i).genres).sort((a, b) => b.n - a.n).slice(0, 4);
    out.push(this.card('Watchlist', `${s.toWatch.length} movies to watch${s.watchingShows.length ? ` · ${s.watchingShows.length} shows in progress` : ''}`,
      `${old ? this.trow(old, `On the list since ${fmtD(old.added)}`, '<small style="color:var(--fg2)">waiting longest</small>') : ''}
       ${tg.length ? `<div class="pills" style="margin-top:12px">${tg.map((g) => `<span>${esc(g.k)} · ${g.n}</span>`).join('')}</div>` : ''}`));
    return out.join('');
  }

  // Two people side by side (Compare). "Together" here is the household's Together list.
  // The All / Movies / Shows switch over Compare (remembered on this device).
  kindPicker() {
    const k = this.cmpKind();
    return `<div class="kseg">${[['all', 'All'], ['movies', '🎬 Movies'], ['shows', '📺 Shows']].map(([v, l]) => `<button data-ck="${v}" class="${k === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  }
  cmpKind() {
    if (this._cmpKind === undefined) { try { this._cmpKind = localStorage.getItem('mv-cmp-kind') || 'all'; } catch (e) { this._cmpKind = 'all'; } }
    return ['all', 'movies', 'shows'].includes(this._cmpKind) ? this._cmpKind : 'all';
  }
  usHTML(A, B) {
    const y = this.today().slice(0, 4);
    const ck = this.cmpKind(), kinds = ck === 'all' ? ['movies', 'shows'] : [ck];
    const titles = ck === 'movies' ? 'movies' : ck === 'shows' ? 'shows' : 'titles';
    const tm = ck === 'shows' ? [] : (this._data.movies || []).filter((i) => i.view === 'us' && i.done);
    const ts = ck === 'movies' ? [] : (this._data.shows || []).filter((i) => i.view === 'us' && i.done);
    const pr = this.pairs(A, B, kinds);
    const mad = pr.length ? pr.reduce((n, x) => n + Math.abs(x.a - x.b), 0) / pr.length : 0;
    const bias = pr.length ? pr.reduce((n, x) => n + (x.a - x.b), 0) / pr.length : 0;
    const match = pr.length ? Math.round(100 * (1 - mad / 4.5)) : 0;
    const both = tm;
    this.$('hero').innerHTML = this.hero(`${A} & ${B}`, `How these two tastes compare${ck === 'all' ? '' : ` · ${titles} only`}`, [
      ...(ck !== 'shows' ? [[tm.length, 'movies together'], [`${this.fmtH(tm.reduce((n, i) => n + (i.runtime || 0), 0))}h`, 'together']] : []),
      [tm.filter((i) => this.watchedIn(i, y)).length + ts.filter((i) => this.watchedIn(i, y)).length, `together in ${y}`],
      ...(ck !== 'movies' ? [[ts.length, 'shows finished together']] : []),
      [pr.length ? `${match}%` : '–', 'taste match'],
    ]);
    const out = [];
    const nm = (p) => (this.me() === p ? 'you' : p);
    out.push(this.card('Taste match', pr.length ? `On the ${pr.length} ${titles} you’ve both rated` : `Rate a few of the same ${ck === 'shows' ? 'shows' : 'movies'} to see this`,
      pr.length ? `<div class="big">${match}%<small>${mad.toFixed(1)}★ apart on average</small></div><div class="meter"><i style="width:${match}%;background:linear-gradient(90deg, ${this.col(A)}, ${this.col(B)})"></i></div>
        <div class="note">${Math.abs(bias) < 0.1 ? 'Neither of you rates higher than the other.' : `${bias > 0 ? A : B} rates ${Math.abs(bias).toFixed(1)}★ higher than ${bias > 0 ? B : A} on average.`}</div>` : ''));
    // Collapsed: the top few. Expanded ("Show all"): every title you've both rated, in the same order, loading as you scroll.
    const gap = (x) => Math.abs(x.a - x.b);
    const byLove = [...pr].sort((a, b) => b.a + b.b - a.a - a.b || Math.min(b.a, b.b) - Math.min(a.a, a.b) || a.i.title.localeCompare(b.i.title));
    const byGap = [...pr].filter((x) => gap(x) > 0).sort((a, b) => gap(b) - gap(a) || a.i.title.localeCompare(b.i.title));
    const love = byLove.filter((x) => x.a >= 4.5 && x.b >= 4.5).slice(0, 8);
    const dis = byGap.filter((x) => gap(x) >= 1).slice(0, 6);
    const two = (x) => `<span class="pr">${this.av(A)}${this.stars(x.a)}</span><span class="pr">${this.av(B)}${this.stars(x.b)}</span>`;
    const row = (x) => this.trow(x.i, esc(x.i.year || ''), two(x));
    this._cmp = { love: { all: byLove, row }, dis: { all: byGap, row } };
    this._cmpOpen ??= new Map();
    const pairKey = `${A}|${B}|${ck}`;
    if (this._cmpPair !== pairKey) { this._cmpOpen.clear(); this._cmpPair = pairKey; }
    const list = (k, top, empty, subTop, subAll) => {
      const all = this._cmp[k].all, n = this._cmpOpen.get(k);
      const rows = n ? all.slice(0, n) : top;
      const more = all.length > top.length;
      return [rows.length ? (n ? subAll : subTop) : '',
        (rows.length ? `<div class="tl" data-cl="${k}">${rows.map(row).join('')}</div>` : `<div class="note">${empty}</div>`)
        + (n && n < all.length ? `<div class="more" data-more="${k}"></div>` : '')
        + (more ? `<button class="xp" data-xp="${k}">${n ? 'Show less ▴' : `Show all ${all.length} ▾`}</button>` : '')];
    };
    const L = list('love', love, 'Nothing both rated 4½★+ yet.', '4½★ or more from both', `All ${byLove.length} ${titles} you’ve both rated, most loved first`);
    const D = list('dis', dis, 'You agree on everything so far.', '1★ or more apart', `All ${byGap.length} ${titles} you rated differently, furthest apart first`);
    out.push(`<div class="sgrid">${this.card('You both loved', L[0], L[1])}${this.card('Biggest disagreements', D[0], D[1])}</div>`);
    // Genres side by side: the share of each person's watched movies and shows.
    const profs = [A, B].map((p) => {
      const w = kinds.flatMap((k) => this.record(k, p)).filter((i) => i.done);
      return { w, genres: this.tally(w.filter((i) => this.cr(i)), (i) => this.cr(i).genres, p) };
    });
    const all = new Map();
    profs.forEach((s, n) => { const tot = s.w.length || 1; for (const g of s.genres) { const e = all.get(g.k) || { k: g.k, v: [0, 0], n: 0 }; e.v[n] = (g.n / tot) * 100; e.n += g.n; all.set(g.k, e); } });
    const rows = [...all.values()].sort((a, b) => b.n - a.n).slice(0, 8);
    if (rows.length) out.push(this.card('Genres side by side', `Share of each person’s watched ${ck === 'all' ? 'movies and shows' : titles}`, this.pairBars(rows, [A, B])));
    const rc = this.recs(A, B, kinds);
    out.push(this.card('Who recommends better', 'Recommendations to each other: how many got watched, and how they were rated', `<div class="tl">${rc.map((r) =>
      `<div class="tr"><span class="ps" style="background:none;height:auto">${this.av(r.from)}</span><span class="tt"><b>${esc(r.from)} → ${esc(r.to)}</b><small>${r.n} recommended · ${r.watched} watched${r.best ? ` · best: ${esc(r.best.title)}` : ''}</small></span><span class="rr">${r.rated ? `${this.stars(Math.round(r.avg * 2) / 2)}<small style="color:var(--fg2)">${r.avg.toFixed(1)} avg</small>` : '<small style="color:var(--fg2)">none rated yet</small>'}</span></div>`).join('')}</div>`));
    // Directors you both watch.
    const dirs = this.tally(both.filter((i) => this.cr(i)), (i) => this.cr(i).directors).filter((e) => e.n >= 2).sort((a, b) => b.n - a.n).slice(0, 6);
    if (dirs.length && ck !== 'shows') out.push(this.card('Our directors', 'Watched together, 2+ movies', this.hbars(dirs, '#8b5cf6')));
    // Holiday traditions.
    const trad = [['christmas', '🎄 Christmas'], ['halloween', '🎃 Halloween']].map(([k, label]) => {
      const L = this._data[k] || [];
      const yrs = (i) => new Set(i.watched.map((d) => d.slice(0, 4))).size;
      const top = [...L].filter((i) => yrs(i)).sort((a, b) => yrs(b) - yrs(a)).slice(0, 3);
      const all = new Set(L.flatMap((i) => i.watched.map((d) => d.slice(0, 4))));
      return `<div><div class="hs" style="margin:0 0 6px"><b style="color:var(--fg)">${label}</b> · ${L.length} on the list · ${all.size} ${all.size === 1 ? 'year' : 'years'} tracked</div>
        ${top.length ? `<div class="tl">${top.map((i) => this.trow(i, `${yrs(i)} ${yrs(i) === 1 ? 'year' : 'years'} running`, this.stars(i.rating))).join('')}</div>` : '<div class="note">No watches logged yet.</div>'}</div>`;
    });
    if (ck !== 'shows') out.push(this.card('Traditions', 'Holiday movies you come back to', `<div class="sgrid" style="gap:14px">${trad.join('')}</div>`));
    return out.join('');
  }
}
customElements.define('mv-people', MvStats);
