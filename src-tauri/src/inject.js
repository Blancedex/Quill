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
    try {
      let h = new URL(String(raw), location.href).hostname;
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
  const sweep = (node) => {
    if (node.nodeType !== 1) return;
    const hit = (el) => el.src && isBlocked(el.src) && el.remove();
    if (node.matches && node.matches('script[src],iframe[src],img[src]')) hit(node);
    if (node.querySelectorAll) node.querySelectorAll('script[src],iframe[src],img[src]').forEach(hit);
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
