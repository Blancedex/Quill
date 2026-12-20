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
  if (e.button !== 0 || e.target.closest('.center, #rail, .w, #panel, #ws, #ebar')) return;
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
  const n = H.sleeping || 0;
  $('meta').textContent = [
    d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
    `${n} ${n === 1 ? 'tab' : 'tabs'} sleeping`,
    `~${H.freed_mb || 0} MB freed`,
  ].join(' \u00b7 ');
  drawMem();
}
const ENGINES = { duckduckgo: 'DDG', google: 'Google', brave: 'Brave', kagi: 'Kagi' };
function drawEngine(id) { $('eng').textContent = ENGINES[id] || 'Web'; }
tick(); // clock shows at once
setInterval(() => { if (!document.hidden) tick(); }, 5000);

async function refresh() {
  try {
    const n = await invoke('home_init');
    H.sleeping = n.sleeping;
    H.freed_mb = n.freed_mb;
    H.settings.clock_24h = n.settings.clock_24h;
    drawEngine(n.engine);
    tick();
  } catch (_) {}
}
setInterval(() => { if (!document.hidden) refresh(); }, 20000);

function ring(el, frac, r) {
  const c = 2 * Math.PI * r;
  el.style.strokeDasharray = c.toFixed(1);
  el.style.strokeDashoffset = (c * (1 - Math.max(0, Math.min(1, frac)))).toFixed(1);
}
function drawMem() {
  $('mmb').textContent = H.freed_mb || 0;
  ring($('marc'), (H.freed_mb || 0) / 600, 20);
}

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
  document.body.classList.toggle('paneled', !!panelName);
  document.querySelectorAll('#rail button[data-panel]').forEach((b) => b.classList.toggle('on', b.dataset.panel === panelName));
  arrange();
  if (!panelName) return;
  // The little pointer on the panel's edge points at the icon that opened it.
  const ib = document.querySelector('#rail button[data-panel="' + panelName + '"]');
  if (ib) {
    const r = ib.getBoundingClientRect();
    const top = 64;
    const h = innerHeight - 64 - 96;
    $('panel').style.setProperty('--ty', Math.max(28, Math.min(h - 28, r.top + r.height / 2 - top)) + 'px');
  }
  $('ptitle').textContent = panelName[0].toUpperCase() + panelName.slice(1);
  const list = $('plist');
  list.replaceChildren();
  if (panelName === 'history') {
    let h = [];
    try { h = await invoke('home_history'); } catch (_) {}
    if (panelName !== 'history') return;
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
  if (editing) setEdit(false);
  panelName = panelName === name ? '' : name;
  drawPanel();
}
$('pclose').addEventListener('click', () => { panelName = ''; drawPanel(); });
document.querySelectorAll('#rail button[data-panel]').forEach((b) =>
  b.addEventListener('click', () => openPanel(b.dataset.panel)));
$('rset').addEventListener('click', () => invoke('cmd_open_settings'));

// While the panel is open the widgets on its side slide out of the way and the search pill
// moves into the space that is left. Everything returns when it closes.
function arrange() {
  const ws = [...document.querySelectorAll('.w')];
  const center = $('center');
  if (!panelName) {
    ws.forEach((w) => { w.style.setProperty('--dx', '0px'); w.style.setProperty('--dy', '0px'); });
    center.style.setProperty('--cx', '0px');
    center.style.setProperty('--cy', '0px');
    center.style.width = '';
    return;
  }
  const edge = innerWidth - 64 - 300 - 16; // right limit for anything beside the panel
  const rects = ws.map((w) => ({ w, l: w.offsetLeft, t: w.offsetTop, wd: w.offsetWidth, h: w.offsetHeight, dx: 0 }));
  rects.forEach((r) => {
    if (r.l + r.wd > edge) r.dx = edge - (r.l + r.wd);
    r.w.style.setProperty('--dx', r.dx + 'px');
    r.w.style.setProperty('--dy', '0px');
  });
  const cy = innerHeight * 0.58;
  const band = [cy - 30, cy + 30];
  let L = 24;
  let R = edge;
  rects.forEach((r) => {
    if (r.t + r.h < band[0] || r.t > band[1]) return;
    const left = r.l + r.dx;
    const right = left + r.wd;
    if (r.l > innerWidth / 2) R = Math.min(R, left - 16);
    else L = Math.max(L, right + 16);
  });
  const width = Math.max(280, Math.min(480, R - L));
  const mid = L + (R - L) / 2;
  center.style.width = width + 'px';
  center.style.setProperty('--cx', (mid - innerWidth / 2) + 'px');
  center.style.setProperty('--cy', (cy - innerHeight * 0.4) + 'px');
}

// ---------- widgets ----------
const DEF = { tasks: { x: 4.6, y: 15.4 }, mem: { x: 73.8, y: 8.4 }, focus: { x: 73.8, y: 36.6 } };
const NAMES = { tasks: 'Quick tasks', mem: 'Memory', focus: 'Focus timer' };
let W = { tasks: [], pos: {}, style: {} };
function saveW() {
  H.settings.widgets = W;
  invoke('cmd_home_patch', { patch: { widgets: W } });
}
function widgetEl(id) { return document.querySelector('.w[data-w="' + id + '"]'); }
function applyStyle(el) {
  const id = el.dataset.w;
  const s = W.style[id] || {};
  el.dataset.st = s.mode || 'glass';
  el.style.setProperty('--fs', s.size || 1);
  el.style.setProperty('--wo', s.opacity == null ? 1 : s.opacity);
  el.style.setProperty('--rad', (s.radius == null ? 24 : s.radius) + 'px');
}
function place(el) {
  const p = W.pos[el.dataset.w] || DEF[el.dataset.w];
  const x = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, p.x / 100 * innerWidth));
  const y = Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, p.y / 100 * innerHeight));
  el.style.left = x + 'px';
  el.style.top = y + 'px';
}
function placeAll() { document.querySelectorAll('.w').forEach(place); arrange(); }
addEventListener('resize', () => { placeAll(); if (esel) showBar(esel); });

// -- quick tasks
function drawTasks() {
  const l = $('tlist');
  l.replaceChildren();
  W.tasks.forEach((t, i) => {
    const d = document.createElement('div');
    d.className = 'task' + (t.done ? ' done' : '');
    const c = document.createElement('button');
    c.className = 'ck';
    c.setAttribute('aria-label', 'Done');
    c.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    const s = document.createElement('span');
    s.textContent = t.text;
    const x = document.createElement('button');
    x.className = 'rm';
    x.textContent = '\u00d7';
    x.setAttribute('aria-label', 'Remove');
    d.append(c, s, x);
    d.addEventListener('click', (e) => {
      if (e.target === x) { W.tasks.splice(i, 1); } else { t.done = !t.done; }
      saveW(); drawTasks();
    });
    l.appendChild(d);
  });
  const done = W.tasks.filter((t) => t.done).length;
  $('tcount').textContent = done + ' of ' + W.tasks.length;
  $('tbar').style.width = (W.tasks.length ? done / W.tasks.length * 100 : 0) + '%';
  const el = widgetEl('tasks');
  if (el) place(el);
}
$('tadd').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('tin').value.trim();
  if (!v) return;
  W.tasks.push({ text: v.slice(0, 120), done: false });
  $('tin').value = '';
  saveW(); drawTasks();
});

// -- little segmented control with a sliding white pill
function segMark(seg, mark, btn) {
  if (!btn) return;
  mark.style.width = btn.offsetWidth + 'px';
  mark.style.transform = 'translateX(' + btn.offsetLeft + 'px)';
}

// -- focus timer (works from an end time, so it stays right while the page is hidden)
const MODES = { focus: 25, break: 5 };
let fmode = 'focus';
let fleft = MODES.focus * 60;
let fend = 0;
let ftimer = 0;
function drawTimer() {
  const m = Math.floor(fleft / 60), s = fleft % 60;
  $('fdisp').textContent = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  ring($('farc'), fleft / (MODES[fmode] * 60), 36);
  $('fico').setAttribute('d', ftimer ? 'M8 6h3v12H8zM13 6h3v12h-3z' : 'M9 6l9 6-9 6z');
  $('fgo').setAttribute('aria-label', ftimer ? 'Pause' : 'Start');
  document.querySelectorAll('#fseg button').forEach((b) => b.classList.toggle('on', b.dataset.m === fmode));
  segMark($('fseg'), $('fmark'), document.querySelector('#fseg button.on'));
}
function stopTimer() { clearInterval(ftimer); ftimer = 0; }
function tickTimer() {
  fleft = Math.max(0, Math.round((fend - Date.now()) / 1000));
  if (!fleft) { stopTimer(); say(fmode === 'focus' ? 'Focus session done' : 'Break over'); }
  drawTimer();
}
$('fgo').addEventListener('click', () => {
  if (ftimer) { stopTimer(); } else {
    if (!fleft) fleft = MODES[fmode] * 60;
    fend = Date.now() + fleft * 1000;
    ftimer = setInterval(tickTimer, 250);
  }
  drawTimer();
});
document.querySelectorAll('#fseg button').forEach((b) => b.addEventListener('click', () => {
  fmode = b.dataset.m; stopTimer(); fleft = MODES[fmode] * 60; drawTimer();
}));
let toastT = 0;
function say(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}

// -- edit mode: drag widgets, pick a look for each
let editing = false;
let esel = null;
function setEdit(on) {
  editing = on;
  document.body.classList.toggle('edit', on);
  $('redit').classList.toggle('on', on);
  if (on && panelName) { panelName = ''; drawPanel(); }
  if (!on) { esel = null; $('ebar').classList.remove('on'); document.querySelectorAll('.w.sel').forEach((w) => w.classList.remove('sel')); }
}
$('redit').addEventListener('click', () => setEdit(!editing));
$('edone').addEventListener('click', () => setEdit(false));
function showBar(el) {
  const id = el.dataset.w;
  const s = W.style[id] || {};
  $('etitle').textContent = NAMES[id];
  document.querySelectorAll('#estyle button').forEach((b) => b.classList.toggle('on', b.dataset.s === (s.mode || 'glass')));
  $('esize').value = s.size || 1;
  $('eop').value = s.opacity == null ? 1 : s.opacity;
  $('erad').value = s.radius == null ? 24 : s.radius;
  const bar = $('ebar');
  bar.classList.add('on');
  const r = el.getBoundingClientRect();
  const bh = bar.offsetHeight;
  let y = r.bottom + 14;
  if (y + bh > innerHeight - 8) y = Math.max(8, r.top - bh - 14);
  bar.style.top = y + 'px';
  bar.style.left = Math.max(8, Math.min(innerWidth - 240, r.left)) + 'px';
  segMark($('estyle'), $('emark'), document.querySelector('#estyle button.on'));
}
function setStyle(patch, save) {
  if (!esel) return;
  const id = esel.dataset.w;
  W.style[id] = Object.assign(W.style[id] || {}, patch);
  applyStyle(esel);
  place(esel);
  if (save) saveW();
}
document.querySelectorAll('#estyle button').forEach((b) => b.addEventListener('click', () => {
  setStyle({ mode: b.dataset.s }, true); showBar(esel);
}));
[['esize', 'size'], ['eop', 'opacity'], ['erad', 'radius']].forEach(([id, key]) => {
  $(id).addEventListener('input', () => setStyle({ [key]: Number($(id).value) }, false));
  $(id).addEventListener('change', () => { setStyle({}, true); showBar(esel); });
});
$('ereset').addEventListener('click', () => {
  if (!esel) return;
  const id = esel.dataset.w;
  delete W.style[id]; delete W.pos[id];
  applyStyle(esel); place(esel); saveW(); showBar(esel);
});
let drag = null;
document.addEventListener('pointerdown', (e) => {
  if (!editing) return;
  const w = e.target.closest('.w');
  if (!w) {
    if (!e.target.closest('#ebar, #rail')) {
      esel = null; $('ebar').classList.remove('on');
      document.querySelectorAll('.w.sel').forEach((x) => x.classList.remove('sel'));
    }
    return;
  }
  document.querySelectorAll('.w.sel').forEach((x) => x.classList.remove('sel'));
  esel = w; w.classList.add('sel');
  drag = { w, ox: e.clientX - w.offsetLeft, oy: e.clientY - w.offsetTop };
  showBar(w);
  e.preventDefault();
});
addEventListener('pointermove', (e) => {
  if (!drag) return;
  const w = drag.w;
  const x = Math.max(8, Math.min(innerWidth - w.offsetWidth - 8, e.clientX - drag.ox));
  const y = Math.max(8, Math.min(innerHeight - w.offsetHeight - 8, e.clientY - drag.oy));
  w.style.left = x + 'px';
  w.style.top = y + 'px';
  W.pos[w.dataset.w] = { x: +(x / innerWidth * 100).toFixed(2), y: +(y / innerHeight * 100).toFixed(2) };
  showBar(w);
});
addEventListener('pointerup', () => { if (drag) { drag = null; saveW(); } });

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
  // The white pill slides to the selected space with a spring (no slide on the very first draw).
  const on = w.querySelector('.sp.on');
  const mark = $('wsmark');
  if (!on) { mark.style.width = '0'; return; }
  const move = () => {
    const base = $('ws').getBoundingClientRect().left + 1;
    mark.style.width = on.offsetWidth + 'px';
    mark.style.transform = 'translateX(' + (on.getBoundingClientRect().left - base + 4 - 4) + 'px)';
  };
  if (!mark.dataset.ready) {
    mark.style.transition = 'none';
    move();
    requestAnimationFrame(() => requestAnimationFrame(() => { mark.style.transition = ''; mark.dataset.ready = '1'; }));
  } else move();
}
$('wsadd').addEventListener('click', () => invoke('cmd_add_space', { name: 'Space ' + ((ST ? ST.spaces.length : 0) + 1) }));
$('wsfocus').addEventListener('click', () => invoke('cmd_focus', { on: true }));
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (editing) setEdit(false);
  else if (document.body.classList.contains('focus')) invoke('cmd_focus', { on: false });
});
// Focus mode: touching the top edge brings the strip back for a moment.
let peeked = false;
addEventListener('mousemove', (e) => {
  if (!document.body.classList.contains('focus')) { peeked = false; return; }
  if (e.clientY <= 2 && !peeked) { peeked = true; invoke('cmd_focus_peek', { on: true }); }
  else if (e.clientY > 40) peeked = false;
});

// Rust pushes state straight into this page (it has no event access).
window.__qState = (s) => {
  ST = s;
  document.body.classList.toggle('focus', !!s.focus);
  drawEngine(s.engine);
  drawWs();
  if (panelName === 'bookmarks') drawPanel();
};
window.__qHome = (s) => { const w = H.settings.widgets; H.settings = Object.assign(H.settings, s); H.settings.widgets = w; applySettings(); tick(); };
window.__qPanel = (name) => { if (editing) setEdit(false); panelName = name; drawPanel(); };

// ---------- start ----------
(async () => {
  try { H = await invoke('home_init'); } catch (_) {}
  applySettings();
  const c = clampPan(H.settings.pan_x || 0, H.settings.pan_y || 0);
  pan.x = c.x; pan.y = c.y;
  paint();
  const w = H.settings.widgets;
  if (w && typeof w === 'object') {
    if (Array.isArray(w.tasks)) W.tasks = w.tasks.filter((t) => t && typeof t.text === 'string');
    if (w.pos && typeof w.pos === 'object') W.pos = w.pos;
    if (w.style && typeof w.style === 'object') W.style = w.style;
  }
  document.querySelectorAll('.w').forEach(applyStyle);
  drawEngine(H.engine);
  drawTasks(); drawTimer(); drawMem(); placeAll();
  document.body.classList.add('ready');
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
