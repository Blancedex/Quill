// The three-line menu: a small dropdown under the top strip. It closes itself when it
// loses focus or on Escape.
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const $ = (id) => document.getElementById(id);
let opened = Date.now();

function close() { invoke('cmd_close_overlay', { label: 'menu' }); }

document.querySelectorAll('[data-a]').forEach((b) => {
  b.addEventListener('click', () => {
    if (!b.disabled) invoke('cmd_menu_action', { id: b.dataset.a });
  });
});

$('zo').addEventListener('click', () => invoke('cmd_zoom', { delta: -0.1 }));
$('zi').addEventListener('click', () => invoke('cmd_zoom', { delta: 0.1 }));
$('zv').addEventListener('click', () => invoke('cmd_zoom', { delta: 0 }));

addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
// The window is kept hidden between uses, so restart the guard every time it gets focus.
// Ignore a blur right after opening, before the menu has really taken focus.
addEventListener('focus', () => { opened = Date.now(); });
addEventListener('blur', () => { if (Date.now() - opened > 400) close(); });

function setZoom(z) { $('zv').textContent = Math.round((z || 1) * 100) + '%'; }
invoke('get_state').then((s) => setZoom(s.zoom));
T.event.listen('state', (e) => setZoom(e.payload.zoom));
