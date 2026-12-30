#[cfg(not(windows))]
use std::process::Command;

use tauri::{AppHandle, Emitter, State};

use crate::auth;
use crate::error::{AppError, AppResult};
use crate::models::{AppInstallInfo, AuthState, DeviceCodePrompt};
use crate::AppState;

#[tauri::command]
pub async fn auth_status(state: State<'_, AppState>) -> AppResult<AuthState> {
    let _session = auth::SESSION.read().await;
    auth::auth_status(&state.db, &state.github).await
}

#[tauri::command]
pub async fn auth_start_device_flow(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<DeviceCodePrompt> {
    auth::start_device_flow(app, state.db.clone(), state.github.clone()).await
}

#[tauri::command]
pub async fn auth_import_gh_cli(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<AuthState> {
    auth::cancel_device_flow();
    let _session = auth::SESSION.write().await;
    let _guard = state.sync.acquire_cycle_lock().await;
    let result = auth::import_gh_cli(&state.db, &state.github).await?;
    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(result)
}

#[tauri::command]
pub async fn auth_set_pat(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
) -> AppResult<AuthState> {
    auth::cancel_device_flow();
    let _session = auth::SESSION.write().await;
    let _guard = state.sync.acquire_cycle_lock().await;
    let result = auth::set_pat(&state.db, &state.github, &token).await?;
    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(result)
}

#[tauri::command]
pub async fn auth_logout(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    auth::cancel_device_flow();
    let _session = auth::SESSION.write().await;
    let _guard = state.sync.acquire_cycle_lock().await;
    auth::logout(&state.db)?;
    super::top_dock::update_dock_summary(Default::default());
    let _ = app.emit("board:updated", ());
    Ok(())
}

fn validate_external_url(raw: &str) -> AppResult<&str> {
    let trimmed = raw.trim();
    let valid_scheme = trimmed.starts_with("https://") || trimmed.starts_with("http://");
    if !valid_scheme
        || trimmed.contains(['"', '\\'])
        || !reqwest::Url::parse(trimmed).is_ok_and(|u| {
            u.host_str().is_some() && u.username().is_empty() && u.password().is_none()
        })
    {
        return Err(AppError::InvalidInput(
            "Only http:// and https:// URLs can be opened externally".to_string(),
        ));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::InvalidInput(
            "External URL contains invalid control or whitespace characters".to_string(),
        ));
    }
    Ok(trimmed)
}

#[tauri::command]
pub fn open_external_url(url: String) -> AppResult<()> {
    let clean_url = validate_external_url(&url)?;

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let url: Vec<u16> = clean_url.encode_utf16().chain([0]).collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                windows_sys::core::w!("open"),
                url.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result as isize <= 32 {
            return Err(AppError::Internal("Unable to open URL".into()));
        }
    }

    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("open").arg(clean_url).spawn()?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut child = Command::new("xdg-open").arg(clean_url).spawn()?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }

    Ok(())
}

/// Pure classifier for Windows installation kind: `("nsis", true)`, `("msi", false)`, or `("portable", false)`.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub fn classify_windows_install(
    exe_path: &str,
    has_sibling_uninstaller: bool,
    program_files_dirs: &[String],
) -> (&'static str, bool) {
    if has_sibling_uninstaller {
        return ("nsis", true);
    }
    let normalized_exe = exe_path.trim().replace('\\', "/").to_ascii_lowercase();
    for dir in program_files_dirs {
        let trimmed = dir.trim().replace('\\', "/").to_ascii_lowercase();
        let base = trimmed.trim_end_matches('/');
        if base.is_empty() {
            continue;
        }
        let prefix = format!("{base}/");
        if normalized_exe.starts_with(&prefix) {
            return ("msi", false);
        }
    }
    ("portable", false)
}

#[cfg(target_os = "windows")]
fn find_installed_windows_exe() -> Option<String> {
    let current = std::env::current_exe().ok();
    let current_norm = current
        .as_ref()
        .map(|p| p.to_string_lossy().replace('\\', "/").to_ascii_lowercase());

    let mut candidates = Vec::new();
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            std::path::PathBuf::from(local_app_data)
                .join("Kanbit")
                .join("kanbit.exe"),
        );
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        candidates.push(
            std::path::PathBuf::from(program_files)
                .join("Kanbit")
                .join("kanbit.exe"),
        );
    }
    if let Some(program_w6432) = std::env::var_os("ProgramW6432") {
        candidates.push(
            std::path::PathBuf::from(program_w6432)
                .join("Kanbit")
                .join("kanbit.exe"),
        );
    }

    for exe in candidates {
        if !exe.is_file() {
            continue;
        }
        let Some(parent) = exe.parent() else {
            continue;
        };
        if !parent.join("uninstall.exe").is_file() {
            continue;
        }
        let candidate_str = exe.to_string_lossy().into_owned();
        let candidate_norm = candidate_str.replace('\\', "/").to_ascii_lowercase();
        if current_norm.as_deref() == Some(candidate_norm.as_str()) {
            continue;
        }
        return Some(candidate_str);
    }
    None
}

fn detect_app_install_info() -> AppInstallInfo {
    let version = env!("CARGO_PKG_VERSION").to_string();
    let exe_path = std::env::current_exe()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();

    #[cfg(target_os = "windows")]
    {
        let has_uninstaller = std::path::Path::new(&exe_path)
            .parent()
            .is_some_and(|dir| dir.join("uninstall.exe").is_file());
        let program_files_dirs: Vec<String> = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]
            .iter()
            .filter_map(|k| std::env::var(k).ok())
            .collect();
        let (kind, supports_self_update) =
            classify_windows_install(&exe_path, has_uninstaller, &program_files_dirs);
        let installed_exe_path = if kind == "portable" {
            find_installed_windows_exe()
        } else {
            None
        };
        AppInstallInfo {
            version,
            install_kind: kind.to_string(),
            supports_self_update,
            exe_path,
            installed_exe_path,
        }
    }

    #[cfg(target_os = "macos")]
    {
        let supports_self_update = !exe_path.starts_with("/Volumes/");
        AppInstallInfo {
            version,
            install_kind: "macos".to_string(),
            supports_self_update,
            exe_path,
            installed_exe_path: None,
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        AppInstallInfo {
            version,
            install_kind: "linux".to_string(),
            supports_self_update: true,
            exe_path,
            installed_exe_path: None,
        }
    }
}

#[tauri::command]
pub fn get_app_install_info() -> AppResult<AppInstallInfo> {
    Ok(detect_app_install_info())
}

#[tauri::command]
pub fn launch_installed_app(app: AppHandle) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        let installed = find_installed_windows_exe().ok_or_else(|| {
            AppError::NotFound("No installed Kanbit executable found on this PC.".to_string())
        })?;
        std::process::Command::new(&installed).spawn()?;
        app.exit(0);
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err(AppError::InvalidInput(
            "Launching a separate installed app is only supported on Windows.".to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::{classify_windows_install, validate_external_url};

    #[test]
    fn classifies_windows_install_kinds_accurately() {
        let pf = vec![
            r"C:\Program Files".to_string(),
            r"C:\Program Files (x86)".to_string(),
        ];
        assert_eq!(
            classify_windows_install(
                r"C:\Users\alice\AppData\Local\Kanbit\kanbit.exe",
                true,
                &pf
            ),
            ("nsis", true)
        );
        assert_eq!(
            classify_windows_install(r"C:\Program Files\Kanbit\kanbit.exe", true, &pf),
            ("nsis", true)
        );
        assert_eq!(
            classify_windows_install(r"C:\Program Files\Kanbit\kanbit.exe", false, &pf),
            ("msi", false)
        );
        assert_eq!(
            classify_windows_install(r"C:\Program Files (x86)\Kanbit\kanbit.exe", false, &pf),
            ("msi", false)
        );
        // Folder sharing prefix must NOT be misclassified as MSI.
        assert_eq!(
            classify_windows_install(r"C:\Program Files Custom\Kanbit\kanbit.exe", false, &pf),
            ("portable", false)
        );
        assert_eq!(
            classify_windows_install(r"C:\Users\alice\Desktop\Kanbit-windows-x64.exe", false, &pf),
            ("portable", false)
        );
    }

    #[test]
    fn validates_external_urls_safely() {
        assert_eq!(
            validate_external_url("  https://github.com/login/device  ").unwrap(),
            "https://github.com/login/device"
        );
        assert_eq!(
            validate_external_url("http://localhost:1420").unwrap(),
            "http://localhost:1420"
        );
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_url("https://github.com/login\n/evil").is_err());
        assert!(validate_external_url("https://github.com/login bad").is_err());
    }

    #[test]
    fn prop_open_external_url_rejects_arbitrary_non_http_and_control_chars() {
        let bad_schemes = [
            "javascript:",
            "file://",
            "cmd://",
            "powershell:",
            "data:text/html,",
            "ftp://",
            "ms-msdt:",
            "vbscript:",
            "smb://",
            "",
            "HTTPS://",
        ];
        let control_chars = ['\n', '\r', '\0', '\t', '\x0b', '\x0c', '\x1b', ' '];

        let mut seed: u64 = 0xA076_1D64_78BD_642F;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };

        for case in 0..160 {
            if case % 2 == 0 {
                // Non-http(s) scheme must always be rejected.
                let scheme = bad_schemes[(next() as usize) % bad_schemes.len()];
                let candidate = format!("{scheme}github.com/org/repo/{case}");
                assert!(
                    validate_external_url(&candidate).is_err(),
                    "expected non-http(s) URL to be rejected: {candidate:?}"
                );
            } else {
                // http(s) URL with embedded control or whitespace char must always be rejected.
                let scheme = if (next() & 1) == 0 {
                    "https://"
                } else {
                    "http://"
                };
                let bad = control_chars[(next() as usize) % control_chars.len()];
                let candidate = format!("{scheme}github.com/org{bad}repo/{case}");
                assert!(
                    validate_external_url(&candidate).is_err(),
                    "expected URL with control/whitespace char to be rejected: {candidate:?}"
                );
            }
        }

        // Well-formed http(s) URLs with leading/trailing whitespace trim cleanly and succeed.
        for case in 0..40 {
            let scheme = if case % 2 == 0 { "https://" } else { "http://" };
            let candidate =
                format!("  {scheme}github.com/utopiabuilder/repo-{case}?tab=issues#L{case}  ");
            let parsed = validate_external_url(&candidate).expect("valid URL must pass");
            assert_eq!(parsed, candidate.trim());
        }
    }
}
