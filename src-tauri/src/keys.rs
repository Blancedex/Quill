//! WebView2 swallows keystrokes while a page has focus, so menu
//! accelerators never fire there. Instead the shortcuts are registered system-wide,
//! but only while Quill's window is focused (see `set_active`).

use crate::browser;
use std::sync::OnceLock;
use tauri::{plugin::TauriPlugin, AppHandle, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const KEYS: &[(&str, &str)] = &[
    ("Ctrl+T", "new_tab"),
    ("Ctrl+L", "open_location"),
    ("Ctrl+W", "close_tab"),
    ("Ctrl+D", "bookmark"),
    ("Ctrl+R", "reload"),
    ("Ctrl+H", "history"),
    ("Ctrl+B", "bookmarks"),
    ("Ctrl+J", "downloads"),
    ("Ctrl+BracketLeft", "back"),
    ("Ctrl+BracketRight", "forward"),
    ("Ctrl+Backslash", "toggle_sidebar"),
    ("Ctrl+Equal", "zoom_in"),
    ("Ctrl+Minus", "zoom_out"),
    ("Ctrl+0", "zoom_reset"),
    ("Ctrl+Alt+ArrowRight", "next_tab"),
    ("Ctrl+Alt+ArrowLeft", "prev_tab"),
    ("Ctrl+Alt+ArrowDown", "next_space"),
    ("Ctrl+Alt+ArrowUp", "prev_space"),
];

fn table() -> &'static Vec<(Shortcut, &'static str)> {
    static T: OnceLock<Vec<(Shortcut, &'static str)>> = OnceLock::new();
    T.get_or_init(|| {
        KEYS.iter()
            .filter_map(|(k, id)| match k.parse::<Shortcut>() {
                Ok(s) => Some((s, *id)),
                Err(e) => {
                    eprintln!("quill: bad shortcut {k}: {e}");
                    None
                }
            })
            .collect()
    })
}

pub fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                if let Some((_, id)) = table().iter().find(|(s, _)| s == shortcut) {
                    browser::menu_action(app, id);
                }
            }
        })
        .build()
}

/// Register the shortcuts while Quill is focused; release them when it isn't.
pub fn set_active(app: &AppHandle, on: bool) {
    let gs = app.global_shortcut();
    for (s, _) in table() {
        let _ = if on { gs.register(s.clone()) } else { gs.unregister(s.clone()) };
    }
}
