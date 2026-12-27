mod error;
mod files;
mod kernel;
mod models;
mod state;
mod storage;

#[cfg(test)]
mod tests;

use tauri::Manager;

use crate::kernel::{
    agent, clipboard_watch, data, exports, inputs, logs, network, plugins, settings, system, tasks, update, window,
};
use crate::state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let state = AppState::initialize(&handle)?;
            app.manage(state);
            {
                let state = app.state::<AppState>();
                let _ = logs::append_internal(
                    &state,
                    "info",
                    "kernel",
                    "app.started",
                    &format!(
                        "Workbench v{} 已启动 · SQLite 运行时 schema v{} · 长期数据使用本地 JSON 文件",
                        env!("CARGO_PKG_VERSION"),
                        storage::SCHEMA_VERSION
                    ),
                    Some(serde_json::json!({
                        "platform": std::env::consts::OS,
                        "arch": std::env::consts::ARCH,
                        "dataDir": state.paths.data_dir.to_string_lossy()
                    })),
                    None,
                );
            }
            clipboard_watch::start(handle);
            {
                let state = app.state::<AppState>();
                agent::start(state.app.clone(), state.paths.clone());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            system::system_bootstrap,
            window::window_snapshot,
            settings::settings_get_all,
            settings::settings_set,
            plugins::plugins_sync,
            plugins::plugins_list,
            plugins::plugin_set_enabled,
            plugins::plugin_set_permissions,
            network::network_secret_status,
            network::network_secret_set,
            network::network_secret_clear,
            network::network_request,
            data::data_put,
            data::data_get,
            data::data_list,
            data::data_delete,
            data::data_clear_collection,
            data::data_stats,
            inputs::inputs_capture,
            inputs::input_capture_clipboard,
            inputs::clipboard_write_text,
            inputs::inputs_list,
            inputs::inputs_get,
            inputs::inputs_delete,
            inputs::inputs_clear,
            exports::exports_save,
            exports::exports_list,
            tasks::task_create,
            tasks::task_claim,
            tasks::task_progress,
            tasks::task_complete,
            tasks::task_fail,
            tasks::task_cancel,
            tasks::task_finish_cancel,
            tasks::task_retry,
            tasks::task_recover_stale,
            tasks::task_list,
            tasks::task_clear_finished,
            logs::log_append,
            logs::log_list,
            logs::log_clear,
            update::update_check,
            update::update_feeds_configured,
            agent::agent_response,
            agent::agent_connect_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Workbench");
}
