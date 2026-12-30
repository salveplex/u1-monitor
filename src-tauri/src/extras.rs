//! Snapshots, remembered window positions, printer search, timelapse and print notifications.
use crate::{PrinterState, client};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

// ---- Snapshots -----------------------------------------------------------------------------------

fn snapshot_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app.path().picture_dir().map_err(|e| e.to_string())?;
    let dir = base.join("U1 Monitor");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Save the newest picture of a camera as a JPEG in Pictures\U1 Monitor and return its path.
#[tauri::command]
pub async fn save_snapshot(camera: String, stamp: String, app: AppHandle, state: tauri::State<'_, Arc<PrinterState>>) -> Result<String, String> {
    if !stamp.chars().all(|c| c.is_ascii_digit() || c == '-') || stamp.len() > 24 { return Err("Bad time stamp".into()); }
    let bytes: Vec<u8> = match camera.as_str() {
        "built" | "usb" => state.last_frame(&camera).ok_or("No picture from the camera yet")?,
        "screen" => client().get(format!("http://{}/screen/snapshot", state.ip())).timeout(Duration::from_secs(4)).send().await
            .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?.to_vec(),
        _ => return Err("Unknown camera".into()),
    };
    // The printer screen is not always a JPEG, so pick the extension from the picture itself.
    let extension = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) { "png" } else if bytes.starts_with(b"BM") { "bmp" } else if bytes.starts_with(&[0xff, 0xd8]) { "jpg" } else { "img" };
    let path = snapshot_dir(&app)?.join(format!("U1-{camera}-{stamp}.{extension}"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Show a saved snapshot in Explorer.
#[tauri::command]
pub fn reveal_snapshot(path: String, app: AppHandle) -> Result<(), String> {
    let dir = snapshot_dir(&app)?;
    let file = PathBuf::from(&path);
    if file.parent() != Some(dir.as_path()) || !file.is_file() { return Err("Not a saved snapshot".into()); }
    std::process::Command::new("explorer.exe").arg(format!("/select,{}", file.display())).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

// ---- Window positions ----------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Copy)]
struct Saved { x: i32, y: i32, w: u32, h: u32 }

pub struct Memory { map: Mutex<HashMap<String, Saved>>, file: PathBuf, written: Mutex<Instant>, restored: Mutex<Vec<String>>, pending: AtomicBool }

impl Memory {
    pub fn load(app: &AppHandle) -> Memory {
        let file = match crate::tray::shot_dir() {
            Some(dir) => dir.join("windows.json"), // self-test runs keep their own copy
            None => app.path().app_config_dir().unwrap_or_else(|_| std::env::temp_dir()).join("windows.json"),
        };
        let map = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Memory { map: Mutex::new(map), file, written: Mutex::new(Instant::now() - Duration::from_secs(5)), restored: Mutex::new(Vec::new()), pending: AtomicBool::new(false) }
    }
    fn write(&self, force: bool) {
        let mut last = self.written.lock().unwrap_or_else(|e| e.into_inner());
        if !force && last.elapsed() < Duration::from_millis(600) { return; }
        *last = Instant::now();
        if let Some(parent) = self.file.parent() { let _ = std::fs::create_dir_all(parent); }
        let map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(text) = serde_json::to_string(&*map) { let _ = std::fs::write(&self.file, text); }
    }
    fn get(&self, label: &str) -> Option<Saved> { self.map.lock().unwrap_or_else(|e| e.into_inner()).get(label).copied() }
}

fn on_screen(app: &AppHandle, s: Saved) -> bool {
    let Ok(monitors) = app.available_monitors() else { return true };
    monitors.iter().any(|m| {
        let (p, z) = (m.position(), m.size());
        // The title area of the window must be inside a monitor, so it can always be reached.
        s.x + 60 > p.x && s.x + 60 < p.x + z.width as i32 && s.y >= p.y - 10 && s.y + 30 < p.y + z.height as i32
    })
}

/// Write the newest positions shortly after the last move, so a throttled write never loses them.
fn flush_later(app: &AppHandle) {
    let Some(memory) = app.try_state::<Memory>() else { return };
    if memory.pending.swap(true, Ordering::SeqCst) { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(800));
        if let Some(memory) = app.try_state::<Memory>() { memory.pending.store(false, Ordering::SeqCst); memory.write(true); }
    });
}

/// Put a window back where the user left it, when that spot still exists, and keep remembering it.
pub fn remember(app: &AppHandle, window: &WebviewWindow, restore: bool) {
    // Screenshot runs must not overwrite the user's saved positions.
    if std::env::var_os("U1_SHOT").is_some() && std::env::var_os("U1_SELFTEST").is_none() { return; }
    let Some(memory) = app.try_state::<Memory>() else { return };
    let label = window.label().to_string();
    if restore && let Some(saved) = memory.get(&label) && on_screen(app, saved) {
        let _ = window.set_size(PhysicalSize::new(saved.w, saved.h));
        let _ = window.set_position(PhysicalPosition::new(saved.x, saved.y));
        memory.restored.lock().unwrap_or_else(|e| e.into_inner()).push(label.clone());
    }
    let handle = app.clone();
    let tracked = window.clone();
    window.on_window_event(move |event| {
        let Some(memory) = handle.try_state::<Memory>() else { return };
        match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::Destroyed => {
                if tracked.is_minimized().unwrap_or(false) || tracked.is_fullscreen().unwrap_or(false) { return; }
                if let (Ok(pos), Ok(size)) = (tracked.outer_position(), tracked.inner_size()) && pos.x > -10000 && size.width > 100 {
                    memory.map.lock().unwrap_or_else(|e| e.into_inner()).insert(label.clone(), Saved { x: pos.x, y: pos.y, w: size.width, h: size.height });
                    memory.write(false);
                    flush_later(&handle);
                }
                if matches!(event, WindowEvent::Destroyed) { memory.write(true); }
            }
            _ => {}
        }
    });
}

/// True when a window was put back at its saved size, so the page should not apply its default height.
#[tauri::command]
pub fn window_restored(label: String, app: AppHandle) -> bool {
    app.try_state::<Memory>().is_some_and(|m| m.restored.lock().unwrap_or_else(|e| e.into_inner()).contains(&label))
}

/// Self-test only: move the main window, as the page is not allowed to.
#[tauri::command]
pub fn shot_move_main(x: i32, y: i32, w: u32, h: u32, app: AppHandle) -> Result<(), String> {
    crate::tray::shot_dir().ok_or("Not in self-test mode")?;
    let main = app.get_webview_window("main").ok_or("No main window")?;
    main.set_size(PhysicalSize::new(w, h)).map_err(|e| e.to_string())?;
    main.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())
}

// ---- Printer search ------------------------------------------------------------------------------

#[derive(Serialize)]
pub struct Found { ip: String, name: String }

fn local_address() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:80").ok()?; // No packet is sent; this only picks the outgoing interface.
    match socket.local_addr().ok()?.ip() { IpAddr::V4(ip) if ip.is_private() => Some(ip), _ => None }
}

async fn probe(ip: Ipv4Addr) -> Option<Found> {
    let data: Value = client().get(format!("http://{ip}/printer/info")).timeout(Duration::from_millis(900)).send().await.ok()?
        .error_for_status().ok()?.json().await.ok()?;
    let name = data["result"]["hostname"].as_str()?.chars().filter(|c| !c.is_control()).take(40).collect::<String>();
    Some(Found { ip: ip.to_string(), name })
}

/// Look for Klipper/Moonraker printers on the local /24 network.
#[tauri::command]
pub async fn discover_printers() -> Result<Vec<Found>, String> {
    let me = local_address().ok_or("Could not find the local network")?;
    let [a, b, c, own] = me.octets();
    let gate = Arc::new(tokio::sync::Semaphore::new(48));
    let mut jobs = tokio::task::JoinSet::new();
    for host in 1..=254u8 {
        if host == own { continue; }
        let gate = gate.clone();
        jobs.spawn(async move {
            let _permit = gate.acquire().await.ok()?;
            probe(Ipv4Addr::new(a, b, c, host)).await
        });
    }
    let mut found = Vec::new();
    while let Some(done) = jobs.join_next().await { if let Ok(Some(printer)) = done { found.push(printer); } }
    found.sort_by_key(|f| f.ip.parse::<Ipv4Addr>().map(u32::from).unwrap_or(0));
    Ok(found)
}

/// Name of the printer at the current address, if it answers.
#[tauri::command]
pub async fn printer_name(state: tauri::State<'_, Arc<PrinterState>>) -> Result<Option<String>, String> {
    let ip: Ipv4Addr = state.ip().parse().map_err(|_| "Bad address".to_string())?;
    Ok(probe(ip).await.map(|f| f.name))
}

// ---- Timelapse -----------------------------------------------------------------------------------

#[tauri::command]
pub async fn timelapse_get(state: tauri::State<'_, Arc<PrinterState>>) -> Result<Value, String> {
    client().get(format!("http://{}/machine/timelapse/settings", state.ip())).timeout(Duration::from_secs(5)).send().await
        .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn timelapse_set(enabled: bool, state: tauri::State<'_, Arc<PrinterState>>) -> Result<(), String> {
    client().post(format!("http://{}/machine/timelapse/settings?enabled={enabled}", state.ip())).timeout(Duration::from_secs(5)).send().await
        .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn timelapse_files(state: tauri::State<'_, Arc<PrinterState>>) -> Result<Value, String> {
    let data: Value = client().get(format!("http://{}/server/files/list?root=timelapse", state.ip())).timeout(Duration::from_secs(6)).send().await
        .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let mut files: Vec<Value> = data["result"].as_array().cloned().unwrap_or_default().into_iter()
        .filter(|f| f["path"].as_str().is_some_and(|p| matches!(p.rsplit('.').next(), Some("mp4" | "mkv" | "avi" | "webm"))))
        .collect();
    files.sort_by(|a, b| b["modified"].as_f64().partial_cmp(&a["modified"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
    files.truncate(10);
    Ok(Value::Array(files))
}

/// Open a timelapse video from the printer in the default browser / player.
#[tauri::command]
pub fn open_timelapse(name: String, state: tauri::State<'_, Arc<PrinterState>>) -> Result<(), String> {
    if name.is_empty() || name.starts_with('/') || name.split('/').any(|s| s == "..") || name.chars().any(char::is_control) { return Err("Invalid file".into()); }
    let mut url = reqwest::Url::parse(&format!("http://{}/server/files/timelapse/", state.ip())).map_err(|e| e.to_string())?;
    url.path_segments_mut().map_err(|_| "Bad path")?.pop_if_empty().extend(name.split('/'));
    std::process::Command::new("explorer.exe").arg(url.as_str()).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

// ---- Notifications -------------------------------------------------------------------------------

pub struct Notify { pub enabled: AtomicBool, pub words: Mutex<[String; 5]> }

impl Notify {
    pub fn new() -> Notify {
        let words = ["finished", "was cancelled", "failed", "Lost connection to the printer", "Connection to the printer is back"].map(String::from);
        Notify { enabled: AtomicBool::new(true), words: Mutex::new(words) }
    }
}

#[tauri::command]
pub fn set_notifications(enabled: bool, done: String, cancelled: String, failed: String, lost: String, restored: String, notify: tauri::State<'_, Arc<Notify>>) {
    notify.enabled.store(enabled, Ordering::Relaxed);
    *notify.words.lock().unwrap_or_else(|e| e.into_inner()) = [done, cancelled, failed, lost, restored];
}

pub fn show(app: &AppHandle, notify: &Notify, kind: usize, job: &str) {
    use tauri_plugin_notification::NotificationExt;
    if !notify.enabled.load(Ordering::Relaxed) { return; }
    let text = notify.words.lock().unwrap_or_else(|e| e.into_inner())[kind].clone();
    let body = if kind <= 2 && !job.is_empty() { format!("{job}: {text}") } else { text };
    let _ = app.notification().builder().title("U1 Monitor").body(body).show();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs a printer on the local network: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn finds_a_printer_on_the_network() {
        let found = tauri::async_runtime::block_on(discover_printers()).unwrap();
        println!("found: {:?}", found.iter().map(|f| format!("{} {}", f.ip, f.name)).collect::<Vec<_>>());
        assert!(!found.is_empty(), "no printer answered on the local /24 network");
    }

    #[test]
    fn local_address_is_private() {
        if let Some(ip) = local_address() { assert!(ip.is_private()); }
    }
}
