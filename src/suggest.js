// Address suggestions popup. The strip owns the input and the selection; this window only draws
// what it is sent and reports clicks. Titles and URLs are untrusted: textContent only.
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const dd = document.getElementById('dd');

function draw(p) {
  dd.replaceChildren();
  (p.rows || []).forEach((r, i) => {
    const d = document.createElement('div');
    d.className = 'r' + (i === p.sel ? ' sel' : '');
    const t = document.createElement('span');
    t.className = 't';
    const u = document.createElement('span');
    u.className = 'u';
    const k = document.createElement('span');
    k.className = 'k';
    if (r.typed) {
      t.textContent = r.label;
      u.textContent = r.text;
      k.textContent = 'Enter';
    } else {
      t.textContent = r.title || r.url;
      u.textContent = r.url;
      k.textContent = r.tag;
    }
    d.append(t, u, k);
    // mousedown, not click: the window takes focus away from the strip as soon as it is pressed.
    d.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (r.typed) invoke('palette_submit', { input: r.text, mode: 'current' });
      else invoke('palette_open', { url: r.url, tabId: r.tab_id == null ? null : r.tab_id, mode: 'current' });
      invoke('cmd_suggest_hide');
    });
    dd.appendChild(d);
  });
}
T.event.listen('suggest', (e) => draw(e.payload));
