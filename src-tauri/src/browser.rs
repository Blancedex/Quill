//! Tabs are child webviews of one window. The sidebar and the command bar are
//! Quill's own webviews (local files, with IPC). Page tabs are remote webviews
//! with no IPC at all. A Home tab is also a local webview (home.html).

use crate::model::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, Position, Rect,
    Size, Url, Webview, WebviewUrl, WebviewWindowBuilder, Window,
};

const INIT_JS: &str = include_str!("inject.js");

/// Mockup sizes. These shadow the older values glob-imported from model.rs.

/// New webviews start white by default, which shows as a flash before the page paints.
/// Page and Home webviews start in Home's near-black, the command bar in the sidebar grey.
const PAGE_BG: Color = Color(13, 12, 11, 255);
const PALETTE_BG: Color = Color(28, 28, 30, 255);

/// Size of the three-line menu; the Settings overlay is sized from the window (`settings_size`).
const MENU_PANEL_W: f64 = 260.0;
/// The menu and Settings are separate transparent windows (a child webview cannot have round
/// corners over a page). This margin around the drawn panel leaves room for its shadow.
const MENU_PAD: f64 = 24.0;
const MENU_W: f64 = MENU_PANEL_W + 2.0 * MENU_PAD;
const MENU_H: f64 = 352.0 + 2.0 * MENU_PAD;
const SETTINGS_PAD: f64 = 32.0;
/// Transparent margin around the address suggestions panel (room for round corners).
const SUGGEST_PAD: f64 = 24.0;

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
    let json = serde_json::to_string(&snap).ok();
    let _ = app.emit("state", snap);
    // Home pages are local webviews without event access, so the state is pushed into them.
    if let Some(j) = json {
        home_eval(app, format!("window.__qState&&window.__qState({j})"));
    }
}

/// Run a script in the active tab's webview, but only if that tab is the Home page.
fn home_eval(app: &AppHandle, js: String) {
    if let Some(wv) = app.get_webview(HOME_LABEL) {
        let _ = wv.eval(&js);
    }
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

/// Tabs that were created by searching from Home, and the Home tab they can go back to.
fn from_home() -> &'static Mutex<std::collections::HashSet<u64>> {
    static F: OnceLock<Mutex<std::collections::HashSet<u64>>> = OnceLock::new();
    F.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

/// Focus mode: set while the mouse is at the top edge, which brings the strip back for a moment.
static FOCUS_PEEK: AtomicBool = AtomicBool::new(false);
/// True while the address bar in the strip is open. Focus must stay in the strip then: moving it to the page
/// makes the strip lose focus, and the bar closes itself.
static BAR_OPEN: AtomicBool = AtomicBool::new(false);

/// Focus mode only applies while the Home tab is showing.
fn focus_on(app: &AppHandle) -> bool {
    with(app, |m| m.focus && m.active_is_home())
}

fn horizontal(app: &AppHandle) -> bool {
    with(app, |m| m.data.layout == "horizontal")
}

/// Sidebar width: none in the horizontal layout and in focus mode.
fn side_width(app: &AppHandle) -> f64 {
    if focus_on(app) || horizontal(app) {
        0.0
    } else if with(app, |m| m.data.pinned) {
        SIDEBAR_W
    } else {
        EDGE_W
    }
}

/// Height of the top strip: one row, two rows with the horizontal tab row, none in focus mode.
fn strip_h(app: &AppHandle) -> f64 {
    if focus_on(app) && !FOCUS_PEEK.load(Ordering::SeqCst) {
        0.0
    } else if horizontal(app) {
        STRIP_H + TABS_H
    } else {
        STRIP_H
    }
}

/// Where the address input sits: over the pill in the strip.
fn pill_top(app: &AppHandle) -> f64 {
    (strip_h(app) - TABS_H).max(6.0)
}

fn settings_size(w: f64, h: f64) -> (f64, f64) {
    ((w - 80.0).clamp(480.0, 900.0), (h - 80.0).clamp(360.0, 620.0))
}

fn tab_label(id: u64) -> String {
    format!("tab-{id}")
}

/// Home is ONE persistent local webview shared by every Home tab. It is created once and
/// only shown or hidden, never rebuilt: rebuilding a webview is what caused the flashes.
const HOME_LABEL: &str = "home";

fn label_of(tab: &Tab) -> String {
    if tab.url == HOME_URL { HOME_LABEL.to_string() } else { tab_label(tab.id) }
}

/// Last bounds given to a stable webview; unchanged bounds are not sent again.
fn placed() -> &'static Mutex<std::collections::HashMap<String, [f64; 4]>> {
    static P: OnceLock<Mutex<std::collections::HashMap<String, [f64; 4]>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// Last shown/hidden state given to a webview; an unchanged state is not sent again.
fn vis() -> &'static Mutex<std::collections::HashMap<String, bool>> {
    static V: OnceLock<Mutex<std::collections::HashMap<String, bool>>> = OnceLock::new();
    V.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// Page webviews start hidden and are shown once the page has really started to paint
/// (title set, load finished, or after 2 s). A brand-new WebView2 is white for a moment.
fn unrevealed() -> &'static Mutex<std::collections::HashSet<String>> {
    static U: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    U.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

fn reveal(app: &AppHandle, id: u64) {
    if unrevealed().lock().unwrap().remove(&tab_label(id)) {
        layout(app);
    }
}

fn forget(label: &str) {
    placed().lock().unwrap().remove(label);
    vis().lock().unwrap().remove(label);
}

fn put(wv: &Webview, x: f64, y: f64, w: f64, h: f64) {
    let r = [x, y, w, h];
    let mut p = placed().lock().unwrap();
    if p.get(wv.label()) == Some(&r) {
        return;
    }
    p.insert(wv.label().to_string(), r);
    let _ = wv.set_bounds(rect(x, y, w, h));
}

fn set_vis(wv: &Webview, on: bool) {
    {
        let mut v = vis().lock().unwrap();
        if v.get(wv.label()) == Some(&on) {
            return;
        }
        v.insert(wv.label().to_string(), on);
    }
    if on {
        let _ = wv.show();
    } else {
        let _ = wv.hide();
    }
}

// ---------- layout ----------

/// Everything layout needs from the model, read under ONE lock.
struct Ctx {
    focus: bool,
    horiz: bool,
    pinned: bool,
    active: Option<String>,
    palette_h: f64,
}

fn ctx(app: &AppHandle) -> Ctx {
    with(app, |m| Ctx {
        focus: m.focus && m.active_is_home(),
        horiz: m.data.layout == "horizontal",
        pinned: m.data.pinned,
        active: m.active_tab_with_space().map(|(t, _)| label_of(&t)),
        palette_h: m.palette_h,
    })
}

struct LayoutSignal {
    state: Mutex<(bool, Instant)>,
    cv: Condvar,
}

static LAYOUT_SIG: OnceLock<LayoutSignal> = OnceLock::new();
static LAST_MAX: AtomicBool = AtomicBool::new(false);

fn layout_dim() -> &'static Mutex<(f64, f64)> {
    static D: OnceLock<Mutex<(f64, f64)>> = OnceLock::new();
    D.get_or_init(|| Mutex::new((0.0, 0.0)))
}

fn layout_worker(app: &AppHandle) {
    const GAP: Duration = Duration::from_millis(20);
    const EDGE_SETTLE: Duration = Duration::from_millis(100);
    let sig = LAYOUT_SIG.get().expect("layout signal initialized");
    loop {
        let wait = {
            let mut st = sig.state.lock().unwrap();
            while !st.0 {
                st = sig.cv.wait(st).unwrap();
            }
            GAP.checked_sub(st.1.elapsed())
        };
        if let Some(rem) = wait {
            std::thread::sleep(rem);
        }
        {
            let mut st = sig.state.lock().unwrap();
            st.0 = false;
            st.1 = Instant::now();
        }
        layout_pass(app, false);

        // Wait briefly for resize idle; if another resize arrives, coalesce it before moving the edge webviews.
        loop {
            let mut st = sig.state.lock().unwrap();
            if st.0 {
                break;
            }
            let (guard, timeout) = sig.cv.wait_timeout(st, EDGE_SETTLE).unwrap();
            st = guard;
            if st.0 {
                break;
            }
            if timeout.timed_out() {
                drop(st);
                layout_pass(app, true);
                break;
            }
        }
    }
}

/// Window resize events fire for every pixel inside WM_SIZE. Coalesce them on one
/// background worker thread (~20 ms cadence) without spawning threads or blocking WM_SIZE,
/// and defer the 3 border-edge webviews during continuous drag-resize.
pub fn request_layout(app: &AppHandle) {
    let sig = LAYOUT_SIG.get_or_init(|| {
        let a = app.clone();
        std::thread::spawn(move || layout_worker(&a));
        LayoutSignal {
            state: Mutex::new((
                false,
                Instant::now()
                    .checked_sub(Duration::from_secs(1))
                    .unwrap_or_else(Instant::now),
            )),
            cv: Condvar::new(),
        }
    });
    let mut st = sig.state.lock().unwrap();
    st.0 = true;
    sig.cv.notify_one();
}

/// Put every webview where it belongs. Only the active tab is shown.
/// One pass: one model read, and a bounds or visibility change is only sent when it differs
/// from what the webview already has.
pub fn layout(app: &AppHandle) {
    layout_pass(app, true);
}

fn layout_pass(app: &AppHandle, include_edges: bool) {
    let Some((win, w, h)) = win_size(app) else { return };
    // Never shrink webviews when Windows minimizes the window to 0x0.
    if win.is_minimized().unwrap_or(false) || w < 100.0 || h < 100.0 {
        return;
    }
    let is_max = win.is_maximized().unwrap_or(false);
    let max_changed = LAST_MAX.swap(is_max, Ordering::Relaxed) != is_max;
    if max_changed {
        let _ = app.emit("win-max", is_max);
    }
    let big_jump = {
        let mut d = layout_dim().lock().unwrap();
        let jump = (w - d.0).abs() > 140.0 || (h - d.1).abs() > 140.0;
        *d = (w, h);
        jump
    };
    let c = ctx(app);
    let side = if c.focus || c.horiz {
        0.0
    } else if c.pinned {
        SIDEBAR_W
    } else {
        EDGE_W
    };
    let top = if c.focus && !FOCUS_PEEK.load(Ordering::SeqCst) {
        0.0
    } else if c.horiz {
        STRIP_H + TABS_H
    } else {
        STRIP_H
    };
    // Below the top strip, and short of the bottom/right resize edges when windowed.
    let pad = if is_max { 0.0 } else { RESIZE_W };
    let body_h = (h - top - pad).max(1.0);
    if let Some(st) = app.get_webview("strip") {
        if top > 0.0 {
            put(&st, 0.0, 0.0, w, top);
            set_vis(&st, true);
        } else {
            set_vis(&st, false);
        }
    }
    if side > 0.0 {
        if let Some(sb) = app.get_webview("sidebar") {
            put(&sb, 0.0, top, side, body_h);
            set_vis(&sb, true);
        }
    }
    if let Some(pk) = app.get_webview("peek") {
        put(&pk, 0.0, top, SIDEBAR_W, body_h);
    }
    if is_max {
        for label in ["edge-l", "edge-r", "edge-b"] {
            if let Some(e) = app.get_webview(label) {
                set_vis(&e, false);
            }
        }
    } else if include_edges || max_changed || big_jump {
        if let Some(e) = app.get_webview("edge-l") {
            put(&e, 0.0, top, RESIZE_W, body_h);
            set_vis(&e, true);
        }
        if let Some(e) = app.get_webview("edge-r") {
            put(&e, w - RESIZE_W, top, RESIZE_W, body_h);
            set_vis(&e, true);
        }
        if let Some(e) = app.get_webview("edge-b") {
            put(&e, 0.0, h - RESIZE_W, w, RESIZE_W);
            set_vis(&e, true);
        }
    }
    // While the new page is still hidden (not painted yet) the old one stays on screen.
    let hold = c
        .active
        .as_ref()
        .map(|a| unrevealed().lock().unwrap().contains(a))
        .unwrap_or(false);
    for wv in win.webviews() {
        let label = wv.label().to_string();
        if label.starts_with("tab-") || label == HOME_LABEL {
            if Some(&label) == c.active.as_ref() {
                if hold {
                    continue;
                }
                put(&wv, side, top, w - side - pad, body_h);
                set_vis(&wv, true);
            } else if !hold {
                set_vis(&wv, false);
            }
        }
    }
    if side <= 0.0 {
        if let Some(sb) = app.get_webview("sidebar") {
            set_vis(&sb, false);
        }
    }
    if let Some(p) = app.get_webview("palette") {
        let pw = (w - 40.0).min(640.0);
        let pill = (top - TABS_H).max(6.0);
        put(&p, (w - pw) / 2.0, pill, pw, c.palette_h);
    }
}

/// Make sure the active tab has a webview (tabs load lazily), then lay out and refresh the UI.
pub fn sync(app: &AppHandle) {
    // Mark an already-created active tab (like Home) awake BEFORE push_state so the strip
    // receives one clean snapshot instead of rebuilding tabs twice (asleep -> awake mid-animation).
    with(app, |m| {
        if let Some((tab, _)) = m.active_tab_with_space() {
            if app.get_webview(&label_of(&tab)).is_some() {
                m.awake.insert(tab.id);
                m.slept.remove(&tab.id);
                m.last_active.insert(tab.id, Instant::now());
            }
        }
    });
    // The tab strip hears about the new active tab before the page under it changes (B30: the page
    // showed Home while the strip still showed the old tab for a moment).
    push_state(app);
    let active = with(app, |m| m.active_tab_with_space());
    if let Some((tab, space_id)) = &active {
        if app.get_webview(&label_of(tab)).is_none() {
            if let Err(e) = create_tab_webview(app, tab, space_id) {
                eprintln!("quill: could not create tab webview: {e}");
            }
        }
    }
    layout(app);
    if let Some((tab, _)) = active {
        if let Some(wv) = app.get_webview(&label_of(&tab)) {
            let changed = with(app, |m| {
                let awake_new = m.awake.insert(tab.id);
                let slept_removed = m.slept.remove(&tab.id);
                m.last_active.insert(tab.id, Instant::now());
                awake_new || slept_removed
            });
            let z = with(app, |m| m.zoom);
            let _ = wv.set_zoom(z);
            if app.get_webview("palette").is_none() && !BAR_OPEN.load(Ordering::SeqCst) {
                let _ = wv.set_focus();
            }
            if changed {
                push_state(app);
            }
        }
    }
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
    let top = strip_h(app);

    // Home is one of Quill's own pages: a local webview with IPC, no page scripts, no profile.
    if tab.url == HOME_URL {
        // Drops go to the page itself (the wallpaper picker takes a dropped image), not to Tauri's file handler.
        let builder = WebviewBuilder::new(HOME_LABEL, WebviewUrl::App("home.html".into()))
            .background_color(PAGE_BG)
            .disable_drag_drop_handler();
        return window.add_child(
        builder,
        LogicalPosition::new(side, top),
        LogicalSize::new((w - side - RESIZE_W).max(1.0), (h - top - RESIZE_W).max(1.0)),
    );
    }

    // Quill's own pages (quill://history and so on) are local webviews, like Home.
    if let Some(page) = tab.url.strip_prefix("quill://") {
        // The full Settings page is the Settings overlay's own page, wider, in a tab.
        let src = if page == "settings" { "settings-full.html".to_string() } else { format!("pages.html?p={page}") };
        let builder = WebviewBuilder::new(tab_label(tab.id), WebviewUrl::App(src.into()))
            .background_color(PAGE_BG)
            .disable_drag_drop_handler();
        return window.add_child(
            builder,
            LogicalPosition::new(side, top),
            LogicalSize::new((w - side - RESIZE_W).max(1.0), (h - top - RESIZE_W).max(1.0)),
        );
    }

    let url: Url = tab
        .url
        .parse()
        .unwrap_or_else(|_| "about:blank".parse().expect("valid url"));
    let id = tab.id;
    let (a_load, a_title, a_new, a_dl, a_nav) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());

    forget(&tab_label(id));
    let builder = WebviewBuilder::new(tab_label(id), WebviewUrl::External(url))
        .background_color(PAGE_BG)
        .initialization_script(INIT_JS)
        .on_navigation(move |u| {
            // Back with nothing to go back to: the page asks to return to the Home it was opened from.
            if u.as_str() == "about:blank#quill-home" {
                if from_home().lock().unwrap().contains(&id) {
                    bg(&a_nav, move |a| go_home(&a, id));
                }
                return false;
            }
            allow_nav(u)
        })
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

    let wv = window.add_child(
        builder,
        LogicalPosition::new(side, top),
        LogicalSize::new((w - side - RESIZE_W).max(1.0), (h - top - RESIZE_W).max(1.0)),
    )?;
    let _ = wv.hide();
    unrevealed().lock().unwrap().insert(tab_label(id));
    let a_t = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(2000));
        reveal(&a_t, id);
    });
    Ok(wv)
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
    if finished {
        reveal(app, id);
    }
    push_state(app);
}

fn on_title(app: &AppHandle, id: u64, title: String) {
    reveal(app, id);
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
        if is_home {
            m.awake.insert(id);
            m.last_active.insert(id, Instant::now());
        }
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
    forget(&tab_label(id));
    sync(app);
    if empty {
        // The last tab closed: close the window, and so Quill, as a browser does.
        if let Some(w) = app.get_window("main") {
            let _ = w.close();
        }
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
        Some((tab, _)) if tab.url == HOME_URL || tab.url.starts_with("quill://") => leave_home(app, tab.id, url.to_string()),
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
    let new_id = with(app, |m| {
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
        new_id
    });
    from_home().lock().unwrap().insert(new_id);
    // Create and show the new page first, then drop the old Home webview, so there is
    // never a moment with nothing on screen.
    sync(app);
    // A page tab (quill://...) has its own webview: close it, it is no longer in use.
    if let Some(wv) = app.get_webview(&tab_label(old)) {
        let _ = wv.close();
    }
    forget(&tab_label(old));
    // Home is persistent: layout() hides it once the new page is on screen.
    let _ = old;
}

/// A tab that was opened from Home goes back to being the Home tab (the page webview is dropped).
fn go_home(app: &AppHandle, id: u64) {
    with(app, |m| {
        if let Some(t) = m.find_tab_mut(id) {
            t.url = HOME_URL.to_string();
            t.title = "New Tab".to_string();
            t.loading = false;
        }
        m.awake.remove(&id);
        m.last_active.remove(&id);
        m.save();
    });
    from_home().lock().unwrap().remove(&id);
    if let Some(wv) = app.get_webview(&tab_label(id)) {
        let _ = wv.hide();
        let _ = wv.close();
    }
    forget(&tab_label(id));
    sync(app);
}

fn active_webview(app: &AppHandle) -> Option<Webview> {
    with(app, |m| m.active_tab_with_space()).and_then(|(t, _)| app.get_webview(&label_of(&t)))
}

pub fn go_back(app: &AppHandle) {
    if let Some(wv) = active_webview(app) {
        let _ = wv.eval(
            "if(window.navigation&&!navigation.canGoBack){location.href='about:blank#quill-home'}else{history.back()}",
        );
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
    push_state(app);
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
            m.slept.insert(id);
        });
        forget(&tab_label(id));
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
    // Any space can be deleted (Settings lists them all), so the current index must follow
    // the space the user is in, not just stay in range.
    let gone: Option<(String, Vec<u64>)> = with(app, |m| {
        if m.data.spaces.len() < 2 || i >= m.data.spaces.len() {
            return None;
        }
        let removed = m.data.spaces.remove(i);
        if i < m.data.current {
            m.data.current -= 1;
        }
        m.data.current = m.data.current.min(m.data.spaces.len() - 1);
        m.save();
        let ids = removed.tabs.iter().map(|t| t.id).collect();
        Some((removed.id, ids))
    });
    let Some((space_id, ids)) = gone else { return };
    for id in ids {
        if let Some(wv) = app.get_webview(&tab_label(id)) {
            let _ = wv.close();
        }
        forget(&tab_label(id));
        with(app, |m| {
            m.awake.remove(&id);
            m.slept.remove(&id);
            m.last_active.remove(&id);
        });
    }
    sync(app);
    remove_space_profile(app, &space_id);
}

/// Delete the WebView2 profile folder of a deleted space. WebView2 releases the files a
/// little after the last webview closes, so the removal is retried a few times.
/// `remove_profile` is async in Tauri 2.13, so it is run to completion on this thread.
fn remove_space_profile(app: &AppHandle, space_id: &str) {
    let pid: [u8; 16] = uuid::Uuid::parse_str(space_id).map(|u| *u.as_bytes()).unwrap_or([0u8; 16]);
    if pid == [0u8; 16] {
        return;
    }
    let a = app.clone();
    std::thread::spawn(move || {
        for _ in 0..5 {
            std::thread::sleep(Duration::from_millis(1500));
            if tauri::async_runtime::block_on(a.remove_profile(pid)).is_ok() {
                return;
            }
        }
    });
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
    forget("peek");
    layout(app);
    push_state(app);
}

/// Hover peek while the sidebar is hidden: a second sidebar webview on top of the page.
pub fn set_peek(app: &AppHandle, on: bool) {
    if !on {
        if let Some(p) = app.get_webview("peek") {
            let _ = p.close();
        }
        forget("peek");
        return;
    }
    if with(app, |m| m.data.pinned) || app.get_webview("peek").is_some() || horizontal(app) || focus_on(app) {
        return;
    }
    if let Some((win, _, h)) = win_size(app) {
        let b = WebviewBuilder::new("peek", WebviewUrl::App("index.html".into()));
        let _ = win.add_child(
            b,
            LogicalPosition::new(0.0, strip_h(app)),
            LogicalSize::new(SIDEBAR_W, (h - strip_h(app) - RESIZE_W).max(1.0)),
        );
    }
}

// ---------- address bar ----------

/// Ctrl+L: the strip turns its address pill into the input (the old command bar is no longer used).
pub fn open_urlbar(app: &AppHandle) {
    if let Some(st) = app.get_webview("strip") {
        let _ = st.set_focus();
    }
    let _ = app.emit("urlbar", "current");
}

// ---------- command bar (old; kept so its commands still exist) ----------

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
        if let Ok(wv) = win.add_child(b, LogicalPosition::new((w - pw) / 2.0, pill_top(app)), LogicalSize::new(pw, ph)) {
            let _ = wv.set_focus();
        }
    }
}

pub fn close_palette(app: &AppHandle) {
    if let Some(p) = app.get_webview("palette") {
        let _ = p.close();
    }
    forget("palette");
    if let Some(wv) = active_webview(app) {
        let _ = wv.set_focus();
    }
}

// ---------- menu ----------

pub fn menu_action(app: &AppHandle, id: &str) {
    let id = id.to_string();
    bg(app, move |a| match id.as_str() {
        "new_tab" => open_tab(&a, HOME_URL.to_string()),
        "history" | "bookmarks" | "downloads" | "extensions" => open_page_tab(&a, &id),
        "open_location" => open_urlbar(&a),
        "find" => find_in_page(&a),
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

#[tauri::command]
pub fn home_stats(state: State) -> HomeStats {
    state.0.lock().unwrap().home_stats()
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
    open_urlbar(&app);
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

#[derive(Clone, Copy)]
struct DragState {
    ox: i32,
    oy: i32,
    sf: f64,
    last: (i32, i32),
}

static DRAG_ORIGIN: OnceLock<Mutex<Option<DragState>>> = OnceLock::new();

#[tauri::command]
pub async fn cmd_win_drag(app: AppHandle) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = a.get_window("main") {
            let _ = w.start_dragging();
        }
    });
}

#[tauri::command]
pub fn cmd_win_drag_start(app: AppHandle) {
    let origin = DRAG_ORIGIN.get_or_init(|| Mutex::new(None));
    let state = app.get_window("main").and_then(|w| {
        let p = w.outer_position().ok()?;
        let sf = w.scale_factor().unwrap_or(1.0);
        Some(DragState {
            ox: p.x,
            oy: p.y,
            sf,
            last: (p.x, p.y),
        })
    });
    *origin.lock().unwrap() = state;
}

#[tauri::command]
pub fn cmd_win_drag_step(app: AppHandle, dx: f64, dy: f64, sx: f64, sy: f64) -> bool {
    let Some(w) = app.get_window("main") else { return false };
    let origin = DRAG_ORIGIN.get_or_init(|| Mutex::new(None));
    let mut guard = origin.lock().unwrap();
    let Some(mut st) = *guard else { return false };
    if w.is_maximized().unwrap_or(false) {
        if dx.hypot(dy) < 4.0 {
            return true;
        }
        let _ = w.unmaximize();
        let sf = w.scale_factor().unwrap_or(st.sf);
        let width = w
            .outer_size()
            .map(|s| s.width as f64)
            .unwrap_or(1280.0 * sf);
        let nx = ((sx * sf) - width / 2.0).round() as i32;
        let ny = ((sy * sf) - 18.0 * sf).max(0.0).round() as i32;
        let _ = w.set_position(PhysicalPosition::new(nx, ny));
        st.ox = nx - (dx * sf).round() as i32;
        st.oy = ny - (dy * sf).round() as i32;
        st.sf = sf;
        st.last = (nx, ny);
        *guard = Some(st);
        return true;
    }
    // If native start_dragging() already moved the window on its own, stop manual positioning.
    if let Ok(cur) = w.outer_position() {
        if (cur.x - st.last.0).abs() > 2 || (cur.y - st.last.1).abs() > 2 {
            *guard = None;
            return false;
        }
    }
    let nx = st.ox + (dx * st.sf).round() as i32;
    let ny = st.oy + (dy * st.sf).round() as i32;
    if (nx, ny) != st.last {
        let _ = w.set_position(PhysicalPosition::new(nx, ny));
        st.last = (nx, ny);
        *guard = Some(st);
    }
    true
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

// ---------- menu, Settings overlay, layout, focus mode, Home helpers ----------

static MENU_CLOSED: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

/// The menu and Settings windows are created once, hidden, shortly after start-up (creating a
/// WebView2 window takes over a second, which was the delay after clicking the menu button) and
/// are then only shown and hidden.
fn menu_pos(app: &AppHandle) -> Option<(f64, f64)> {
    let (win, w, _) = win_size(app)?;
    let top = strip_h(app);
    let (ox, oy) = origin(&win);
    Some((ox + w - MENU_PANEL_W - 10.0 - MENU_PAD, oy + top + 4.0 - MENU_PAD))
}

fn settings_geom(app: &AppHandle) -> Option<(f64, f64, f64, f64)> {
    let (win, w, h) = win_size(app)?;
    let (sw, sh) = settings_size(w, h);
    let (ox, oy) = origin(&win);
    Some((
        ox + (w - sw) / 2.0 - SETTINGS_PAD,
        oy + (h - sh) / 2.0 - SETTINGS_PAD,
        sw + 2.0 * SETTINGS_PAD,
        sh + 2.0 * SETTINGS_PAD,
    ))
}

fn build_menu(app: &AppHandle, show: bool) {
    if app.get_webview_window("menu").is_some() {
        return;
    }
    let (x, y) = menu_pos(app).unwrap_or((100.0, 100.0));
    let _ = WebviewWindowBuilder::new(app, "menu", WebviewUrl::App("menu.html".into()))
        .title("Quill menu")
        .inner_size(MENU_W, MENU_H)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(show)
        .focused(show)
        .build();
}

/// Address suggestions: a transparent popup window like the menu, created hidden at start-up.
fn build_suggest(app: &AppHandle) {
    if app.get_webview_window("suggest").is_some() {
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "suggest", WebviewUrl::App("suggest.html".into()))
        .title("Quill suggestions")
        .inner_size(400.0, 120.0)
        .position(100.0, 100.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .focused(false)
        .build();
}

fn build_settings(app: &AppHandle, show: bool) {
    if app.get_webview_window("settings").is_some() {
        return;
    }
    let (x, y, w, h) = settings_geom(app).unwrap_or((100.0, 100.0, 960.0, 700.0));
    let _ = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Quill settings")
        .inner_size(w, h)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .disable_drag_drop_handler()
        .visible(show)
        .focused(show)
        .build();
}

/// Called once after boot: creates both popups hidden so opening them is instant.
pub fn prewarm(app: &AppHandle) {
    std::thread::sleep(Duration::from_millis(1500));
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        build_menu(&a, false);
        build_settings(&a, false);
        build_suggest(&a);
    });
}

fn close_overlay(app: &AppHandle, label: &str) {
    if let Some(v) = app.get_webview_window(label) {
        if v.is_visible().unwrap_or(false) {
            let _ = v.hide();
            if label == "menu" {
                let t = MENU_CLOSED.get_or_init(|| Mutex::new(None));
                *t.lock().unwrap() = Some(Instant::now());
            }
            if !BAR_OPEN.load(Ordering::SeqCst) {
                if let Some(wv) = active_webview(app) {
                    let _ = wv.set_focus();
                }
            }
        }
    }
}

/// The strip tells Rust when its address bar opens or closes (see BAR_OPEN).
#[tauri::command]
pub fn cmd_bar_open(app: AppHandle, on: bool) {
    BAR_OPEN.store(on, Ordering::SeqCst);
    let _ = app.emit("bar-open", on);
    home_eval(&app, format!("window.__qBar={on}"));
}

#[tauri::command]
pub fn cmd_bar_close(app: AppHandle) {
    if BAR_OPEN.swap(false, Ordering::SeqCst) {
        let _ = app.emit("bar-open", false);
        home_eval(&app, "window.__qBar=false".to_string());
        let _ = app.emit("bar-close", ());
    }
}

/// The three-line menu. Clicking its button while it is open closes it again: the menu
/// closes itself when it loses focus, so a close in the last moments counts as "was open".
pub fn open_menu(app: &AppHandle) {
    if let Some(m) = app.get_webview_window("menu") {
        if m.is_visible().unwrap_or(false) {
            close_overlay(app, "menu");
            return;
        }
    }
    let recently = MENU_CLOSED
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap()
        .map(|t| t.elapsed() < Duration::from_millis(300))
        .unwrap_or(false);
    if recently {
        return;
    }
    if let Some(m) = app.get_webview_window("menu") {
        if let Some((x, y)) = menu_pos(app) {
            let _ = m.set_position(LogicalPosition::new(x, y));
        }
        let _ = m.show();
        let _ = m.set_focus();
        let _ = app.emit("menu-open", ());
    } else {
        build_menu(app, true);
    }
}

/// Screen position (logical) of the top-left corner of the main window's content.
fn origin(win: &Window) -> (f64, f64) {
    let scale = win.scale_factor().unwrap_or(1.0);
    win.inner_position()
        .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
        .unwrap_or((0.0, 0.0))
}

pub fn open_settings(app: &AppHandle) {
    if let Some(s) = app.get_webview_window("settings") {
        if let Some((x, y, w, h)) = settings_geom(app) {
            let _ = s.set_size(LogicalSize::new(w, h));
            let _ = s.set_position(LogicalPosition::new(x, y));
        }
        let _ = s.show();
        let _ = s.set_focus();
    } else {
        build_settings(app, true);
    }
}

/// Open a side panel on the Home page (History, Bookmarks, Downloads, Extensions).
/// Open one of Quill's pages (History, Bookmarks, Downloads, Extensions) in a new tab.
fn open_page_tab(app: &AppHandle, name: &str) {
    open_tab(app, format!("quill://{name}"));
}

/// The active tab becomes another of Quill's pages, in place (the page's own navigation).
#[tauri::command]
pub async fn cmd_go_page(app: AppHandle, name: String) {
    if !matches!(name.as_str(), "history" | "bookmarks" | "downloads" | "extensions" | "settings") {
        return;
    }
    let Some(id) = with(&app, |m| m.active_tab_id()) else { return };
    let mut chars = name.chars();
    let title: String = chars.next().map(|f| f.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or_default();
    with(&app, |m| {
        if let Some(t) = m.find_tab_mut(id) {
            t.url = format!("quill://{name}");
            t.title = title;
        }
        m.save();
    });
    if let Some(wv) = app.get_webview(&tab_label(id)) {
        let _ = wv.close();
    }
    forget(&tab_label(id));
    sync(&app);
}

/// The gear: open the full Settings page in a new tab (the overlay's "Open full settings menu" does the same).
#[tauri::command]
pub async fn cmd_open_full_settings(app: AppHandle) {
    close_overlay(&app, "settings");
    open_tab(&app, "quill://settings".to_string());
}

/// Ctrl+F: open the find bar in the active page (remote pages have it from inject.js).
/// Home and Quill's own pages have no find bar yet, so the call does nothing there.
fn find_in_page(app: &AppHandle) {
    if let Some(id) = with(app, |m| m.active_tab_id()) {
        if let Some(wv) = app.get_webview(&tab_label(id)) {
            // The bar follows Quill's own light/dark choice (Home settings).
            let light = with(app, |m| m.data.home.light);
            let theme = if light { "light" } else { "dark" };
            let _ = wv.eval(format!("window.__qFind&&window.__qFind('{theme}')"));
        }
    }
}

#[allow(dead_code)]
fn show_home_panel(app: &AppHandle, name: &str) {
    let name = name.to_string();
    if with(app, |m| m.active_is_home()) {
        home_eval(app, format!("window.__qPanel&&window.__qPanel({name:?})"));
    } else {
        bg(app, move |a| {
            open_tab(&a, HOME_URL.to_string());
            std::thread::sleep(Duration::from_millis(700));
            home_eval(&a, format!("window.__qPanel&&window.__qPanel({name:?})"));
        });
    }
}

#[tauri::command]
pub async fn cmd_open_menu(app: AppHandle) {
    open_menu(&app);
}

#[tauri::command]
pub async fn cmd_close_overlay(app: AppHandle, label: String) {
    if label == "menu" || label == "settings" {
        close_overlay(&app, &label);
    }
}

#[tauri::command]
pub async fn cmd_open_settings(app: AppHandle) {
    open_settings(&app);
}

#[tauri::command]
pub async fn cmd_menu_action(app: AppHandle, id: String) {
    close_overlay(&app, "menu");
    match id.as_str() {
        "history" | "bookmarks" | "downloads" | "extensions" => open_page_tab(&app, &id),
        "settings" => open_settings(&app),
        "clear_data" => clear_space_data(&app),
        other => menu_action(&app, other),
    }
}

#[tauri::command]
pub async fn cmd_zoom(app: AppHandle, delta: f64) {
    zoom(&app, delta);
}

#[tauri::command]
pub async fn cmd_set_layout(app: AppHandle, name: String) {
    if name != "vertical" && name != "horizontal" {
        return;
    }
    if let Some(p) = app.get_webview("peek") {
        let _ = p.close();
    }
    forget("peek");
    with(&app, |m| {
        m.data.layout = name;
        m.save();
    });
    push_state(&app);
    layout(&app);
}

/// Focus mode: the mouse touched the top edge (show the strip) or left the strip (hide it).
#[tauri::command]
pub async fn cmd_focus_peek(app: AppHandle, on: bool) {
    if !focus_on(&app) || FOCUS_PEEK.swap(on, Ordering::SeqCst) == on {
        return;
    }
    layout(&app);
}

#[tauri::command]
pub async fn cmd_focus(app: AppHandle, on: bool) {
    FOCUS_PEEK.store(false, Ordering::SeqCst);
    with(&app, |m| m.focus = on);
    layout(&app);
    push_state(&app);
}

#[tauri::command]
pub fn home_history(state: State) -> Vec<HistoryItem> {
    state.0.lock().unwrap().recent_history(60)
}

/// Change some Home settings (blur, pan, widgets, ...). Other fields are left alone.
#[tauri::command]
pub async fn cmd_home_patch(app: AppHandle, patch: serde_json::Value) {
    let has_wp = patch.get("wallpaper").is_some();
    let has_widgets = patch.get("widgets").is_some();
    let home = with(&app, |m| {
        m.patch_home(patch);
        m.save();
        m.data.home.clone()
    });
    if let Ok(mut val) = serde_json::to_value(&home) {
        if let Some(obj) = val.as_object_mut() {
            if !has_wp {
                obj.remove("wallpaper");
            }
            if !has_widgets {
                obj.remove("widgets");
            }
        }
        if let Ok(j) = serde_json::to_string(&val) {
            home_eval(&app, format!("window.__qHome&&window.__qHome({j})"));
        }
    }
}

// ---------- wallpaper copy for the strip and sidebar, address suggestions ----------

fn wp_store() -> &'static Mutex<serde_json::Value> {
    static W: OnceLock<Mutex<serde_json::Value>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(serde_json::Value::Null))
}

/// Home sends the numbers its wallpaper is drawn with (size, pan, blur, tint). The strip and
/// sidebar are separate webviews that cannot show Home through them, so they draw the same
/// wallpaper from these numbers.
#[tauri::command]
pub async fn cmd_wp_sync(app: AppHandle, payload: serde_json::Value) {
    {
        let mut store = wp_store().lock().unwrap();
        // The image is sent only when it changes: keep the last one for windows that open later.
        let mut full = payload.clone();
        if full.get("img").is_none() {
            if let Some(img) = store.get("img") {
                full["img"] = img.clone();
            }
        }
        *store = full;
    }
    let _ = app.emit("wp", payload);
}

#[tauri::command]
pub fn cmd_wp_get() -> serde_json::Value {
    wp_store().lock().unwrap().clone()
}

/// Show or update the suggestions popup under the address pill. `x`, `y`, `w` are in window
/// coordinates (the strip starts at the window's top-left), `h` is the height of the panel.
#[tauri::command]
pub async fn cmd_suggest(app: AppHandle, payload: serde_json::Value, x: f64, y: f64, w: f64, h: f64) {
    let Some(s) = app.get_webview_window("suggest") else { return };
    let (ox, oy) = app.get_window("main").map(|win| origin(&win)).unwrap_or((0.0, 0.0));
    let _ = s.set_size(LogicalSize::new(w + 2.0 * SUGGEST_PAD, h + 2.0 * SUGGEST_PAD));
    let _ = s.set_position(LogicalPosition::new(ox + x - SUGGEST_PAD, oy + y - SUGGEST_PAD));
    let _ = app.emit("suggest", payload);
    if !s.is_visible().unwrap_or(false) {
        let _ = s.show();
        // Showing a window activates it; the address input in the strip must keep the keyboard.
        if let Some(st) = app.get_webview("strip") {
            let _ = st.set_focus();
        }
    }
}

#[tauri::command]
pub async fn cmd_suggest_hide(app: AppHandle) {
    if let Some(s) = app.get_webview_window("suggest") {
        if s.is_visible().unwrap_or(false) {
            let _ = s.hide();
        }
    }
}
