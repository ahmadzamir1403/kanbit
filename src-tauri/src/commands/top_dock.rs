use std::sync::atomic::{AtomicBool, Ordering};

static ENABLED: AtomicBool = AtomicBool::new(true);

#[tauri::command]
pub fn set_minimize_to_top_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::install;

#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    id: String,
    is_new: bool,
    reason: String,
    number: u64,
    title: String,
    repo: String,
    at: i64,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sync {
    #[default]
    Idle,
    Syncing,
    Warning,
    Error,
}

#[derive(Clone, Default, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    assigned: u32,
    sequence: u64,
    account: String,
    unread: u32,
    new_count: u32,
    sync: Sync,
    synced: Option<i64>,
    rows: Vec<Row>,
}

static SUMMARY: std::sync::Mutex<Option<std::sync::Arc<Summary>>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn update_dock_summary(mut summary: Summary) {
    summary.rows.truncate(3);
    if let Ok(mut current) = SUMMARY.lock() {
        *current = Some(std::sync::Arc::new(summary));
    }
}
