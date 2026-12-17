# Quill

A minimal, light browser for macOS (also builds on Windows/Linux) made with [Tauri 2](https://tauri.app).
It uses the system webview (WebKit on macOS), so the app is a few MB.

> **Status:** early. The code has not been compiled on every platform yet; if a build fails, open an issue with the log.

**Features**
- Vertical tab sidebar that auto-hides (hover the left edge to peek, `⌘\` to toggle)
- Command bar: `⌘T` new tab, `⌘L` edit address; searches open tabs, bookmarks and history
- Spaces: separate tab groups with isolated cookies and storage (macOS 14+ / Windows)
- Bookmarks (`⌘D`) and local history, stored as JSON in the app data folder
- Best-effort ad/tracker blocking (JS-level, see `src-tauri/src/inject.js`)
- Tabs load lazily, and background tabs sleep after 10 idle minutes (configurable): the page is unloaded to free memory and reloads when you click it. Pages playing audio or holding unsaved form input are not exempt, so set it to "never" if that bites
- No telemetry

## Windows

Prerequisites: Rust (MSVC toolchain), Node 18+, Python 3, Visual Studio Build Tools with the "Desktop development with C++" workload, and the WebView2 runtime (preinstalled on Windows 11).

```
git clone https://github.com/Blancedex/nib quill
cd quill
npm install
python tools/make_icon.py
npm run icons
npm run dev
```

No local toolchain? Every push builds an installer in GitHub Actions: open the **Actions** tab, pick the latest run, and download the `quill-windows-latest` artifact (`.exe` / `.msi`). Mac builds appear as `quill-macos-latest`.

Windows differences: there is no menu bar. Shortcuts are `Ctrl` instead of `⌘`, registered system-wide only while Quill is focused (`src-tauri/src/keys.rs`), because WebView2 swallows keys when a page has focus. The native title bar is kept.

## Run (macOS / Linux)

Prerequisites: Rust, Node 18+, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
git clone https://github.com/Blancedex/nib quill && cd quill
npm install
python3 tools/make_icon.py && npm run icons   # one-off: generate app icons (or use your own 1024px PNG)
npm run dev
npm run build                                 # release bundle
```

## Layout

| Path | What it is |
| --- | --- |
| `src-tauri/src/main.rs` | window, menu and shortcuts, command registration |
| `src-tauri/src/keys.rs` | Windows-only keyboard shortcuts |
| `src-tauri/src/browser.rs` | tab webviews, layout, spaces, command bar, IPC commands |
| `src-tauri/src/model.rs` | state, persistence, URL-or-search resolution |
| `src-tauri/src/inject.js` | ad/tracker blocker injected into pages |
| `src/` | sidebar and command-bar UI (plain HTML/CSS/JS, no bundler) |

## Notes
- Page tabs are remote webviews with no Tauri IPC. Only the sidebar and command bar can call commands.
- Per-space profiles: macOS and Windows use `profile_identifier`; Linux uses a data directory per space.
- Not done yet: find-in-page, tab drag-reorder, native content blocking (`WKContentRuleList`), deleting a space's stored data, Chrome extensions.
