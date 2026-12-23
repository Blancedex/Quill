// Injected into every page at document start. A small, best-effort blocker:
// it stops requests to well-known ad/tracker hosts and hides common ad slots.
(() => {
  if (window.__quillInit) return;
  Object.defineProperty(window, '__quillInit', { value: true });

  const BLOCKED = new Set([
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com',
    'google-analytics.com', 'adnxs.com', 'adsrvr.org', 'amazon-adsystem.com', 'taboola.com',
    'outbrain.com', 'criteo.com', 'criteo.net', 'rubiconproject.com', 'pubmatic.com',
    'openx.net', 'casalemedia.com', 'scorecardresearch.com', 'quantserve.com', 'moatads.com',
    'advertising.com', '2mdn.net', 'smartadserver.com', 'adform.net', 'teads.tv',
    'bidswitch.net', 'yieldmo.com', 'media.net', 'hotjar.com', 'zedo.com', 'adcolony.com',
  ]);

  const isBlocked = (raw) => {
    if (!raw || typeof raw !== 'string') return false;
    if (raw[0] === '#' || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('about:')) return false;
    if (!raw.startsWith('http://') && !raw.startsWith('https://') && !raw.startsWith('//')) return false;
    try {
      let h = new URL(raw, location.href).hostname;
      while (h) {
        if (BLOCKED.has(h)) return true;
        const i = h.indexOf('.');
        if (i < 0) break;
        h = h.slice(i + 1);
      }
    } catch (_) {}
    return false;
  };

  // fetch / XHR / beacons
  const _fetch = window.fetch;
  if (_fetch) {
    window.fetch = function (input) {
      const u = typeof input === 'string' ? input : input && input.url;
      if (isBlocked(u)) return Promise.reject(new TypeError('Failed to fetch'));
      return _fetch.apply(this, arguments);
    };
  }
  const _open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (isBlocked(url)) url = 'about:blank';
    return _open.call(this, method, url, ...rest);
  };
  const _beacon = navigator.sendBeacon;
  if (_beacon) {
    navigator.sendBeacon = function (url) {
      return isBlocked(url) ? true : _beacon.apply(this, arguments);
    };
  }

  // script / img / iframe created from JS
  const guardSetter = (proto, prop) => {
    const d = Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.set) return;
    Object.defineProperty(proto, prop, {
      ...d,
      set(v) { if (!isBlocked(v)) d.set.call(this, v); },
    });
  };
  guardSetter(HTMLScriptElement.prototype, 'src');
  guardSetter(HTMLImageElement.prototype, 'src');
  guardSetter(HTMLIFrameElement.prototype, 'src');
  const _setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    const n = String(name).toLowerCase();
    if ((n === 'src' || n === 'srcset') && isBlocked(value)) return;
    return _setAttr.call(this, name, value);
  };

  // elements that arrive through the HTML parser
  const hit = (el) => el.src && isBlocked(el.src) && el.remove();
  const sweep = (node) => {
    if (node.nodeType !== 1) return;
    const tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'IFRAME' || tag === 'IMG') hit(node);
    if (node.firstElementChild) node.querySelectorAll('script[src],iframe[src],img[src]').forEach(hit);
  };
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(sweep);
  }).observe(document, { childList: true, subtree: true });

  // hide empty ad slots
  const css = [
    'ins.adsbygoogle', '.adsbygoogle', '[id^="google_ads_"]', '[id^="div-gpt-ad"]',
    '[class*="ad-slot"]', '[class*="advert"]:not(body):not(html)', 'iframe[src*="doubleclick"]',
    'iframe[src*="googlesyndication"]', '[data-ad-slot]', '[data-google-query-id]',
  ].join(',') + '{display:none!important}';
  const addCss = () => {
    const s = document.createElement('style');
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  };
  if (document.documentElement) addCss();
  else document.addEventListener('DOMContentLoaded', addCss, { once: true });
})();

// Find in page (Ctrl+F). Called by Rust with window.__qFind(). The bar lives in a shadow root,
// so the page's own CSS cannot touch it. It fades in and out and follows the system light or dark theme.
(() => {
  if (window.__qFindInit) return;
  Object.defineProperty(window, '__qFindInit', { value: true });

  const THEMES = {
    dark: { bg: '#2a2826', fg: '#f1eeea', mut: '#8f8b86', line: 'rgba(255,255,255,.08)', hover: '#383533', shadow: 'rgba(0,0,0,.35)', miss: '#d1776f' },
    light: { bg: '#fbfaf8', fg: '#1d1c1b', mut: '#6f6a65', line: 'rgba(0,0,0,.10)', hover: '#ecE9e5', shadow: 'rgba(0,0,0,.14)', miss: '#b8443b' },
  };
  // The bar follows Quill's own theme, passed in by Rust through __qFind(theme). Quill is dark only for now.
  let theme = 'dark';
  let host = null, root = null, input = null, bar = null, cnt = null, timer = 0, open = false;
  const HL = 'quill-find';
  const MAX_MATCHES = 2000;

  // Every match of q in the page's visible text, as Ranges. Matching is case-insensitive.
  function matchRanges(q) {
    const out = [];
    if (!q || !document.body) return out;
    const needle = q.toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && !/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(n.parentElement.tagName)
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    let node;
    while ((node = walker.nextNode()) && out.length < MAX_MATCHES) {
      const text = node.nodeValue.toLowerCase();
      let i = 0;
      while ((i = text.indexOf(needle, i)) !== -1 && out.length < MAX_MATCHES) {
        const r = document.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + needle.length);
        out.push(r);
        i += needle.length;
      }
    }
    return out;
  }
  // Highlights all matches and returns how many there are.
  function highlightAll(q) {
    if (!window.CSS || !CSS.highlights) return 0;
    const rs = matchRanges(q);
    if (rs.length) CSS.highlights.set(HL, new Highlight(...rs));
    else CSS.highlights.delete(HL);
    return rs.length;
  }
  function clearHighlights() {
    if (window.CSS && CSS.highlights) CSS.highlights.delete(HL);
    if (cnt) cnt.textContent = '';
  }

  const css = (t) => `
    :host { all: initial; }
    .bar {
      position: fixed; top: 12px; right: 16px; z-index: 2147483647;
      width: 340px; height: 44px; box-sizing: border-box;
      display: flex; align-items: center; gap: 8px; padding: 0 6px 0 16px;
      border-radius: 99px; background: ${t.bg}; color: ${t.fg};
      border: 1px solid ${t.line}; box-shadow: 0 8px 24px ${t.shadow};
      font: 15px/1 "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
      opacity: 0; transform: translateY(-6px) scale(.98);
      transition: opacity 160ms ease, transform 180ms cubic-bezier(.2,.7,.2,1);
      pointer-events: none;
    }
    .bar.open { opacity: 1; transform: none; pointer-events: auto; }
    .bar.still { transition: none; }
    .ic { width: 16px; height: 16px; flex: none; fill: none; stroke: ${t.mut}; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    input {
      flex: 1; min-width: 0; background: none; border: 0; outline: none; padding: 0;
      color: ${t.fg}; font: inherit; caret-color: ${t.fg};
    }
    input::placeholder { color: ${t.mut}; }
    .cnt { font-size: 12px; color: ${t.mut}; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .bar.miss input { color: ${t.miss}; }
    .btns { display: flex; gap: 2px; }
    button {
      width: 30px; height: 30px; border-radius: 50%; border: 0; padding: 0; cursor: pointer;
      background: none; display: grid; place-items: center; transition: background 120ms ease;
    }
    button:hover { background: ${t.hover}; }
    button:focus-visible { outline: 2px solid ${t.mut}; outline-offset: -2px; }
    button svg { width: 14px; height: 14px; fill: none; stroke: ${t.fg}; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    @media (prefers-reduced-motion: reduce) {
      .bar, button { transition: none !important; }
    }`;

  const svg = (d, cls) => `<svg class="${cls || ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

  function build() {
    host = document.createElement('div');
    host.setAttribute('data-quill-find', '');
    // Keys typed in the bar must not reach the page's own shortcuts.
    for (const ev of ['keydown', 'keyup', 'keypress']) host.addEventListener(ev, (e) => e.stopPropagation());
    root = host.attachShadow({ mode: 'closed' });
    const t = THEMES[theme];
    root.innerHTML = `<style>${css(t)}</style>
      <div class="bar" role="search">
        ${svg('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M20 20l-4-4', 'ic')}
        <input type="text" placeholder="Find in page" aria-label="Find in page" autocomplete="off" spellcheck="false">
        <span class="cnt" aria-live="polite"></span>
        <div class="btns">
          <button type="button" data-a="prev" aria-label="Previous match" title="Previous (Shift+Enter)">${svg('M6 15l6-6 6 6')}</button>
          <button type="button" data-a="next" aria-label="Next match" title="Next (Enter)">${svg('M6 9l6 6 6-6')}</button>
          <button type="button" data-a="close" aria-label="Close find" title="Close (Esc)">${svg('M6 6l12 12M18 6L6 18')}</button>
        </div>
      </div>`;
    bar = root.querySelector('.bar');
    input = root.querySelector('input');
    cnt = root.querySelector('.cnt');
    // Every match on the page gets this highlight (CSS Custom Highlight API, where WebView2 has it).
    if (!document.getElementById('quill-find-hl')) {
      const st = document.createElement('style');
      st.id = 'quill-find-hl';
      st.textContent = '::highlight(quill-find) { background-color: rgba(255, 214, 102, .4); color: inherit; }';
      (document.head || document.documentElement).appendChild(st);
    }
    input.addEventListener('input', () => search(false));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); search(e.shiftKey); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    root.querySelector('[data-a=prev]').addEventListener('click', () => search(true));
    root.querySelector('[data-a=next]').addEventListener('click', () => search(false));
    root.querySelector('[data-a=close]').addEventListener('click', close);
    document.documentElement.appendChild(host);
  }

  function retheme() {
    if (root) root.querySelector('style').textContent = css(THEMES[theme]);
  }

  // window.find returns false when nothing matches; the input turns to the miss colour so the user sees it.
  function search(backwards) {
    const q = input.value;
    if (!q) { getSelection().removeAllRanges(); bar.classList.remove('miss'); clearHighlights(); return; }
    const found = window.find(q, false, backwards, true, false, false, false);
    bar.classList.toggle('miss', !found);
    const n = highlightAll(q);
    cnt.textContent = n ? n + (n === 1 ? ' match' : ' matches') : '';
  }

  function show() {
    if (!host) build();
    clearTimeout(timer);
    open = true;
    // Opening again while the bar is still there: keep the text and select it.
    bar.classList.add('open');
    requestAnimationFrame(() => { input.focus(); input.select(); });
  }

  function close() {
    if (!open) return;
    open = false;
    bar.classList.remove('open');
    getSelection().removeAllRanges();
    bar.classList.remove('miss');
    clearHighlights();
    input.blur();
    // Nothing to hide after the fade; the bar stays invisible and does not take clicks.
  }

  // Called from Rust on Ctrl+F. Opens the bar, or focuses it again if it is already open.
  window.__qFind = (name) => {
    if (name === 'light' || name === 'dark') { theme = name; retheme(); }
    if (open) { input.focus(); input.select(); return; }
    show();
  };
})();
