// Top strip: tabs (horizontal layout), navigation, address pill, menu and the window buttons
// (there is no native title bar). Page titles and URLs are untrusted: only ever set via textContent.
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const $ = (id) => document.getElementById(id);
const HOME = 'quill://home';
const ENGINES = { duckduckgo: 'DuckDuckGo', google: 'Google', brave: 'Brave', kagi: 'Kagi' };
let S = null;
let open = false;
let items = [];
let sel = 0;
let seq = 0;
let dirty = false;
let closeT = 0;
let lastSug = '';
const rt = document.documentElement.style;
// Draw the layout we had last time straight away, before the state arrives, so the strip does not
// flash the vertical layout first.
try { if (localStorage.getItem('quill.layout') === 'horizontal') document.body.classList.add('h'); } catch (_) {}

// Favicons already loaded (origin -> Image) or known to be missing (origin -> false).
const favCache = new Map();
const HOME_ICON = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11l8-7 8 7M6 10v9h12v-9"/></svg>';
function favNode(t) {
  const f = document.createElement('span');
  f.className = 'fav';
  if (t.url === HOME) { f.classList.add('home'); f.innerHTML = HOME_ICON; return f; }
  f.textContent = letter(t);
  try {
    const u = new URL(t.url);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      const show = (img) => { f.textContent = ''; f.classList.add('img'); f.appendChild(img.cloneNode()); };
      const hit = favCache.get(u.origin);
      if (hit) show(hit);
      else if (hit !== false) {
        const img = new Image();
        img.onload = () => { favCache.set(u.origin, img); show(img); };
        img.onerror = () => favCache.set(u.origin, false);
        img.src = u.origin + '/favicon.ico';
      }
    }
  } catch (_) {}
  return f;
}

function shown(url) {
  if (url === HOME) return HOME;
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname;
    return u.host.replace(/^www\./, '') + path + u.search;
  } catch (_) {
    return url;
  }
}
function letter(t) {
  if (t.url === HOME) return 'H';
  try { return (new URL(t.url).hostname.replace(/^www\./, '')[0] || '·').toUpperCase(); } catch (_) { return '·'; }
}
const activeTab = () => (S ? S.tabs.find((x) => x.id === S.active_tab) : null);

function chip(t, active) {
  const c = document.createElement('div');
  c.dataset.id = String(t.id);
  c.className = 'chip' + (active ? ' active' : '') + (t.asleep ? ' asleep' : '') + (t.loading ? ' loading' : '');
  const title = t.url === HOME ? 'Home' : (t.title || shown(t.url));
  c.setAttribute('aria-label', title);
  const f = favNode(t);
  const n = document.createElement('span');
  n.className = 't';
  n.textContent = title;
  const x = document.createElement('button');
  x.className = 'x';
  x.setAttribute('aria-label', 'Close tab');
  x.textContent = '×';
  x.addEventListener('click', (e) => { e.stopPropagation(); invoke('cmd_close_tab', { id: t.id }); });
  c.append(f, n);
  if (t.asleep) { const d = document.createElement('span'); d.className = 'sleepdot'; c.append(d); }
  c.append(x);
  c.addEventListener('click', () => invoke('cmd_activate_tab', { id: t.id }));
  // Middle-click closes a tab; mousedown is cancelled so Windows does not start auto-scroll.
  c.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  c.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    invoke('cmd_close_tab', { id: t.id });
  });
  return c;
}

let lastTabsKey = '';
let lastActiveShown = null;
let wasHoriz = null;
let wasHome = null;
function syncChip(c, t, active) {
  c.className = 'chip' + (active ? ' active' : '') + (t.asleep ? ' asleep' : '') + (t.loading ? ' loading' : '');
  const title = t.url === HOME ? 'Home' : (t.title || shown(t.url));
  if (c.getAttribute('aria-label') !== title) c.setAttribute('aria-label', title);
  const tn = c.querySelector('.t');
  if (tn && tn.textContent !== title) tn.textContent = title;
  const x = c.querySelector('.x');
  let sd = c.querySelector('.sleepdot');
  if (t.asleep && !sd) {
    sd = document.createElement('span');
    sd.className = 'sleepdot';
    c.insertBefore(sd, x);
  } else if (!t.asleep && sd) {
    sd.remove();
  }
  const wantHome = t.url === HOME;
  const f = c.querySelector('.fav');
  if (f && f.classList.contains('home') !== wantHome) f.replaceWith(favNode(t));
}
function render() {
  if (!S) return;
  const horizontal = S.layout === 'horizontal';
  document.body.classList.toggle('h', horizontal);
  try { localStorage.setItem('quill.layout', S.layout); } catch (_) {}
  // The window buttons live in the tab row when there is one, otherwise in the toolbar row.
  const dest = $(horizontal ? 'win1' : 'win2');
  if ($('win').parentNode !== dest) dest.appendChild($('win'));
  if (horizontal) {
    const tkey = JSON.stringify(S.tabs.map((t) => [t.id, t.title, t.url, t.loading, t.asleep]));
    if (tkey !== lastTabsKey || wasHoriz !== horizontal) {
      lastTabsKey = tkey;
      const host = $('tabs');
      const byId = new Map();
      for (const el of host.children) byId.set(el.dataset.id, el);
      const next = S.tabs.map((t) => {
        const key = String(t.id);
        let el = byId.get(key);
        if (el) {
          syncChip(el, t, t.id === S.active_tab);
          byId.delete(key);
        } else {
          el = chip(t, t.id === S.active_tab);
        }
        return el;
      });
      for (const el of byId.values()) el.remove();
      next.forEach((el, idx) => {
        if (host.children[idx] !== el) host.insertBefore(el, host.children[idx] || null);
      });
    } else if (lastActiveShown !== S.active_tab) {
      const activeStr = String(S.active_tab);
      for (const el of $('tabs').children) el.classList.toggle('active', el.dataset.id === activeStr);
    }
    lastActiveShown = S.active_tab;
  }

  const t = activeTab();
  const home = !t || t.url === HOME;
  if (wasHome === false && home && !open) {
    const pill = $('pill');
    pill.classList.add('swap');
    void pill.offsetWidth;
    requestAnimationFrame(() => pill.classList.remove('swap'));
  }
  wasHome = home;
  document.body.classList.toggle('home', home);
  document.body.classList.toggle('page', !home);
  if (!open) $('urltext').textContent = t ? shown(t.url) : '';
  $('star').classList.toggle('on', !!S.bookmarked);
  $('star').disabled = home;
  $('back').disabled = home;
  $('forward').disabled = home;
  $('reload').disabled = home;
  $('lay').setAttribute('d', horizontal ? 'M3.5 10h17' : 'M9 5v14');
  // The wallpaper copy only follows Home's geometry; re-apply only when layout switches.
  if (WP && wasHoriz !== horizontal) applyWp(WP);
  wasHoriz = horizontal;
}

// ---------- wallpaper copy (numbers come from Home through Rust) ----------
let WP = null;
let wpHasImg = false;
let ambKey = '';
let ambUrl = '';
function hexZero(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? 'rgba(' + parseInt(m[1], 16) + ',' + parseInt(m[2], 16) + ',' + parseInt(m[3], 16) + ',0)' : 'transparent';
}
function ambientUrl(base, g, st, st3) {
  const key = base + '|' + g.join(',') + '|' + st + '|' + st3;
  if (key === ambKey && ambUrl) return ambUrl;
  ambKey = key;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const x = c.getContext('2d');
  x.fillStyle = base;
  x.fillRect(0, 0, S, S);
  const p1 = parseFloat(st) || 72;
  const p3 = parseFloat(st3) || 75;
  const blobs = [
    [0.54, 0.52, 0.35, 0.35, g[2], p3],
    [0.24, 0.76, 0.50, 0.45, g[1], p1],
    [0.68, 0.28, 0.45, 0.40, g[0], p1],
  ];
  for (const [cx, cy, rw, rh, col, pct] of blobs) {
    x.save();
    x.translate(cx * S, cy * S);
    x.scale(1, rh / rw);
    const r = rw * S * (pct / 100);
    const gr = x.createRadialGradient(0, 0, 0, 0, 0, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, hexZero(col));
    x.fillStyle = gr;
    x.beginPath();
    x.arc(0, 0, r, 0, Math.PI * 2);
    x.fill();
    x.restore();
  }
  ambUrl = 'url("' + c.toDataURL('image/png') + '")';
  return ambUrl;
}
function applyWp(p) {
  if (!p || typeof p.W !== 'number') return;
  WP = p;
  rt.setProperty('--g1', p.g[0]);
  rt.setProperty('--g2', p.g[1]);
  rt.setProperty('--g3', p.g[2]);
  rt.setProperty('--st', p.st);
  rt.setProperty('--st3', p.st3);
  rt.setProperty('--wo', p.wo);
  document.documentElement.dataset.theme = p.light ? 'light' : 'dark';
  const c = $('wpc');
  c.style.left = (p.hx - 0.2 * p.W) + 'px';
  c.style.top = (p.hy - 0.2 * p.H) + 'px';
  c.style.width = (1.4 * p.W) + 'px';
  c.style.height = (1.4 * p.H) + 'px';
  c.style.transform = 'translate3d(' + p.px + 'px,' + p.py + 'px,0)';
  if ('img' in p) wpHasImg = !!p.img;
  if (wpHasImg) {
    if ('img' in p) {
      c.style.backgroundImage = 'url("' + p.img + '")';
      c.style.backgroundSize = 'cover';
      c.style.backgroundPosition = 'center';
    }
  } else {
    const base = p.light ? '#eadfd2' : '#11100f';
    c.style.backgroundImage = ambientUrl(base, p.g, p.st, p.st3);
    c.style.backgroundSize = '100% 100%';
    c.style.backgroundPosition = 'center';
  }
  c.style.filter = wpHasImg && p.bl ? 'blur(' + p.bl + 'px)' : '';
  $('expc').style.background = p.exp;
}

// ---------- address bar: the pill turns into the input, suggestions open in a popup window ----------
const isUrl = (v) => /^[a-z][a-z0-9+.-]*:\/\//i.test(v) || (/^[^\s]+\.[^\s]{2,}$/.test(v) && !/\s/.test(v));
function rows() {
  const v = $('urlin').value.trim();
  const r = [];
  if (v) r.push({ typed: true, text: v, label: isUrl(v) ? 'Go' : 'Search' });
  return r.concat(items.map((i) => ({ title: i.title, show: short(i.url), url: i.url, tab_id: i.tab_id == null ? null : i.tab_id, tag: i.kind === 'tab' ? 'Open tab' : i.kind === 'bookmark' ? 'Bookmark' : 'History' })));
}
function hint() {
  const v = $('urlin').value.trim();
  const eng = (S && ENGINES[S.engine]) || 'Search';
  $('hint').textContent = v ? (isUrl(v) ? 'Go' : eng) + ' \u00b7 Enter' : eng;
}
// Short address for the list: host and path, no scheme, no query string.
function short(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    return u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname.replace(/\/$/, ''));
  } catch (_) { return url; }
}
function pushSuggest() {
  const r = rows();
  if (!open || !r.length) { lastSug = ''; invoke('cmd_suggest_hide'); return; }
  const horizontal = document.body.classList.contains('h');
  const x = 112;
  const w = Math.max(300, innerWidth - x - (horizontal ? 104 : 250));
  const y = (horizontal ? 34 : 0) + 34 + 4;
  const args = { payload: { rows: r, sel }, x, y, w, h: r.length * 32 + 12 };
  const key = JSON.stringify(args);
  if (key === lastSug) return; // nothing changed: do not move the popup window again
  lastSug = key;
  invoke('cmd_suggest', args);
}
async function query() {
  const my = ++seq;
  let res = [];
  try { res = await invoke('palette_query', { q: dirty ? $('urlin').value : '' }); } catch (_) {}
  if (my !== seq || !open) return;
  // Nothing typed yet: only open tabs and bookmarks (like the mockup); history appears once you type.
  if (!dirty) res = res.filter((i) => i.kind !== 'history');
  items = res.slice(0, 5);
  if (sel >= rows().length) sel = 0;
  pushSuggest();
}
function grabInput() {
  if (!open) return;
  const v = $('urlin');
  if (document.activeElement !== v) v.focus();
  if (!dirty && v.value && v.selectionEnd - v.selectionStart !== v.value.length) v.select();
}
function openBar() {
  const t = activeTab();
  if (open || !S || !t) return;
  open = true;
  document.body.classList.add('open');
  invoke('cmd_bar_open', { on: true });
  const v = $('urlin');
  v.value = t.url === HOME ? '' : t.url;
  dirty = false;
  sel = 0;
  items = [];
  hint();
  v.focus();
  v.select();
  requestAnimationFrame(grabInput);
  setTimeout(grabInput, 40);
  setTimeout(grabInput, 120);
  query();
}
function closeBar() {
  if (!open) return;
  open = false;
  clearTimeout(closeT);
  seq++;
  document.body.classList.remove('open');
  invoke('cmd_bar_open', { on: false });
  items = [];
  lastSug = '';
  invoke('cmd_suggest_hide');
  render();
}
function choose(r) {
  if (!r) return;
  const v = $('urlin').value;
  closeBar();
  if (r.typed) invoke('palette_submit', { input: v, mode: 'current' });
  else invoke('palette_open', { url: r.url, tabId: r.tab_id == null ? null : r.tab_id, mode: 'current' });
}
$('urlin').addEventListener('input', () => { dirty = true; sel = 0; hint(); query(); });
$('urlin').addEventListener('keydown', (e) => {
  const r = rows();
  if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, r.length - 1); pushSuggest(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); pushSuggest(); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(r[sel] || r[0]); }
  else if (e.key === 'Escape') { e.preventDefault(); closeBar(); }
});
// Losing focus closes the bar after a short pause (the suggestions popup never takes focus, so this only
// guards against a blur that comes right before a click).
$('urlin').addEventListener('blur', () => { clearTimeout(closeT); closeT = setTimeout(() => { if (!document.hasFocus()) closeBar(); }, 60); });
$('urlin').addEventListener('focus', () => clearTimeout(closeT));
$('pill').addEventListener('click', openBar);
document.addEventListener('mousedown', (e) => {
  if (open && !e.target.closest('#pillbox')) closeBar();
});
// If the strip regains focus (e.g. after cmd_suggest restores focus), keep the input active.
addEventListener('focus', () => { if (open) grabInput(); });
// If the strip loses window focus while the bar is open (a click went to the page), close it.
addEventListener('blur', () => { if (open) setTimeout(() => { if (open && !document.hasFocus()) closeBar(); }, 60); });
T.event.listen('urlbar', () => openBar());
T.event.listen('bar-close', () => closeBar());

$('back').addEventListener('click', () => invoke('cmd_back'));
$('forward').addEventListener('click', () => invoke('cmd_forward'));
$('reload').addEventListener('click', () => invoke('cmd_reload'));
$('star').addEventListener('click', () => invoke('cmd_toggle_bookmark'));
$('layout').addEventListener('click', () => invoke('cmd_set_layout', { name: S && S.layout === 'horizontal' ? 'vertical' : 'horizontal' }));
$('menu').addEventListener('click', () => invoke('cmd_open_menu'));
$('newtab').addEventListener('click', () => invoke('cmd_new_tab'));
$('wmin').addEventListener('click', () => invoke('cmd_win_min'));
$('wmax').addEventListener('click', () => invoke('cmd_win_max'));
$('wclose').addEventListener('click', () => invoke('cmd_win_close'));

// Drag the window by any empty part of the strip; double-click toggles maximize.
// A double-click has to be caught on the second mousedown: a native drag swallows the click.
let drag = null;
let dragRaf = 0;
$('strip').addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('button, input, #pillbox, .rz, .chip')) return;
  e.preventDefault();
  if (e.detail === 2) {
    drag = null;
    invoke('cmd_win_max');
    return;
  }
  drag = { sx: e.screenX, sy: e.screenY, t0: performance.now(), lastSent: 0, dx: 0, dy: 0 };
  invoke('cmd_win_drag_start');
  invoke('cmd_win_drag');
});
addEventListener('mousemove', (e) => {
  if (!drag) return;
  if (!(e.buttons & 1)) { drag = null; return; }
  const dx = e.screenX - drag.sx;
  const dy = e.screenY - drag.sy;
  const now = performance.now();
  // Give native start_dragging() 40 ms to engage; only fall back if pointer moved > 3 px and throttle to ~40 Hz.
  if (now - drag.t0 < 40 || (dx === drag.dx && dy === drag.dy) || Math.hypot(dx, dy) < 3) return;
  if (now - drag.lastSent < 24) return;
  drag.lastSent = now;
  drag.dx = dx;
  drag.dy = dy;
  const sx = e.screenX;
  const sy = e.screenY;
  if (dragRaf) cancelAnimationFrame(dragRaf);
  dragRaf = requestAnimationFrame(async () => {
    dragRaf = 0;
    if (!drag) return;
    try {
      const active = await invoke('cmd_win_drag_step', { dx, dy, sx, sy });
      if (active === false) drag = null;
    } catch (_) {}
  });
});
addEventListener('mouseup', () => { drag = null; });
addEventListener('blur', () => { drag = null; });

// Resize grips along the top edge and the top corners.
const GRIPS = { 'rz-t': 'n', 'rz-l': 'w', 'rz-r': 'e', 'rz-tl': 'nw', 'rz-tr': 'ne' };
document.querySelectorAll('.rz').forEach((g) => {
  const cls = Object.keys(GRIPS).find((c) => g.classList.contains(c));
  g.addEventListener('mousedown', (e) => {
    if (e.button === 0) invoke('cmd_win_resize', { dir: GRIPS[cls] });
  });
});

// The maximize button shows a different icon while the window is maximized.
let maxT = 0;
let stripResizeT = 0;
async function syncMax() {
  try { document.body.classList.toggle('max', await invoke('cmd_win_is_max')); } catch (_) {}
}
addEventListener('resize', () => {
  if (innerWidth < 100) return;
  document.body.classList.add('resizing');
  clearTimeout(stripResizeT);
  stripResizeT = setTimeout(() => document.body.classList.remove('resizing'), 140);
  clearTimeout(maxT);
  maxT = setTimeout(syncMax, 120);
  if (open) pushSuggest();
});

function onState(s) {
  const was = activeTab();
  S = s;
  const now = activeTab();
  // Another tab, or the address was used: close with the normal contraction (no snap).
  if (open && (!was || !now || was.id !== now.id || was.url !== now.url)) closeBar();
  render();
}
invoke('get_state').then(onState);
T.event.listen('state', (e) => onState(e.payload));
invoke('cmd_wp_get').then(applyWp);
T.event.listen('wp', (e) => applyWp(e.payload));
T.event.listen('win-max', (e) => document.body.classList.toggle('max', !!e.payload));
syncMax();

// Focus mode: the strip only shows while the mouse is at the top edge; leaving it hides it again.
document.documentElement.addEventListener('mouseleave', () => { invoke('cmd_focus_peek', { on: false }); });

// Film grain like Home's, so the chrome is not flatter (and darker) than the page below it.
(function () {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const d = x.createImageData(128, 128);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = Math.random() * 255;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
    d.data[i + 3] = 255;
  }
  x.putImageData(d, 0, 0);
  document.getElementById('grc').style.backgroundImage = 'url(' + c.toDataURL() + ')';
})();
