#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod keys;
mod model;

use model::{AppState, Model, EDGE_W, SIDEBAR_W};
use std::sync::Mutex;
use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl};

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
        ])
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Resized(_) => browser::layout(window.app_handle()),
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
            app.manage(AppState(Mutex::new(model)));

            // Native Windows title bar, in its dark variant.
            let window = WindowBuilder::new(app, "main")
                .title("Quill")
                .theme(Some(Theme::Dark))
                .inner_size(1280.0, 820.0)
                .min_inner_size(720.0, 480.0)
                .build()?;

            let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
            let side = if pinned { SIDEBAR_W } else { EDGE_W };
            window.add_child(
                WebviewBuilder::new("sidebar", WebviewUrl::App("index.html".into())),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(side, size.height),
            )?;

            // No menu bar: shortcuts are system-wide while Quill is focused (see keys.rs).
            keys::set_active(app.handle(), true);

            let handle = app.handle().clone();
            browser::bg(&handle, |a| browser::boot(&a));
            browser::start_sleeper(&handle);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Quill");
}
