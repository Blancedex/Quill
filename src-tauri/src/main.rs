#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![cfg_attr(windows, allow(dead_code, unused_imports))]

mod browser;
#[cfg(windows)]
mod keys;
mod model;

use model::{AppState, Model, EDGE_W, SIDEBAR_W};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl, Wry};

/// Menu item with an accelerator; falls back to no accelerator if it fails to parse.
fn item(app: &impl Manager<Wry>, id: &str, text: &str, acc: &str) -> tauri::Result<MenuItem<Wry>> {
    MenuItemBuilder::with_id(id, text)
        .accelerator(acc)
        .build(app)
        .or_else(|_| MenuItemBuilder::with_id(id, text).build(app))
}

fn build_menu(app: &impl Manager<Wry>) -> tauri::Result<Menu<Wry>> {
    let app_menu = SubmenuBuilder::new(app, "Quill").about(None).separator();
    #[cfg(target_os = "macos")]
    let app_menu = app_menu.hide().hide_others().separator();
    let app_menu = app_menu.quit().build()?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new_tab", "New Tab", "CmdOrCtrl+T")?)
        .item(&item(app, "open_location", "Open Location…", "CmdOrCtrl+L")?)
        .item(&item(app, "close_tab", "Close Tab", "CmdOrCtrl+W")?)
        .separator()
        .item(&item(app, "bookmark", "Bookmark This Page", "CmdOrCtrl+D")?)
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .item(&item(app, "reload", "Reload", "CmdOrCtrl+R")?)
        .item(&item(app, "back", "Back", "CmdOrCtrl+[")?)
        .item(&item(app, "forward", "Forward", "CmdOrCtrl+]")?)
        .separator()
        .item(&item(app, "toggle_sidebar", "Toggle Sidebar", "CmdOrCtrl+\\")?)
        .separator()
        .item(&item(app, "zoom_in", "Zoom In", "CmdOrCtrl+=")?)
        .item(&item(app, "zoom_out", "Zoom Out", "CmdOrCtrl+-")?)
        .item(&item(app, "zoom_reset", "Actual Size", "CmdOrCtrl+0")?)
        .build()?;

    let tabs = SubmenuBuilder::new(app, "Tabs")
        .item(&item(app, "next_tab", "Next Tab", "CmdOrCtrl+Alt+Right")?)
        .item(&item(app, "prev_tab", "Previous Tab", "CmdOrCtrl+Alt+Left")?)
        .separator()
        .item(&item(app, "next_space", "Next Space", "CmdOrCtrl+Alt+Down")?)
        .item(&item(app, "prev_space", "Previous Space", "CmdOrCtrl+Alt+Up")?)
        .build()?;

    let window = SubmenuBuilder::new(app, "Window").minimize().build()?;

    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &tabs, &window])
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(keys::plugin());
    builder
        .invoke_handler(tauri::generate_handler![
            browser::get_state,
            browser::palette_init,
            browser::palette_query,
            browser::palette_submit,
            browser::palette_open,
            browser::palette_close,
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
                    #[cfg(windows)]
                    tauri::WindowEvent::Focused(on) => keys::set_active(window.app_handle(), *on),
                    _ => {}
                }
            }
        })
        .on_menu_event(|app, event| browser::menu_action(app, event.id().as_ref()))
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let model = Model::load(dir);
            let pinned = model.data.pinned;
            app.manage(AppState(Mutex::new(model)));

            let builder = WindowBuilder::new(app, "main")
                .title("Quill")
                .inner_size(1280.0, 820.0)
                .min_inner_size(720.0, 480.0);
            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
            let window = builder.build()?;

            let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
            let side = if pinned { SIDEBAR_W } else { EDGE_W };
            window.add_child(
                WebviewBuilder::new("sidebar", WebviewUrl::App("index.html".into())),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(side, size.height),
            )?;

            // Windows uses system-wide shortcuts instead of a menu bar (see keys.rs).
            #[cfg(not(windows))]
            {
                match build_menu(app) {
                    Ok(menu) => {
                        app.set_menu(menu)?;
                    }
                    Err(e) => eprintln!("quill: menu failed: {e}"),
                }
            }
            #[cfg(windows)]
            keys::set_active(app.handle(), true);

            let handle = app.handle().clone();
            browser::bg(&handle, |a| browser::boot(&a));
            browser::start_sleeper(&handle);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Quill");
}
