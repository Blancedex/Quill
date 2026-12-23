//! Browser state: spaces, tabs, bookmarks, history. Persisted as small JSON files.

use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Condvar, Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use url::Url;

pub const SIDEBAR_W: f64 = 240.0;
pub const EDGE_W: f64 = 8.0;
/// Height of the top strip (navigation, address pill, window buttons).
pub const STRIP_H: f64 = 40.0;
/// Thickness of the invisible resize edges on the left, right and bottom of the window.
pub const RESIZE_W: f64 = 4.0;
/// Height of the tab row above the strip in the horizontal layout.
pub const TABS_H: f64 = 34.0;
/// A tab with this URL shows Quill's own Home page (a local webview, not a website).
pub const HOME_URL: &str = "quill://home";
const HISTORY_CAP: usize = 3000;

#[derive(Serialize, Deserialize, Clone)]
pub struct Tab {
    pub id: u64,
    pub url: String,
    pub title: String,
    #[serde(skip)]
    pub loading: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Space {
    pub id: String, // UUID: also the isolated cookie/storage profile id
    pub name: String,
    pub hue: u16,
    pub tabs: Vec<Tab>,
    pub active: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Bookmark {
    pub title: String,
    pub url: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct HistoryItem {
    pub title: String,
    pub url: String,
    pub ts: u64,
}

/// Look and feel of the Home page. Every field has a default, so older state files still load.
#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct HomeSettings {
    pub wallpaper: String,
    pub blur: f64,
    pub exposure: f64,
    pub opacity: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub clock_24h: bool,
    /// Light theme. Set from Home's toggle or from Settings; the strip, sidebar and find bar follow it.
    pub light: bool,
    /// Widget positions, styles and quick tasks. Owned by the Home page, stored as-is.
    pub widgets: serde_json::Value,
}

impl Default for HomeSettings {
    fn default() -> Self {
        HomeSettings {
            wallpaper: "ambient".into(),
            blur: 40.0,
            exposure: 1.0,
            opacity: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            clock_24h: true,
            light: false,
            widgets: serde_json::Value::Null,
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Data {
    pub spaces: Vec<Space>,
    pub current: usize,
    pub bookmarks: Vec<Bookmark>,
    pub next_id: u64,
    pub engine: String,
    pub pinned: bool,
    /// Minutes before a background tab is unloaded; 0 = never.
    #[serde(default = "default_sleep")]
    pub sleep_minutes: u64,
    #[serde(default)]
    pub home: HomeSettings,
    /// "vertical" (sidebar) or "horizontal" (tab row on top).
    #[serde(default = "default_layout")]
    pub layout: String,
}

fn default_sleep() -> u64 {
    10
}

fn default_layout() -> String {
    "vertical".into()
}

impl Default for Data {
    fn default() -> Self {
        Data {
            spaces: vec![Space {
                id: uuid::Uuid::new_v4().to_string(),
                name: "Home".into(),
                hue: 215,
                tabs: vec![Tab {
                    id: 1,
                    url: HOME_URL.into(),
                    title: "New Tab".into(),
                    loading: false,
                }],
                active: Some(1),
            }],
            current: 0,
            bookmarks: vec![],
            next_id: 2,
            engine: "duckduckgo".into(),
            pinned: true,
            sleep_minutes: default_sleep(),
            home: HomeSettings::default(),
            layout: default_layout(),
        }
    }
}

pub struct Model {
    pub data: Data,
    pub history: Vec<HistoryItem>,
    pub dir: PathBuf,
    pub zoom: f64,
    /// Current height (logical px) of the command bar; it shrinks to fit its results.
    pub palette_h: f64,
    /// Tabs that currently have a live webview.
    pub awake: HashSet<u64>,
    /// Tabs whose webview was really closed by the sleeper (only these count as "freed").
    pub slept: HashSet<u64>,
    pub last_active: HashMap<u64, Instant>,
    /// (mode, prefill) for the command bar that is open or about to open
    pub palette: Option<(String, String)>,
    /// Focus mode on Home: hides the strip and sidebar (only counts while Home is showing).
    pub focus: bool,
}

pub struct AppState(pub Mutex<Model>);

// ---------- views sent to the UI ----------

#[derive(Clone, Serialize)] // keep any existing derives, just add Clone
pub struct TabView {
    pub id: u64,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub asleep: bool,
}

#[derive(Clone, Serialize)]
pub struct SpaceView {
    pub name: String,
    pub hue: u16,
    pub count: usize,
}

#[derive(Clone, Serialize)]
pub struct Snapshot {
    pub spaces: Vec<SpaceView>,
    pub current: usize,
    pub tabs: Vec<TabView>,
    pub active_tab: Option<u64>,
    pub bookmarks: Vec<Bookmark>,
    pub engine: String,
    pub pinned: bool,
    pub sleep_minutes: u64,
    pub bookmarked: bool,
    pub layout: String,
    pub focus: bool,
    pub zoom: f64,
}

#[derive(Serialize)]
pub struct PaletteInit {
    pub mode: String,
    pub prefill: String,
}

/// What the Home page needs when it opens.
#[derive(Serialize)]
pub struct HomeInit {
    pub settings: HomeSettings,
    pub sleeping: usize,
    /// A rough estimate, not a measurement: about 90 MB per sleeping tab.
    pub freed_mb: usize,
    pub engine: String,
}

/// Lightweight periodic update for Home without cloning wallpaper/widgets JSON.
#[derive(Serialize)]
pub struct HomeStats {
    pub sleeping: usize,
    pub freed_mb: usize,
    pub clock_24h: bool,
    pub engine: String,
}

#[derive(Serialize)]
pub struct Item {
    pub kind: &'static str, // "tab" | "bookmark" | "history"
    pub title: String,
    pub url: String,
    pub tab_id: Option<u64>,
}

impl Model {
    pub fn load(dir: PathBuf) -> Model {
        let read = |name: &str| std::fs::read(dir.join(name)).ok();
        let mut data: Data = read("state.json")
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        if data.spaces.is_empty() {
            data = Data::default();
        }
        data.current = data.current.min(data.spaces.len() - 1);
        let history = read("history.json")
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Model {
            data,
            history,
            dir,
            zoom: 1.0,
            palette_h: 72.0,
            awake: HashSet::new(),
            slept: HashSet::new(),
            last_active: HashMap::new(),
            palette: None,
            focus: false,
        }
    }

    pub fn save(&self) {
        save_queue_push(&self.dir, Some(self.data.clone()), None);
    }

    pub fn save_history(&self) {
        save_queue_push(&self.dir, None, Some(self.history.clone()));
    }

    pub fn new_id(&mut self) -> u64 {
        let id = self.data.next_id;
        self.data.next_id += 1;
        id
    }

    pub fn space(&self) -> &Space {
        &self.data.spaces[self.data.current]
    }

    pub fn space_mut(&mut self) -> &mut Space {
        let i = self.data.current;
        &mut self.data.spaces[i]
    }

    pub fn active_tab_id(&self) -> Option<u64> {
        self.space().active
    }

    /// The active tab and the id of the space it lives in.
    pub fn active_tab_with_space(&self) -> Option<(Tab, String)> {
        let sp = self.space();
        let id = sp.active?;
        sp.tabs.iter().find(|t| t.id == id).map(|t| (t.clone(), sp.id.clone()))
    }

    pub fn active_is_home(&self) -> bool {
        self.active_tab_with_space().map(|(t, _)| t.url == HOME_URL).unwrap_or(false)
    }

    /// Merge fields into the Home settings (used by the Home page and the Settings overlay).
    pub fn patch_home(&mut self, patch: serde_json::Value) {
        if let Ok(mut cur) = serde_json::to_value(&self.data.home) {
            if let (Some(c), Some(p)) = (cur.as_object_mut(), patch.as_object()) {
                for (k, v) in p {
                    c.insert(k.clone(), v.clone());
                }
            }
            if let Ok(h) = serde_json::from_value(cur) {
                self.data.home = h;
            }
        }
    }

    pub fn recent_history(&self, n: usize) -> Vec<HistoryItem> {
        self.history.iter().rev().take(n).cloned().collect()
    }

    pub fn find_tab_mut(&mut self, id: u64) -> Option<&mut Tab> {
        self.data
            .spaces
            .iter_mut()
            .flat_map(|s| s.tabs.iter_mut())
            .find(|t| t.id == id)
    }

    /// Called once a minute: keep the visible tab fresh, return background tabs idle for too long.
    /// Home tabs never sleep: they are cheap and reload instantly.
    pub fn tick(&mut self, idle: Duration) -> Vec<u64> {
        let now = Instant::now();
        let current = self.space().active;
        if let Some(id) = current {
            self.last_active.insert(id, now);
        }
        let mut out = vec![];
        for t in self.data.spaces.iter().flat_map(|s| s.tabs.iter()) {
            if !self.awake.contains(&t.id)
                || t.loading
                || Some(t.id) == current
                || t.url == HOME_URL
            {
                continue;
            }
            let last = self.last_active.get(&t.id).copied().unwrap_or(now);
            if now.duration_since(last) >= idle {
                out.push(t.id);
            }
        }
        out
    }

    pub fn add_history(&mut self, url: &str, title: &str) {
        self.history.retain(|h| h.url != url);
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        self.history.push(HistoryItem { title: title.to_string(), url: url.to_string(), ts });
        if self.history.len() > HISTORY_CAP {
            let extra = self.history.len() - HISTORY_CAP;
            self.history.drain(..extra);
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        let sp = self.space();
        let active_url = self.active_tab_with_space().map(|(t, _)| t.url);
        Snapshot {
            spaces: self
                .data
                .spaces
                .iter()
                .map(|s| SpaceView { name: s.name.clone(), hue: s.hue, count: s.tabs.len() })
                .collect(),
            current: self.data.current,
            tabs: sp
                .tabs
                .iter()
                .map(|t| TabView {
                    id: t.id,
                    url: t.url.clone(),
                    title: t.title.clone(),
                    loading: t.loading,
                    asleep: t.url != HOME_URL && !self.awake.contains(&t.id),
                })
                .collect(),
            active_tab: sp.active,
            bookmarks: self.data.bookmarks.clone(),
            engine: self.data.engine.clone(),
            pinned: self.data.pinned,
            sleep_minutes: self.data.sleep_minutes,
            bookmarked: active_url
                .map(|u| self.data.bookmarks.iter().any(|b| b.url == u))
                .unwrap_or(false),
            layout: self.data.layout.clone(),
            focus: self.focus && self.active_is_home(),
            zoom: self.zoom,
        }
    }

    fn sleeping_count(&self) -> usize {
        self.data
            .spaces
            .iter()
            .flat_map(|s| s.tabs.iter())
            .filter(|t| t.url != HOME_URL && self.slept.contains(&t.id))
            .count()
    }

    pub fn home_init(&self) -> HomeInit {
        let sleeping = self.sleeping_count();
        HomeInit {
            settings: self.data.home.clone(),
            sleeping,
            freed_mb: sleeping * 90,
            engine: self.data.engine.clone(),
        }
    }

    pub fn home_stats(&self) -> HomeStats {
        let sleeping = self.sleeping_count();
        HomeStats {
            sleeping,
            freed_mb: sleeping * 90,
            clock_24h: self.data.home.clock_24h,
            engine: self.data.engine.clone(),
        }
    }

    /// Command-bar results: open tabs of this space, then bookmarks, then history.
    pub fn palette_query(&self, q: &str) -> Vec<Item> {
        let words: Vec<String> = q.to_lowercase().split_whitespace().map(String::from).collect();
        let hit = |title: &str, url: &str| {
            let hay = format!("{} {}", title.to_lowercase(), url.to_lowercase());
            words.iter().all(|w| hay.contains(w.as_str()))
        };
        let mut out: Vec<Item> = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        let mut push = |out: &mut Vec<Item>, it: Item| {
            if out.len() < 8 && !seen.contains(&it.url) {
                seen.push(it.url.clone());
                out.push(it);
            }
        };
        for t in &self.space().tabs {
            if t.url != HOME_URL && hit(&t.title, &t.url) {
                push(&mut out, Item { kind: "tab", title: t.title.clone(), url: t.url.clone(), tab_id: Some(t.id) });
            }
        }
        for b in &self.data.bookmarks {
            if hit(&b.title, &b.url) {
                push(&mut out, Item { kind: "bookmark", title: b.title.clone(), url: b.url.clone(), tab_id: None });
            }
        }
        for h in self.history.iter().rev() {
            if hit(&h.title, &h.url) {
                push(&mut out, Item { kind: "history", title: h.title.clone(), url: h.url.clone(), tab_id: None });
            }
        }
        out
    }
}

// ---------- input -> URL ----------

pub fn host_of(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
        .unwrap_or_else(|| url.to_string())
}

fn engine_base(engine: &str) -> &'static str {
    match engine {
        "google" => "https://www.google.com/search",
        "brave" => "https://search.brave.com/search",
        "kagi" => "https://kagi.com/search",
        _ => "https://duckduckgo.com/",
    }
}

/// A typed address becomes a URL; anything else becomes a search.
pub fn resolve_input(input: &str, engine: &str) -> Option<Url> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(u) = Url::parse(s) {
        if matches!(u.scheme(), "http" | "https") && u.has_host() {
            return Some(u);
        }
    }
    let looks_like_host = !s.contains(char::is_whitespace)
        && (s.contains('.') || s.starts_with("localhost"))
        && !s.starts_with('.')
        && !s.ends_with('.');
    if looks_like_host {
        if let Ok(u) = Url::parse(&format!("https://{s}")) {
            if let Some(h) = u.host_str() {
                let local = h == "localhost" || h.parse::<std::net::IpAddr>().is_ok();
                if local {
                    return Url::parse(&format!("http://{s}")).ok();
                }
                return Some(u);
            }
        }
    }
    Url::parse_with_params(engine_base(engine), &[("q", s)]).ok()
}

struct SaveQueue {
    dir: Option<PathBuf>,
    data: Option<Data>,
    history: Option<Vec<HistoryItem>>,
    writing: bool,
}

static SAVE_Q: OnceLock<(Mutex<SaveQueue>, Condvar)> = OnceLock::new();

fn save_sync() -> &'static (Mutex<SaveQueue>, Condvar) {
    SAVE_Q.get_or_init(|| {
        std::thread::spawn(|| save_worker());
        (
            Mutex::new(SaveQueue {
                dir: None,
                data: None,
                history: None,
                writing: false,
            }),
            Condvar::new(),
        )
    })
}

fn write_atomic(dir: &PathBuf, name: &str, bytes: Vec<u8>) {
    let tmp = dir.join(format!("{name}.tmp"));
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(tmp, dir.join(name));
    }
}

fn save_worker() {
    let (lock, cv) = save_sync();
    loop {
        let (dir, data, history) = {
            let mut q = lock.lock().unwrap();
            while q.data.is_none() && q.history.is_none() {
                q = cv.wait(q).unwrap();
            }
            q.writing = true;
            (q.dir.clone(), q.data.take(), q.history.take())
        };
        if let Some(dir) = dir {
            if let Some(d) = data {
                if let Ok(b) = serde_json::to_vec(&d) {
                    write_atomic(&dir, "state.json", b);
                }
            }
            if let Some(h) = history {
                if let Ok(b) = serde_json::to_vec(&h) {
                    write_atomic(&dir, "history.json", b);
                }
            }
        }
        let mut q = lock.lock().unwrap();
        q.writing = false;
        cv.notify_all();
    }
}

fn save_queue_push(dir: &PathBuf, data: Option<Data>, history: Option<Vec<HistoryItem>>) {
    let (lock, cv) = save_sync();
    let mut q = lock.lock().unwrap();
    q.dir = Some(dir.clone());
    if let Some(d) = data {
        q.data = Some(d);
    }
    if let Some(h) = history {
        q.history = Some(h);
    }
    cv.notify_all();
}

pub fn flush_saves() {
    let Some((lock, cv)) = SAVE_Q.get() else { return };
    let mut q = lock.lock().unwrap();
    while q.data.is_some() || q.history.is_some() || q.writing {
        q = cv.wait(q).unwrap();
    }
}
