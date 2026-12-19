// Settings overlay. Values come from the Rust-owned state; every change goes through a command.
const T = window.__TAURI__;
const invoke = (c, a) => T.core.invoke(c, a || {});
const $ = (id) => document.getElementById(id);
const ENGINES = [['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['brave', 'Brave'], ['kagi', 'Kagi']];
let S = null;

const close = () => invoke('cmd_close_overlay', { label: 'settings' });
$('x').addEventListener('click', close);
addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

for (const [v, n] of ENGINES) { const o = document.createElement('option'); o.value = v; o.textContent = n; $('engine').appendChild(o); }

function paint() {
  if (!S) return;
  document.querySelectorAll('#layout button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.layout));
  $('pinned').classList.toggle('on', !!S.pinned);
  $('sleep').value = String(S.sleep_minutes);
  $('engine').value = ENGINES.some(([v]) => v === S.engine) ? S.engine : 'duckduckgo';
}

let last = 0;
function patchThrottled(k, v) {
  const now = Date.now();
  if (now - last < 60) return;
  last = now;
  invoke('cmd_home_patch', { patch: { [k]: v } });
}
for (const k of ['blur', 'exposure', 'opacity']) {
  const el = $(k);
  el.addEventListener('input', () => patchThrottled(k, parseFloat(el.value)));
  el.addEventListener('change', () => invoke('cmd_home_patch', { patch: { [k]: parseFloat(el.value) } }));
}
$('resetpan').addEventListener('click', () => invoke('cmd_home_patch', { patch: { pan_x: 0, pan_y: 0 } }));
document.querySelectorAll('#layout button').forEach((b) => b.addEventListener('click', () => invoke('cmd_set_layout', { name: b.dataset.v })));
$('pinned').addEventListener('click', () => invoke('cmd_toggle_sidebar'));
$('sleep').addEventListener('change', () => invoke('cmd_set_sleep', { minutes: parseInt($('sleep').value, 10) }));
$('engine').addEventListener('change', () => invoke('cmd_set_engine', { name: $('engine').value }));

function confirmBtn(id, cmd, label) {
  const b = $(id);
  let t = 0;
  b.addEventListener('click', () => {
    if (!b.classList.contains('confirm')) {
      b.classList.add('confirm'); b.textContent = 'Sure?';
      t = setTimeout(() => { b.classList.remove('confirm'); b.textContent = label; }, 3000);
    } else {
      clearTimeout(t); invoke(cmd); b.classList.remove('confirm'); b.textContent = 'Done';
      setTimeout(() => { b.textContent = label; }, 1500);
    }
  });
}
confirmBtn('ch', 'cmd_clear_history', 'Clear');
confirmBtn('cs', 'cmd_clear_space_data', 'Clear');

invoke('get_state').then((s) => { S = s; paint(); });
T.event.listen('state', (e) => { S = e.payload; paint(); });
invoke('home_init').then((h) => {
  const s = h.settings;
  $('blur').value = s.blur; $('exposure').value = s.exposure; $('opacity').value = s.opacity;
}).catch(() => {});
