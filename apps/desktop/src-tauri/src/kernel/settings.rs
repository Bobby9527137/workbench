use std::collections::BTreeMap;
use std::sync::atomic::Ordering;

use serde_json::Value;
use tauri::State;

use crate::error::AppResult;
use crate::kernel::logs;
use crate::state::AppState;

#[tauri::command]
pub fn settings_get_all(state: State<'_, AppState>) -> AppResult<BTreeMap<String, Value>> {
    let conn = state.db()?;
    crate::storage::settings_get_all(&conn)
}

#[tauri::command]
pub fn settings_set(state: State<'_, AppState>, key: String, value: Value) -> AppResult<Value> {
    let saved = {
        let conn = state.db()?;
        crate::storage::settings_set(&conn, &key, &value)?
    };
    if key == "input.clipboardWatch" {
        state
            .clipboard_watch
            .store(saved.as_bool().unwrap_or(false), Ordering::Relaxed);
    }
    let _ = logs::append_internal(
        &state,
        "debug",
        "kernel.settings",
        "settings.updated",
        &format!("设置项已更新：{key}"),
        Some(serde_json::json!({ "key": key, "value": saved })),
        None,
    );
    Ok(saved)
}
