// Sidebar UI. Page titles and URLs are untrusted: only ever set via textContent / attributes,
// never innerHTML, because this webview can call Quill's commands.
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const label =
  (T.webview && T.webview.getCurrentWebview && T.webview.getCurrentWebview().label) || 'sidebar';
const isPeek = label === 'peek';

let S = null;
let showSettings = false;
let confirming = null;

if (isPeek) document.body.classList.add('peek');

const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function host(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return u; }
}
function fav(url) {
  const f = el('span', 'fav');
  const h = host(url);
  const letter = (h[0] || '·').toUpperCase();
  f.textContent = letter;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      const img = new Image();
      img.onload = () => { f.textContent = ''; f.style.background = 'none'; f.appendChild(img); };
      img.src = u.origin + '/favicon.ico';
    }
  } catch (_) {}
  return f;
}

function row(item, opts) {
  const r = el('div', 'row' + (opts.active ? ' active' : '') + (opts.loading ? ' loading' : '') + (opts.asleep ? ' asleep' : ''));
  if (opts.asleep) r.title = 'Asleep: reloads when you open it';
  r.appendChild(fav(item.url));
  r.appendChild(el('span', 't', item.title || host(item.url)));
  const x = el('button', 'x', '×');
  x.title = opts.closeTitle;
  x.addEventListener('click', (e) => { e.stopPropagation(); opts.onClose(); });
  r.appendChild(x);
  r.addEventListener('click', opts.onClick);
  if (opts.onMiddle) {
    // Middle-click closes a tab. mousedown is cancelled so Windows does not start auto-scroll.
    r.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    r.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      opts.onMiddle();
    });
  }
  return r;
}

function render() {
  if (!S) return;
  document.body.classList.toggle('collapsed', !S.pinned && !isPeek);

  $('star').textContent = S.bookmarked ? '★' : '☆';
  $('star').classList.toggle('on', S.bookmarked);

  const list = $('list');
  list.replaceChildren();
  for (const t of S.tabs) {
    list.appendChild(row(t, {
      active: t.id === S.active_tab,
      loading: t.loading,
      asleep: t.asleep,
      closeTitle: 'Close tab',
      onClick: () => invoke('cmd_activate_tab', { id: t.id }),
      onClose: () => invoke('cmd_close_tab', { id: t.id }),
      onMiddle: () => invoke('cmd_close_tab', { id: t.id }),
    }));
  }
  if (S.bookmarks.length) {
    list.appendChild(el('div', 'label', 'Bookmarks'));
    for (const b of S.bookmarks) {
      list.appendChild(row(b, {
        closeTitle: 'Remove bookmark',
        onClick: () => invoke('cmd_open_url', { url: b.url }),
        onClose: () => invoke('cmd_remove_bookmark', { url: b.url }),
      }));
    }
  }

  const dots = $('dots');
  dots.replaceChildren();
  S.spaces.forEach((s, i) => {
    const d = el('button', 'dot' + (i === S.current ? ' cur' : ''));
    d.style.background = `hsl(${s.hue} 60% 55%)`;
    d.style.color = `hsl(${s.hue} 60% 55%)`;
    d.title = `${s.name} (${s.count})`;
    d.addEventListener('click', () => invoke('cmd_switch_space', { index: i }));
    dots.appendChild(d);
  });
  const add = el('button', 'dot add');
  add.title = 'New space';
  add.addEventListener('click', () => invoke('cmd_add_space', { name: '' }));
  dots.appendChild(add);

  renderSettings();
}

function btn(text, onClick, cls) {
  const b = el('button', 'btn' + (cls ? ' ' + cls : ''), text);
  b.addEventListener('click', onClick);
  return b;
}

function renderSettings() {
  const box = $('settings');
  box.classList.toggle('hidden', !showSettings);
  if (!showSettings) return;
  box.replaceChildren();

  const eng = el('label', null, 'Search');
  const sel = document.createElement('select');
  for (const [v, n] of [['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['brave', 'Brave'], ['kagi', 'Kagi']]) {
    const o = el('option', null, n);
    o.value = v;
    if (v === S.engine) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => invoke('cmd_set_engine', { name: sel.value }));
  eng.appendChild(sel);
  box.appendChild(eng);

  const sl = el('label', null, 'Sleep tabs');
  const ss = document.createElement('select');
  for (const [v, n] of [[5, 'after 5 min'], [10, 'after 10 min'], [30, 'after 30 min'], [60, 'after 1 hour'], [0, 'never']]) {
    const o = el('option', null, n);
    o.value = String(v);
    if (v === S.sleep_minutes) o.selected = true;
    ss.appendChild(o);
  }
  ss.addEventListener('change', () => invoke('cmd_set_sleep', { minutes: Number(ss.value) }));
  sl.appendChild(ss);
  box.appendChild(sl);

  const nm = el('label', null, 'Space');
  const inp = document.createElement('input');
  inp.value = S.spaces[S.current].name;
  inp.addEventListener('change', () => invoke('cmd_rename_space', { index: S.current, name: inp.value }));
  nm.appendChild(inp);
  box.appendChild(nm);

  const twice = (key, text, action) => btn(confirming === key ? 'Click again to confirm' : text, () => {
    if (confirming === key) { confirming = null; action(); renderSettings(); }
    else { confirming = key; renderSettings(); setTimeout(() => { if (confirming === key) { confirming = null; renderSettings(); } }, 3000); }
  }, 'danger');

  box.appendChild(btn('Hide sidebar  Ctrl+\\', () => invoke('cmd_toggle_sidebar')));
  box.appendChild(twice('site', 'Clear site data in this space', () => invoke('cmd_clear_space_data')));
  box.appendChild(twice('hist', 'Clear history', () => invoke('cmd_clear_history')));
  if (S.spaces.length > 1) {
    box.appendChild(twice('del', 'Delete this space', () => invoke('cmd_delete_space', { index: S.current })));
  }
}

$('back').addEventListener('click', () => invoke('cmd_back'));
$('forward').addEventListener('click', () => invoke('cmd_forward'));
$('reload').addEventListener('click', () => invoke('cmd_reload'));
$('star').addEventListener('click', () => invoke('cmd_toggle_bookmark'));
$('new').addEventListener('click', () => invoke('cmd_new_tab'));
$('gear').addEventListener('click', () => { showSettings = !showSettings; renderSettings(); });

// Auto-hide: hovering the edge strip slides a second sidebar over the page.
if (isPeek) {
  let timer = null;
  document.addEventListener('mouseenter', () => clearTimeout(timer));
  document.addEventListener('mouseleave', () => {
    timer = setTimeout(() => invoke('cmd_peek', { on: false }), 250);
  });
} else {
  document.documentElement.addEventListener('mouseenter', () => {
    if (S && !S.pinned) invoke('cmd_peek', { on: true });
  });
}

invoke('get_state').then((s) => { S = s; render(); });
T.event.listen('state', (e) => { S = e.payload; render(); });
