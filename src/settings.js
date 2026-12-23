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
const wpOpen = () => { const w = document.getElementById('wpick'); return !!w && !w.hidden; };
const closeMenus = () => {
  let closed = false;
  document.querySelectorAll('.dd .menu').forEach((m) => {
    if (!m.hidden) { m.hidden = true; closed = true; }
  });
  return closed;
};
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (closeMenus()) return;
  if (wpOpen()) closeWp();
  else close();
});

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
  $('sleep').dispatchEvent(new Event('sync'));
  $('engine').dispatchEvent(new Event('sync'));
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
  HOME = s;
  paintTheme(!!s.light);
  $('blur').value = s.blur; $('exposure').value = s.exposure; $('opacity').value = s.opacity;
}).catch(() => {});

// Replace native selects with a styled dropdown. The hidden <select> stays the source of truth,
// so the existing code that reads and sets its value keeps working.
function enhance(sel) {
  const box = document.createElement('div');
  box.className = 'dd';
  const btn = document.createElement('button');
  btn.type = 'button';
  const label = document.createElement('span');
  btn.append(label);
  btn.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 10 10"><path d="M1 3l4 4 4-4"/></svg>');
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.hidden = true;
  sel.parentNode.insertBefore(box, sel);
  box.append(btn, menu, sel);
  sel.style.display = 'none';
  let last = sel.value;
  const place = () => {
    const r = btn.getBoundingClientRect();
    const cw = document.documentElement.clientWidth;
    const ch = document.documentElement.clientHeight;
    menu.style.position = 'fixed';
    menu.style.zIndex = '60';
    menu.style.right = 'auto';
    menu.style.minWidth = r.width + 'px';
    menu.style.width = 'max-content';
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(cw - mw - 8, r.right - mw)) + 'px';
    const below = ch - r.bottom - 12;
    const above = r.top - 12;
    if (below < mh && above > below) {
      menu.style.top = Math.max(8, r.top - mh - 6) + 'px';
    } else {
      menu.style.top = Math.min(ch - mh - 8, r.bottom + 6) + 'px';
    }
  };
  const draw = () => {
    const cur = sel.options[sel.selectedIndex];
    label.textContent = cur ? cur.textContent : '';
    menu.replaceChildren(...[...sel.options].map((o) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt' + (o.value === sel.value ? ' on' : '');
      b.textContent = o.textContent;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        sel.value = o.value;
        last = sel.value;
        sel.dispatchEvent(new Event('change'));
        menu.hidden = true;
        draw();
      });
      return b;
    }));
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = menu.hidden;
    closeMenus();
    if (!willOpen) return;
    draw();
    menu.hidden = false;
    place();
  });
  addEventListener('click', () => { menu.hidden = true; });
  addEventListener('resize', () => { menu.hidden = true; });
  addEventListener('scroll', () => { menu.hidden = true; }, true);
  sel.addEventListener('sync', () => { if (sel.value !== last) { last = sel.value; draw(); } });
  draw();
}
document.querySelectorAll('select').forEach(enhance);

// Wallpaper: Choose opens a small popup to click or drop an image. The picture is shrunk to
// 1920 px and saved through Home (the same save as Home's own picker), so Home, the strip and
// the sidebar all follow it.
let HOME = null;
const wpStyle = document.createElement('style');
wpStyle.textContent = `
#wpick{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:300px;padding:18px;border-radius:20px;background:#252321;border:1px solid rgba(255,255,255,.08);box-shadow:0 14px 34px rgba(0,0,0,.5);z-index:50;display:flex;flex-direction:column;gap:12px}
#wpick[hidden]{display:none}
#wpick h4{font-size:14px;font-weight:600}
#wpick .dz{height:120px;border:1.5px dashed rgba(241,238,234,.22);border-radius:14px;display:grid;place-items:center;text-align:center;padding:12px;color:#8f8b86;cursor:pointer}
#wpick .dz.over{border-color:#f1eeea;color:#f1eeea;background:rgba(255,255,255,.04)}
#wpick .btn{width:100%;padding:8px 12px}
#wpick .btn[hidden]{display:none}
`;
document.head.append(wpStyle);
const WPM = document.createElement('div');
WPM.id = 'wpick';
WPM.hidden = true;
WPM.innerHTML = '<h4>Wallpaper</h4><div class="dz" id="wpdz">Drop an image here, or click to choose one</div><button class="btn" id="wprm2">Remove wallpaper</button><input type="file" id="wpfile" accept="image/*" hidden>';
document.body.append(WPM);
const dz = $('wpdz');
function openWp() {
  WPM.hidden = false;
  dz.textContent = 'Drop an image here, or click to choose one';
  $('wprm2').hidden = !(HOME && String(HOME.wallpaper || '').startsWith('data:'));
}
function closeWp() { WPM.hidden = true; }
function setWp(value) {
  if (HOME) HOME.wallpaper = value;
  invoke('cmd_home_patch', { patch: { wallpaper: value } }).catch(() => {});
  closeWp();
}
function loadWp(file) {
  if (!/^image\//.test(file.type)) { dz.textContent = 'That file is not an image'; return; }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    const data = c.toDataURL('image/jpeg', 0.85);
    if (data.length > 2.5e6) { dz.textContent = 'That image is too large'; return; }
    setWp(data);
  };
  img.onerror = () => { URL.revokeObjectURL(url); dz.textContent = 'Could not read that image'; };
  img.src = url;
}
$('wpchoose').addEventListener('click', (e) => { e.stopPropagation(); openWp(); });
if ($('wprm')) $('wprm').addEventListener('click', () => setWp('ambient'));
$('wprm2').addEventListener('click', () => setWp('ambient'));
dz.addEventListener('click', () => $('wpfile').click());
dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', (e) => {
  e.preventDefault();
  dz.classList.remove('over');
  const f = e.dataTransfer && e.dataTransfer.files[0];
  if (f) loadWp(f);
});
$('wpfile').addEventListener('change', () => {
  const f = $('wpfile').files[0];
  if (f) loadWp(f);
  $('wpfile').value = '';
});
document.addEventListener('mousedown', (e) => {
  if (!WPM.hidden && !WPM.contains(e.target) && e.target.id !== 'wpchoose') closeWp();
});
