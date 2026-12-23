#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod keys;
mod model;

use model::{AppState, Model, EDGE_W, RESIZE_W, SIDEBAR_W, STRIP_H, TABS_H};
use std::sync::Mutex;
use tauri::webview::WebviewBuilder;
use tauri::window::{Color, WindowBuilder};
use tauri::{LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl};

/// Mockup sizes (browser.rs uses the same values).

/// The chrome grey shared by the sidebar, the top strip and the resize edges.
const CHROME_BG: Color = Color(28, 28, 30, 255);

fn main() {
    tauri::Builder::default()
        .plugin(keys::plugin())
        .invoke_handler(tauri::generate_handler![
            browser::get_state,
            browser::palette_init,
            browser::palette_query,
            browser::palette_submit,
            browser::palette_open,
            browser::palette_close,
            browser::palette_resize,
            browser::home_init,
            browser::home_stats,
            browser::home_search,
            browser::home_open,
            browser::cmd_set_home,
            browser::cmd_new_tab,
            browser::cmd_open_location,
            browser::cmd_activate_tab,
            browser::cmd_close_tab,
            browser::cmd_back,
            browser::cmd_forward,
            browser::cmd_reload,
            browser::cmd_toggle_bookmark,
            browser::cmd_remove_bookmark,
            browser::cmd_open_url,
            browser::cmd_switch_space,
            browser::cmd_add_space,
            browser::cmd_rename_space,
            browser::cmd_delete_space,
            browser::cmd_clear_space_data,
            browser::cmd_clear_history,
            browser::cmd_set_engine,
            browser::cmd_set_sleep,
            browser::cmd_toggle_sidebar,
            browser::cmd_peek,
            browser::cmd_win_drag,
            browser::cmd_win_drag_start,
            browser::cmd_win_drag_step,
            browser::cmd_win_min,
            browser::cmd_win_max,
            browser::cmd_win_close,
            browser::cmd_win_is_max,
            browser::cmd_win_resize,
            browser::cmd_open_menu,
            browser::cmd_close_overlay,
            browser::cmd_open_settings,
            browser::cmd_menu_action,
            browser::cmd_zoom,
            browser::cmd_set_layout,
            browser::cmd_focus,
            browser::cmd_focus_peek,
            browser::home_history,
            browser::cmd_home_patch,
            browser::cmd_wp_sync,
            browser::cmd_wp_get,
            browser::cmd_suggest,
            browser::cmd_suggest_hide,
            browser::cmd_go_page,
            browser::cmd_bar_open,
            browser::cmd_bar_close,
            browser::cmd_open_full_settings,
        ])
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Resized(_) => browser::request_layout(window.app_handle()),
                    tauri::WindowEvent::Focused(on) => keys::set_active(window.app_handle(), *on),
                    _ => {}
                }
            }
        })
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let model = Model::load(dir);
            let pinned = model.data.pinned;
            let horizontal = model.data.layout == "horizontal";
            app.manage(AppState(Mutex::new(model)));

            // No native title bar: the top strip webview draws the window buttons.
            let window = WindowBuilder::new(app, "main")
                .title("Quill")
                .decorations(false)
                .shadow(false)
                .theme(Some(Theme::Dark))
                .background_color(CHROME_BG)
                .inner_size(1280.0, 820.0)
                .min_inner_size(720.0, 480.0)
                .build()?;

            let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
            // Start in the saved layout, so the window does not open vertical and switch a moment later.
            let top = if horizontal { STRIP_H + TABS_H } else { STRIP_H };
            let side = if horizontal { 1.0 } else if pinned { SIDEBAR_W } else { EDGE_W };
            let body_h = (size.height - top - RESIZE_W).max(1.0);
            window.add_child(
                WebviewBuilder::new("sidebar", WebviewUrl::App("index.html".into())),
                LogicalPosition::new(0.0, top),
                LogicalSize::new(side, body_h),
            )?;
            window.add_child(
                WebviewBuilder::new("strip", WebviewUrl::App("strip.html".into()))
                    .background_color(CHROME_BG),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(size.width, top),
            )?;
            // The window has no native frame, so thin webviews on three sides catch resize drags.
            for (label, x, y, w, h) in [
                ("edge-l", 0.0, top, RESIZE_W, body_h),
                ("edge-r", size.width - RESIZE_W, top, RESIZE_W, body_h),
                ("edge-b", 0.0, size.height - RESIZE_W, size.width, RESIZE_W),
            ] {
                window.add_child(
                    WebviewBuilder::new(label, WebviewUrl::App("edge.html".into()))
                        .background_color(CHROME_BG),
                    LogicalPosition::new(x, y),
                    LogicalSize::new(w, h),
                )?;
            }

            // No menu bar: shortcuts are system-wide while Quill is focused (see keys.rs).
            keys::set_active(app.handle(), true);
            keys::start_watch(app.handle());

            let handle = app.handle().clone();
            browser::bg(&handle, |a| {
                browser::boot(&a);
                browser::prewarm(&a);
            });
            browser::start_sleeper(&handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Quill")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                model::flush_saves();
            }
        });
}
