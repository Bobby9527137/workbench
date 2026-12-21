use rusqlite::params;
use serde_json::Value;
use tauri::{Emitter, State};

use crate::error::AppResult;
use crate::models::LogEntry;
use crate::state::{now_iso, AppState};

const MAX_LOGS: i64 = 10_000;
const KEEP_LOGS: i64 = 8_000;

fn normalize_level(level: &str) -> &'static str {
    match level {
        "debug" => "debug",
        "warn" | "warning" => "warn",
        "error" => "error",
        _ => "info",
    }
}

fn truncate_chars(value: &str, max: usize) -> String {
    let mut result: String = value.chars().take(max).collect();
    if value.chars().count() > max {
        result.push('…');
    }
    result
}

/// 内核内部写日志：落库、裁剪、并通过事件总线广播给壳层。
pub fn append_internal(
    state: &AppState,
    level: &str,
    source: &str,
    event: &str,
    message: &str,
    detail: Option<Value>,
    plugin_id: Option<&str>,
) -> AppResult<LogEntry> {
    let entry = {
        let conn = state.db()?;
        insert_log(&conn, level, source, event, message, detail, plugin_id)?
    };
    let _ = state.app.emit("workbench://log", &entry);
    Ok(entry)
}

fn insert_log(
    conn: &rusqlite::Connection,
    level: &str,
    source: &str,
    event: &str,
    message: &str,
    detail: Option<Value>,
    plugin_id: Option<&str>,
) -> AppResult<LogEntry> {
    let ts = now_iso();
    let level = normalize_level(level);
    let source = truncate_chars(source.trim(), 80);
    let event = truncate_chars(event.trim(), 100);
    let message = truncate_chars(message.trim(), 2000);
    let detail_text = match detail {
        Some(value) if !value.is_null() => Some(serde_json::to_string(&value)?),
        _ => None,
    };
    conn.execute(
        "INSERT INTO logs(ts, level, source, event, message, detail, plugin_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![ts, level, source, event, message, detail_text, plugin_id],
    )?;
    let id = conn.last_insert_rowid();
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM logs", [], |row| row.get(0))?;
    if count > MAX_LOGS {
        conn.execute(
            "DELETE FROM logs WHERE id <= (
                SELECT id FROM logs ORDER BY id DESC LIMIT 1 OFFSET ?1
             )",
            params![KEEP_LOGS - 1],
        )?;
    }
    Ok(LogEntry {
        id,
        ts,
        level: level.to_string(),
        source,
        event,
        message,
        detail: detail_text.and_then(|text| serde_json::from_str(&text).ok()),
        plugin_id: plugin_id.map(str::to_string),
    })
}

#[tauri::command]
pub fn log_append(
    state: State<'_, AppState>,
    level: String,
    source: String,
    event: String,
    message: String,
    detail: Option<Value>,
    plugin_id: Option<String>,
) -> AppResult<LogEntry> {
    append_internal(
        &state,
        &level,
        &source,
        &event,
        &message,
        detail,
        plugin_id.as_deref(),
    )
}

#[tauri::command]
pub fn log_list(
    state: State<'_, AppState>,
    level: Option<String>,
    search: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<Vec<LogEntry>> {
    let limit = limit.unwrap_or(200).clamp(1, 1000);
    let offset = offset.unwrap_or(0).max(0);
    let conn = state.db()?;
    let mut sql = String::from(
        "SELECT id, ts, level, source, event, message, detail, plugin_id FROM logs WHERE 1 = 1",
    );
    let mut args: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(level_filter) = level.map(|value| normalize_level(&value)).filter(|value| *value != "all") {
        sql.push_str(" AND level = ?");
        args.push(rusqlite::types::Value::Text(level_filter.to_string()));
    }
    if let Some(keyword) = search.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) {
        let pattern = format!("%{}%", keyword.replace('%', "\\%").replace('_', "\\_"));
        sql.push_str(
            " AND (source LIKE ? ESCAPE '\\' OR event LIKE ? ESCAPE '\\' OR message LIKE ? ESCAPE '\\')",
        );
        args.push(rusqlite::types::Value::Text(pattern.clone()));
        args.push(rusqlite::types::Value::Text(pattern.clone()));
        args.push(rusqlite::types::Value::Text(pattern));
    }
    sql.push_str(" ORDER BY id DESC LIMIT ? OFFSET ?");
    args.push(rusqlite::types::Value::Integer(limit));
    args.push(rusqlite::types::Value::Integer(offset));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(args.iter()), |row| {
        let detail_raw: Option<String> = row.get(6)?;
        Ok(LogEntry {
            id: row.get(0)?,
            ts: row.get(1)?,
            level: row.get(2)?,
            source: row.get(3)?,
            event: row.get(4)?,
            message: row.get(5)?,
            detail: detail_raw.and_then(|text| serde_json::from_str(&text).ok()),
            plugin_id: row.get(7)?,
        })
    })?;
    let mut entries = Vec::new();
    for row in rows {
        entries.push(row?);
    }
    Ok(entries)
}

#[tauri::command]
pub fn log_clear(state: State<'_, AppState>) -> AppResult<usize> {
    let conn = state.db()?;
    let removed = conn.execute("DELETE FROM logs", [])?;
    drop(conn);
    let _ = append_internal(
        &state,
        "info",
        "kernel.logs",
        "logs.cleared",
        &format!("已清空操作日志（{removed} 条）"),
        Some(serde_json::json!({ "removed": removed })),
        None,
    );
    Ok(removed)
}
