//! System tray: a fixed icon that shows print progress, plus the app-level update / revert commands.
use crate::{PrinterState, client};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

const TRAY_ID: &str = "main";
const SIZE: usize = 32;

/// 3x5 digit glyphs, row-major, 15 bits each.
const DIGITS: [u16; 10] = [
    0b111_101_101_101_111, 0b010_110_010_010_111, 0b111_001_111_100_111, 0b111_001_111_001_111, 0b101_101_111_001_001,
    0b111_100_111_001_111, 0b111_100_111_101_111, 0b111_001_001_001_001, 0b111_101_111_101_111, 0b111_101_111_001_111,
];
/// 5x5 check mark.
const CHECK: [u8; 5] = [0b00001, 0b00011, 0b10110, 0b01100, 0b00100];

#[derive(Clone, Copy, PartialEq)]
pub enum Look { Idle, Printing(u8), Paused(u8), Done }

fn put(rgba: &mut [u8], x: usize, y: usize, color: [u8; 4]) {
    if x < SIZE && y < SIZE { rgba[(y * SIZE + x) * 4..][..4].copy_from_slice(&color); }
}

fn draw_icon(look: Look) -> Image<'static> {
    let (bg, number) = match look {
        Look::Printing(p) => ([0x2f, 0x7d, 0xf0, 0xff], Some(p)),
        Look::Paused(p) => ([0xe0, 0x9a, 0x1a, 0xff], Some(p)),
        Look::Done => ([0x22, 0xa8, 0x5a, 0xff], None),
        Look::Idle => ([0x4a, 0x55, 0x68, 0xff], None),
    };
    let mut rgba = vec![0u8; SIZE * SIZE * 4];
    let r = 6i32;
    for y in 0..SIZE as i32 {
        for x in 0..SIZE as i32 {
            let cx = x.clamp(r, SIZE as i32 - 1 - r);
            let cy = y.clamp(r, SIZE as i32 - 1 - r);
            if (x - cx).pow(2) + (y - cy).pow(2) <= r * r { put(&mut rgba, x as usize, y as usize, bg); }
        }
    }
    let white = [255, 255, 255, 255];
    if let Some(p) = number {
        let digits: Vec<usize> = if p >= 100 { vec![9, 9] } else if p >= 10 { vec![(p / 10) as usize, (p % 10) as usize] } else { vec![p as usize] };
        let scale = if digits.len() == 1 { 6 } else { 4 };
        let width = digits.len() * 3 * scale + (digits.len() - 1) * scale;
        let (x0, y0) = ((SIZE - width) / 2, (SIZE - 5 * scale) / 2);
        for (i, d) in digits.iter().enumerate() {
            for row in 0..5 { for col in 0..3 {
                if DIGITS[*d] >> (14 - (row * 3 + col)) & 1 == 1 {
                    for dy in 0..scale { for dx in 0..scale {
                        put(&mut rgba, x0 + i * 4 * scale + col * scale + dx, y0 + row * scale + dy, white);
                    } }
                }
            } }
        }
    } else if look == Look::Done {
        let scale = 5;
        for (row, bits) in CHECK.iter().enumerate() { for col in 0..5 {
            if bits >> (4 - col) & 1 == 1 {
                for dy in 0..scale { for dx in 0..scale { put(&mut rgba, 3 + col * scale + dx, 4 + row * scale + dy, white); } }
            }
        } }
    }
    Image::new_owned(rgba, SIZE as u32, SIZE as u32)
}

pub struct TrayLabels(pub Mutex<[String; 3]>);

fn build_menu(app: &AppHandle, labels: &[String; 3]) -> tauri::Result<Menu<tauri::Wry>> {
    let show = MenuItem::with_id(app, "show", &labels[0], true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", &labels[1], true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", &labels[2], true, None::<&str>)?;
    Menu::with_items(app, &[&show, &mini, &PredefinedMenuItem::separator(app)?, &quit])
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let labels = ["Show U1 Monitor".to_string(), "Mini view".to_string(), "Quit".to_string()];
    let menu = build_menu(app, &labels)?;
    app.manage(TrayLabels(Mutex::new(labels)));
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(draw_icon(Look::Idle))
        .tooltip("U1 Monitor")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "mini" => { let _ = app.emit("tray-mini", ()); }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let app = tray.app_handle();
                match app.get_webview_window("main") {
                    Some(w) if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) => { let _ = w.hide(); }
                    _ => show_main(app),
                }
            }
        })
        .build(app)?;
    #[cfg(windows)]
    std::thread::spawn(|| { std::thread::sleep(Duration::from_secs(3)); pin_tray_icon(); });
    Ok(())
}

/// Ask Windows to keep this app's icon next to the clock instead of in the hidden overflow.
#[cfg(windows)]
fn pin_tray_icon() {
    use winreg::{RegKey, enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE}};
    let Ok(exe) = std::env::current_exe() else { return };
    let exe = exe.to_string_lossy().to_lowercase();
    let Ok(root) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(r"Control Panel\NotifyIconSettings", KEY_READ) else { return };
    for name in root.enum_keys().flatten() {
        let Ok(key) = root.open_subkey_with_flags(&name, KEY_READ | KEY_SET_VALUE) else { continue };
        let path: String = key.get_value("ExecutablePath").unwrap_or_default();
        if path.to_lowercase() == exe { let _ = key.set_value("IsPromoted", &1u32); }
    }
}

#[tauri::command]
pub fn set_tray_labels(show: String, mini: String, quit: String, app: AppHandle) -> Result<(), String> {
    let labels = [show, mini, quit];
    let menu = build_menu(&app, &labels).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) { tray.set_menu(Some(menu)).map_err(|e| e.to_string())?; }
    if let Some(store) = app.try_state::<TrayLabels>() { *store.0.lock().unwrap_or_else(|e| e.into_inner()) = labels; }
    Ok(())
}

/// Poll the printer independently of the window so the tray stays live while the UI is hidden.
pub async fn tray_loop(app: AppHandle, state: Arc<PrinterState>, notify: Arc<crate::extras::Notify>) {
    let mut shown: Option<(Look, String)> = None;
    let mut previous: Option<String> = None; // Klipper print state at the last poll
    let mut failures = 0u32;
    let mut lost = false;
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let ip = state.ip();
        let url = format!("http://{ip}/printer/objects/query?print_stats&display_status");
        let data = async { client().get(url).timeout(Duration::from_secs(4)).send().await.ok()?.json::<Value>().await.ok() }.await;
        let status = data.as_ref().map(|d| &d["result"]["status"]).filter(|s| s.is_object());
        // Connection lost / restored: only after three failed polls in a row, so a short hiccup stays quiet.
        match status {
            Some(_) => { failures = 0; if lost { lost = false; crate::extras::show(&app, &notify, 4, ""); } }
            None => { failures += 1; if failures == 3 && previous.is_some() { lost = true; crate::extras::show(&app, &notify, 3, ""); } }
        }
        let (look, tip) = match status {
            Some(s) => {
                let job = s["print_stats"]["filename"].as_str().unwrap_or("");
                let pct = (s["display_status"]["progress"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * 100.0).round() as u8;
                let now = s["print_stats"]["state"].as_str().unwrap_or("standby").to_string();
                if let Some(before) = previous.as_deref() && matches!(before, "printing" | "paused") {
                    match now.as_str() {
                        "complete" => crate::extras::show(&app, &notify, 0, job),
                        "cancelled" => crate::extras::show(&app, &notify, 1, job),
                        "error" => crate::extras::show(&app, &notify, 2, job),
                        _ => {}
                    }
                }
                previous = Some(now.clone());
                match now.as_str() {
                    "printing" => (Look::Printing(pct), format!("U1 Monitor · {pct}% · {job}")),
                    "paused" => (Look::Paused(pct), format!("U1 Monitor · paused {pct}% · {job}")),
                    "complete" => (Look::Done, format!("U1 Monitor · done · {job}")),
                    _ => (Look::Idle, "U1 Monitor · ready".to_string()),
                }
            }
            None => (Look::Idle, "U1 Monitor · no connection".to_string()),
        };
        let tip: String = tip.chars().take(120).collect();
        if shown.as_ref() == Some(&(look, tip.clone())) { continue; }
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_icon(Some(draw_icon(look)));
            let _ = tray.set_tooltip(Some(&tip));
            shown = Some((look, tip));
        }
    }
}

// ---- Update / revert -------------------------------------------------------------------------

fn exe_path() -> Result<PathBuf, String> { std::env::current_exe().map_err(|e| e.to_string()) }
fn sibling(exe: &std::path::Path, suffix: &str) -> PathBuf {
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    exe.with_file_name(name)
}

#[derive(serde::Serialize)]
pub struct AppInfo { version: String, previous: Option<String> }

#[tauri::command]
pub fn app_info(app: AppHandle) -> Result<AppInfo, String> {
    let backup = sibling(&exe_path()?, ".previous");
    let previous = std::fs::metadata(&backup).and_then(|m| m.modified()).ok().map(|t| {
        let secs = t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        secs.to_string()
    });
    Ok(AppInfo { version: app.package_info().version.to_string(), previous })
}

fn relaunch(app: &AppHandle, exe: &PathBuf) -> Result<(), String> {
    std::process::Command::new(exe).spawn().map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

const SITE: &str = "https://u1monitor.salvemeum.eu";
const PACKAGE_EXE: &str = "U1Monitor.exe";

#[derive(serde::Deserialize)]
struct Release { version: String, path: String, sha256: String, bytes: u64 }

#[derive(serde::Serialize)]
pub struct UpdateCheck { current: String, latest: String, available: bool, bytes: u64 }

fn parse_version(v: &str) -> Option<[u64; 3]> {
    let mut out = [0u64; 3];
    let parts: Vec<&str> = v.split('.').collect();
    if parts.is_empty() || parts.len() > 3 { return None; }
    for (i, p) in parts.iter().enumerate() { out[i] = p.parse().ok()?; }
    Some(out)
}

fn update_client() -> Result<reqwest::Client, String> {
    // Redirects are refused so a manifest can only ever point at this site.
    reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(8)).build().map_err(|e| e.to_string())
}

/// `None` means the server has no build for this app yet.
async fn fetch_release(http: &reqwest::Client, site: &str) -> Result<Option<Release>, String> {
    let response = http.get(format!("{site}/api/update?package=rust")).timeout(Duration::from_secs(10)).send().await.map_err(|e| e.to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND { return Ok(None); }
    let release: Release = response.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let sha_ok = release.sha256.len() == 64 && release.sha256.chars().all(|c| c.is_ascii_hexdigit());
    if parse_version(&release.version).is_none() || release.path != format!("/download/{}", release.version)
        || !sha_ok || !(1024..180_000_000).contains(&release.bytes) {
        return Err("Invalid update information".into());
    }
    Ok(Some(release))
}

/// Ask the update server whether a newer build exists.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<UpdateCheck, String> {
    let current = app.package_info().version.to_string();
    let Some(release) = fetch_release(&update_client()?, SITE).await? else {
        return Ok(UpdateCheck { latest: current.clone(), current, available: false, bytes: 0 });
    };
    let available = parse_version(&release.version) > parse_version(&current);
    Ok(UpdateCheck { current, latest: release.version, available, bytes: release.bytes })
}

/// Open the "what is new" part of the website for a version in the default browser.
#[tauri::command]
pub fn open_whats_new(version: String) -> Result<(), String> {
    if version.is_empty() || !version.chars().all(|c| c.is_ascii_digit() || c == '.') { return Err("Bad version".into()); }
    std::process::Command::new("explorer.exe").arg(format!("{SITE}/#v{version}")).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Download and verify the newest build, keep the running one as `.previous` and put the new one in place.
/// Returns the installed version; the caller restarts the app.
async fn apply_update(site: &str, exe: &std::path::Path, current: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let http = update_client()?;
    let release = fetch_release(&http, site).await?.ok_or("No update published")?;
    if parse_version(&release.version) <= parse_version(current) { return Err("Already up to date".into()); }
    let mut response = http.get(format!("{site}{}", release.path)).timeout(Duration::from_secs(240)).send().await
        .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?;
    let mut zip_bytes: Vec<u8> = Vec::with_capacity(release.bytes as usize);
    let mut hasher = Sha256::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if zip_bytes.len() + chunk.len() > release.bytes as usize { return Err("Download is larger than announced".into()); }
        hasher.update(&chunk);
        zip_bytes.extend_from_slice(&chunk);
    }
    let digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if zip_bytes.len() as u64 != release.bytes || !digest.eq_ignore_ascii_case(&release.sha256) { return Err("Download checksum mismatch".into()); }

    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).map_err(|e| e.to_string())?;
    let mut entry = None;
    for i in 0..archive.len() {
        let file = archive.by_index(i).map_err(|e| e.to_string())?;
        if file.is_dir() { continue; }
        if file.name().rsplit('/').next() == Some(PACKAGE_EXE) { entry = Some(i); break; }
    }
    let mut file = archive.by_index(entry.ok_or(format!("The package has no {PACKAGE_EXE}"))?).map_err(|e| e.to_string())?;
    if !(1_000_000..150_000_000).contains(&file.size()) { return Err("Unexpected program size".into()); }
    let mut program = Vec::with_capacity(file.size() as usize);
    std::io::Read::read_to_end(&mut file, &mut program).map_err(|e| e.to_string())?;
    if !program.starts_with(b"MZ") { return Err("The package is not a Windows program".into()); }

    let staged = sibling(exe, ".new");
    std::fs::write(&staged, &program).map_err(|e| e.to_string())?;
    let backup = sibling(exe, ".previous");
    let _ = std::fs::remove_file(&backup);
    // Windows lets a running program be renamed, which frees the original name for the new build.
    if let Err(e) = std::fs::rename(exe, &backup) { let _ = std::fs::remove_file(&staged); return Err(e.to_string()); }
    if let Err(e) = std::fs::rename(&staged, exe) { let _ = std::fs::rename(&backup, exe); return Err(e.to_string()); }
    Ok(release.version)
}

#[tauri::command]
pub async fn install_latest(app: AppHandle) -> Result<(), String> {
    let exe = exe_path()?;
    apply_update(SITE, &exe, &app.package_info().version.to_string()).await?;
    relaunch(&app, &exe)
}

/// Swap back to the saved previous build; the build being replaced becomes the new `.previous`, so this can be undone.
#[tauri::command]
pub fn revert_update(app: AppHandle) -> Result<(), String> {
    let exe = exe_path()?;
    swap_back(&exe)?;
    relaunch(&app, &exe)
}

fn swap_back(exe: &std::path::Path) -> Result<(), String> {
    let backup = sibling(exe, ".previous");
    if !backup.exists() { return Err("No previous version saved".into()); }
    let swap = sibling(exe, ".swap");
    let _ = std::fs::remove_file(&swap);
    std::fs::rename(exe, &swap).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&backup, exe) { let _ = std::fs::rename(&swap, exe); return Err(e.to_string()); }
    std::fs::rename(&swap, &backup).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn autostart_enabled(app: AppHandle) -> Result<bool, String> {
    #[cfg(windows)]
    { use tauri_plugin_autostart::ManagerExt; app.autolaunch().is_enabled().map_err(|e| e.to_string()) }
    #[cfg(not(windows))]
    { let _ = app; Ok(false) }
}

#[tauri::command]
pub fn set_autostart(enabled: bool, app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri_plugin_autostart::ManagerExt;
        let launch = app.autolaunch();
        if enabled { launch.enable() } else { launch.disable() }.map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    { let _ = (app, enabled); Ok(()) }
}

/// Screenshot mode is only honoured with an isolated WebView profile, so the user's own settings are never touched.
pub(crate) fn shot_dir() -> Option<PathBuf> {
    std::env::var_os("U1_SHOT")?;
    let profile = std::env::var("WEBVIEW2_USER_DATA_FOLDER").ok()?;
    if !profile.to_lowercase().contains("u1shot") { return None; }
    std::env::var_os("U1_SHOT_DIR").map(PathBuf::from)
}

/// Returns the printer address to use when the app was started by the screenshot script.
#[tauri::command]
pub fn shot_mode() -> Option<String> {
    shot_dir()?;
    Some(std::env::var("U1_SHOT_IP").unwrap_or_default())
}

/// Tell the screenshot / self-test script that the current view is ready (optionally with a small text result).
#[tauri::command]
pub fn shot_mark(name: String, text: Option<String>) -> Result<(), String> {
    let dir = shot_dir().ok_or("Not in screenshot mode")?;
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { return Err("Bad name".into()); }
    let body = text.unwrap_or_else(|| "1".into());
    std::fs::write(dir.join(format!("{name}.ready")), body.chars().take(16_000).collect::<String>()).map_err(|e| e.to_string())
}

/// The self-test mode requested by the script ("full" or "restore"), or None for the screenshot tour.
#[tauri::command]
pub fn shot_selftest() -> Option<String> { shot_dir()?; std::env::var("U1_SELFTEST").ok() }

/// In screenshot mode, give the page its demo settings (English, dark theme, printer address) and reload once.
pub fn prepare_shot(app: &AppHandle) {
    if shot_dir().is_none() { return; }
    let ip = std::env::var("U1_SHOT_IP").unwrap_or_default();
    let script = format!("if(!sessionStorage.getItem('u1-shot')){{sessionStorage.setItem('u1-shot','1');localStorage.setItem('u1-language','en');localStorage.setItem('u1-theme','dark');if({ip:?})localStorage.setItem('u1-ip',{ip:?});location.reload()}}");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        if let Some(main) = app.get_webview_window("main") { let _ = main.eval(&script); }
    });
}

#[tauri::command]
pub fn quit_app(app: AppHandle) { app.exit(0); }

/// Self-test only: bring the main window back after the test hid it.
#[tauri::command]
pub fn shot_show_main(app: AppHandle) -> Result<(), String> {
    shot_dir().ok_or("Not in self-test mode")?;
    show_main(&app);
    Ok(())
}

#[tauri::command]
pub fn hide_to_tray(app: AppHandle) -> Result<(), String> {
    for (label, window) in app.webview_windows() {
        if label == "main" || label.starts_with("feed-") || label.starts_with("mini-") { window.hide().map_err(|e| e.to_string())?; }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn package(exe_name: &str, program: &[u8]) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut out);
        zip.start_file(exe_name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();
        zip.write_all(program).unwrap();
        zip.finish().unwrap();
        out.into_inner()
    }

    /// Minimal update server: `zip` is served for /download/9.9.9; `sha` can be forged to test rejection.
    fn serve(zip: Vec<u8>, sha: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let site = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let mut buf = [0u8; 2048];
            let n = s.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let (ctype, body) = if req.starts_with("GET /api/update?package=rust") {
                ("application/json", format!(r#"{{"version":"9.9.9","path":"/download/9.9.9","bytes":{},"sha256":"{sha}"}}"#, zip.len()).into_bytes())
            } else if req.starts_with("GET /download/9.9.9") { ("application/zip", zip.clone()) } else { ("text/plain", Vec::new()) };
            let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = s.write_all(&body);
        });
        site
    }

    fn hex(bytes: &[u8]) -> String { Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect() }

    fn fake_exe(dir: &std::path::Path, tag: u8) -> std::path::PathBuf {
        let mut data = vec![tag; 1_200_000];
        data[..2].copy_from_slice(b"MZ");
        let path = dir.join("u1.exe");
        std::fs::write(&path, data).unwrap();
        path
    }

    fn tempdir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("u1-update-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn update_then_revert_round_trip() {
        let dir = tempdir("ok");
        let exe = fake_exe(&dir, 1);
        let mut new_program = vec![2u8; 1_200_000];
        new_program[..2].copy_from_slice(b"MZ");
        let zip = package("U1Monitor.exe", &new_program);
        let site = serve(zip.clone(), hex(&zip));
        let installed = tauri::async_runtime::block_on(apply_update(&site, &exe, "3.0.0")).unwrap();
        assert_eq!(installed, "9.9.9");
        assert_eq!(std::fs::read(&exe).unwrap()[100], 2, "new build is in place");
        assert_eq!(std::fs::read(sibling(&exe, ".previous")).unwrap()[100], 1, "old build kept");
        swap_back(&exe).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap()[100], 1, "revert restored the old build");
        assert_eq!(std::fs::read(sibling(&exe, ".previous")).unwrap()[100], 2, "revert can be undone");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_bad_checksum_and_wrong_package_and_old_version() {
        let dir = tempdir("bad");
        let exe = fake_exe(&dir, 1);
        let mut program = vec![2u8; 1_200_000];
        program[..2].copy_from_slice(b"MZ");
        let zip = package("U1Monitor.exe", &program);
        let site = serve(zip.clone(), "0".repeat(64));
        assert!(tauri::async_runtime::block_on(apply_update(&site, &exe, "3.0.0")).unwrap_err().contains("checksum"));
        let wrong = package("SnapmakerMonitor.exe", &program);
        let site = serve(wrong.clone(), hex(&wrong));
        assert!(tauri::async_runtime::block_on(apply_update(&site, &exe, "3.0.0")).unwrap_err().contains("no U1Monitor.exe"));
        let site = serve(zip.clone(), hex(&zip));
        assert!(tauri::async_runtime::block_on(apply_update(&site, &exe, "9.9.9")).unwrap_err().contains("up to date"));
        assert_eq!(std::fs::read(&exe).unwrap()[100], 1, "nothing was replaced");
        assert!(!sibling(&exe, ".previous").exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}
