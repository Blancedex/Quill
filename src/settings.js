// Settings overlay. Values come from the Rust-owned state; every change goes through a command.
const T = window.__TAURI__;
const invoke = (c, a) => T.core.invoke(c, a || {});
const $ = (id) => document.getElementById(id);
const ENGINES = [['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['brave', 'Brave'], ['kagi', 'Kagi']];
let S = null;

// Left navigation: one page at a time.
document.querySelectorAll('.ni').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.ni').forEach((n) => n.classList.toggle('on', n === b));
  document.querySelectorAll('section').forEach((p) => { p.hidden = p.id !== 'p-' + b.dataset.p; });
}));

const close = () => invoke('cmd_close_overlay', { label: 'settings' });
$('openfull').addEventListener('click', () => invoke('cmd_open_full_settings'));
$('x').addEventListener('click', close);
addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

for (const [v, n] of ENGINES) { const o = document.createElement('option'); o.value = v; o.textContent = n; $('engine').appendChild(o); }

// Spaces: rename in place, delete with a second click. The list is only rebuilt when the
// names change and never while a name is being typed, or typing would lose focus.
let spacesSig = '';
function paintSpaces() {
  const box = $('spaces');
  const a = document.activeElement;
  if (a && a.classList && a.classList.contains('nm')) return;
  const sig = JSON.stringify([S.current, S.spaces.map((s) => s.name)]);
  if (sig === spacesSig) return;
  spacesSig = sig;
  box.replaceChildren();
  S.spaces.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'row';
    const inp = document.createElement('input');
    inp.className = 'nm';
    inp.maxLength = 40;
    inp.value = s.name;
    inp.title = i === S.current ? 'Current space' : 'Space';
    inp.addEventListener('change', () => {
      const v = inp.value.trim();
      if (v && v !== s.name) invoke('cmd_rename_space', { index: i, name: v });
      else inp.value = s.name;
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    row.appendChild(inp);
    if (S.spaces.length > 1) {
      const b = document.createElement('button');
      b.className = 'btn danger';
      b.textContent = 'Delete';
      let t = 0;
      b.addEventListener('click', () => {
        if (!b.classList.contains('confirm')) {
          b.classList.add('confirm');
          b.textContent = 'Sure?';
          t = setTimeout(() => { b.classList.remove('confirm'); b.textContent = 'Delete'; }, 3000);
        } else {
          clearTimeout(t);
          invoke('cmd_delete_space', { index: i });
        }
      });
      row.appendChild(b);
    }
    box.appendChild(row);
  });
}

function paint() {
  if (!S) return;
  document.querySelectorAll('#layout button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.layout));
  $('pinned').classList.toggle('on', !!S.pinned);
  $('sleep').value = String(S.sleep_minutes);
  $('engine').value = ENGINES.some(([v]) => v === S.engine) ? S.engine : 'duckduckgo';
  paintSpaces();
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
// Theme: Dark and Light are saved in Home's settings, so Home, the strip and the find bar follow them.
function paintTheme(light) {
  document.querySelectorAll('#theme button[data-v]').forEach((b) => b.classList.toggle('on', (b.dataset.v === 'light') === light));
}
document.querySelectorAll('#theme button[data-v]').forEach((b) => b.addEventListener('click', () => {
  const light = b.dataset.v === 'light';
  invoke('cmd_home_patch', { patch: { light } }).then(() => paintTheme(light)).catch(() => {});
}));
invoke('home_init').then((h) => {
  const s = h.settings;
  paintTheme(!!s.light);
  $('blur').value = s.blur; $('exposure').value = s.exposure; $('opacity').value = s.opacity;
}).catch(() => {});

// Replace native selects with a styled dropdown. The hidden <select> stays the source of truth,
// so the existing code that reads and sets its value keeps working.
function enhance(sel) {
  const box = document.createElement('div');
  box.className = 'dd';
  const btn = document.createElement('button');
  const label = document.createElement('span');
  btn.append(label);
  btn.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 10 10"><path d="M1 3l4 4 4-4"/></svg>');
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.hidden = true;
  sel.parentNode.insertBefore(box, sel);
  box.append(btn, menu, sel);
  sel.style.display = 'none';
  const draw = () => {
    const cur = sel.options[sel.selectedIndex];
    label.textContent = cur ? cur.textContent : '';
    menu.replaceChildren(...[...sel.options].map((o) => {
      const b = document.createElement('button');
      b.className = 'opt' + (o.value === sel.value ? ' on' : '');
      b.textContent = o.textContent;
      b.addEventListener('click', () => {
        sel.value = o.value;
        sel.dispatchEvent(new Event('change'));
        menu.hidden = true;
        draw();
      });
      return b;
    }));
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); draw(); menu.hidden = !menu.hidden; });
  addEventListener('click', () => { menu.hidden = true; });
  // The value is set from code after the state arrives; keep the label in step with it.
  // Redraw only when the value has changed; the menu list itself is only rebuilt when opened.
  let last = sel.value;
  setInterval(() => { if (menu.hidden && sel.value !== last) { last = sel.value; draw(); } }, 500);
  draw();
}
document.querySelectorAll('select').forEach(enhance);
