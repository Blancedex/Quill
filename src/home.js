// Home page, ported from design/quill_browser_interactive_mockup (MOCKUP-SPEC.md).
// This webview can call Quill's commands, so titles and URLs from history or bookmarks are
// untrusted: only ever put them in the page with textContent.
(function () {
  'use strict';
  const TAURI = window.__TAURI__;
  const invoke = (cmd, args) => TAURI.core.invoke(cmd, args || {});
  const $ = (s, r = document) => r.querySelector(s);
  const C = 48;
  const EDGE = 10;
  const RESIZE = 4; // the window's resize edge: Home is 4px short of the window's right and bottom
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rt = document.documentElement.style;

  const IC = {
    st: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 5v4M8 15v4',
    pl: 'M8 5v14l11-7z',
    pa: 'M9 5v14M15 5v14',
    se: 'M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-5-5',
  };
  function ic(n, s) {
    s = s || 16;
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' + IC[n] + '"/></svg>';
  }
  function esc(str) {
    return String(str).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  }

  // Per-space wallpaper tints (mockup SP). Spaces beyond the third reuse the first, as the mockup does.
  const SP = [['#4b453e', '#38332e', '#2a2623'], ['#444240', '#35332f', '#272624'], ['#403a37', '#2e2a27', '#201d1b']];
  const DEF_SIZE = { search: [460, 46], clock: [336, 144], stats: [190, 144], pomo: [190, 192], tasks: [240, 192], links: [288, 96], pad: [240, 192] };
  const MIN_SIZE = { search: [280, 46], clock: [192, 96], stats: [176, 120], pomo: [176, 176], tasks: [200, 160], links: [200, 84], pad: [180, 140] };
  const NAMES = { search: 'Search', clock: 'Clock', stats: 'Quill stats', pomo: 'Pomodoro', tasks: 'Quick tasks', links: 'Shortcuts', pad: 'Scratchpad' };
  const LK = [
    ['YouTube', 'Y', 'https://youtube.com'],
    ['GitHub', 'G', 'https://github.com/Blancedex/Quill'],
    ['Mail', 'M', 'https://mail.proton.me'],
    ['Docs', 'D', 'https://tauri.app'],
  ];
  const ENGINES = ['duckduckgo', 'google', 'brave', 'kagi'];
  const ENG_LABEL = { duckduckgo: 'DDG', google: 'Google', brave: 'Brave', kagi: 'Kagi' };
  // Home's top edge in window coordinates (strip, plus the tab row in the horizontal layout).
  // These mirror STRIP_H / TABS_H in model.rs and browser.rs; update them when the chrome changes.
  const TOP_V = 40;
  const TOP_H = 74;

  let H = { settings: { blur: 40, exposure: 1, opacity: 1, pan_x: 0, pan_y: 0, clock_24h: true }, sleeping: 0, freed_mb: 0, engine: 'duckduckgo' };
  let ST = null; // latest state snapshot pushed from Rust
  let TOP = TOP_V;
  let SIDE = 0; // width of the sidebar webview left of Home
  let TK = []; // quick tasks, shared by every tasks widget: { t, d }
  let PAD = '';
  let light = false;
  let moved = false; // true once the user moved, resized, added or removed a widget (then positions are never reset)
  const P = { mode: 'focus', left: 1500, end: 0, on: false, len: 25, timer: 0 };
  const S = { edit: false, top: 5, w: [], px: 0, py: 0, vx: 0, vy: 0, pan: false, moved: false, glide: false, lx: 0, ly: 0, ready: false };
  const E = {};
  let D = null;
  let R = null;
  let uid = 0;
  let openPopKey = null;
  let panelName = '';
  const stage = $('#stage');
  const wp = $('#wp');

  const snap = (v) => Math.round(v / C) * C;
  const WM = () => innerWidth + RESIZE; // mockup W: window width minus the sidebar
  const HM = () => innerHeight + TOP + RESIZE; // mockup H: window height
  const isH = () => !!ST && ST.layout === 'horizontal';
  function clampBox(x, y, w, h) {
    const W = WM();
    const Hh = HM();
    // Keep room above a widget for its edit handles, which sit above the box and were hidden under the strip.
    const y0 = (isH() ? TOP_H : TOP_V) + 44;
    return {
      x: Math.max(24, Math.min(Math.max(24, W - w - 70), x)),
      y: Math.max(y0, Math.min(Math.max(y0, Hh - h - 84), y)),
    };
  }

  let toastT = 0;
  function toast(m) {
    const t = $('#toast');
    t.textContent = m;
    t.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('show'), 1800);
  }

  // ---------- persistence: Rust stores `widgets` as-is (cmd_home_patch replaces it whole) ----------
  let saveT = 0;
  function saveW() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const doc = {
        v: 2, light, moved, pad: PAD, pomLen: P.len, tasks: TK,
        list: S.w.map((w) => ({ id: w.id, type: w.type, x: w.x, y: w.y, w: w.w, h: w.h, z: w.z, st: w.st, sc: w.sc, op: w.op, rad: w.rad,
          face: w.face, h24: w.h24, sec: w.sec, disp: w.disp, labels: w.labels })),
      };
      H.settings.widgets = doc;
      invoke('cmd_home_patch', { patch: { widgets: doc } });
    }, 250);
  }
  function savePatch(p) { invoke('cmd_home_patch', { patch: p }); }

  // ---------- small UI helpers (from the mockup) ----------
  function seg(opts, val, cb) {
    const d = document.createElement('div');
    d.className = 'seg';
    d.style.setProperty('--n', opts.length);
    d.innerHTML = '<i></i>' + opts.map((x, k) => '<button data-k="' + k + '">' + esc(x) + '</button>').join('');
    const set = (k) => {
      d.style.setProperty('--k', k);
      Array.from(d.children).slice(1).forEach((b, j) => b.classList.toggle('on', j === k));
    };
    set(Math.max(0, opts.indexOf(val)));
    d.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const k = +b.dataset.k;
      set(k);
      cb(opts[k], k);
    };
    d.setK = set;
    return d;
  }
  function tg(l, v, cb) {
    const r = document.createElement('label');
    r.className = 'r';
    r.innerHTML = '<span>' + esc(l) + '</span><span class="tg"><input type="checkbox"' + (v ? ' checked' : '') + '><i></i></span>';
    r.querySelector('input').onchange = (e) => cb(e.target.checked);
    return r;
  }
  function rg(l, v, a, b, cb, done) {
    const r = document.createElement('label');
    r.className = 'r';
    r.innerHTML = '<span>' + esc(l) + '</span><input type="range" min="' + a + '" max="' + b + '" value="' + v + '">';
    const i = r.querySelector('input');
    i.oninput = (e) => cb(+e.target.value);
    if (done) i.onchange = () => done();
    return r;
  }
  function row(l, c) {
    const r = document.createElement('div');
    r.className = 'r';
    r.innerHTML = '<span>' + esc(l) + '</span>';
    r.append(c);
    return r;
  }
  function greet(h) {
    if (h < 5) return 'Good night';
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  }

  // ---------- wallpaper: pan with momentum; blur/exposure/opacity without a live filter ----------
  const lim = (x, y) => ({
    x: Math.max(-innerWidth * 0.18, Math.min(innerWidth * 0.18, x)),
    y: Math.max(-innerHeight * 0.18, Math.min(innerHeight * 0.18, y)),
  });
  const wpos = () => { wp.style.transform = 'translate3d(' + S.px.toFixed(1) + 'px,' + S.py.toFixed(1) + 'px,0)'; wpSync(); };
  // The strip and sidebar are separate webviews that cannot see through to Home, so they draw their
  // own copy of the wallpaper. This sends them the numbers (at most once per frame, also while panning).
  let wpT = 0;
  // The wallpaper image goes to the strip and sidebar only when it changes (the sync runs on every pan frame).
  var wpImgSent = null;
  function wpImgField() {
    const cur = String(H.settings.wallpaper || '').startsWith('data:') ? H.settings.wallpaper : '';
    if (cur === wpImgSent) return {};
    wpImgSent = cur;
    return { img: cur };
  }
  const LIGHT_G = ['#ebc3a5', '#dcb9a0', '#d2c5b6'];
  let ambKey = '';
  let ambDataUrl = '';
  function hexZero(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? 'rgba(' + parseInt(m[1], 16) + ',' + parseInt(m[2], 16) + ',' + parseInt(m[3], 16) + ',0)' : 'transparent';
  }
  function ambientUrl(base, g, st, st3) {
    const key = base + '|' + g.join(',') + '|' + st + '|' + st3;
    if (key === ambKey && ambDataUrl) return ambDataUrl;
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
    ambDataUrl = 'url("' + c.toDataURL('image/png') + '")';
    return ambDataUrl;
  }
  function paintAmbient() {
    if (String(H.settings.wallpaper || '').startsWith('data:')) return;
    const idx = ST && ST.current < SP.length ? ST.current : 0;
    const g = light ? LIGHT_G : SP[idx];
    const base = light ? '#eadfd2' : '#11100f';
    const st = wp.style.getPropertyValue('--st') || '72%';
    const st3 = wp.style.getPropertyValue('--st3') || '75%';
    wp.style.backgroundImage = ambientUrl(base, g, st, st3);
    wp.style.backgroundSize = '100% 100%';
    wp.style.backgroundPosition = 'center';
  }
  function wpSync() {
    if (wpT) return;
    wpT = requestAnimationFrame(() => {
      wpT = 0;
      const idx = ST && ST.current < SP.length ? ST.current : 0;
      const g = light ? LIGHT_G : SP[idx];
      const ps = (v, d) => wp.style.getPropertyValue(v) || d;
      const hasImg = String(H.settings.wallpaper || '').startsWith('data:');
      invoke('cmd_wp_sync', { payload: {
        W: innerWidth, H: innerHeight, hx: SIDE, hy: TOP, px: S.px, py: S.py,
        st: ps('--st', '72%'), st3: ps('--st3', '75%'), wo: ps('--wo', '1'),
        exp: $('#exp').style.background || 'transparent', light, g,
        bl: hasImg ? (Number(H.settings.blur) || 0) * 0.4 : 0, ...wpImgField(),
      } }).catch(() => {});
    });
  }
  function savePan() { savePatch({ pan_x: Math.round(S.px), pan_y: Math.round(S.py) }); }
  function applySettings() {
    const s = H.settings;
    const e = Number(s.exposure) || 1;
    $('#exp').style.background = e < 1 ? 'rgba(0,0,0,' + (1 - e) + ')' : 'rgba(255,255,255,' + ((e - 1) * 0.35) + ')';
    wp.style.setProperty('--wo', s.opacity);
    // Blur softens the gradient patches (no live filter, so no GPU cost).
    const b = Number(s.blur);
    const st = 50 + (isNaN(b) ? 40 : b) * 0.55;
    wp.style.setProperty('--st', st.toFixed(1) + '%');
    wp.style.setProperty('--st3', (st + 3).toFixed(1) + '%');
    applyWallpaper();
    wpSync();
  }
  function tint() {
    const idx = ST && ST.current < SP.length ? ST.current : 0;
    ['--g1', '--g2', '--g3'].forEach((v, k) => {
      if (light) rt.removeProperty(v);
      else rt.setProperty(v, SP[idx][k]);
    });
    paintAmbient();
    wpSync();
  }
  function setLight(on, save) {
    light = on;
    if (save) invoke('cmd_home_patch', { patch: { light: on } }).catch(() => {});
    document.documentElement.dataset.theme = on ? 'light' : 'dark';
    $('#lt').checked = on;
    tint();
    gridDirty = true;
    kick();
    if (save) saveW();
  }

  // ---------- graph paper (edit mode only) ----------
  const gridCanvas = $('#gridCanvas');
  const gctx = gridCanvas.getContext('2d');
  const litCells = new Map();
  let gridDirty = false;
  let gridW = 0;
  let gridH = 0;
  function resizeGridCanvas() {
    if (!S.edit) return;
    const rect = gridCanvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    gridW = Math.max(1, Math.floor(rect.width));
    gridH = Math.max(1, Math.floor(rect.height));
    gridCanvas.width = Math.floor(gridW * dpr);
    gridCanvas.height = Math.floor(gridH * dpr);
    gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    gridDirty = true;
    kick();
  }
  function touchGridCell(cx0, cy0) {
    if (!S.edit) return;
    if (cx0 < 0 || cx0 > gridW || cy0 < 0 || cy0 > gridH) return;
    const cx = Math.floor(cx0 / C);
    const cy = Math.floor(cy0 / C);
    litCells.set(cx + ',' + cy, { cx, cy, a: 1 });
    gridDirty = true;
    kick();
  }
  function drawGridCanvas() {
    if (!S.edit && litCells.size === 0) return;
    if (!gridDirty && litCells.size === 0) return;
    const W = gridW;
    const Hh = gridH;
    gctx.clearRect(0, 0, W, Hh);
    if (S.edit) {
      gctx.beginPath();
      gctx.strokeStyle = light ? 'rgba(29,26,23,0.075)' : 'rgba(255,255,255,0.055)';
      gctx.lineWidth = 1;
      for (let x = 0.5; x < W; x += C) { gctx.moveTo(x, 0); gctx.lineTo(x, Hh); }
      for (let y = 0.5; y < Hh; y += C) { gctx.moveTo(0, y); gctx.lineTo(W, y); }
      gctx.stroke();
    }
    for (const [key, cell] of litCells) {
      const fillA = (light ? 0.09 : 0.11) * cell.a;
      const strokeA = (light ? 0.22 : 0.24) * cell.a;
      gctx.fillStyle = light ? 'rgba(29,26,23,' + fillA.toFixed(3) + ')' : 'rgba(255,255,255,' + fillA.toFixed(3) + ')';
      gctx.fillRect(cell.cx * C, cell.cy * C, C, C);
      gctx.strokeStyle = light ? 'rgba(29,26,23,' + strokeA.toFixed(3) + ')' : 'rgba(255,255,255,' + strokeA.toFixed(3) + ')';
      gctx.strokeRect(cell.cx * C + 0.5, cell.cy * C + 0.5, C - 1, C - 1);
      cell.a *= 0.9;
      if (cell.a < 0.012) litCells.delete(key);
    }
    gridDirty = litCells.size > 0;
  }

  // ---------- widget bodies ----------
  const BODY = {
    search: () =>
      '<div class="sp">' + ic('se', 17) + '<input placeholder="Search or enter address" spellcheck="false" aria-label="Search or enter address">' +
      '<button class="eng">' + esc(ENG_LABEL[H.engine] || 'Web') + '</button></div>',
    clock: (w) => {
      if (w.face === 'analog') {
        let ticks = '';
        for (let k = 0; k < 12; k++) {
          ticks += '<line y1="-41" y2="-' + (k % 3 ? 43 : 38) + '" transform="rotate(' + (k * 30) + ')" stroke="var(--dim)" stroke-width="' + (k % 3 ? 0.8 : 1.4) + '"/>';
        }
        return '<svg class="an" viewBox="-50 -50 100 100"><circle r="47" fill="none" stroke="var(--line)"/>' + ticks +
          '<line class="hh" y2="-24" stroke="var(--fg)" stroke-width="2.4" stroke-linecap="round"/>' +
          '<line class="mh" y2="-36" stroke="var(--fg)" stroke-width="1.6" stroke-linecap="round"/>' +
          '<line class="sh" y1="6" y2="-38" stroke="var(--mut)" stroke-width=".8"/></svg>';
      }
      if (w.face === 'minimal') return '<div class="g"></div><div class="t2"></div>';
      return '<div class="t"></div><div class="sub"></div>';
    },
    stats: (w) => {
      if (w.disp === 'bars') {
        // Sample shape only: there is no weekly history of freed memory yet.
        const vals = [40, 62, 35, 78, 55, 90, 70];
        return '<div class="kk">Freed this week</div><div class="bars">' +
          vals.map((v, k) => '<b style="--h:' + v + '%;--d:' + (k * 60) + 'ms"></b>').join('') + '</div>';
      }
      return '<div class="row2"><svg class="ring" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16"/><circle class="fg" cx="20" cy="20" r="16" pathLength="100" stroke-dasharray="0 100"/></svg>' +
        '<div><div class="big"><span class="num">0</span> MB</div><div class="kk">freed by sleeping tabs</div></div></div>';
    },
    pomo: () =>
      '<div class="pr"><svg class="ring" viewBox="0 0 40 40"><circle cx="20" cy="20" r="17"/><circle class="fg" cx="20" cy="20" r="17" pathLength="100" stroke-dasharray="100 100"/></svg><div class="pt"></div></div><div class="prow"></div>',
    tasks: () =>
      '<div class="th"><span class="kk">Quick tasks</span><span class="kk cnt"></span></div><div class="pg"><i></i></div><div class="tl">' +
      TK.map((t, k) =>
        '<label class="tk' + (t.d ? ' d' : '') + '"><input type="checkbox" data-k="' + k + '"' + (t.d ? ' checked' : '') + '>' +
        '<span class="ck"><svg viewBox="0 0 12 12"><path d="M2.5 6.4l2.3 2.3 4.7-5"/></svg></span>' +
        '<span class="tx">' + esc(t.t) + '</span><button class="tdel" data-k="' + k + '" aria-label="Remove task">\u00d7</button></label>'
      ).join('') + '</div><input class="add" placeholder="Add a task" maxlength="120">',
    links: (w) =>
      '<div class="lk">' + LK.map((it) => '<button class="tile"><i>' + it[1] + '</i>' + (w.labels ? '<small>' + esc(it[0]) + '</small>' : '') + '</button>').join('') + '</div>',
    pad: () => '<div class="kk">Scratchpad</div><textarea class="ta" spellcheck="false" placeholder="Jot something down"></textarea>',
  };

  const rerender = (type) => S.w.filter((x) => x.type === type).forEach(render);

  const BIND = {
    search(w, el) {
      const i = $('input', el);
      const sp = $('.sp', el);
      const acb = $('.acb', el);
      let items = [];
      let sel = -1;
      let seq = 0;
      const drawAc = () => {
        acb.replaceChildren();
        items.forEach((it, k) => {
          const d = document.createElement('div');
          d.className = 'ac' + (k === sel ? ' sel' : '');
          const t = document.createElement('span');
          t.className = 't2x';
          t.textContent = it.title || it.url;
          const kd = document.createElement('span');
          kd.className = 'k';
          kd.textContent = it.kind === 'tab' ? 'Open tab' : it.kind === 'bookmark' ? 'Bookmark' : 'History';
          d.append(t, kd);
          d.addEventListener('mousedown', (e) => { e.preventDefault(); invoke('home_open', { url: it.url, tabId: it.tab_id == null ? null : it.tab_id }); });
          acb.appendChild(d);
        });
        acb.classList.toggle('on', items.length > 0);
      };
      el._clearAc = () => { items = []; sel = -1; drawAc(); };
      const suggest = async () => {
        const my = ++seq;
        const v = i.value.trim();
        if (!v) { items = []; sel = -1; drawAc(); return; }
        let res = [];
        try { res = await invoke('palette_query', { q: v }); } catch (_) {}
        if (my !== seq) return;
        items = res.slice(0, 5);
        sel = -1;
        drawAc();
      };
      sp.addEventListener('pointerdown', (e) => {
        if (S.edit || e.target.closest('.eng')) return;
        if (document.activeElement === i) { e.preventDefault(); i.blur(); }
        else if (e.target !== i) { e.preventDefault(); i.focus(); }
      });
      i.addEventListener('focus', () => front(w));
      i.addEventListener('input', suggest);
      i.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); drawAc(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, -1); drawAc(); }
        else if (e.key === 'Enter') {
          e.preventDefault();
          if (sel >= 0 && items[sel]) invoke('home_open', { url: items[sel].url, tabId: items[sel].tab_id == null ? null : items[sel].tab_id });
          else if (i.value.trim()) invoke('home_search', { input: i.value.trim() });
        } else if (e.key === 'Escape') { i.value = ''; items = []; sel = -1; drawAc(); i.blur(); }
      });
      $('.eng', el).onclick = () => {
        const n = ENGINES[(ENGINES.indexOf(H.engine) + 1) % ENGINES.length];
        setEngine(n);
      };
    },
    stats(w, el) {
      statsUpd(false);
      requestAnimationFrame(() => {
        const b = $('.bars', el);
        if (b) b.classList.add('go');
      });
      const n = $('.num', el);
      if (n) {
        const target = H.freed_mb || 0;
        const t0 = performance.now();
        const step = (t) => {
          const k = RM ? 1 : Math.min(1, (t - t0) / 800);
          n.textContent = Math.round(target * (1 - Math.pow(1 - k, 3)));
          if (k < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
    },
    pomo(w, el) {
      const r = $('.prow', el);
      const b = document.createElement('button');
      b.className = 'pp';
      b.setAttribute('aria-label', P.on ? 'Pause' : 'Start');
      b.innerHTML = ic(P.on ? 'pa' : 'pl', 14);
      b.onclick = () => pToggle();
      r.append(seg(['Focus', 'Break'], P.mode === 'focus' ? 'Focus' : 'Break', (v) => pset(v === 'Focus' ? 'focus' : 'break')), b);
      pomoUpd();
    },
    tasks(w, el) {
      const up = () => {
        const d = TK.filter((t) => t.d).length;
        $('.cnt', el).textContent = d + ' of ' + TK.length;
        $('.pg i', el).style.width = (TK.length ? (d / TK.length) * 100 : 0) + '%';
      };
      up();
      el.querySelectorAll('.tk input').forEach((i) => {
        i.onchange = () => {
          TK[+i.dataset.k].d = i.checked;
          i.closest('.tk').classList.toggle('d', i.checked);
          up();
          saveW();
        };
      });
      el.querySelectorAll('.tdel').forEach((x) => {
        x.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          TK.splice(+x.dataset.k, 1);
          rerender('tasks');
          saveW();
        };
      });
      $('.add', el).onkeydown = (e) => {
        if (e.key === 'Enter' && e.target.value.trim()) {
          TK.push({ t: e.target.value.trim().slice(0, 120), d: false });
          rerender('tasks');
          saveW();
        }
      };
    },
    links(w, el) {
      el.querySelectorAll('.tile').forEach((b, k) => { b.onclick = () => invoke('home_search', { input: LK[k][2] }); });
    },
    pad(w, el) {
      const t = $('.ta', el);
      t.value = PAD;
      t.oninput = () => { PAD = t.value; saveW(); };
    },
  };

  function setEngine(id) {
    H.engine = id;
    drawEngine(id);
    invoke('cmd_set_engine', { name: id });
  }
  function drawEngine(id) {
    if (id) H.engine = id;
    document.querySelectorAll('.eng').forEach((b) => { b.textContent = ENG_LABEL[H.engine] || 'Web'; });
  }

  function mk(type, x, y, o) {
    const dw = DEF_SIZE[type];
    return Object.assign(
      { id: 'w' + (++uid), type, x, y, w: dw[0], h: dw[1], z: ++S.top, st: 'glass', sc: 1, op: 0.55, rad: 22 },
      { face: 'digital', h24: H.settings.clock_24h !== false, sec: false, disp: 'ring', labels: true },
      o || {}
    );
  }
  function pos(el, x, y, s) {
    el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + (s || 1) + ')';
  }
  function build(w) {
    const el = document.createElement('div');
    el.dataset.id = w.id;
    el.innerHTML =
      '<div class="ec"><button data-a="cfg" aria-label="Customize">' + ic('st', 13) + '</button><button data-a="del" aria-label="Remove">\u00d7</button></div>' +
      '<div class="min-badge"></div><div class="wb"></div>' + (w.type === 'search' ? '<div class="acb"></div>' : '');
    E[w.id] = el;
    stage.append(el);
    render(w);
  }
  function render(w) {
    const el = E[w.id];
    const m = MIN_SIZE[w.type];
    w.w = Math.max(m[0], w.w);
    w.h = Math.max(m[1], w.h);
    el.className = 'wg s-' + w.st + ' k-' + w.type;
    el.style.width = w.w + 'px';
    el.style.height = w.h + 'px';
    el.style.zIndex = w.z;
    el.style.setProperty('--ws', w.sc);
    el.style.setProperty('--wop', w.op);
    el.style.setProperty('--wr', w.rad + 'px');
    $('.min-badge', el).textContent = 'MIN ' + m[0] + '\u00d7' + m[1];
    $('.wb', el).innerHTML = BODY[w.type](w);
    BIND[w.type] && BIND[w.type](w, el);
    if (w.type === 'clock') tick();
    // Display only: w.x/w.y keep the wanted position, so a small window does not push widgets in for good.
    const p = clampBox(w.x, w.y, w.w, w.h);
    pos(el, p.x, p.y);
  }
  // Window or chrome size changed: until the user arranges things, the default layout follows the
  // window; afterwards every widget is only held inside the allowed box while it is shown.
  function reposition() {
    if (!moved) relayout();
    S.w.forEach((w) => {
      const p = clampBox(w.x, w.y, w.w, w.h);
      pos(E[w.id], p.x, p.y);
    });
    arrange();
  }

  // ---------- clock and live numbers ----------
  let lastSec = -1;
  function tick() {
    const d = new Date();
    const h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const dt = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    const n = H.sleeping || 0;
    const sub = dt + ' \u00b7 ' + n + ' ' + (n === 1 ? 'tab' : 'tabs') + ' sleeping \u00b7 ~' + (H.freed_mb || 0) + ' MB freed (est.)';
    for (const w of S.w) {
      if (w.type !== 'clock') continue;
      const el = E[w.id];
      if (!el) continue;
      const q = (x) => $(x, el);
      const tm = (w.h24 ? String(h).padStart(2, '0') : (h % 12 || 12)) + ':' + m + (w.sec ? ':' + String(d.getSeconds()).padStart(2, '0') : '');
      if (w.face === 'analog') {
        q('.hh').setAttribute('transform', 'rotate(' + ((h % 12) * 30 + d.getMinutes() / 2) + ')');
        q('.mh').setAttribute('transform', 'rotate(' + (d.getMinutes() * 6) + ')');
        q('.sh').setAttribute('transform', 'rotate(' + (d.getSeconds() * 6) + ')');
      } else if (w.face === 'minimal') {
        const g = greet(h);
        const t2 = tm + ' \u00b7 ' + dt;
        if (el._g !== g) { q('.g').textContent = g; el._g = g; }
        if (el._t2 !== t2) { q('.t2').textContent = t2; el._t2 = t2; }
      } else {
        if (el._tm !== tm) { q('.t').textContent = tm; el._tm = tm; }
        if (el._sub !== sub) { q('.sub').textContent = sub; el._sub = sub; }
      }
    }
  }
  function statsUpd(setNum) {
    S.w.filter((x) => x.type === 'stats').forEach((w) => {
      const el = E[w.id];
      if (!el) return;
      const f = $('.fg', el);
      if (f) requestAnimationFrame(() => f.setAttribute('stroke-dasharray', Math.min(100, ((H.freed_mb || 0) / 600) * 100).toFixed(1) + ' 100'));
      const n = $('.num', el);
      if (n && setNum) n.textContent = H.freed_mb || 0;
    });
  }
  setInterval(() => {
    if (document.hidden) return;
    const s = new Date().getSeconds();
    if (s === lastSec) return;
    lastSec = s;
    tick();
  }, 1000);
  async function refresh() {
    try {
      const n = await invoke('home_stats');
      H.sleeping = n.sleeping;
      H.freed_mb = n.freed_mb;
      H.settings.clock_24h = n.clock_24h;
      drawEngine(n.engine);
      tick();
      statsUpd(true);
    } catch (_) {}
  }
  setInterval(() => { if (!document.hidden) refresh(); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); refresh(); wpSync(); } });

  // ---------- pomodoro (runs off an end time, so it stays right while the page is hidden) ----------
  function pomoUpd() {
    const tot = (P.mode === 'focus' ? P.len : 5) * 60;
    S.w.filter((x) => x.type === 'pomo').forEach((w) => {
      const el = E[w.id];
      if (!el) return;
      $('.pt', el).textContent = String(Math.floor(P.left / 60)).padStart(2, '0') + ':' + String(P.left % 60).padStart(2, '0');
      $('.fg', el).setAttribute('stroke-dasharray', ((P.left / tot) * 100) + ' 100');
    });
  }
  function pStop() { clearInterval(P.timer); P.timer = 0; P.on = false; }
  function pTick() {
    P.left = Math.max(0, Math.round((P.end - Date.now()) / 1000));
    pomoUpd();
    if (!P.left) { pStop(); toast('Timer done'); rerender('pomo'); }
  }
  function pToggle() {
    if (P.on) { pStop(); }
    else {
      if (!P.left) P.left = (P.mode === 'focus' ? P.len : 5) * 60;
      P.end = Date.now() + P.left * 1000;
      P.on = true;
      P.timer = setInterval(pTick, 250);
    }
    rerender('pomo');
  }
  function pset(m) {
    pStop();
    P.mode = m;
    P.left = (m === 'focus' ? P.len : 5) * 60;
    rerender('pomo');
  }

  // ---------- default layout (mockup layout()) ----------
  function layout() {
    const W = WM();
    const Hh = HM();
    const rx = snap(W - 190 - 90);
    S.w = [
      mk('search', snap((W - 460) / 2), snap(Hh * 0.42), { rad: 30 }),
      mk('clock', C, snap(Hh - 144 - 84), { st: 'clear' }),
      mk('stats', rx, 112),
      mk('pomo', rx, snap(112 + 144 + 28)),
      mk('tasks', C, snap(Hh * 0.2)),
    ];
  }
  // Default positions again for the current window size (only while the user has not arranged anything).
  function relayout() {
    const W = WM();
    const Hh = HM();
    const rx = snap(W - 190 - 90);
    const d = { search: [snap((W - 460) / 2), snap(Hh * 0.42)], clock: [C, snap(Hh - 144 - 84)], stats: [rx, 112], pomo: [rx, snap(112 + 144 + 28)], tasks: [C, snap(Hh * 0.2)] };
    S.w.forEach((w) => { if (d[w.type]) { w.x = d[w.type][0]; w.y = d[w.type][1]; } });
  }
  function front(w) {
    w.z = ++S.top;
    E[w.id].style.zIndex = w.z;
  }
  const byId = (id) => S.w.find((w) => w.id === id);

  // ---------- edit mode: edge/corner resize with rubber band, direct lerp drag ----------
  function detectEdge(el, cx, cy) {
    const r = el.getBoundingClientRect();
    let dir = '';
    if (cy - r.top <= EDGE) dir += 'n'; else if (r.bottom - cy <= EDGE) dir += 's';
    if (cx - r.left <= EDGE) dir += 'w'; else if (r.right - cx <= EDGE) dir += 'e';
    return dir;
  }
  function cursorFor(dir) {
    if (dir === 'n' || dir === 's') return 'ns-resize';
    if (dir === 'e' || dir === 'w') return 'ew-resize';
    if (dir === 'nw' || dir === 'se') return 'nwse-resize';
    if (dir === 'ne' || dir === 'sw') return 'nesw-resize';
    return '';
  }
  stage.addEventListener('pointermove', (e) => {
    if (!S.edit || D || R) return;
    const el = e.target.closest('.wg');
    stage.querySelectorAll('.wg[data-edge]').forEach((x) => { if (x !== el) { delete x.dataset.edge; x.style.cursor = ''; } });
    if (!el || e.target.closest('.ec')) {
      if (el) { delete el.dataset.edge; el.style.cursor = ''; }
      return;
    }
    const dir = detectEdge(el, e.clientX, e.clientY);
    if (dir) { el.dataset.edge = dir; el.style.cursor = cursorFor(dir); }
    else { delete el.dataset.edge; el.style.cursor = 'grab'; }
  });
  stage.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.wg');
    if (!el) return;
    const w = byId(el.dataset.id);
    front(w);
    if (!S.edit || e.target.closest('.ec, .eng')) return;
    e.preventDefault();
    e.stopPropagation();
    const dir = detectEdge(el, e.clientX, e.clientY);
    const cp = clampBox(w.x, w.y, w.w, w.h); // where the widget is actually shown
    if (dir) {
      const m = MIN_SIZE[w.type];
      el.classList.remove('springing');
      el.classList.add('resizing');
      R = { w, el, dir, sx: e.clientX, sy: e.clientY, ox: cp.x, oy: cp.y, ow: w.w, oh: w.h, mw: m[0], mh: m[1], rw: w.w, rh: w.h, rx: cp.x, ry: cp.y };
      document.body.style.cursor = cursorFor(dir);
    } else {
      D = { w, el, sx: e.clientX, sy: e.clientY, ox: cp.x, oy: cp.y, cx: cp.x, cy: cp.y, tx: cp.x, ty: cp.y, settle: 0 };
      if (!RM) el.style.filter = 'url(#mb)';
      el.classList.add('drag');
      kick();
    }
  });
  stage.addEventListener('click', (e) => {
    const b = e.target.closest('.ec button');
    if (!b) return;
    e.stopPropagation();
    const w = byId(b.closest('.wg').dataset.id);
    if (b.dataset.a === 'del') {
      E[w.id].remove();
      delete E[w.id];
      S.w = S.w.filter((x) => x !== w);
      moved = true;
      closePops();
      saveW();
    } else if (b.dataset.a === 'cfg') {
      openCfg(w, E[w.id]);
    }
  });
  addEventListener('pointermove', (e) => {
    if (R) {
      const dx = e.clientX - R.sx;
      const dy = e.clientY - R.sy;
      let rawW = R.ow;
      let rawH = R.oh;
      let nx = R.ox;
      let ny = R.oy;
      if (R.dir.includes('e')) rawW = R.ow + dx;
      if (R.dir.includes('s')) rawH = R.oh + dy;
      if (R.dir.includes('w')) rawW = R.ow - dx;
      if (R.dir.includes('n')) rawH = R.oh - dy;
      const underW = rawW < R.mw;
      const underH = rawH < R.mh;
      const effW = underW ? Math.max(R.mw * 0.65, R.mw - (R.mw - rawW) * 0.28) : rawW;
      const effH = underH ? Math.max(R.mh * 0.65, R.mh - (R.mh - rawH) * 0.28) : rawH;
      if (R.dir.includes('w')) nx = R.ox + (R.ow - effW);
      if (R.dir.includes('n')) ny = R.oy + (R.oh - effH);
      R.rx = nx; R.ry = ny; R.rw = effW; R.rh = effH;
      R.el.classList.toggle('at-min', underW || underH);
      R.el.style.width = effW + 'px';
      R.el.style.height = effH + 'px';
      pos(R.el, nx, ny);
    }
    if (D && !D.settle) {
      const p = clampBox(D.ox + e.clientX - D.sx, D.oy + e.clientY - D.sy, D.w.w, D.w.h);
      D.tx = p.x;
      D.ty = p.y;
    }
    if (S.pan) {
      // The grab hand shows only once the pointer has moved a few pixels, not on a plain click.
      if (!document.body.classList.contains('pan') && Math.hypot(e.clientX - S.sx, e.clientY - S.sy) > 4) document.body.classList.add('pan');
      const dx = e.clientX - S.lx;
      const dy = e.clientY - S.ly;
      S.lx = e.clientX;
      S.ly = e.clientY;
      const m = lim(S.px + dx, S.py + dy);
      S.vx = m.x - S.px;
      S.vy = m.y - S.py;
      S.px = m.x;
      S.py = m.y;
      S.moved = true;
      wpos();
    }
    if (S.edit) touchGridCell(e.clientX, e.clientY);
  });
  addEventListener('pointerup', () => {
    if (S.pan) {
      S.pan = false;
      document.body.classList.remove('pan');
      if (S.moved) {
        if (RM) { S.vx = S.vy = 0; savePan(); }
        else { S.glide = true; kick(); }
      }
    }
    if (R) {
      const r = R;
      R = null;
      document.body.style.cursor = '';
      r.el.classList.remove('resizing', 'at-min');
      const fw = Math.max(r.mw, Math.round(r.rw));
      const fh = Math.max(r.mh, Math.round(r.rh));
      const fx = r.dir.includes('w') ? r.ox + (r.ow - fw) : r.rx;
      const fy = r.dir.includes('n') ? r.oy + (r.oh - fh) : r.ry;
      const c = clampBox(fx, fy, fw, fh);
      r.w.x = c.x; r.w.y = c.y; r.w.w = fw; r.w.h = fh;
      moved = true;
      r.el.classList.add('springing');
      r.el.style.width = fw + 'px';
      r.el.style.height = fh + 'px';
      pos(r.el, c.x, c.y);
      setTimeout(() => r.el.classList.remove('springing'), 400);
      saveW();
    }
    if (D && !D.settle) {
      const p = clampBox(snap(D.tx), snap(D.ty), D.w.w, D.w.h);
      D.w.x = p.x; D.w.y = p.y; D.tx = p.x; D.ty = p.y;
      moved = true;
      D.settle = 1;
      kick();
    }
  });
  // Pan the wallpaper by dragging empty background (not over widgets, panels or buttons).
  document.addEventListener('pointerdown', (e) => {
    if (window.__qBar) invoke('cmd_bar_close');
    if (e.button || e.target.closest('.wg,#dock,#ep,.pop,#rail,#panel,.ctx')) return;
    S.pan = true;
    S.moved = false;
    S.glide = false;
    S.vx = 0;
    S.vy = 0;
    S.lx = e.clientX;
    S.ly = e.clientY;
    S.sx = e.clientX;
    S.sy = e.clientY;
  });

  // One animation loop that only runs while something moves (wallpaper glide, widget drag, grid trail).
  let rafId = 0;
  function kick() { if (!rafId) rafId = requestAnimationFrame(loop); }
  function loop() {
    rafId = 0;
    let again = false;
    if (!S.pan && S.glide) {
      const m = lim(S.px + S.vx, S.py + S.vy);
      S.px = m.x;
      S.py = m.y;
      S.vx *= 0.92;
      S.vy *= 0.92;
      wpos();
      if (Math.abs(S.vx) > 0.08 || Math.abs(S.vy) > 0.08) again = true;
      else { S.glide = false; savePan(); }
    }
    if (D) {
      const d = D;
      const px = d.cx;
      const py = d.cy;
      const k = d.settle ? 0.25 : 0.3;
      d.cx += (d.tx - d.cx) * k;
      d.cy += (d.ty - d.cy) * k;
      if (!RM) {
        const bx = Math.min(8, Math.abs(d.cx - px) * 0.38).toFixed(2);
        const by = Math.min(8, Math.abs(d.cy - py) * 0.38).toFixed(2);
        $('#mbs').setAttribute('stdDeviation', bx + ' ' + by);
      }
      pos(d.el, d.cx, d.cy, d.settle ? 1 : 1.02);
      if (d.settle && Math.hypot(d.tx - d.cx, d.ty - d.cy) < 0.4) {
        pos(d.el, d.tx, d.ty);
        d.el.style.filter = '';
        d.el.classList.remove('drag');
        $('#mbs').setAttribute('stdDeviation', '0 0');
        D = null;
        saveW();
      } else again = true;
    }
    drawGridCanvas();
    if (gridDirty || litCells.size > 0) again = true;
    if (again) kick();
  }

  // ---------- popovers ----------
  function closePops() {
    document.querySelectorAll('.pop').forEach((p) => p.classList.remove('open'));
    openPopKey = null;
  }
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.pop,#ep,.ec')) closePops(); });
  function place(p, x, y) {
    p.classList.add('open');
    p.style.left = Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, x)) + 'px';
    p.style.top = Math.max(8, Math.min(innerHeight - p.offsetHeight - 8, y)) + 'px';
  }
  function openCfg(w, el) {
    const key = 'cfg:' + w.id;
    if (openPopKey === key) { closePops(); return; }
    closePops();
    openPopKey = key;
    const p = $('#cfg');
    p.innerHTML = '<h4>' + esc(NAMES[w.type]) + '</h4>';
    const Rn = () => { render(w); saveW(); };
    if (w.type === 'clock') {
      p.append(
        row('Face', seg(['Digital', 'Analog', 'Minimal'], { digital: 'Digital', analog: 'Analog', minimal: 'Minimal' }[w.face], (v) => { w.face = v.toLowerCase(); Rn(); })),
        tg('24-hour', w.h24, (v) => { w.h24 = v; Rn(); }),
        tg('Show seconds', w.sec, (v) => { w.sec = v; Rn(); })
      );
    }
    if (w.type === 'stats') p.append(row('Display', seg(['Ring', 'Bars'], w.disp === 'bars' ? 'Bars' : 'Ring', (v) => { w.disp = v.toLowerCase(); Rn(); })));
    if (w.type === 'pomo') p.append(row('Focus minutes', seg(['15', '25', '50'], String(P.len), (v) => { P.len = +v; pset('focus'); saveW(); })));
    if (w.type === 'links') p.append(tg('Show labels', w.labels, (v) => { w.labels = v; Rn(); }));
    if (w.type === 'search') p.append(row('Engine', seg(['DDG', 'Google', 'Brave', 'Kagi'], ENG_LABEL[H.engine], (v, k) => setEngine(ENGINES[k]))));
    p.append(
      row('Style', seg(['Clear', 'Glass', 'Solid'], { clear: 'Clear', glass: 'Glass', solid: 'Solid' }[w.st], (v) => { w.st = v.toLowerCase(); Rn(); })),
      row('Text size', seg(['S', 'M', 'L'], w.sc < 1 ? 'S' : w.sc > 1 ? 'L' : 'M', (v, k) => { w.sc = [0.88, 1, 1.14][k]; Rn(); })),
      rg('Opacity', Math.round(w.op * 100), 10, 100, (v) => { w.op = v / 100; el.style.setProperty('--wop', w.op); }, saveW),
      rg('Corner radius', w.rad, 0, 36, (v) => { w.rad = v; el.style.setProperty('--wr', v + 'px'); }, saveW)
    );
    const r = el.getBoundingClientRect();
    place(p, r.right + 10, r.top);
  }
  function addW(t) {
    const dw = DEF_SIZE[t];
    const o = (S.w.length % 4) * C;
    const p = clampBox(2 * C + o, 2 * C + o, dw[0], dw[1]);
    const w = mk(t, p.x, p.y, t === 'clock' ? { st: 'clear' } : {});
    S.w.push(w);
    moved = true;
    build(w);
    closePops();
    saveW();
  }
  $('#add').onclick = (e) => {
    if (openPopKey === 'add') { closePops(); return; }
    closePops();
    openPopKey = 'add';
    const m = $('#addm');
    m.innerHTML = '<h4>Add widget</h4>';
    Object.keys(NAMES).forEach((t) => {
      const b = document.createElement('button');
      b.className = 'b';
      b.textContent = NAMES[t];
      b.onclick = () => addW(t);
      m.append(b);
    });
    const r = e.target.getBoundingClientRect();
    place(m, r.left, r.bottom + 8);
  };
  $('#bgb').onclick = (e) => {
    if (openPopKey === 'bg') { closePops(); return; }
    closePops();
    openPopKey = 'bg';
    const m = $('#bgm');
    const s = H.settings;
    const cur = String(s.wallpaper || '');
    const hasImg = cur.startsWith('data:');
    m.innerHTML = '<h4>Background</h4>';
    const card = document.createElement('div');
    card.className = 'wpc-home';
    card.title = 'Drop an image here or click to choose';
    const thumb = document.createElement('div');
    thumb.className = 'wpc-thumb';
    if (hasImg) thumb.style.backgroundImage = 'url("' + cur + '")';
    const meta = document.createElement('div');
    meta.className = 'wpc-meta';
    meta.innerHTML = '<b>' + (hasImg ? 'Custom image' : 'Ambient') + '</b><span>Drop or click</span>';
    const acts = document.createElement('div');
    acts.className = 'wpc-acts';
    const ch = document.createElement('button');
    ch.textContent = 'Choose';
    ch.onclick = (ev) => { ev.stopPropagation(); WPI.click(); };
    acts.append(ch);
    if (hasImg) {
      const rm = document.createElement('button');
      rm.textContent = 'Remove';
      rm.onclick = (ev) => { ev.stopPropagation(); setWallpaper('ambient'); closePops(); };
      acts.append(rm);
    }
    card.append(thumb, meta, acts);
    card.addEventListener('click', () => WPI.click());
    card.addEventListener('dragover', (ev) => { ev.preventDefault(); card.classList.add('over'); });
    card.addEventListener('dragleave', () => card.classList.remove('over'));
    card.addEventListener('drop', (ev) => {
      ev.preventDefault();
      card.classList.remove('over');
      const f = ev.dataTransfer && ev.dataTransfer.files[0];
      if (f) loadWallpaper(f);
    });
    m.append(
      card,
      rg('Blur', Math.round(Number(s.blur) || 0), 0, 80, (v) => { s.blur = v; applySettings(); }, () => savePatch({ blur: s.blur })),
      rg('Exposure', Math.round((Number(s.exposure) || 1) * 100), 40, 120, (v) => { s.exposure = v / 100; applySettings(); }, () => savePatch({ exposure: s.exposure })),
      rg('Opacity', Math.round((s.opacity == null ? 1 : Number(s.opacity)) * 100), 20, 100, (v) => { s.opacity = v / 100; applySettings(); }, () => savePatch({ opacity: s.opacity }))
    );
    const b = document.createElement('button');
    b.className = 'b';
    b.textContent = 'Reset position';
    b.onclick = () => { S.px = 0; S.py = 0; S.vx = 0; S.vy = 0; S.glide = false; wpos(); savePan(); toast('Background reset'); };
    m.append(b);
    const r = e.target.getBoundingClientRect();
    place(m, r.left, r.bottom + 8);
  };

  // ---------- wallpaper picker: FileReader -> data URL so all image types decode under CSP ----------
  const WPI = document.createElement('input');
  WPI.type = 'file';
  WPI.accept = 'image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.ico,.svg';
  WPI.hidden = true;
  document.body.append(WPI);
  WPI.addEventListener('change', () => { if (WPI.files && WPI.files[0]) loadWallpaper(WPI.files[0]); WPI.value = ''; });

  // Downscale to at most 1920 px and save as JPEG, so the saved state stays small.
  function loadWallpaper(file) {
    const looksImg = /^image\//i.test(file.type || '') || /\.(png|jpe?g|jfif|webp|gif|bmp|avif|ico|svg|tiff?)$/i.test(file.name || '');
    if (file.type && !looksImg && file.type !== 'application/octet-stream') { toast('That file is not an image'); return; }
    const reader = new FileReader();
    reader.onerror = () => toast('Could not read that file');
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1920 / Math.max(1, img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round((img.naturalWidth || 1920) * k));
        c.height = Math.max(1, Math.round((img.naturalHeight || 1080) * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        let data = c.toDataURL('image/jpeg', 0.85);
        if (data.length > 2.4e6) data = c.toDataURL('image/jpeg', 0.72);
        if (data.length > 2.5e6) { toast('That image is too large'); return; }
        setWallpaper(data);
        closePops();
      };
      img.onerror = () => toast('Could not read that image');
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }
  function setWallpaper(value) {
    H.settings.wallpaper = value;
    savePatch({ wallpaper: value });
    applyWallpaper();
  }
  // A chosen image replaces the pre-baked ambient texture; 'ambient' (the default) uses it.
  let lastWpApplied = null;
  function applyWallpaper() {
    const s = H.settings;
    const cur = String(s.wallpaper || '');
    const isImg = cur.startsWith('data:');
    if (isImg) {
      if (lastWpApplied !== cur) {
        lastWpApplied = cur;
        wp.style.backgroundImage = 'url("' + cur + '")';
        wp.style.backgroundSize = 'cover';
        wp.style.backgroundPosition = 'center';
      }
    } else {
      lastWpApplied = 'ambient';
      paintAmbient();
    }
    wp.style.filter = isImg ? 'blur(' + ((Number(s.blur) || 0) * 0.4).toFixed(1) + 'px)' : '';
    wpSync();
  }

  // ---------- edit mode toggle ----------
  function setEdit(on) {
    if (on && panelName) { panelName = ''; drawPanel(); }
    S.edit = on;
    document.body.classList.toggle('edit', on);
    $('#redit').classList.toggle('on', on);
    if (on) {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      resizeGridCanvas();
      gridDirty = true;
      kick();
    } else {
      closePops();
      litCells.clear();
      gridDirty = false;
      gridCanvas.width = 0;
      gridCanvas.height = 0;
      gridW = 0;
      gridH = 0;
      stage.querySelectorAll('.wg').forEach((x) => { delete x.dataset.edge; x.style.cursor = ''; });
    }
  }
  $('#done').onclick = () => setEdit(false);
  $('#lt').onchange = (e) => setLight(e.target.checked, true);
  $('#redit').addEventListener('click', () => setEdit(!S.edit));
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.wg,#dock,#ep,.pop,#rail,#panel,.ctx')) return;
    e.preventDefault();
    setEdit(!S.edit);
  });

  // ---------- side panel (deviation 2: rail icons open it; widgets beside it slide out of the way) ----------
  function prow(title, url) {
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
    const ib = $('#rail button[data-panel="' + panelName + '"]');
    if (ib) {
      const r = ib.getBoundingClientRect();
      const h = innerHeight - 64 - 96;
      $('#panel').style.setProperty('--ty', Math.max(28, Math.min(h - 28, r.top + r.height / 2 - 64)) + 'px');
    }
    $('#ptitle').textContent = panelName[0].toUpperCase() + panelName.slice(1);
    const list = $('#plist');
    list.replaceChildren();
    if (panelName === 'history') {
      let h = [];
      try { h = await invoke('home_history'); } catch (_) {}
      if (panelName !== 'history') return;
      if (!h.length) list.appendChild(note('No history yet'));
      h.forEach((i) => list.appendChild(prow(i.title, i.url)));
    } else if (panelName === 'bookmarks') {
      const b = (ST && ST.bookmarks) || [];
      if (!b.length) list.appendChild(note('No bookmarks yet'));
      b.forEach((i) => list.appendChild(prow(i.title, i.url)));
    } else if (panelName === 'downloads') {
      list.appendChild(note('No downloads yet'));
    } else {
      list.appendChild(note('Extensions are not available yet'));
    }
  }
  function openPanel(name) {
    if (S.edit) setEdit(false);
    panelName = panelName === name ? '' : name;
    drawPanel();
  }
  // Widgets whose right edge reaches the panel slide left (translate is separate from the drag transform).
  function arrange() {
    const edge = innerWidth - 64 - 300 - 16;
    S.w.forEach((w) => {
      const el = E[w.id];
      if (!el) return;
      let dx = 0;
      if (panelName) {
        const right = w.x + w.w;
        if (right > edge) dx = Math.max(edge - right, 24 - w.x);
      }
      el.style.setProperty('--dx', Math.min(0, dx) + 'px');
    });
  }
  $('#pclose').addEventListener('click', () => { panelName = ''; drawPanel(); });
  document.querySelectorAll('#rail button[data-panel]').forEach((b) => b.addEventListener('click', () => openPanel(b.dataset.panel)));
  $('#rset').addEventListener('click', () => invoke('cmd_open_settings'));

  // ---------- workspace dock: equal-width segments with a spring pill; focus icon at its end ----------
  function closeCtx() { const c = $('#ctx'); if (c) c.remove(); }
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
      inp.focus();
      inp.select();
      inp.addEventListener('keydown', (k) => {
        if (k.key === 'Enter') {
          const v = inp.value.trim();
          if (v && v !== name) invoke('cmd_rename_space', { index: i, name: v });
          closeCtx();
        } else if (k.key === 'Escape') closeCtx();
      });
    });
    item('New space', () => { closeCtx(); newSpace(); });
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
  function newSpace() { invoke('cmd_add_space', { name: 'Space ' + ((ST ? ST.spaces.length : 0) + 1) }); }
  let dockKey = '';
  function drawDock() {
    if (!ST) return;
    const host = $('#wsseg');
    const names = ST.spaces.map((s) => s.name);
    const key = names.join('\u0001');
    if (key !== dockKey || !host.firstChild) {
      dockKey = key;
      const sg = seg(names, names[ST.current], (v, k) => invoke('cmd_switch_space', { index: k }));
      sg.querySelectorAll('button').forEach((b, k) => b.addEventListener('contextmenu', (e) => { e.preventDefault(); ctxMenu(b, k, names[k]); }));
      host.replaceChildren(sg);
    } else if (host.firstChild.setK) {
      host.firstChild.setK(ST.current);
    }
  }
  $('#wsadd').addEventListener('click', newSpace);
  $('#wsfocus').addEventListener('click', () => invoke('cmd_focus', { on: true }));
  $('#fexit').addEventListener('click', () => invoke('cmd_focus', { on: false }));
  addEventListener('click', closeCtx);

  // ---------- keys, focus mode, window events ----------
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeCtx();
    closePops();
    if (S.edit) setEdit(false);
    else if (panelName) { panelName = ''; drawPanel(); }
    else if (document.body.classList.contains('focus')) invoke('cmd_focus', { on: false });
  });
  // Focus mode: touching the top edge brings the strip back for a moment.
  let peeked = false;
  addEventListener('mousemove', (e) => {
    if (!document.body.classList.contains('focus')) { peeked = false; return; }
    if (e.clientY <= 2 && !peeked) { peeked = true; invoke('cmd_focus_peek', { on: true }); }
    else if (e.clientY > 40) peeked = false;
  });
  function firstSearch() { const w = S.w.find((x) => x.type === 'search'); return w ? $('input', E[w.id]) : null; }
  addEventListener('blur', () => { closeCtx(); S.w.forEach((w) => { if (E[w.id] && E[w.id]._clearAc) E[w.id]._clearAc(); }); });
  addEventListener('focus', () => {
    if (S.edit || panelName) return;
    const i = firstSearch();
    if (i) i.focus();
  });
  let resizeRaf = 0;
  let resizeEndT = 0;
  let wpResizeT = 0;
  addEventListener('resize', () => {
    document.body.classList.add('resizing');
    clearTimeout(resizeEndT);
    resizeEndT = setTimeout(() => {
      document.body.classList.remove('resizing');
      wpSync();
    }, 140);
    if (!resizeRaf) {
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        syncTop();
        resizeGridCanvas();
        if (S.ready) reposition();
      });
    }
    if (!wpResizeT) {
      wpResizeT = setTimeout(() => {
        wpResizeT = 0;
        wpSync();
      }, 80);
    }
  });

  // Home's top edge and the window centre depend on the chrome around the webview.
  function syncTop() {
    const t = ST && ST.focus ? 0 : isH() ? TOP_H : TOP_V;
    const side = !ST || ST.focus || isH() ? 0 : ST.pinned ? 240 : 8;
    rt.setProperty('--top', t + 'px');
    rt.setProperty('--cx0', (2 - side / 2) + 'px');
    const changed = t !== TOP;
    TOP = t;
    SIDE = side;
    return changed;
  }

  // Rust pushes state straight into this page (it has no event access).
  let lastSpace = -1;
  window.__qState = (s) => {
    ST = s;
    document.body.classList.toggle('focus', !!s.focus);
    const moved = syncTop();
    drawEngine(s.engine);
    drawDock();
    const spaceChanged = s.current !== lastSpace;
    lastSpace = s.current;
    if (spaceChanged) tint();
    if (moved && S.ready) { resizeGridCanvas(); reposition(); }
    if (panelName === 'bookmarks') drawPanel();
    if (moved && !spaceChanged) wpSync();
  };
  window.__qHome = (s) => {
    const w = H.settings.widgets;
    H.settings = Object.assign(H.settings, s);
    H.settings.widgets = w;
    // A change made in Settings arrives here: follow it.
    if (typeof s.light === 'boolean' && s.light !== light) setLight(s.light, false);
    applySettings();
    applyWallpaper();
    tick();
  };
  window.__qPanel = (name) => { if (S.edit) setEdit(false); panelName = name; drawPanel(); };

  // ---------- start ----------
  function loadWidgets(raw) {
    let list = null;
    TK = null;
    if (raw && typeof raw === 'object') {
      if (raw.v === 2 && Array.isArray(raw.list)) {
        list = raw.list;
        light = !!raw.light;
        moved = raw.moved !== false; // saves from before this field existed count as arranged
        PAD = typeof raw.pad === 'string' ? raw.pad.slice(0, 20000) : '';
        if ([15, 25, 50].includes(raw.pomLen)) P.len = raw.pomLen;
        if (Array.isArray(raw.tasks)) TK = raw.tasks.filter((t) => t && typeof t.t === 'string').map((t) => ({ t: t.t.slice(0, 120), d: !!t.d }));
      } else if (Array.isArray(raw.tasks)) {
        // 0.3.x format: keep the user's tasks, the rest starts from the mockup layout.
        TK = raw.tasks.filter((t) => t && typeof t.text === 'string').map((t) => ({ t: t.text.slice(0, 120), d: !!t.done }));
      }
    }
    if (!TK) TK = [{ t: 'Pick a wallpaper', d: true }, { t: 'Try the light theme', d: false }, { t: 'Drag a widget fast', d: false }];
    P.left = P.len * 60;
    const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
    if (list) {
      S.w = [];
      list.forEach((r) => {
        if (!r || !DEF_SIZE[r.type]) return;
        const o = {
          w: num(r.w, DEF_SIZE[r.type][0]), h: num(r.h, DEF_SIZE[r.type][1]),
          st: ['clear', 'glass', 'solid'].includes(r.st) ? r.st : 'glass',
          sc: [0.88, 1, 1.14].includes(r.sc) ? r.sc : 1,
          op: Math.max(0.1, Math.min(1, num(r.op, 0.55))),
          rad: Math.max(0, Math.min(36, num(r.rad, 22))),
          face: ['digital', 'analog', 'minimal'].includes(r.face) ? r.face : 'digital',
          h24: r.h24 !== false, sec: !!r.sec, disp: r.disp === 'bars' ? 'bars' : 'ring', labels: r.labels !== false,
        };
        const w = mk(r.type, num(r.x, 96), num(r.y, 96), o);
        S.w.push(w);
      });
      if (!S.w.length) layout();
    } else {
      layout();
    }
  }

  (async () => {
    try { H = await invoke('home_init'); } catch (_) {}
    try { ST = await invoke('get_state'); } catch (_) {}
    syncTop();
    applySettings();
    const c = lim(H.settings.pan_x || 0, H.settings.pan_y || 0);
    S.px = c.x;
    S.py = c.y;
    wpos();
    loadWidgets(H.settings.widgets);
    setLight(!!H.settings.light, false);
    S.w.forEach(build);
    drawEngine(H.engine);
    resizeGridCanvas();
    if (ST) window.__qState(ST);
    document.querySelectorAll('.wg').forEach((e) => e.style.setProperty('--dx', '0px'));
    S.ready = true;
    tick();
    document.body.classList.add('ready');
    const i = firstSearch();
    if (i) i.focus();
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
    $('#grain').style.backgroundImage = 'url(' + c.toDataURL() + ')';
  })();
})();
