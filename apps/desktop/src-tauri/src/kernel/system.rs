use tauri::{AppHandle, State};

use crate::error::AppResult;
use crate::models::BootstrapInfo;
use crate::state::{AppState, KERNEL_VERSION};

#[tauri::command]
pub fn system_bootstrap(app: AppHandle, state: State<'_, AppState>) -> AppResult<BootstrapInfo> {
    let db_bytes = {
        let conn = state.db()?;
        crate::storage::db_size_bytes(&conn)
    };
    Ok(BootstrapInfo {
        app_name: "Workbench".to_string(),
        app_version: app.package_info().version.to_string(),
        kernel_version: KERNEL_VERSION.to_string(),
        schema_version: crate::storage::SCHEMA_VERSION,
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        runtime: "tauri".to_string(),
        data_dir: state.paths.data_dir.to_string_lossy().to_string(),
        db_path: state.paths.db_path.to_string_lossy().to_string(),
        records_dir: state.paths.records_dir.to_string_lossy().to_string(),
        inbox_dir: state.paths.inbox_dir.to_string_lossy().to_string(),
        exports_dir: state.paths.exports_dir.to_string_lossy().to_string(),
        plugins_dir: state.paths.plugins_dir.to_string_lossy().to_string(),
        db_bytes,
        started_at: state.started_at.clone(),
    })
}
