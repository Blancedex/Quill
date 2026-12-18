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
  wp.style.setProperty('--blur', s.blur + 'px');
  wp.style.setProperty('--exp', s.exposure);
  wp.style.setProperty('--wo', s.opacity);
}
function savePan() {
  H.settings.pan_x = Math.round(pan.x);
  H.settings.pan_y = Math.round(pan.y);
  invoke('cmd_set_home', { settings: H.settings });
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
  if (e.button !== 0 || e.target.closest('.center, #rail')) return;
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
setInterval(tick, 1000);

async function refresh() {
  try {
    const n = await invoke('home_init');
    H.sleeping = n.sleeping;
    H.freed_mb = n.freed_mb;
    H.settings.clock_24h = n.settings.clock_24h;
    tick();
  } catch (_) {}
}
setInterval(refresh, 20000);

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

// ---------- rail: the pages behind these icons arrive in a later release ----------
let toastTimer = 0;
document.querySelectorAll('#rail button').forEach((b) => {
  b.addEventListener('click', () => {
    const t = $('toast');
    t.textContent = b.dataset.name + ' arrives in the next update';
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1500);
  });
});

// ---------- start ----------
(async () => {
  try { H = await invoke('home_init'); } catch (_) {}
  applySettings();
  const c = clampPan(H.settings.pan_x || 0, H.settings.pan_y || 0);
  pan.x = c.x; pan.y = c.y;
  paint();
  tick();
  q.focus();
})();
