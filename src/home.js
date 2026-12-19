// Home page. This webview can call Quill's commands, so titles and URLs coming back from
// history or bookmarks are untrusted: only ever set them with textContent.
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const $ = (id) => document.getElementById(id);
const wp = $('wp');
const q = $('q');
const ac = $('ac');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

let H = {
  settings: { blur: 40, exposure: 1, opacity: 1, pan_x: 0, pan_y: 0, clock_24h: true },
  sleeping: 0,
  freed_mb: 0,
};

// ---------- wallpaper: drag to pan, with a little inertia ----------
const pan = { x: 0, y: 0, vx: 0, vy: 0, down: false, moved: false, lx: 0, ly: 0, raf: 0 };

function clampPan(x, y) {
  const lx = innerWidth * 0.18;
  const ly = innerHeight * 0.18;
  return { x: Math.max(-lx, Math.min(lx, x)), y: Math.max(-ly, Math.min(ly, y)) };
}
function paint() {
  wp.style.transform = `translate3d(${pan.x.toFixed(1)}px, ${pan.y.toFixed(1)}px, 0)`;
}
function applySettings() {
  const s = H.settings;
  // No live filters (they made the GPU work on every window move). The default wallpaper is
  // already soft gradients, so blur only matters for a picked image (not built yet).
  const e = Number(s.exposure) || 1;
  const x = $('exp');
  if (x) x.style.background = e < 1 ? 'rgba(0,0,0,' + (1 - e) + ')' : 'rgba(255,255,255,' + ((e - 1) * 0.35) + ')';
  wp.style.setProperty('--wo', s.opacity);
  // Blur = how soft the default wallpaper's light patches are (no live filter, so no GPU cost).
  const b = Number(s.blur);
  wp.style.setProperty('--st', (50 + (isNaN(b) ? 40 : b) * 0.55).toFixed(1) + '%');
}
function savePan() {
  H.settings.pan_x = Math.round(pan.x);
  H.settings.pan_y = Math.round(pan.y);
  invoke('cmd_home_patch', { patch: { pan_x: H.settings.pan_x, pan_y: H.settings.pan_y } });
}
function glide() {
  pan.raf = 0;
  if (pan.down) return;
  const c = clampPan(pan.x + pan.vx, pan.y + pan.vy);
  pan.x = c.x; pan.y = c.y;
  pan.vx *= 0.92; pan.vy *= 0.92;
  paint();
  if (Math.abs(pan.vx) > 0.08 || Math.abs(pan.vy) > 0.08) pan.raf = requestAnimationFrame(glide);
  else savePan();
}

document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('.center, #rail, .w, #panel, #ws')) return;
  pan.down = true; pan.moved = false;
  pan.vx = pan.vy = 0;
  pan.lx = e.clientX; pan.ly = e.clientY;
  cancelAnimationFrame(pan.raf);
  document.body.classList.add('panning');
});
addEventListener('pointermove', (e) => {
  if (!pan.down) return;
  const c = clampPan(pan.x + e.clientX - pan.lx, pan.y + e.clientY - pan.ly);
  pan.vx = c.x - pan.x; pan.vy = c.y - pan.y;
  pan.x = c.x; pan.y = c.y;
  pan.lx = e.clientX; pan.ly = e.clientY;
  pan.moved = true;
  paint();
});
addEventListener('pointerup', () => {
  if (!pan.down) return;
  pan.down = false;
  document.body.classList.remove('panning');
  if (!pan.moved) return;
  if (reduce) { pan.vx = pan.vy = 0; savePan(); } else glide();
});

// ---------- clock ----------
function tick() {
  const d = new Date();
  $('time').textContent = d.toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', hour12: !H.settings.clock_24h,
  });
  const parts = [d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })];
  if (H.sleeping > 0) {
    parts.push(`${H.sleeping} ${H.sleeping === 1 ? 'tab' : 'tabs'} sleeping`, `~${H.freed_mb} MB freed`);
  }
  $('meta').textContent = parts.join(' \u00b7 ');
}
tick(); // clock shows at once
setInterval(() => { if (!document.hidden) tick(); }, 5000);

async function refresh() {
  try {
    const n = await invoke('home_init');
    H.sleeping = n.sleeping;
    H.freed_mb = n.freed_mb;
    H.settings.clock_24h = n.settings.clock_24h;
    tick();
  } catch (_) {}
}
setInterval(() => { if (!document.hidden) refresh(); }, 20000);

// ---------- search with suggestions from open tabs, bookmarks and history ----------
let items = [];
let sel = -1;
let seq = 0;

function drawAc() {
  ac.replaceChildren();
  items.forEach((it, i) => {
    const d = document.createElement('div');
    d.className = 'ac' + (i === sel ? ' sel' : '');
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = it.title || it.url;
    const k = document.createElement('span');
    k.className = 'k';
    k.textContent = it.kind === 'tab' ? 'Open tab' : it.kind === 'bookmark' ? 'Bookmark' : 'History';
    d.append(t, k);
    d.addEventListener('mousedown', (e) => { e.preventDefault(); pick(it); });
    ac.appendChild(d);
  });
  ac.classList.toggle('on', items.length > 0);
}
function pick(it) {
  invoke('home_open', { url: it.url, tabId: it.tab_id == null ? null : it.tab_id });
}
async function suggest() {
  const my = ++seq;
  const v = q.value.trim();
  if (!v) { items = []; sel = -1; drawAc(); return; }
  const res = await invoke('palette_query', { q: v });
  if (my !== seq) return;
  items = res.slice(0, 5);
  sel = -1;
  drawAc();
}
q.addEventListener('input', suggest);
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); drawAc(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, -1); drawAc(); }
  else if (e.key === 'Escape') { q.value = ''; items = []; sel = -1; drawAc(); }
});
$('f').addEventListener('submit', (e) => {
  e.preventDefault();
  if (sel >= 0 && items[sel]) { pick(items[sel]); return; }
  const v = q.value.trim();
  if (v) invoke('home_search', { input: v });
});
addEventListener('blur', () => { items = []; sel = -1; drawAc(); });
addEventListener('focus', () => q.focus());

// ---------- side panel (History, Bookmarks, Downloads, Extensions) ----------
let panelName = '';
let ST = null; // latest state snapshot pushed from Rust
function row(title, url) {
  const d = document.createElement('div');
  d.className = 'prow';
  const t = document.createElement('span');
  t.textContent = title || url;
  d.appendChild(t);
  d.addEventListener('click', () => invoke('home_open', { url, tabId: null }));
  return d;
}
function note(text) {
  const d = document.createElement('div');
  d.className = 'pnote';
  d.textContent = text;
  return d;
}
async function drawPanel() {
  const p = $('panel');
  document.body.classList.toggle('paneled', !!panelName);
  if (!panelName) return;
  $('ptitle').textContent = panelName[0].toUpperCase() + panelName.slice(1);
  const list = $('plist');
  list.replaceChildren();
  if (panelName === 'history') {
    let h = [];
    try { h = await invoke('home_history'); } catch (_) {}
    if (!h.length) list.appendChild(note('No history yet'));
    h.forEach((i) => list.appendChild(row(i.title, i.url)));
  } else if (panelName === 'bookmarks') {
    const b = (ST && ST.bookmarks) || [];
    if (!b.length) list.appendChild(note('No bookmarks yet'));
    b.forEach((i) => list.appendChild(row(i.title, i.url)));
  } else if (panelName === 'downloads') {
    list.appendChild(note('No downloads yet'));
  } else {
    list.appendChild(note('Extensions are not available yet'));
  }
}
function openPanel(name) {
  panelName = panelName === name ? '' : name;
  drawPanel();
}
$('pclose').addEventListener('click', () => { panelName = ''; drawPanel(); });
document.querySelectorAll('#rail button[data-panel]').forEach((b) =>
  b.addEventListener('click', () => openPanel(b.dataset.panel)));
$('rset').addEventListener('click', () => invoke('cmd_open_settings'));

// ---------- widgets: quick tasks and a focus timer ----------
let tasks = [];
function saveTasks() { invoke('cmd_home_patch', { patch: { widgets: { tasks } } }); }
function drawTasks() {
  const l = $('tlist');
  l.replaceChildren();
  tasks.forEach((t, i) => {
    const d = document.createElement('label');
    d.className = 'task' + (t.done ? ' done' : '');
    const c = document.createElement('input');
    c.type = 'checkbox'; c.checked = !!t.done;
    c.addEventListener('change', () => { t.done = c.checked; saveTasks(); drawTasks(); });
    const s = document.createElement('span');
    s.textContent = t.text;
    const x = document.createElement('button');
    x.textContent = '×'; x.title = 'Remove';
    x.addEventListener('click', (e) => { e.preventDefault(); tasks.splice(i, 1); saveTasks(); drawTasks(); });
    d.append(c, s, x);
    l.appendChild(d);
  });
}
$('tadd').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('tin').value.trim();
  if (!v) return;
  tasks.push({ text: v.slice(0, 120), done: false });
  $('tin').value = '';
  saveTasks(); drawTasks();
});
let fmin = 25, fleft = 25 * 60, ftimer = 0;
function drawTimer() {
  const m = Math.floor(fleft / 60), s = fleft % 60;
  $('fdisp').textContent = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  $('fgo').textContent = ftimer ? 'Pause' : 'Start';
}
$('fgo').addEventListener('click', () => {
  if (ftimer) { clearInterval(ftimer); ftimer = 0; }
  else ftimer = setInterval(() => {
    fleft = Math.max(0, fleft - 1);
    if (!fleft) { clearInterval(ftimer); ftimer = 0; }
    drawTimer();
  }, 1000);
  drawTimer();
});
$('freset').addEventListener('click', () => { clearInterval(ftimer); ftimer = 0; fleft = fmin * 60; drawTimer(); });

// ---------- workspace pill and focus mode ----------
function closeCtx() { const c = document.getElementById('ctx'); if (c) c.remove(); }
function ctxMenu(anchor, i, name) {
  closeCtx();
  const m = document.createElement('div');
  m.id = 'ctx';
  m.className = 'ctx';
  m.addEventListener('click', (ev) => ev.stopPropagation());
  const item = (text, fn) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.addEventListener('click', () => fn(b));
    m.appendChild(b);
  };
  item('Rename', () => {
    const inp = document.createElement('input');
    inp.maxLength = 40;
    inp.value = name;
    m.replaceChildren(inp);
    inp.focus(); inp.select();
    inp.addEventListener('keydown', (k) => {
      if (k.key === 'Enter') {
        const v = inp.value.trim();
        if (v && v !== name) invoke('cmd_rename_space', { index: i, name: v });
        closeCtx();
      } else if (k.key === 'Escape') closeCtx();
    });
  });
  item('New space', () => { closeCtx(); invoke('cmd_add_space', { name: 'Space ' + ((ST ? ST.spaces.length : 0) + 1) }); });
  if (ST && ST.spaces.length > 1) {
    item('Delete', (b) => {
      if (!b.classList.contains('confirm')) { b.classList.add('confirm'); b.textContent = 'Delete? Click again'; return; }
      closeCtx();
      invoke('cmd_delete_space', { index: i });
    });
  }
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.left)) + 'px';
  m.style.top = Math.max(8, r.top - m.offsetHeight - 8) + 'px';
}
addEventListener('click', closeCtx);
addEventListener('blur', closeCtx);
function drawWs() {
  const w = $('wsl');
  w.replaceChildren();
  if (!ST) return;
  ST.spaces.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = 'sp' + (i === ST.current ? ' on' : '');
    b.textContent = s.name;
    b.addEventListener('click', () => invoke('cmd_switch_space', { index: i }));
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); ctxMenu(b, i, s.name); });
    w.appendChild(b);
  });
}
$('wsadd').addEventListener('click', () => invoke('cmd_add_space', { name: 'Space ' + ((ST ? ST.spaces.length : 0) + 1) }));
$('wsfocus').addEventListener('click', () => invoke('cmd_focus', { on: true }));
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('focus')) invoke('cmd_focus', { on: false });
});

// Rust pushes state straight into this page (it has no event access).
window.__qState = (s) => {
  ST = s;
  document.body.classList.toggle('focus', !!s.focus);
  drawWs();
  if (panelName === 'bookmarks') drawPanel();
};
window.__qHome = (s) => { H.settings = Object.assign(H.settings, s); applySettings(); tick(); };
window.__qPanel = (name) => { panelName = name; drawPanel(); };

// ---------- start ----------
(async () => {
  try { H = await invoke('home_init'); } catch (_) {}
  applySettings();
  const c = clampPan(H.settings.pan_x || 0, H.settings.pan_y || 0);
  pan.x = c.x; pan.y = c.y;
  paint();
  const w = H.settings.widgets;
  if (w && Array.isArray(w.tasks)) tasks = w.tasks.filter((t) => t && typeof t.text === 'string');
  drawTasks(); drawTimer();
  try { ST = await invoke('get_state'); window.__qState(ST); } catch (_) {}
  tick();
  q.focus();
})();

// Film grain: one small noise tile drawn once (replaces a full-window SVG filter).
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
  document.getElementById('grain').style.backgroundImage = 'url(' + c.toDataURL() + ')';
})();
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
