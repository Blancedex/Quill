// Command bar: open by Cmd+T (new tab) or Cmd+L (edit current tab's address).
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
const input = document.getElementById('q');
const box = document.getElementById('results');

let mode = 'new';
let dirty = false;
let items = [];
let sel = 0; // 0 = what you typed, 1.. = suggestions
let ready = false;
let seq = 0;
let lastH = 0;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render() {
  box.replaceChildren();
  const typed = input.value.trim();
  const rows = [];
  if (typed && dirty) rows.push({ typed: true });
  if (!dirty && typed) rows.push({ typed: true });
  items.forEach((it) => rows.push(it));
  if (sel >= rows.length) sel = Math.max(0, rows.length - 1);
  rows.forEach((r, i) => {
    const d = el('div', 'res' + (i === sel ? ' sel' : ''));
    if (r.typed) {
      d.appendChild(el('span', 't', mode === 'new' ? 'Open or search' : 'Go or search'));
      d.appendChild(el('span', 'u', typed));
    } else {
      d.appendChild(el('span', 't', r.title || r.url));
      d.appendChild(el('span', 'u', r.url));
      d.appendChild(el('span', 'k', r.kind === 'tab' ? 'Switch to tab' : r.kind));
    }
    d.addEventListener('mousemove', () => { if (sel !== i) { sel = i; render(); } });
    d.addEventListener('click', () => choose(r));
    box.appendChild(d);
  });
  const h = 58 + (rows.length ? rows.length * 40 + 12 : 0);
  if (h !== lastH) { lastH = h; invoke('palette_resize', { height: h }); }
}

function currentRows() {
  const typed = input.value.trim();
  const rows = [];
  if (typed) rows.push({ typed: true });
  return rows.concat(items);
}

function choose(r) {
  if (!r) return;
  if (r.typed) invoke('palette_submit', { input: input.value, mode });
  else invoke('palette_open', { url: r.url, tabId: r.tab_id == null ? null : r.tab_id, mode });
}

async function refresh() {
  const my = ++seq;
  const res = await invoke('palette_query', { q: dirty ? input.value : '' });
  if (my !== seq) return;
  items = res;
  render();
}

input.addEventListener('input', () => { dirty = true; sel = 0; refresh(); });
input.addEventListener('keydown', (e) => {
  const rows = currentRows();
  if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, rows.length - 1); render(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); render(); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(rows[sel] || { typed: true }); }
  else if (e.key === 'Escape') { e.preventDefault(); invoke('palette_close'); }
});

// Clicking the page behind the bar takes focus away: close, like any popover.
window.addEventListener('blur', () => { if (ready) invoke('palette_close'); });

(async () => {
  const init = await invoke('palette_init');
  mode = init.mode;
  input.value = init.prefill;
  input.focus();
  input.select();
  await refresh();
  setTimeout(() => { ready = true; }, 400);
})();
