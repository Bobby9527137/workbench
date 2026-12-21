use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::state::now_iso;

/// v2：SQLite 只保存运行时状态（设置、插件状态、任务账本、日志）。
/// 长期数据（数据记录与输入收件箱）落盘为本地 JSON 文件，见 `files.rs` 与 `kernel::inputs`。
pub const SCHEMA_VERSION: i64 = 2;

pub fn validate_identifier(kind: &str, value: &str) -> AppResult<()> {
    let valid_len = !value.is_empty() && value.len() <= 96;
    let valid_chars = value
        .chars()
        .next()
        .map(|c| c.is_ascii_alphanumeric())
        .unwrap_or(false)
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'));
    if !valid_len || !valid_chars {
        return Err(AppError::validation(format!(
            "{kind} 只能包含字母、数字与 _ - . :，且以字母或数字开头（最长 96 字符）"
        )));
    }
    Ok(())
}

/* ────────────────────────────── Schema 迁移 ────────────────────────────── */

/// 新库直接创建当前运行时 schema；v1 旧库留给 `state::migrate_legacy_data`
/// 先把 records / inputs 导出为文件，再降表并升到 v2。
pub fn migrate(conn: &Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if current >= 2 {
        return Ok(());
    }
    if current == 1 {
        return Ok(());
    }

    conn.execute_batch(
        r#"
        BEGIN;
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS plugin_states (
            plugin_id TEXT PRIMARY KEY,
            enabled INTEGER NOT NULL DEFAULT 0,
            granted_permissions TEXT NOT NULL DEFAULT '[]',
            installed_version TEXT,
            manifest_json TEXT,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            plugin_id TEXT,
            title TEXT NOT NULL,
            status TEXT NOT NULL,
            progress REAL NOT NULL DEFAULT 0,
            message TEXT NOT NULL DEFAULT '',
            error TEXT,
            attempts INTEGER NOT NULL DEFAULT 0,
            max_attempts INTEGER NOT NULL DEFAULT 3,
            payload TEXT,
            result TEXT,
            cancel_requested INTEGER NOT NULL DEFAULT 0,
            next_retry_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, created_at DESC);

        CREATE TABLE IF NOT EXISTS logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT NOT NULL,
            level TEXT NOT NULL,
            source TEXT NOT NULL,
            event TEXT NOT NULL,
            message TEXT NOT NULL,
            detail TEXT,
            plugin_id TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs(ts DESC);

        PRAGMA user_version = 2;
        COMMIT;
        "#,
    )?;
    Ok(())
}

pub fn schema_version(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row("PRAGMA user_version", [], |row| row.get(0))?)
}

pub fn db_size_bytes(conn: &Connection) -> i64 {
    let page_count: i64 = conn
        .query_row("PRAGMA page_count", [], |row| row.get(0))
        .unwrap_or(0);
    let page_size: i64 = conn
        .query_row("PRAGMA page_size", [], |row| row.get(0))
        .unwrap_or(0);
    page_count.saturating_mul(page_size)
}

pub fn count_table(conn: &Connection, table: &str) -> AppResult<i64> {
    let sql = match table {
        "tasks" => "SELECT COUNT(*) FROM tasks",
        "logs" => "SELECT COUNT(*) FROM logs",
        "settings" => "SELECT COUNT(*) FROM settings",
        "plugin_states" => "SELECT COUNT(*) FROM plugin_states",
        _ => return Err(AppError::internal("未知统计表")),
    };
    Ok(conn.query_row(sql, [], |row| row.get(0))?)
}

/* ────────────────────────────── 设置 ────────────────────────────── */

fn validate_setting_key(key: &str) -> AppResult<()> {
    let valid = !key.is_empty()
        && key.len() <= 96
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !valid {
        return Err(AppError::validation("设置键只能包含字母、数字与 . _ -"));
    }
    Ok(())
}

pub fn settings_get_all(conn: &Connection) -> AppResult<BTreeMap<String, Value>> {
    let mut stmt = conn.prepare("SELECT key, value FROM settings ORDER BY key")?;
    let rows = stmt.query_map([], |row| {
        let key: String = row.get(0)?;
        let raw: String = row.get(1)?;
        Ok((key, raw))
    })?;
    let mut result = BTreeMap::new();
    for row in rows {
        let (key, raw) = row?;
        let value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        result.insert(key, value);
    }
    Ok(result)
}

pub fn settings_get_bool(conn: &Connection, key: &str, fallback: bool) -> AppResult<bool> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |row| row.get(0))
        .optional()?;
    Ok(raw
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.as_bool())
        .unwrap_or(fallback))
}

pub fn settings_set(conn: &Connection, key: &str, value: &Value) -> AppResult<Value> {
    validate_setting_key(key)?;
    let raw = serde_json::to_string(value)?;
    conn.execute(
        "INSERT INTO settings(key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, raw, now_iso()],
    )?;
    Ok(value.clone())
}

/* ────────────────────────────── 测试辅助 ────────────────────────────── */

#[cfg(test)]
pub fn memory_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    migrate(&conn).expect("migrate");
    conn
}
