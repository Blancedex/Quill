# Quill

A minimal, light browser for **Windows**, made with [Tauri 2](https://tauri.app).
It runs on WebView2 (the Chromium engine that ships with Windows 11 and Edge), so the app itself is a few MB.

> **Status:** early. It builds in CI, but it has had little real-world testing. Open an issue with details if something breaks.

## Features
- Vertical tab sidebar that auto-hides (hover the left edge to peek, `Ctrl+\` to toggle)
- Command bar: new tab (`Ctrl+T`), edit address (`Ctrl+L`); searches open tabs, bookmarks and history
- Spaces: separate tab groups with isolated cookies and storage (one WebView2 profile each)
- Bookmarks (`Ctrl+D`) and local history, stored as JSON in the app data folder
- Best-effort ad/tracker blocking (JS-level, see `src-tauri/src/inject.js`)
- Tabs load lazily, and background tabs sleep after 10 idle minutes (configurable): the page is unloaded to free memory and reloads when you click it. Pages playing audio or holding unsaved form input are not exempt, so set it to "never" if that bites
- No telemetry

## Shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+T` | New tab |
| `Ctrl+L` | Edit address |
| `Ctrl+W` | Close tab |
| `Ctrl+D` | Bookmark page |
| `Ctrl+R` | Reload |
| `Ctrl+[` / `Ctrl+]` | Back / forward |
| `Ctrl+\` | Toggle sidebar |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / reset |
| `Ctrl+Alt+←/→` | Previous / next tab |
| `Ctrl+Alt+↑/↓` | Previous / next space |

There is no menu bar. Shortcuts are registered system-wide only while Quill is focused (`src-tauri/src/keys.rs`), because WebView2 swallows keys when a page has focus.

## Build and run

You need Windows 10/11, Rust (MSVC toolchain), Node 18+, Python 3, and Visual Studio Build Tools with the "Desktop development with C++" workload. WebView2 comes with Windows 11; on Windows 10 install the [Evergreen runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

```
git clone https://github.com/Blancedex/Quill
cd Quill
npm install
python tools/make_icon.py
npm run icons
npm run dev
npm run build
```

`npm run build` makes the installers in `src-tauri/target/release/bundle/`.

### No local toolchain?
Every push builds the installers in GitHub Actions. Open the **Actions** tab, pick the latest run, and download the `quill-windows` artifact (`.exe` / `.msi`).

## Layout

| Path | What it is |
| --- | --- |
| `src-tauri/src/main.rs` | window setup, command registration |
| `src-tauri/src/keys.rs` | keyboard shortcuts |
| `src-tauri/src/browser.rs` | tab webviews, layout, spaces, sleeping tabs, command bar, IPC commands |
| `src-tauri/src/model.rs` | state, persistence, URL-or-search resolution |
| `src-tauri/src/inject.js` | ad/tracker blocker injected into pages |
| `src/` | sidebar and command-bar UI (plain HTML/CSS/JS, no bundler) |

## Notes
- Page tabs are remote webviews with no Tauri IPC. Only the sidebar and command bar can call commands.
- Not done yet: find-in-page, tab drag-reorder, request-level content blocking, deleting a space's stored data, Chrome extensions.
