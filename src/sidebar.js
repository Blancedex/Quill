// Sidebar UI. Page titles and URLs are untrusted: only ever set via textContent / attributes,
// never innerHTML, because this webview can call Quill's commands.
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const label =
  (T.webview && T.webview.getCurrentWebview && T.webview.getCurrentWebview().label) || 'sidebar';
const isPeek = label === 'peek';

let S = null;
let confirming = null;
let lastSig = '';

if (isPeek) document.body.classList.add('peek');

const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function host(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return u; }
}

// Favicons already loaded (origin -> Image) or known to be missing (origin -> false).
// Without this every re-render showed the letter badge again until the icon reloaded.
const favCache = new Map();
function fav(url) {
  const f = el('span', 'fav');
  const h = host(url);
  const letter = (h[0] || '·').toUpperCase();
  f.textContent = letter;
  const show = (img) => { f.textContent = ''; f.style.background = 'none'; f.appendChild(img.cloneNode()); };
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      const key = u.origin;
      const hit = favCache.get(key);
      if (hit) {
        show(hit);
      } else if (hit !== false) {
        const img = new Image();
        img.onload = () => { favCache.set(key, img); show(img); };
        img.onerror = () => favCache.set(key, false);
        img.src = key + '/favicon.ico';
      }
    }
  } catch (_) {}
  return f;
}

function row(item, opts) {
  const r = el('div', 'row' + (opts.active ? ' active' : '') + (opts.loading ? ' loading' : '') + (opts.asleep ? ' asleep' : ''));
  r.appendChild(fav(item.url));
  r.appendChild(el('span', 't', item.title || host(item.url)));
  if (opts.asleep) r.appendChild(el('span', 'sleepdot'));
  const x = el('button', 'x', '×');
  x.setAttribute('aria-label', opts.closeTitle);
  x.addEventListener('click', (e) => { e.stopPropagation(); opts.onClose(); });
  r.appendChild(x);
  r.addEventListener('click', opts.onClick);
  if (opts.onMiddle) {
    // Middle-click closes a tab. mousedown is cancelled so Windows does not start auto-scroll.
    r.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    r.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      opts.onMiddle();
    });
  }
  return r;
}

// Only what is drawn: if none of it changed, the list is left alone, so a row under the
// mouse is not rebuilt (that reset its hover state and its favicon on every state push).
function signature() {
  return JSON.stringify([
    isPeek, S.pinned, S.active_tab, S.current, homeActive(), S.engine, S.sleep_minutes, confirming,
    S.tabs.map((t) => [t.id, t.title, t.url, t.loading, t.asleep]),
    S.bookmarks.map((b) => [b.title, b.url]),
    S.spaces.map((s) => [s.name, s.hue, s.count]),
  ]);
}

function homeActive() {
  const t = S && S.tabs.find((x) => x.id === S.active_tab);
  return !t || t.url === 'quill://home';
}

// Copy of Home's wallpaper, positioned so it lines up with the Home webview (numbers come from Home).
let WP = null;
let wpHasImg = false;
let ambKey = '';
let ambUrl = '';
function hexZero(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? 'rgba(' + parseInt(m[1], 16) + ',' + parseInt(m[2], 16) + ',' + parseInt(m[3], 16) + ',0)' : 'transparent';
}
function ambientUrl(base, g, st, st3) {
  const key = base + '|' + g.join(',') + '|' + st + '|' + st3;
  if (key === ambKey && ambUrl) return ambUrl;
  ambKey = key;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const x = c.getContext('2d');
  x.fillStyle = base;
  x.fillRect(0, 0, S, S);
  const p1 = parseFloat(st) || 72;
  const p3 = parseFloat(st3) || 75;
  const blobs = [
    [0.54, 0.52, 0.35, 0.35, g[2], p3],
    [0.24, 0.76, 0.50, 0.45, g[1], p1],
    [0.68, 0.28, 0.45, 0.40, g[0], p1],
  ];
  for (const [cx, cy, rw, rh, col, pct] of blobs) {
    x.save();
    x.translate(cx * S, cy * S);
    x.scale(1, rh / rw);
    const r = rw * S * (pct / 100);
    const gr = x.createRadialGradient(0, 0, 0, 0, 0, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, hexZero(col));
    x.fillStyle = gr;
    x.beginPath();
    x.arc(0, 0, r, 0, Math.PI * 2);
    x.fill();
    x.restore();
  }
  ambUrl = 'url("' + c.toDataURL('image/png') + '")';
  return ambUrl;
}
function applyWp(p) {
  if (!p || typeof p.W !== 'number') return;
  WP = p;
  const rt = document.documentElement.style;
  rt.setProperty('--g1', p.g[0]);
  rt.setProperty('--g2', p.g[1]);
  rt.setProperty('--g3', p.g[2]);
  rt.setProperty('--st', p.st);
  rt.setProperty('--st3', p.st3);
  rt.setProperty('--wo', p.wo);
  document.documentElement.dataset.theme = p.light ? 'light' : 'dark';
  const c = $('wpc');
  // This webview starts at the same height as Home, so only the horizontal offset differs.
  c.style.left = (p.hx - 0.2 * p.W) + 'px';
  c.style.top = (-0.2 * p.H) + 'px';
  c.style.width = (1.4 * p.W) + 'px';
  c.style.height = (1.4 * p.H) + 'px';
  c.style.transform = 'translate3d(' + p.px + 'px,' + p.py + 'px,0)';
  if ('img' in p) wpHasImg = !!p.img;
  if (wpHasImg) {
    if ('img' in p) {
      c.style.backgroundImage = 'url("' + p.img + '")';
      c.style.backgroundSize = 'cover';
      c.style.backgroundPosition = 'center';
    }
  } else {
    const base = p.light ? '#eadfd2' : '#11100f';
    c.style.backgroundImage = ambientUrl(base, p.g, p.st, p.st3);
    c.style.backgroundSize = '100% 100%';
    c.style.backgroundPosition = 'center';
  }
  c.style.filter = wpHasImg && p.bl ? 'blur(' + p.bl + 'px)' : '';
  $('expc').style.background = p.exp;
}

function render() {
  if (!S) return;
  document.body.classList.toggle('home', homeActive());
  document.body.classList.toggle('page', !homeActive());
  $('pin').classList.toggle('on', !!S.pinned);
  const sig = signature();
  if (sig === lastSig) return;
  lastSig = sig;
  document.body.classList.toggle('collapsed', !S.pinned && !isPeek);

  const list = $('list');
  list.replaceChildren();
  for (const t of S.tabs) {
    list.appendChild(row(t, {
      active: t.id === S.active_tab,
      loading: t.loading,
      asleep: t.asleep,
      closeTitle: 'Close tab',
      onClick: () => invoke('cmd_activate_tab', { id: t.id }),
      onClose: () => invoke('cmd_close_tab', { id: t.id }),
      onMiddle: () => invoke('cmd_close_tab', { id: t.id }),
    }));
  }
  if (S.bookmarks.length) {
    list.appendChild(el('div', 'label', 'Bookmarks'));
    for (const b of S.bookmarks) {
      list.appendChild(row(b, {
        closeTitle: 'Remove bookmark',
        onClick: () => invoke('cmd_open_url', { url: b.url }),
        onClose: () => invoke('cmd_remove_bookmark', { url: b.url }),
      }));
    }
  }
}

function btn(text, onClick, cls) {
  const b = el('button', 'btn' + (cls ? ' ' + cls : ''), text);
  b.addEventListener('click', onClick);
  return b;
}

$('new').addEventListener('click', () => invoke('cmd_new_tab'));
$('pin').addEventListener('click', () => invoke('cmd_toggle_sidebar'));

// Auto-hide: hovering the edge strip slides a second sidebar over the page.
if (isPeek) {
  let timer = null;
  document.addEventListener('mouseenter', () => clearTimeout(timer));
  document.addEventListener('mouseleave', () => {
    timer = setTimeout(() => invoke('cmd_peek', { on: false }), 250);
  });
} else {
  document.documentElement.addEventListener('mouseenter', () => {
    if (S && !S.pinned) invoke('cmd_peek', { on: true });
  });
}

let barOpen = false;
T.event.listen('bar-open', (e) => { barOpen = !!e.payload; });
document.addEventListener('mousedown', () => { if (barOpen) invoke('cmd_bar_close'); });

invoke('get_state').then((s) => { S = s; render(); });
T.event.listen('state', (e) => { S = e.payload; render(); });
invoke('cmd_wp_get').then(applyWp);
T.event.listen('wp', (e) => applyWp(e.payload));

// Film grain like Home's, so the chrome is not flatter (and darker) than the page next to it.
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
  document.getElementById('grc').style.backgroundImage = 'url(' + c.toDataURL() + ')';
})();
