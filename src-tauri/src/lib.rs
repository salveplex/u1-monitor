use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::net::Ipv4Addr;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Emitter, Manager};
use tauri::{WebviewUrl, WebviewWindowBuilder, WindowEvent};

mod extras;
mod tray;

pub struct PrinterState {
    ip: Mutex<String>,
    /// Open binary channels, one per window that watches a camera.
    feeds: Mutex<Vec<(&'static str, Channel<InvokeResponseBody>)>>,
    frames: Mutex<std::collections::HashMap<String, Vec<u8>>>,
    /// False while every window is hidden or minimized: camera streams are then paused to save CPU, GPU and printer load.
    active: std::sync::atomic::AtomicBool,
}

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(5)).build().unwrap_or_default()
});

pub fn client() -> reqwest::Client { HTTP.clone() }

impl PrinterState {
    /// Current printer address; survives a poisoned lock.
    pub fn ip(&self) -> String { self.ip.lock().map(|g| g.clone()).unwrap_or_else(|e| e.into_inner().clone()) }

    pub fn is_active(&self) -> bool { self.active.load(std::sync::atomic::Ordering::Relaxed) }

    fn has_viewers(&self, camera: &str) -> bool {
        self.feeds.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(name, _)| *name == camera)
    }

    fn last_frame(&self, camera: &str) -> Option<Vec<u8>> { self.frames.lock().unwrap_or_else(|e| e.into_inner()).get(camera).cloned() }

    /// Send one raw JPEG to every window watching `camera`; windows that went away are dropped.
    fn broadcast(&self, camera: &str, jpeg: &[u8]) {
        self.frames.lock().unwrap_or_else(|e| e.into_inner()).insert(camera.to_string(), jpeg.to_vec());
        self.feeds.lock().unwrap_or_else(|e| e.into_inner()).retain(|(name, channel)| {
            *name != camera || channel.send(InvokeResponseBody::Raw(jpeg.to_vec())).is_ok()
        });
    }
}

fn valid_ip(ip: &str) -> Result<String, String> {
    let address: Ipv4Addr = ip.trim().parse().map_err(|_| "Enter a valid IPv4 address".to_string())?;
    if !(address.is_private() || address.is_link_local() || address.is_loopback()) {
        return Err("Use a printer address on your local network".into());
    }
    Ok(address.to_string())
}

/// True while at least one window is on screen.
#[tauri::command]
fn app_active(state: tauri::State<'_, Arc<PrinterState>>) -> bool { state.is_active() }

#[tauri::command]
fn set_printer(ip: String, state: tauri::State<'_, Arc<PrinterState>>) -> Result<(), String> {
    let valid = valid_ip(&ip)?;
    *state.ip.lock().unwrap_or_else(|e| e.into_inner()) = valid;
    Ok(())
}

#[tauri::command]
fn subscribe_camera(camera: String, on_frame: Channel<InvokeResponseBody>, state: tauri::State<'_, Arc<PrinterState>>) -> Result<(), String> {
    let camera: &'static str = match camera.as_str() { "built" => "built", "usb" => "usb", _ => return Err("Unknown camera".into()) };
    state.feeds.lock().map_err(|e| e.to_string())?.push((camera, on_frame));
    Ok(())
}

#[tauri::command]
async fn status(state: tauri::State<'_, Arc<PrinterState>>) -> Result<Value, String> {
    let ip = state.ip();
    let url = format!("http://{ip}/printer/objects/query?print_stats&toolhead&display_status&gcode_move&extruder&extruder1&extruder2&extruder3&heater_bed&print_task_config");
    client().get(url).timeout(Duration::from_secs(5)).send().await
        .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?
        .json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn snapshot(state: tauri::State<'_, Arc<PrinterState>>) -> Result<String, String> {
    if !state.is_active() { return Err("paused".into()); } // every window is hidden: nobody is looking
    let ip = state.ip();
    let bytes = client().get(format!("http://{ip}/screen/snapshot"))
        .timeout(Duration::from_secs(4)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

#[tauri::command]
async fn control(action: String, speed: Option<u32>, state: tauri::State<'_, Arc<PrinterState>>) -> Result<(), String> {
    let ip = state.ip();
    let path = match action.as_str() {
        "pause" => "/printer/print/pause".to_string(),
        "resume" => "/printer/print/resume".to_string(),
        "stop" => "/printer/print/cancel".to_string(),
        "speed" => format!("/printer/gcode/script?script=M220%20S{}", speed.filter(|v| (10..=200).contains(v)).ok_or("Speed must be 10–200%")?),
        _ => return Err("Unknown command".into()),
    };
    client().post(format!("http://{ip}{path}"))
        .timeout(Duration::from_secs(5)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn history(start: u32, state: tauri::State<'_, Arc<PrinterState>>) -> Result<Value, String> {
    let ip = state.ip();
    client().get(format!("http://{ip}/server/history/list?limit=20&start={start}&order=desc"))
        .timeout(Duration::from_secs(8)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn history_totals(state: tauri::State<'_, Arc<PrinterState>>) -> Result<Value, String> {
    let ip = state.ip();
    client().get(format!("http://{ip}/server/history/totals"))
        .timeout(Duration::from_secs(8)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn job_estimate(filename: String, state: tauri::State<'_, Arc<PrinterState>>) -> Result<Option<f64>, String> {
    if filename.is_empty() || filename.starts_with('/') || filename.split('/').any(|s| s == "..") {
        return Ok(None);
    }
    let ip = state.ip();
    let mut url = reqwest::Url::parse(&format!("http://{ip}/server/files/metadata")).map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("filename", &filename);
    let data: Value = client().get(url).timeout(Duration::from_secs(5)).send().await
        .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    Ok(data["result"]["estimated_time"].as_f64().filter(|v| v.is_finite() && *v > 0.0))
}

#[tauri::command]
async fn thumbnail(filename: String, state: tauri::State<'_, Arc<PrinterState>>) -> Result<Option<String>, String> {
    if filename.is_empty() || filename.starts_with('/') || filename.split('/').any(|s| s == "..") { return Ok(None); }
    let ip = state.ip();
    let client = client();
    let mut metadata_url = reqwest::Url::parse(&format!("http://{ip}/server/files/metadata")).map_err(|e| e.to_string())?;
    metadata_url.query_pairs_mut().append_pair("filename", &filename);
    let data: Value = client.get(metadata_url).timeout(Duration::from_secs(5)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let Some(thumbs) = data["result"]["thumbnails"].as_array() else { return Ok(None) };
    let best = thumbs.iter().filter_map(|t| Some((t["width"].as_u64()?, t["relative_path"].as_str()?)))
        .min_by_key(|(w,_)| w.abs_diff(150));
    let Some((_,relative)) = best else { return Ok(None) };
    if relative.starts_with('/') || relative.split('/').any(|s| s == "..") { return Ok(None) }
    let folder = filename.rsplit_once('/').map(|(p,_)| format!("{p}/")).unwrap_or_default();
    let mut image_url = reqwest::Url::parse(&format!("http://{ip}/server/files/gcodes/")).map_err(|e| e.to_string())?;
    image_url.path_segments_mut().map_err(|_| "Bad thumbnail path")?
        .pop_if_empty().extend(format!("{folder}{relative}").split('/'));
    let bytes = client.get(image_url).timeout(Duration::from_secs(5)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > 2_000_000 { return Ok(None) }
    let mime = if relative.to_ascii_lowercase().ends_with(".png") { "image/png" } else { "image/jpeg" };
    Ok(Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes))))
}

#[tauri::command]
async fn history_action(action: String, value: String, state: tauri::State<'_, Arc<PrinterState>>) -> Result<(), String> {
    let bad = value.is_empty() || value.len() > 512 || value.starts_with('/') || value.split('/').any(|s| s == "..") || value.chars().any(char::is_control);
    if bad { return Err("Invalid job".into()) }
    let ip = state.ip();
    let client = client();
    let (path, key) = match action.as_str() {
        "reprint" => ("/printer/print/start", "filename"),
        "delete" => ("/server/history/job", "uid"),
        _ => return Err("Unknown history action".into()),
    };
    let mut url = reqwest::Url::parse(&format!("http://{ip}{path}")).map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair(key, &value);
    let request = if action == "delete" { client.delete(url) } else { client.post(url) };
    request.timeout(Duration::from_secs(8)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn screen_touch(x: u32, y: u32, action: String, state: tauri::State<'_, Arc<PrinterState>>) -> Result<(), String> {
    let ip = state.ip();
    if !matches!(action.as_str(), "down" | "move" | "up") { return Err("Invalid touch".into()); }
    client().post(format!("http://{ip}/screen/touch?a={action}&x={x}&y={y}"))
        .timeout(Duration::from_secs(3)).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn detach_camera(camera: String, app: tauri::AppHandle) -> Result<(), String> {
    if !matches!(camera.as_str(), "built" | "screen" | "usb" | "status") { return Err("Unknown camera".into()); }
    let label = format!("feed-{camera}");
    if let Some(window) = app.get_webview_window(&label) {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?detached={camera}").into());
    let window = WebviewWindowBuilder::new(&app, &label, url)
        .title(format!("U1 Monitor · {camera}"))
        .inner_size(if camera == "status" { 400.0 } else { 550.0 }, if camera == "status" { 420.0 } else { 380.0 })
        .min_inner_size(if camera == "status" { 340.0 } else { 240.0 }, if camera == "status" { 300.0 } else { 170.0 })
        .decorations(false)
        .build().map_err(|e| e.to_string())?;
    extras::remember(&app, &window, true);
    let app_copy = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event { let _ = app_copy.emit("camera-docked", camera.clone()); }
    });
    Ok(())
}

#[tauri::command]
fn dock_camera(camera: String, app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(&format!("feed-{camera}")) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn open_mini_camera(camera: String, index: usize, app: tauri::AppHandle, right: f64, top: f64, bottom: f64) -> Result<(), String> {
    if !matches!(camera.as_str(), "built" | "screen" | "usb") || index > 2 { return Err("Unknown camera".into()); }
    let height = ((bottom - top - 36.0) / 3.0).clamp(150.0, 220.0);
    let width = (height * 1.62).max(250.0);
    let left = (right - width - 16.0).max(0.0);
    let label = format!("mini-{camera}");
    if let Some(window) = app.get_webview_window(&label) {
        window.show().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?detached={camera}&mini=1").into());
    let mini = WebviewWindowBuilder::new(&app, &label, url)
        .title(format!("U1 Monitor · {camera}"))
        .inner_size(width, height)
        .min_inner_size(240.0, 150.0)
        .position(left, top + index as f64 * (height + 10.0))
        .decorations(false)
        .always_on_top(true)
        .build().map_err(|e| e.to_string())?;
    extras::remember(&app, &mini, true);
    Ok(())
}

#[tauri::command]
fn exit_miniview(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        main.show().map_err(|e| e.to_string())?;
        main.set_focus().map_err(|e| e.to_string())?;
    }
    for camera in ["built", "screen", "usb"] {
        if let Some(window) = app.get_webview_window(&format!("mini-{camera}")) {
            window.close().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn jpeg_frame(data: &[u8]) -> Option<(usize, usize)> {
    let start = data.windows(2).position(|v| v == [0xff, 0xd8])?;
    let end = data[start + 2..].windows(2).position(|v| v == [0xff, 0xd9])? + start + 4;
    Some((start, end))
}

async fn camera_loop(state: Arc<PrinterState>, camera: &'static str, path: &'static str) {
    let client = client();
    loop {
        if !state.is_active() {
            tokio::time::sleep(Duration::from_millis(500)).await;
            continue;
        }
        let ip = state.ip();
        if let Ok(response) = client.get(format!("http://{ip}{path}")).send().await
            && response.status().is_success()
        {
            {
                let mut response = response;
                let mut buffer = Vec::with_capacity(512_000);
                loop {
                    if state.ip() != ip || !state.is_active() { break; }
                    let chunk = tokio::time::timeout(Duration::from_secs(6), response.chunk()).await;
                    match chunk {
                        Ok(Ok(Some(bytes))) => buffer.extend_from_slice(&bytes),
                        _ => break,
                    }
                    // No frame-rate cap: every picture the printer sends is shown as soon as it is complete.
                    // If several complete pictures arrived together, only the newest one is sent, so the view never lags behind.
                    while let Some((start, end)) = jpeg_frame(&buffer) {
                        let newer_waiting = jpeg_frame(&buffer[end..]).is_some();
                        if !newer_waiting && state.has_viewers(camera) {
                            state.broadcast(camera, &buffer[start..end]);
                        }
                        buffer.drain(..end);
                    }
                    if buffer.len() > 8_000_000 { buffer.clear(); break; }
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_notification::init());
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])));
    builder
        .manage(Arc::new(PrinterState { ip: Mutex::new("10.0.0.16".into()), feeds: Mutex::new(Vec::new()), frames: Mutex::new(Default::default()), active: std::sync::atomic::AtomicBool::new(true) }))
        .setup(|app| {
            let state = app.state::<Arc<PrinterState>>().inner().clone();
            let watcher = state.clone();
            let handle = app.handle().clone();
            // Every half second: is any window actually on screen? If not, the camera streams rest.
            tauri::async_runtime::spawn(async move {
                loop {
                    let shown = handle.webview_windows().values().any(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false));
                    watcher.active.store(shown, std::sync::atomic::Ordering::Relaxed);
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
            });
            tauri::async_runtime::spawn(camera_loop(state.clone(), "built", "/webcam/stream.mjpg?fps=30"));
            tauri::async_runtime::spawn(camera_loop(state, "usb", "/webcam2/stream.mjpg?fps=30"));
            app.manage(extras::Memory::load(app.handle()));
            app.manage(Arc::new(extras::Notify::new()));
            if let Some(main) = app.get_webview_window("main") { extras::remember(app.handle(), &main, !std::env::args().any(|a| a == "--hidden") ); }
            tray::setup(app.handle())?;
            tray::prepare_shot(app.handle());
            // Started by Windows at login: stay in the tray until the user opens the window.
            if std::env::args().any(|a| a == "--hidden")
                && let Some(main) = app.get_webview_window("main")
            {
                let _ = main.hide();
            }
            tauri::async_runtime::spawn(tray::tray_loop(app.handle().clone(), app.state::<Arc<PrinterState>>().inner().clone(), app.state::<Arc<extras::Notify>>().inner().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![app_active, tray::open_whats_new, set_printer, subscribe_camera, status, snapshot, control, history, history_totals, job_estimate, thumbnail, history_action, screen_touch, detach_camera, dock_camera, open_mini_camera, exit_miniview, tray::set_tray_labels, tray::app_info, tray::check_update, tray::install_latest, tray::revert_update, tray::autostart_enabled, tray::set_autostart, extras::window_restored, extras::shot_move_main, extras::save_snapshot, extras::reveal_snapshot, extras::discover_printers, extras::printer_name, extras::timelapse_get, extras::timelapse_set, extras::timelapse_files, extras::open_timelapse, extras::set_notifications, tray::shot_mode, tray::shot_mark, tray::shot_selftest, tray::shot_show_main, tray::quit_app, tray::hide_to_tray])
        .run(tauri::generate_context!())
        .expect("error while running U1 Monitor preview");
}
