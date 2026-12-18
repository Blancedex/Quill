//! Tabs are child webviews of one window. The sidebar and the command bar are
//! Quill's own webviews (local files, with IPC). Page tabs are remote webviews
//! with no IPC at all. A Home tab is also a local webview (home.html).

use crate::model::*;
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Rect, Size, Url, Webview,
    WebviewUrl, Window,
};

const INIT_JS: &str = include_str!("inject.js");

/// New webviews start white by default, which shows as a flash before the page paints.
/// Page and Home webviews start in Home's near-black, the command bar in the sidebar grey.
const PAGE_BG: Color = Color(13, 12, 11, 255);
const PALETTE_BG: Color = Color(28, 28, 30, 255);

// ---------- helpers ----------

fn with<R>(app: &AppHandle, f: impl FnOnce(&mut Model) -> R) -> R {
    let state = app.state::<AppState>();
    let mut guard = state.0.lock().unwrap();
    f(&mut guard)
}

pub fn bg<F: FnOnce(AppHandle) + Send + 'static>(app: &AppHandle, f: F) {
    let a = app.clone();
    std::thread::spawn(move || f(a));
}

pub fn push_state(app: &AppHandle) {
    let snap = with(app, |m| m.snapshot());
    let _ = app.emit("state", snap);
}

fn win_size(app: &AppHandle) -> Option<(Window, f64, f64)> {
    let w = app.get_window("main")?;
    let sf = w.scale_factor().ok()?;
    let s = w.inner_size().ok()?.to_logical::<f64>(sf);
    Some((w, s.width, s.height))
}

fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
    Rect {
        position: Position::Logical(LogicalPosition::new(x, y)),
        size: Size::Logical(LogicalSize::new(w.max(1.0), h.max(1.0))),
    }
}

fn side_width(app: &AppHandle) -> f64 {
    if with(app, |m| m.data.pinned) { SIDEBAR_W } else { EDGE_W }
}

fn tab_label(id: u64) -> String {
    format!("tab-{id}")
}

// ---------- layout ----------

/// Put every webview where it belongs. Only the active tab is shown.
pub fn layout(app: &AppHandle) {
    let Some((win, w, h)) = win_size(app) else { return };
    let side = side_width(app);
    let active = with(app, |m| m.active_tab_id()).map(tab_label);
    // Below the top strip, and short of the bottom/right resize edges.
    let body_h = (h - STRIP_H - RESIZE_W).max(1.0);
    if let Some(st) = app.get_webview("strip") {
        let _ = st.set_bounds(rect(0.0, 0.0, w, STRIP_H));
    }
    if let Some(sb) = app.get_webview("sidebar") {
        let _ = sb.set_bounds(rect(0.0, STRIP_H, side, body_h));
    }
    if let Some(pk) = app.get_webview("peek") {
        let _ = pk.set_bounds(rect(0.0, STRIP_H, SIDEBAR_W, body_h));
    }
    if let Some(e) = app.get_webview("edge-l") {
        let _ = e.set_bounds(rect(0.0, STRIP_H, RESIZE_W, body_h));
    }
    if let Some(e) = app.get_webview("edge-r") {
        let _ = e.set_bounds(rect(w - RESIZE_W, STRIP_H, RESIZE_W, body_h));
    }
    if let Some(e) = app.get_webview("edge-b") {
        let _ = e.set_bounds(rect(0.0, h - RESIZE_W, w, RESIZE_W));
    }
    for wv in win.webviews() {
        let label = wv.label().to_string();
        if label.starts_with("tab-") {
            if Some(&label) == active.as_ref() {
                let _ = wv.set_bounds(rect(side, STRIP_H, w - side - RESIZE_W, body_h));
                let _ = wv.show();
            } else {
                let _ = wv.hide();
            }
        }
    }
    if let Some(p) = app.get_webview("palette") {
        let pw = (w - 40.0).min(640.0);
        let ph = with(app, |m| m.palette_h);
        let _ = p.set_bounds(rect((w - pw) / 2.0, 64.0, pw, ph));
    }
}

/// Make sure the active tab has a webview (tabs load lazily), then lay out and refresh the UI.
pub fn sync(app: &AppHandle) {
    let active = with(app, |m| m.active_tab_with_space());
    if let Some((tab, space_id)) = &active {
        if app.get_webview(&tab_label(tab.id)).is_none() {
            if let Err(e) = create_tab_webview(app, tab, space_id) {
                eprintln!("quill: could not create tab webview: {e}");
            }
        }
    }
    layout(app);
    if let Some((tab, _)) = active {
        if let Some(wv) = app.get_webview(&tab_label(tab.id)) {
            with(app, |m| {
                m.awake.insert(tab.id);
                m.last_active.insert(tab.id, Instant::now());
            });
            let z = with(app, |m| m.zoom);
            let _ = wv.set_zoom(z);
            if app.get_webview("palette").is_none() {
                let _ = wv.set_focus();
            }
        }
    }
    push_state(app);
}

pub fn boot(app: &AppHandle) {
    let empty = with(app, |m| m.space().tabs.is_empty());
    if empty {
        open_tab(app, HOME_URL.to_string());
    } else {
        sync(app);
    }
}

// ---------- tab webviews ----------

fn allow_nav(u: &Url) -> bool {
    matches!(u.scheme(), "http" | "https" | "about" | "blob" | "data")
        && !u.host_str().map(is_ad_host).unwrap_or(false)
}

fn is_ad_host(host: &str) -> bool {
    const HOSTS: [&str; 8] = [
        "doubleclick.net", "googlesyndication.com", "googleadservices.com", "adnxs.com",
        "adsrvr.org", "taboola.com", "outbrain.com", "amazon-adsystem.com",
    ];
    HOSTS.iter().any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

fn create_tab_webview(app: &AppHandle, tab: &Tab, space_id: &str) -> tauri::Result<Webview> {
    let window = app.get_window("main").ok_or(tauri::Error::WindowNotFound)?;
    let (_, w, h) = win_size(app).unwrap_or((window.clone(), 1200.0, 800.0));
    let side = side_width(app);

    // Home is one of Quill's own pages: a local webview with IPC, no page scripts, no profile.
    if tab.url == HOME_URL {
        let builder = WebviewBuilder::new(tab_label(tab.id), WebviewUrl::App("home.html".into()))
            .background_color(PAGE_BG);
        return window.add_child(
        builder,
        LogicalPosition::new(side, STRIP_H),
        LogicalSize::new((w - side - RESIZE_W).max(1.0), (h - STRIP_H - RESIZE_W).max(1.0)),
    );
    }

    let url: Url = tab
        .url
        .parse()
        .unwrap_or_else(|_| "about:blank".parse().expect("valid url"));
    let id = tab.id;
    let (a_load, a_title, a_new, a_dl) = (app.clone(), app.clone(), app.clone(), app.clone());

    let builder = WebviewBuilder::new(tab_label(id), WebviewUrl::External(url))
        .background_color(PAGE_BG)
        .initialization_script(INIT_JS)
        .on_navigation(|u| allow_nav(u))
        .on_page_load(move |_wv, payload| {
            let url = payload.url().to_string();
            let finished = matches!(payload.event(), PageLoadEvent::Finished);
            on_load(&a_load, id, url, finished);
        })
        .on_document_title_changed(move |_wv, title| on_title(&a_title, id, title))
        .on_new_window(move |url, _features| {
            let s = url.to_string();
            bg(&a_new, move |a| open_tab(&a, s));
            NewWindowResponse::Deny
        })
        .on_download(move |_wv, event| {
            if let DownloadEvent::Requested { destination, .. } = event {
                let name = destination.file_name().map(|n| n.to_owned());
                if let (Some(name), Ok(dir)) = (name, a_dl.path().download_dir()) {
                    *destination = dir.join(name);
                }
            }
            true
        });

    // One isolated cookie/storage profile (WebView2 profile) per space.
    let builder = builder.profile_identifier(
        uuid::Uuid::parse_str(space_id).map(|u| *u.as_bytes()).unwrap_or([0u8; 16]),
    );

    window.add_child(
        builder,
        LogicalPosition::new(side, STRIP_H),
        LogicalSize::new((w - side - RESIZE_W).max(1.0), (h - STRIP_H - RESIZE_W).max(1.0)),
    )
}

fn on_load(app: &AppHandle, id: u64, url: String, finished: bool) {
    with(app, |m| {
        let mut hist = None;
        if let Some(t) = m.find_tab_mut(id) {
            if url != "about:blank" {
                t.url = url.clone();
            }
            t.loading = !finished;
            if finished {
                hist = Some(t.title.clone());
            }
        }
        if let Some(title) = hist {
            if url.starts_with("http") {
                m.add_history(&url, &title);
                m.save_history();
            }
            m.save();
        }
    });
    push_state(app);
}

fn on_title(app: &AppHandle, id: u64, title: String) {
    with(app, |m| {
        let mut url = None;
        if let Some(t) = m.find_tab_mut(id) {
            if !title.trim().is_empty() {
                t.title = title.clone();
            }
            url = Some(t.url.clone());
        }
        if let Some(u) = url {
            if let Some(h) = m.history.iter_mut().find(|h| h.url == u) {
                h.title = title;
            }
        }
    });
    push_state(app);
}

// ---------- tab operations ----------

pub fn open_tab(app: &AppHandle, url: String) {
    with(app, |m| {
        let id = m.new_id();
        let is_home = url == HOME_URL;
        let title = if is_home { "New Tab".to_string() } else { host_of(&url) };
        let sp = m.space_mut();
        sp.tabs.push(Tab { id, url, title, loading: !is_home });
        sp.active = Some(id);
        m.save();
    });
    sync(app);
}

pub fn activate_tab(app: &AppHandle, id: u64) {
    with(app, |m| {
        let sp = m.space_mut();
        if sp.tabs.iter().any(|t| t.id == id) {
            sp.active = Some(id);
        }
        m.save();
    });
    sync(app);
}

pub fn close_tab(app: &AppHandle, id: u64) {
    let empty = with(app, |m| {
        let sp = m.space_mut();
        if let Some(i) = sp.tabs.iter().position(|t| t.id == id) {
            sp.tabs.remove(i);
            if sp.active == Some(id) {
                let next = sp
                    .tabs
                    .get(i)
                    .or_else(|| i.checked_sub(1).and_then(|j| sp.tabs.get(j)))
                    .map(|t| t.id);
                sp.active = next;
            }
        }
        let empty = sp.tabs.is_empty();
        m.save();
        empty
    });
    with(app, |m| {
        m.awake.remove(&id);
        m.last_active.remove(&id);
    });
    if let Some(wv) = app.get_webview(&tab_label(id)) {
        let _ = wv.hide();
        let _ = wv.close();
    }
    sync(app);
    if empty {
        // Never leave a blank window behind: fall back to the Home page.
        open_tab(app, HOME_URL.to_string());
    }
}

pub fn close_active_tab(app: &AppHandle) {
    if let Some(id) = with(app, |m| m.active_tab_id()) {
        close_tab(app, id);
    }
}

pub fn cycle_tab(app: &AppHandle, delta: isize) {
    let target = with(app, |m| {
        let sp = m.space();
        let n = sp.tabs.len() as isize;
        let cur = sp.tabs.iter().position(|t| Some(t.id) == sp.active)? as isize;
        if n == 0 {
            return None;
        }
        sp.tabs.get((cur + delta).rem_euclid(n) as usize).map(|t| t.id)
    });
    if let Some(id) = target {
        activate_tab(app, id);
    }
}

pub fn navigate_current(app: &AppHandle, url: Url) {
    let active = with(app, |m| m.active_tab_with_space());
    match active {
        Some((tab, _)) if tab.url == HOME_URL => leave_home(app, tab.id, url.to_string()),
        Some((tab, _)) => match app.get_webview(&tab_label(tab.id)) {
            Some(wv) => {
                let _ = wv.navigate(url);
            }
            None => open_tab(app, url.to_string()),
        },
        None => open_tab(app, url.to_string()),
    }
}

/// The Home tab becomes a normal web tab. It gets a fresh id (and so a fresh webview with
/// the page scripts and space profile) because a local Home webview must never load a website.
fn leave_home(app: &AppHandle, old: u64, url: String) {
    with(app, |m| {
        let new_id = m.new_id();
        let title = host_of(&url);
        if let Some(t) = m.find_tab_mut(old) {
            t.id = new_id;
            t.url = url;
            t.title = title;
            t.loading = true;
        }
        let sp = m.space_mut();
        if sp.active == Some(old) {
            sp.active = Some(new_id);
        }
        m.awake.remove(&old);
        m.last_active.remove(&old);
        m.save();
    });
    // Create and show the new page first, then drop the old Home webview, so there is
    // never a moment with nothing on screen.
    sync(app);
    if let Some(wv) = app.get_webview(&tab_label(old)) {
        let _ = wv.hide();
        let _ = wv.close();
    }
}

fn active_webview(app: &AppHandle) -> Option<Webview> {
    with(app, |m| m.active_tab_id()).and_then(|id| app.get_webview(&tab_label(id)))
}

pub fn go_back(app: &AppHandle) {
    if let Some(wv) = active_webview(app) {
        let _ = wv.eval("history.back()");
    }
}

pub fn go_forward(app: &AppHandle) {
    if let Some(wv) = active_webview(app) {
        let _ = wv.eval("history.forward()");
    }
}

pub fn reload(app: &AppHandle) {
    if let Some(wv) = active_webview(app) {
        let _ = wv.reload();
    }
}

pub fn zoom(app: &AppHandle, delta: f64) {
    let z = with(app, |m| {
        m.zoom = if delta == 0.0 { 1.0 } else { (m.zoom + delta).clamp(0.5, 3.0) };
        m.zoom
    });
    if let Some(wv) = active_webview(app) {
        let _ = wv.set_zoom(z);
    }
}

pub fn toggle_bookmark(app: &AppHandle) {
    with(app, |m| {
        if let Some((t, _)) = m.active_tab_with_space() {
            if t.url == HOME_URL {
                return; // the Home page is not a bookmark
            }
            if let Some(i) = m.data.bookmarks.iter().position(|b| b.url == t.url) {
                m.data.bookmarks.remove(i);
            } else {
                m.data.bookmarks.push(Bookmark { title: t.title, url: t.url });
            }
            m.save();
        }
    });
    push_state(app);
}

pub fn remove_bookmark(app: &AppHandle, url: &str) {
    with(app, |m| {
        m.data.bookmarks.retain(|b| b.url != url);
        m.save();
    });
    push_state(app);
}

/// Switch to a tab already showing this URL, otherwise open it in a new tab.
pub fn open_url(app: &AppHandle, url: String) {
    let existing = with(app, |m| m.space().tabs.iter().find(|t| t.url == url).map(|t| t.id));
    match existing {
        Some(id) => activate_tab(app, id),
        None => open_tab(app, url),
    }
}

// ---------- tab sleeping ----------

/// Unload background tabs that have been idle: the webview is closed (freeing its
/// memory) but the tab stays in the sidebar and reloads when it is selected again.
pub fn sleep_idle(app: &AppHandle) {
    let ids = with(app, |m| {
        let mins = m.data.sleep_minutes;
        if mins == 0 {
            return vec![];
        }
        m.tick(Duration::from_secs(mins * 60))
    });
    let mut slept = false;
    for id in ids {
        if with(app, |m| m.active_tab_id() == Some(id)) {
            continue; // the user just switched to it
        }
        if let Some(wv) = app.get_webview(&tab_label(id)) {
            // Single-page apps change URL without a page load, so remember the live one.
            if let Ok(u) = wv.url() {
                if u.scheme().starts_with("http") {
                    with(app, |m| {
                        if let Some(t) = m.find_tab_mut(id) {
                            t.url = u.to_string();
                        }
                    });
                }
            }
            let _ = wv.close();
        }
        with(app, |m| {
            m.awake.remove(&id);
        });
        slept = true;
    }
    if slept {
        with(app, |m| m.save());
        push_state(app);
    }
}

pub fn start_sleeper(app: &AppHandle) {
    bg(app, |a| loop {
        std::thread::sleep(Duration::from_secs(60));
        sleep_idle(&a);
    });
}

// ---------- spaces ----------

pub fn switch_space(app: &AppHandle, i: usize) {
    let empty = with(app, |m| {
        if i < m.data.spaces.len() {
            m.data.current = i;
            m.save();
        }
        m.space().tabs.is_empty()
    });
    if empty {
        open_tab(app, HOME_URL.to_string());
    } else {
        sync(app);
    }
}

pub fn cycle_space(app: &AppHandle, delta: isize) {
    let target = with(app, |m| {
        let n = m.data.spaces.len() as isize;
        (m.data.current as isize + delta).rem_euclid(n) as usize
    });
    switch_space(app, target);
}

pub fn add_space(app: &AppHandle, name: String) {
    with(app, |m| {
        let n = m.data.spaces.len();
        let name = if name.trim().is_empty() { format!("Space {}", n + 1) } else { name };
        m.data.spaces.push(Space {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            hue: ((215 + n * 67) % 360) as u16,
            tabs: vec![],
            active: None,
        });
        m.data.current = n;
        m.save();
    });
    open_tab(app, HOME_URL.to_string());
}

pub fn rename_space(app: &AppHandle, i: usize, name: String) {
    with(app, |m| {
        if let Some(s) = m.data.spaces.get_mut(i) {
            if !name.trim().is_empty() {
                s.name = name;
            }
        }
        m.save();
    });
    push_state(app);
}

pub fn delete_space(app: &AppHandle, i: usize) {
    let ids: Vec<u64> = with(app, |m| {
        if m.data.spaces.len() < 2 || i >= m.data.spaces.len() {
            return vec![];
        }
        let removed = m.data.spaces.remove(i);
        m.data.current = m.data.current.min(m.data.spaces.len() - 1);
        m.save();
        removed.tabs.iter().map(|t| t.id).collect()
    });
    for id in ids {
        if let Some(wv) = app.get_webview(&tab_label(id)) {
            let _ = wv.close();
        }
    }
    sync(app);
}

pub fn clear_space_data(app: &AppHandle) {
    if let Some(wv) = active_webview(app) {
        let _ = wv.clear_all_browsing_data();
    }
}

pub fn toggle_sidebar(app: &AppHandle) {
    with(app, |m| {
        m.data.pinned = !m.data.pinned;
        m.save();
    });
    if let Some(p) = app.get_webview("peek") {
        let _ = p.close();
    }
    layout(app);
    push_state(app);
}

/// Hover peek while the sidebar is hidden: a second sidebar webview on top of the page.
pub fn set_peek(app: &AppHandle, on: bool) {
    if !on {
        if let Some(p) = app.get_webview("peek") {
            let _ = p.close();
        }
        return;
    }
    if with(app, |m| m.data.pinned) || app.get_webview("peek").is_some() {
        return;
    }
    if let Some((win, _, h)) = win_size(app) {
        let b = WebviewBuilder::new("peek", WebviewUrl::App("index.html".into()));
        let _ = win.add_child(
            b,
            LogicalPosition::new(0.0, STRIP_H),
            LogicalSize::new(SIDEBAR_W, (h - STRIP_H - RESIZE_W).max(1.0)),
        );
    }
}

// ---------- command bar (address edit only; the URL strip replaces it later) ----------

pub fn open_palette(app: &AppHandle, mode: &str) {
    if app.get_webview("palette").is_some() {
        return;
    }
    let prefill = if mode == "current" {
        with(app, |m| {
            m.active_tab_with_space()
                .map(|(t, _)| if t.url == HOME_URL { String::new() } else { t.url })
                .unwrap_or_default()
        })
    } else {
        String::new()
    };
    let ph = with(app, |m| {
        m.palette = Some((mode.to_string(), prefill));
        m.palette_h = 72.0;
        m.palette_h
    });
    if let Some((win, w, _)) = win_size(app) {
        let pw = (w - 40.0).min(640.0);
        let b = WebviewBuilder::new("palette", WebviewUrl::App("palette.html".into()))
            .background_color(PALETTE_BG);
        if let Ok(wv) = win.add_child(b, LogicalPosition::new((w - pw) / 2.0, 64.0), LogicalSize::new(pw, ph)) {
            let _ = wv.set_focus();
        }
    }
}

pub fn close_palette(app: &AppHandle) {
    if let Some(p) = app.get_webview("palette") {
        let _ = p.close();
    }
    if let Some(wv) = active_webview(app) {
        let _ = wv.set_focus();
    }
}

// ---------- menu ----------

pub fn menu_action(app: &AppHandle, id: &str) {
    let id = id.to_string();
    bg(app, move |a| match id.as_str() {
        "new_tab" => open_tab(&a, HOME_URL.to_string()),
        "open_location" => open_palette(&a, "current"),
        "close_tab" => close_active_tab(&a),
        "bookmark" => toggle_bookmark(&a),
        "reload" => reload(&a),
        "back" => go_back(&a),
        "forward" => go_forward(&a),
        "toggle_sidebar" => toggle_sidebar(&a),
        "zoom_in" => zoom(&a, 0.1),
        "zoom_out" => zoom(&a, -0.1),
        "zoom_reset" => zoom(&a, 0.0),
        "next_tab" => cycle_tab(&a, 1),
        "prev_tab" => cycle_tab(&a, -1),
        "next_space" => cycle_space(&a, 1),
        "prev_space" => cycle_space(&a, -1),
        _ => {}
    });
}

// ---------- commands called by the sidebar, command bar and Home ----------

type State<'a> = tauri::State<'a, AppState>;

#[tauri::command]
pub fn get_state(state: State) -> Snapshot {
    state.0.lock().unwrap().snapshot()
}

#[tauri::command]
pub fn home_init(state: State) -> HomeInit {
    state.0.lock().unwrap().home_init()
}

/// Search box on Home: an address or a query, opened in this tab.
#[tauri::command]
pub async fn home_search(app: AppHandle, input: String) {
    let engine = with(&app, |m| m.data.engine.clone());
    if let Some(url) = resolve_input(&input, &engine) {
        navigate_current(&app, url);
    }
}

/// A suggestion picked on Home: switch to the open tab, or open the address in this tab.
#[tauri::command]
pub async fn home_open(app: AppHandle, url: String, tab_id: Option<u64>) {
    match tab_id {
        Some(id) => activate_tab(&app, id),
        None => {
            if let Ok(u) = url.parse::<Url>() {
                navigate_current(&app, u);
            }
        }
    }
}

#[tauri::command]
pub async fn cmd_set_home(app: AppHandle, settings: HomeSettings) {
    with(&app, |m| {
        m.data.home = settings;
        m.save();
    });
}

#[tauri::command]
pub fn palette_init(state: State) -> PaletteInit {
    let (mode, prefill) = state
        .0
        .lock()
        .unwrap()
        .palette
        .clone()
        .unwrap_or(("new".into(), String::new()));
    PaletteInit { mode, prefill }
}

#[tauri::command]
pub fn palette_query(state: State, q: String) -> Vec<Item> {
    state.0.lock().unwrap().palette_query(&q)
}

#[tauri::command]
pub async fn palette_submit(app: AppHandle, input: String, mode: String) {
    let engine = with(&app, |m| m.data.engine.clone());
    close_palette(&app);
    if let Some(url) = resolve_input(&input, &engine) {
        if mode == "new" {
            open_tab(&app, url.to_string());
        } else {
            navigate_current(&app, url);
        }
    }
}

#[tauri::command]
pub async fn palette_open(app: AppHandle, url: String, tab_id: Option<u64>, mode: String) {
    close_palette(&app);
    match tab_id {
        Some(id) => activate_tab(&app, id),
        None => match url.parse::<Url>() {
            Ok(u) if mode == "new" => open_tab(&app, u.to_string()),
            Ok(u) => navigate_current(&app, u),
            Err(_) => {}
        },
    }
}

#[tauri::command]
pub async fn palette_resize(app: AppHandle, height: f64) {
    with(&app, |m| m.palette_h = height.clamp(60.0, 460.0));
    layout(&app);
}

#[tauri::command]
pub async fn palette_close(app: AppHandle) {
    close_palette(&app);
}

#[tauri::command]
pub async fn cmd_new_tab(app: AppHandle) {
    open_tab(&app, HOME_URL.to_string());
}

#[tauri::command]
pub async fn cmd_open_location(app: AppHandle) {
    open_palette(&app, "current");
}

#[tauri::command]
pub async fn cmd_activate_tab(app: AppHandle, id: u64) {
    activate_tab(&app, id);
}

#[tauri::command]
pub async fn cmd_close_tab(app: AppHandle, id: u64) {
    close_tab(&app, id);
}

#[tauri::command]
pub async fn cmd_back(app: AppHandle) {
    go_back(&app);
}

#[tauri::command]
pub async fn cmd_forward(app: AppHandle) {
    go_forward(&app);
}

#[tauri::command]
pub async fn cmd_reload(app: AppHandle) {
    reload(&app);
}

#[tauri::command]
pub async fn cmd_toggle_bookmark(app: AppHandle) {
    toggle_bookmark(&app);
}

#[tauri::command]
pub async fn cmd_remove_bookmark(app: AppHandle, url: String) {
    remove_bookmark(&app, &url);
}

#[tauri::command]
pub async fn cmd_open_url(app: AppHandle, url: String) {
    open_url(&app, url);
}

#[tauri::command]
pub async fn cmd_switch_space(app: AppHandle, index: usize) {
    switch_space(&app, index);
}

#[tauri::command]
pub async fn cmd_add_space(app: AppHandle, name: String) {
    add_space(&app, name);
}

#[tauri::command]
pub async fn cmd_rename_space(app: AppHandle, index: usize, name: String) {
    rename_space(&app, index, name);
}

#[tauri::command]
pub async fn cmd_delete_space(app: AppHandle, index: usize) {
    delete_space(&app, index);
}

#[tauri::command]
pub async fn cmd_clear_space_data(app: AppHandle) {
    clear_space_data(&app);
}

#[tauri::command]
pub async fn cmd_clear_history(app: AppHandle) {
    with(&app, |m| {
        m.history.clear();
        m.save_history();
    });
}

#[tauri::command]
pub async fn cmd_set_engine(app: AppHandle, name: String) {
    with(&app, |m| {
        m.data.engine = name;
        m.save();
    });
    push_state(&app);
}

#[tauri::command]
pub async fn cmd_set_sleep(app: AppHandle, minutes: u64) {
    with(&app, |m| {
        m.data.sleep_minutes = minutes;
        m.save();
    });
    push_state(&app);
}

#[tauri::command]
pub async fn cmd_toggle_sidebar(app: AppHandle) {
    toggle_sidebar(&app);
}

#[tauri::command]
pub async fn cmd_peek(app: AppHandle, on: bool) {
    set_peek(&app, on);
}

// ---------- window chrome (there is no native title bar; see strip.html) ----------

#[tauri::command]
pub async fn cmd_win_drag(app: AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.start_dragging();
    }
}

#[tauri::command]
pub async fn cmd_win_min(app: AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.minimize();
    }
}

#[tauri::command]
pub async fn cmd_win_max(app: AppHandle) {
    if let Some(w) = app.get_window("main") {
        if w.is_maximized().unwrap_or(false) {
            let _ = w.unmaximize();
        } else {
            let _ = w.maximize();
        }
    }
}

#[tauri::command]
pub async fn cmd_win_close(app: AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.close();
    }
}

#[tauri::command]
pub async fn cmd_win_is_max(app: AppHandle) -> bool {
    app.get_window("main")
        .and_then(|w| w.is_maximized().ok())
        .unwrap_or(false)
}

/// Start a native resize drag from one of the edges or corners ("n", "se", ...).
/// The direction enum lives in tauri_runtime and derives Deserialize, so it is built from
/// its variant name instead of being imported.
#[tauri::command]
pub async fn cmd_win_resize(app: AppHandle, dir: String) {
    let name = match dir.as_str() {
        "n" => "North",
        "s" => "South",
        "e" => "East",
        "w" => "West",
        "ne" => "NorthEast",
        "nw" => "NorthWest",
        "se" => "SouthEast",
        "sw" => "SouthWest",
        _ => return,
    };
    if let Some(w) = app.get_window("main") {
        if let Ok(d) = serde_json::from_value(serde_json::Value::String(name.to_string())) {
            let _ = w.start_resize_dragging(d);
        }
    }
}
