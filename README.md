# Quill

A minimal, light browser for **macOS, Windows and Linux**, made with [Tauri 2](https://tauri.app).
It uses each system's own webview (WebKit on macOS, WebView2 on Windows, WebKitGTK on Linux), so the app is a few MB.

> **Status:** early. The code has not been compiled on every platform yet; if a build fails, open an issue with the log.

## Platforms

| Platform | Support | Notes |
| --- | --- | --- |
| macOS 14+ | Supported | Menu bar and `⌘` shortcuts, overlay title bar, isolated space profiles |
| Windows 10/11 | Supported | `Ctrl` shortcuts, no menu bar, native title bar, isolated space profiles (WebView2 runtime needed; preinstalled on Windows 11) |
| Linux | Supported (X11) | Menu bar, per-space data folders. Embedded tab webviews need X11; on Wayland run under XWayland (`GDK_BACKEND=x11`) |

## Features
- Vertical tab sidebar that auto-hides (hover the left edge to peek; `⌘\` / `Ctrl+\` to toggle)
- Command bar: new tab (`⌘T` / `Ctrl+T`), edit address (`⌘L` / `Ctrl+L`); searches open tabs, bookmarks and history
- Spaces: separate tab groups with isolated cookies and storage
- Bookmarks (`⌘D` / `Ctrl+D`) and local history, stored as JSON in the app data folder
- Best-effort ad/tracker blocking (JS-level, see `src-tauri/src/inject.js`)
- Tabs load lazily, and background tabs sleep after 10 idle minutes (configurable): the page is unloaded to free memory and reloads when you click it. Pages playing audio or holding unsaved form input are not exempt, so set it to "never" if that bites
- No telemetry

## Build and run

Every platform needs Rust, Node 18+ and Python 3, plus the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS. Then:

```sh
git clone https://github.com/Blancedex/nib quill
cd quill
npm install
python3 tools/make_icon.py   # one-off: makes app-icon.png (or supply your own 1024px PNG)
npm run icons
npm run dev                  # run in development
npm run build                # release bundle
```

On Windows use `python` instead of `python3`.

### macOS
Xcode command line tools (`xcode-select --install`). Needs macOS 14 or later for isolated space profiles.

### Windows
Rust with the MSVC toolchain, Visual Studio Build Tools with the "Desktop development with C++" workload, and the WebView2 runtime.

There is no menu bar. Shortcuts use `Ctrl` and are registered system-wide only while Quill is focused (`src-tauri/src/keys.rs`), because WebView2 swallows keys when a page has focus.

### Linux
Install the WebKitGTK and GTK development packages (Debian/Ubuntu: `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev`). Run under X11 or XWayland.

### No local toolchain?
Once `.github/workflows/build.yml` is in the repo, every push builds installers in GitHub Actions. Open the **Actions** tab, pick the latest run, and download `quill-windows-latest` (`.exe` / `.msi`) or `quill-macos-latest` (`.dmg`).

## Layout

| Path | What it is |
| --- | --- |
| `src-tauri/src/main.rs` | window, menu, command registration |
| `src-tauri/src/keys.rs` | Windows-only keyboard shortcuts |
| `src-tauri/src/browser.rs` | tab webviews, layout, spaces, sleeping tabs, command bar, IPC commands |
| `src-tauri/src/model.rs` | state, persistence, URL-or-search resolution |
| `src-tauri/src/inject.js` | ad/tracker blocker injected into pages |
| `src/` | sidebar and command-bar UI (plain HTML/CSS/JS, no bundler) |

## Notes
- Page tabs are remote webviews with no Tauri IPC. Only the sidebar and command bar can call commands.
- Per-space profiles: macOS and Windows use `profile_identifier`; Linux uses a data directory per space.
- Not done yet: find-in-page, tab drag-reorder, native content blocking (`WKContentRuleList`), deleting a space's stored data, Chrome extensions.
- No platform has been run end to end yet. Windows and Linux have had less attention than macOS, so expect rough edges there.
