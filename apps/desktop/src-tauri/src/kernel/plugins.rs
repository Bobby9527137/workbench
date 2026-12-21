use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::kernel::logs;
use crate::models::PluginState;
use crate::state::{now_iso, AppState};

fn row_to_state(
    plugin_id: String,
    enabled: i64,
    granted_raw: String,
    installed_version: Option<String>,
    manifest_raw: Option<String>,
    updated_at: String,
) -> rusqlite::Result<PluginState> {
    let granted_permissions: Vec<String> = serde_json::from_str(&granted_raw).unwrap_or_default();
    let manifest: Option<Value> = manifest_raw.and_then(|raw| serde_json::from_str(&raw).ok());
    Ok(PluginState {
        plugin_id,
        enabled: enabled != 0,
        granted_permissions,
        installed_version,
        manifest,
        updated_at,
    })
}

pub fn list(conn: &Connection) -> AppResult<Vec<PluginState>> {
    let mut stmt = conn.prepare(
        "SELECT plugin_id, enabled, granted_permissions, installed_version, manifest_json, updated_at
         FROM plugin_states ORDER BY plugin_id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        row_to_state(
            row.get(0)?,
            row.get(1)?,
            row.get(2)?,
            row.get(3)?,
            row.get(4)?,
            row.get(5)?,
        )
    })?;
    let mut states = Vec::new();
    for row in rows {
        states.push(row?);
    }
    Ok(states)
}

fn get(conn: &Connection, plugin_id: &str) -> AppResult<Option<PluginState>> {
    let state = conn
        .query_row(
            "SELECT plugin_id, enabled, granted_permissions, installed_version, manifest_json, updated_at
             FROM plugin_states WHERE plugin_id = ?1",
            params![plugin_id],
            |row| {
                row_to_state(
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                )
            },
        )
        .optional()?;
    Ok(state)
}

/// 同步当前构建中的插件清单；保留已有的启用状态与授权，不覆盖用户设置。
pub fn sync(conn: &Connection, manifests: &[Value]) -> AppResult<Vec<PluginState>> {
    let now = now_iso();
    for manifest in manifests {
        let plugin_id = manifest
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::validation("插件清单缺少 id"))?;
        crate::storage::validate_identifier("插件 id", plugin_id)?;
        let version = manifest
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("0.0.0");
        let raw = serde_json::to_string(manifest)?;
        conn.execute(
            "INSERT INTO plugin_states(plugin_id, enabled, granted_permissions, installed_version, manifest_json, updated_at)
             VALUES (?1, 0, '[]', ?2, ?3, ?4)
             ON CONFLICT(plugin_id) DO UPDATE SET
                installed_version = excluded.installed_version,
                manifest_json = excluded.manifest_json,
                updated_at = excluded.updated_at",
            params![plugin_id, version, raw, now],
        )?;
    }
    list(conn)
}

pub fn set_enabled(
    conn: &Connection,
    plugin_id: &str,
    enabled: bool,
    granted_permissions: Option<Vec<String>>,
) -> AppResult<PluginState> {
    let existing = get(conn, plugin_id)?
        .ok_or_else(|| AppError::not_found(format!("未找到插件状态：{plugin_id}")))?;
    let mut granted = granted_permissions.unwrap_or(existing.granted_permissions);
    granted.sort();
    granted.dedup();
    let granted_raw = serde_json::to_string(&granted)?;
    conn.execute(
        "UPDATE plugin_states SET enabled = ?1, granted_permissions = ?2, updated_at = ?3 WHERE plugin_id = ?4",
        params![if enabled { 1 } else { 0 }, granted_raw, now_iso(), plugin_id],
    )?;
    get(conn, plugin_id)?.ok_or_else(|| AppError::internal("插件状态更新后无法读回"))
}

pub fn set_permissions(conn: &Connection, plugin_id: &str, granted: Vec<String>) -> AppResult<PluginState> {
    let existing = get(conn, plugin_id)?
        .ok_or_else(|| AppError::not_found(format!("未找到插件状态：{plugin_id}")))?;
    let mut granted = granted;
    granted.sort();
    granted.dedup();
    let raw = serde_json::to_string(&granted)?;
    conn.execute(
        "UPDATE plugin_states SET granted_permissions = ?1, updated_at = ?2 WHERE plugin_id = ?3",
        params![raw, now_iso(), plugin_id],
    )?;
    if existing.enabled {
        return get(conn, plugin_id)?.ok_or_else(|| AppError::internal("插件权限更新后无法读回"));
    }
    get(conn, plugin_id)?.ok_or_else(|| AppError::internal("插件权限更新后无法读回"))
}

#[tauri::command]
pub fn plugins_sync(state: State<'_, AppState>, manifests: Vec<Value>) -> AppResult<Vec<PluginState>> {
    let conn = state.db()?;
    sync(&conn, &manifests)
}

#[tauri::command]
pub fn plugins_list(state: State<'_, AppState>) -> AppResult<Vec<PluginState>> {
    let conn = state.db()?;
    list(&conn)
}

#[tauri::command]
pub fn plugin_set_enabled(
    state: State<'_, AppState>,
    plugin_id: String,
    enabled: bool,
    granted_permissions: Option<Vec<String>>,
) -> AppResult<PluginState> {
    let updated = {
        let conn = state.db()?;
        set_enabled(&conn, &plugin_id, enabled, granted_permissions)?
    };
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.plugins",
        if enabled { "plugin.enabled" } else { "plugin.disabled" },
        &format!(
            "插件 {plugin_id} 已{}",
            if enabled { "启用" } else { "停用" }
        ),
        Some(serde_json::json!({
            "pluginId": plugin_id,
            "enabled": enabled,
            "grantedPermissions": updated.granted_permissions
        })),
        Some(&plugin_id),
    );
    Ok(updated)
}

#[tauri::command]
pub fn plugin_set_permissions(
    state: State<'_, AppState>,
    plugin_id: String,
    granted_permissions: Vec<String>,
) -> AppResult<PluginState> {
    let updated = {
        let conn = state.db()?;
        set_permissions(&conn, &plugin_id, granted_permissions)?
    };
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.plugins",
        "plugin.permissions.updated",
        &format!("插件 {plugin_id} 的权限配置已更新"),
        Some(serde_json::json!({
            "pluginId": plugin_id,
            "grantedPermissions": updated.granted_permissions
        })),
        Some(&plugin_id),
    );
    Ok(updated)
}
