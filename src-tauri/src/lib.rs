//! VynMindMap Tauri shell.
//!
//! The Rust side is intentionally thin: it hosts the bundled web UI in a native
//! window and provides file access (open/save dialogs + read/write commands) and
//! file-association handling. All mind-map logic lives in the TypeScript core.

use std::sync::Mutex;

/// Holds a `.vmm` path the app was asked to open (used on macOS, where "open
/// file" arrives as an event rather than a launch argument).
struct OpenedFile(Mutex<Option<String>>);

/// Read raw bytes from an absolute path (chosen via the native open dialog).
#[tauri::command]
fn read_file_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    // `Response` crosses as raw bytes; a `Vec<u8>` would go as a JSON number list.
    std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/// Write raw bytes to an absolute path (chosen via the native save dialog).
///
/// Atomic: writes to a sibling temp file first and renames it over the target,
/// so a crash or full disk mid-write can never leave a corrupt half-written
/// `.vmm` behind. `std::fs::rename` replaces an existing destination on both
/// Unix and Windows when source and target share a filesystem — guaranteed
/// here because the temp file sits next to the target.
///
/// The request body is raw bytes: the path's length (u32, little endian), the
/// path in UTF-8, then the file contents.
#[tauri::command]
fn write_file_bytes(request: tauri::ipc::Request) -> Result<(), String> {
    let body: std::borrow::Cow<[u8]> = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.into(),
        // Where the webview's raw channel is unavailable, Tauri falls back to JSON.
        tauri::ipc::InvokeBody::Json(v) => {
            serde_json::from_value::<Vec<u8>>(v.clone()).map_err(|e| e.to_string())?.into()
        }
    };
    let (path, contents) = split_write_body(&body).ok_or("malformed write request")?;

    let tmp = format!("{path}.tmp-{}", std::process::id());
    std::fs::write(&tmp, contents)
        .and_then(|()| std::fs::rename(&tmp, path))
        .map_err(|e| {
            let _ = std::fs::remove_file(&tmp); // best-effort cleanup
            e.to_string()
        })
}

fn split_write_body(body: &[u8]) -> Option<(&str, &[u8])> {
    let len = u32::from_le_bytes(body.get(..4)?.try_into().ok()?) as usize;
    let rest = &body[4..];
    Some((std::str::from_utf8(rest.get(..len)?).ok()?, &rest[len..]))
}

/// Last-modified time of a file in milliseconds since the Unix epoch. Used by
/// the frontend to detect external edits to the open `.vmm` (e.g. by the CLI
/// or an LLM through the MCP server).
#[tauri::command]
fn file_modified_ms(path: String) -> Result<u64, String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    let mtime = meta.modified().map_err(|e| e.to_string())?;
    mtime
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .map_err(|e| e.to_string())
}

fn vmm_from_args() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| a.to_lowercase().ends_with(".vmm") && std::path::Path::new(a).is_file())
}

/// Open a web or mail link in the user's default app. The URL can come from a
/// map somebody else made, so it is never handed to a shell: on Windows
/// `cmd /C start` would run whatever follows an `&` in it.
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !["https://", "http://", "mailto:"].iter().any(|s| url.starts_with(s)) {
        return Err("refused to open a link that is not web or mail".into());
    }
    #[cfg(target_os = "windows")]
    let res = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn();
    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "linux")]
    let res = std::process::Command::new("xdg-open").arg(&url).spawn();
    res.map(|_| ()).map_err(|e| e.to_string())
}

/// Open the presenter notes window.
#[tauri::command]
fn open_presenter_window(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    // Check if the window already exists
    if let Some(win) = app.get_webview_window("presenter-notes") {
        win.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let _window = tauri::WebviewWindowBuilder::new(
        &app,
        "presenter-notes",
        tauri::WebviewUrl::App("index.html?presenter=true".into()),
    )
    .title("Presenter Notes")
    .inner_size(500.0, 600.0)
    .resizable(true)
    .build()
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// The `.vmm` the app was launched to open, if any. On Windows/Linux the path
/// arrives as a launch argument; on macOS it comes via the Opened event and is
/// stashed in `OpenedFile`.
#[tauri::command]
fn get_opened_file(state: tauri::State<OpenedFile>) -> Option<String> {
    if let Some(p) = vmm_from_args() {
        return Some(p);
    }
    state.0.lock().ok().and_then(|g| g.clone())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri::{Emitter, Manager};

    let app = tauri::Builder::default()
        // Single-instance must be registered first: when a second launch happens
        // (e.g. double-clicking another .vmm), focus the existing window and hand
        // it the file to open instead of starting a new process.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_focus();
                let _ = win.unminimize();
            }
            if let Some(path) = argv
                .iter()
                .find(|a| a.to_lowercase().ends_with(".vmm") && std::path::Path::new(a).is_file())
            {
                let _ = app.emit("open-file", path.clone());
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(OpenedFile(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            read_file_bytes,
            write_file_bytes,
            file_modified_ms,
            get_opened_file,
            open_external,
            open_presenter_window
        ])
        .build(tauri::generate_context!())
        .expect("error while building VynMindMap");

    app.run(|app, event| {
        // macOS delivers "open this file" as an Apple Event, not a launch arg.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            let path = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .find(|p| {
                    p.extension()
                        .map(|e| e.eq_ignore_ascii_case("vmm"))
                        .unwrap_or(false)
                })
                .and_then(|p| p.to_str().map(|s| s.to_string()));
            if let Some(path) = path {
                if let Some(st) = app.try_state::<OpenedFile>() {
                    if let Ok(mut g) = st.0.lock() {
                        *g = Some(path.clone());
                    }
                }
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_focus();
                }
                let _ = app.emit("open-file", path);
            }
        }
        let _ = (app, &event);
    });
}

#[cfg(test)]
mod tests {
    use super::split_write_body;

    #[test]
    fn write_body_splits_into_path_and_contents() {
        let path = "/tmp/día.vmm";
        let mut body = (path.len() as u32).to_le_bytes().to_vec();
        body.extend_from_slice(path.as_bytes());
        body.extend_from_slice(&[0, 255, 7]);
        assert_eq!(split_write_body(&body), Some((path, &[0u8, 255, 7][..])));
        assert_eq!(split_write_body(&[9, 0, 0, 0, b'x']), None);
        assert_eq!(split_write_body(&[1]), None);
    }
}
