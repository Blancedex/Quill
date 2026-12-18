// A thin strip along the left, right or bottom edge of the window. The window has no native
// frame, so these catch the mouse and hand resize drags to the app.
const T = window.__TAURI__;
const label =
  (T.webview && T.webview.getCurrentWebview && T.webview.getCurrentWebview().label) || '';
const root = document.documentElement;
const CURSORS = { w: 'ew-resize', e: 'ew-resize', s: 'ns-resize', sw: 'nesw-resize', se: 'nwse-resize' };

function dirFor(x) {
  if (label === 'edge-l') return 'w';
  if (label === 'edge-r') return 'e';
  const corner = 12;
  if (x < corner) return 'sw';
  if (x > innerWidth - corner) return 'se';
  return 's';
}

document.addEventListener('mousemove', (e) => { root.style.cursor = CURSORS[dirFor(e.clientX)]; });
document.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  T.core.invoke('cmd_win_resize', { dir: dirFor(e.clientX) });
});
