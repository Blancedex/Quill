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

function render() {
  if (!S) return;
  const horizontal = S.layout === 'horizontal';
  document.body.classList.toggle('h', horizontal);
  try { localStorage.setItem('quill.layout', S.layout); } catch (_) {}
  // The window buttons live in the tab row when there is one, otherwise in the toolbar row.
  const dest = $(horizontal ? 'win1' : 'win2');
  if ($('win').parentNode !== dest) dest.appendChild($('win'));
  if (horizontal) $('tabs').replaceChildren(...S.tabs.map((t) => chip(t, t.id === S.active_tab)));

  const t = activeTab();
  const home = !t || t.url === HOME;
  document.body.classList.toggle('home', home);
  document.body.classList.toggle('page', !home);
  if (!open) $('urltext').textContent = t ? shown(t.url) : '';
  $('star').classList.toggle('on', !!S.bookmarked);
  $('star').disabled = home;
  $('back').disabled = home;
  $('forward').disabled = home;
  $('reload').disabled = home;
  $('lay').setAttribute('d', horizontal ? 'M3.5 10h17' : 'M9 5v14');
  // The wallpaper copy only follows Home's geometry; it needs the new layout numbers.
  if (WP) applyWp(WP);
}

// ---------- wallpaper copy (numbers come from Home through Rust) ----------
let WP = null;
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
  // Home's image wallpaper: sent only when it changes ('img' present); blur follows Home's blur setting.
  if ('img' in p) {
    c.style.backgroundImage = p.img ? 'url("' + p.img + '")' : '';
    c.style.backgroundSize = p.img ? 'cover' : '';
    c.style.backgroundPosition = p.img ? 'center' : '';
  }
  c.style.filter = p.bl ? 'blur(' + p.bl + 'px)' : '';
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
  // Typing mode has to start on its own. The input can lose focus while the pill is still
  // opening, so take it back on the next frames until it sticks.
  const grab = () => { if (open && document.activeElement !== v) { v.focus(); v.select(); } };
  requestAnimationFrame(grab);
  setTimeout(grab, 60);
  setTimeout(grab, 200);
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
// guards against a blur that comes right before a click). 60 ms, was 250 ms: the bar closed late when clicking out.
$('urlin').addEventListener('blur', () => { clearTimeout(closeT); closeT = setTimeout(() => { if (!document.hasFocus()) closeBar(); }, 60); });
$('urlin').addEventListener('focus', () => clearTimeout(closeT));
$('pill').addEventListener('click', openBar);
// If the strip loses window focus while the bar is open (a click went to the page), close it.
// A click that the bar's own input already handles is covered by the input's blur above.
addEventListener('blur', () => { if (open) setTimeout(() => { if (open && !document.hasFocus()) closeBar(); }, 60); });
T.event.listen('urlbar', () => openBar());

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
$('strip').addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('button, input, #pillbox, .rz, .chip')) return;
  if (e.detail === 2) invoke('cmd_win_max');
  else invoke('cmd_win_drag');
});

// Resize grips along the top edge and the top corners.
const GRIPS = { 'rz-t': 'n', 'rz-l': 'w', 'rz-r': 'e', 'rz-tl': 'nw', 'rz-tr': 'ne' };
document.querySelectorAll('.rz').forEach((g) => {
  const cls = Object.keys(GRIPS).find((c) => g.classList.contains(c));
  g.addEventListener('mousedown', (e) => {
    if (e.button === 0) invoke('cmd_win_resize', { dir: GRIPS[cls] });
  });
});

// The maximize button shows a different icon while the window is maximized.
async function syncMax() {
  try { document.body.classList.toggle('max', await invoke('cmd_win_is_max')); } catch (_) {}
}
addEventListener('resize', () => { syncMax(); if (open) pushSuggest(); });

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
