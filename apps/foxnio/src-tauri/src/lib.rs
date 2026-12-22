pub mod config;
pub mod gateway;
pub mod mobile_core;
#[cfg(desktop)]
pub mod sidecar;

use crate::config::ProfileStore;
use crate::gateway::{auto_boot_local_if_needed, start_gateway, TauriAssetSource};
#[cfg(desktop)]
use crate::sidecar::LocalServerManager;
use std::sync::Arc;
#[cfg(desktop)]
use tauri::RunEvent;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use url::Url;

#[cfg(desktop)]
struct DesktopCleanup {
    local_server: Arc<LocalServerManager>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("foxnio"));
            let store = ProfileStore::load(data_dir.join("profiles.json"));
            let assets = Arc::new(TauriAssetSource(app.handle().clone()));

            #[cfg(desktop)]
            let resource_dir = app.path().resource_dir().ok();
            #[cfg(desktop)]
            let local_server = Arc::new(LocalServerManager::new(
                30177,
                resource_dir,
                Some(data_dir.clone()),
            ));
            #[cfg(desktop)]
            app.manage(DesktopCleanup {
                local_server: local_server.clone(),
            });

            let (port, launch_token, state) = tauri::async_runtime::block_on(async {
                start_gateway(
                    data_dir,
                    store,
                    assets,
                    #[cfg(desktop)]
                    Some(local_server),
                )
                .await
            })
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            tauri::async_runtime::block_on(auto_boot_local_if_needed(state));

            let bootstrap_url = Url::parse(&format!(
                "http://127.0.0.1:{port}/_foxnio/bootstrap?token={launch_token}"
            ))?;

            let nav_handle = app.handle().clone();
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(bootstrap_url))
                .on_navigation(move |url| {
                    let scheme = url.scheme();
                    if scheme == "about" || scheme == "blob" || scheme == "data" {
                        return true;
                    }
                    if scheme == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port() == Some(port)
                    {
                        return true;
                    }
                    if scheme == "http" || scheme == "https" {
                        let _ = nav_handle.opener().open_url(url.as_str(), None::<&str>);
                    }
                    false
                });

            #[cfg(desktop)]
            let builder = builder
                .title("FOXNIO")
                .background_color(tauri::window::Color(24, 24, 27, 255))
                .inner_size(1280.0, 840.0)
                .min_inner_size(380.0, 560.0);

            let _window = builder.build()?;

            #[cfg(target_os = "ios")]
            _window.with_webview(move |webview| {
                extern "C" {
                    fn foxnio_install_image_export(view: *mut std::ffi::c_void, port: u16);
                }
                // SAFETY: with_webview runs on the main thread and the WKWebView
                // remains alive for this call. The export handler holds it weakly.
                unsafe { foxnio_install_image_export(webview.inner(), port) }
            })?;

            #[cfg(desktop)]
            setup_desktop_tray(app, port)?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building FOXNIO application");

    app.run(|app_handle, event| {
        #[cfg(desktop)]
        if let RunEvent::Exit = event {
            if let Some(cleanup) = app_handle.try_state::<DesktopCleanup>() {
                cleanup.local_server.stop_blocking();
            }
        }
        #[cfg(not(desktop))]
        let _ = (app_handle, event);
    });
}

#[cfg(desktop)]
fn setup_desktop_tray(app: &tauri::App, port: u16) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let open_item = MenuItemBuilder::with_id("open", "Open FOXNIO").build(app)?;
    let switch_item = MenuItemBuilder::with_id("switch", "Switch Server").build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&open_item, &switch_item, &quit_item])
        .build()?;

    let mut tray = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            "switch" => {
                if let Some(win) = app.get_webview_window("main") {
                    if let Ok(url) = Url::parse(&format!("http://127.0.0.1:{port}/_foxnio/")) {
                        let _ = win.navigate(url);
                    }
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
