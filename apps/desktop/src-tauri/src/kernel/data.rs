use serde_json::json;
use tauri::State;

use crate::error::AppResult;
use crate::files;
use crate::kernel::inputs;
use crate::kernel::logs;
use crate::models::{DataRecord, DataStats};
use crate::state::AppState;
use crate::storage;

#[tauri::command]
pub fn data_put(
    state: State<'_, AppState>,
    namespace: String,
    collection: String,
    id: Option<String>,
    data: serde_json::Value,
) -> AppResult<DataRecord> {
    let record = files::record_put(
        &state.paths.records_dir,
        &namespace,
        &collection,
        id.as_deref(),
        &data,
    )?;
    let _ = logs::append_internal(
        &state,
        "debug",
        "kernel.storage",
        "data.record.updated",
        &format!("数据记录已写入 {}/{} · {}", record.namespace, record.collection, record.id),
        Some(json!({
            "namespace": record.namespace,
            "collection": record.collection,
            "id": record.id,
            "revision": record.revision,
            "storage": "file"
        })),
        None,
    );
    Ok(record)
}

#[tauri::command]
pub fn data_get(
    state: State<'_, AppState>,
    namespace: String,
    collection: String,
    id: String,
) -> AppResult<Option<DataRecord>> {
    files::record_get(&state.paths.records_dir, &namespace, &collection, &id)
}

#[tauri::command]
pub fn data_list(
    state: State<'_, AppState>,
    namespace: Option<String>,
    collection: Option<String>,
    search: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<Vec<DataRecord>> {
    files::record_list(
        &state.paths.records_dir,
        namespace.as_deref(),
        collection.as_deref(),
        search.as_deref(),
        limit.unwrap_or(100),
        offset.unwrap_or(0),
    )
}

#[tauri::command]
pub fn data_delete(
    state: State<'_, AppState>,
    namespace: String,
    collection: String,
    id: String,
) -> AppResult<bool> {
    let deleted = files::record_delete(&state.paths.records_dir, &namespace, &collection, &id)?;
    if deleted {
        let _ = logs::append_internal(
            &state,
            "info",
            "kernel.storage",
            "data.record.deleted",
            &format!("已删除数据记录 {namespace}/{collection} · {id}"),
            Some(json!({ "namespace": namespace, "collection": collection, "id": id, "storage": "file" })),
            None,
        );
    }
    Ok(deleted)
}

#[tauri::command]
pub fn data_clear_collection(
    state: State<'_, AppState>,
    namespace: String,
    collection: String,
) -> AppResult<usize> {
    let removed = files::record_clear_collection(&state.paths.records_dir, &namespace, &collection)?;
    if removed > 0 {
        let _ = logs::append_internal(
            &state,
            "warn",
            "kernel.storage",
            "data.collection.cleared",
            &format!("已清空集合 {namespace}/{collection}（{removed} 条）"),
            Some(json!({ "namespace": namespace, "collection": collection, "removed": removed, "storage": "file" })),
            None,
        );
    }
    Ok(removed)
}

#[tauri::command]
pub fn data_stats(state: State<'_, AppState>) -> AppResult<DataStats> {
    let record_stats = files::store_stats(&state.paths.records_dir)?;
    let (total_inputs, inbox_bytes) = inputs::store_stats(&state.paths.inbox_dir)?;
    let conn = state.db()?;
    Ok(DataStats {
        db_bytes: storage::db_size_bytes(&conn),
        files_bytes: record_stats.bytes.saturating_add(inbox_bytes),
        total_records: record_stats.total_records,
        total_inputs,
        total_tasks: storage::count_table(&conn, "tasks")?,
        total_logs: storage::count_table(&conn, "logs")?,
        schema_version: storage::schema_version(&conn)?,
        collections: record_stats.collections,
    })
}
