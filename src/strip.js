// Top strip: navigation, address pill and the window buttons (there is no native title bar).
// Page titles and URLs are untrusted: only ever set via textContent.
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

function render() {
  if (!S) return;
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
$('wmin').addEventListener('click', () => invoke('cmd_win_min'));
$('wmax').addEventListener('click', () => invoke('cmd_win_max'));
$('wclose').addEventListener('click', () => invoke('cmd_win_close'));

// Drag the window by any empty part of the strip; double-click toggles maximize.
// A double-click has to be caught on the second mousedown: a native drag swallows the click.
$('strip').addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('button, .rz')) return;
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
