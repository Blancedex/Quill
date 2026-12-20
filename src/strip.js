// Top strip: tabs (horizontal layout), navigation, address pill, menu and the window buttons
// (there is no native title bar). Page titles and URLs are untrusted: only ever set via textContent.
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const $ = (id) => document.getElementById(id);
const HOME = 'quill://home';
let S = null;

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

function chip(t, active) {
  const c = document.createElement('div');
  c.className = 'chip' + (active ? ' active' : '') + (t.asleep ? ' asleep' : '') + (t.loading ? ' loading' : '');
  const title = t.url === HOME ? 'Home' : (t.title || shown(t.url));
  c.title = title;
  const f = document.createElement('span');
  f.className = 'fav';
  f.textContent = letter(t);
  const n = document.createElement('span');
  n.className = 't';
  n.textContent = title;
  const x = document.createElement('button');
  x.className = 'x';
  x.title = 'Close tab';
  x.textContent = '×';
  x.addEventListener('click', (e) => { e.stopPropagation(); invoke('cmd_close_tab', { id: t.id }); });
  c.append(f, n, x);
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
  // The window buttons live in the tab row when there is one, otherwise in the navigation row.
  const dest = $(horizontal ? 'win1' : 'win2');
  if ($('win').parentNode !== dest) dest.appendChild($('win'));

  if (horizontal) {
    $('tabs').replaceChildren(...S.tabs.map((t) => chip(t, t.id === S.active_tab)));
  }

  const t = S.tabs.find((x) => x.id === S.active_tab);
  const home = !!t && t.url === HOME;
  $('urltext').textContent = t ? shown(t.url) : '';
  $('star').classList.toggle('on', !!S.bookmarked);
  $('star').disabled = home || !t;
  $('back').disabled = home || !t;
  $('forward').disabled = home || !t;
  $('reload').disabled = home || !t;
}

$('back').addEventListener('click', () => invoke('cmd_back'));
$('forward').addEventListener('click', () => invoke('cmd_forward'));
$('reload').addEventListener('click', () => invoke('cmd_reload'));
$('star').addEventListener('click', () => invoke('cmd_toggle_bookmark'));
$('pill').addEventListener('click', () => invoke('cmd_open_location'));
$('menu').addEventListener('click', () => invoke('cmd_open_menu'));
$('newtab').addEventListener('click', () => invoke('cmd_new_tab'));
$('wmin').addEventListener('click', () => invoke('cmd_win_min'));
$('wmax').addEventListener('click', () => invoke('cmd_win_max'));
$('wclose').addEventListener('click', () => invoke('cmd_win_close'));

// Drag the window by any empty part of the strip; double-click toggles maximize.
// A double-click has to be caught on the second mousedown: a native drag swallows the click.
$('strip').addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('button, .rz, .chip')) return;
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
  try {
    document.body.classList.toggle('max', await invoke('cmd_win_is_max'));
  } catch (_) {}
}
addEventListener('resize', syncMax);

invoke('get_state').then((s) => { S = s; render(); });
T.event.listen('state', (e) => { S = e.payload; render(); });
syncMax();

// Focus mode: the strip only shows while the mouse is at the top edge; leaving it hides it again.
document.documentElement.addEventListener('mouseleave', () => { invoke('cmd_focus_peek', { on: false }); });
