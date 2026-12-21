use chrono::{Duration, SecondsFormat, Utc};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::kernel::logs;
use crate::models::Task;
use crate::state::{new_id, now_iso, AppState};

const TASK_COLUMNS: &str = "id, plugin_id, title, status, progress, message, error, attempts, max_attempts, payload, result, cancel_requested, next_retry_at, created_at, updated_at, finished_at";

fn truncate_chars(value: &str, max: usize) -> String {
    let mut result: String = value.chars().take(max).collect();
    if value.chars().count() > max {
        result.push('…');
    }
    result
}

fn map_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    let payload_raw: Option<String> = row.get(9)?;
    let result_raw: Option<String> = row.get(10)?;
    let cancel_requested: i64 = row.get(11)?;
    Ok(Task {
        id: row.get(0)?,
        plugin_id: row.get(1)?,
        title: row.get(2)?,
        status: row.get(3)?,
        progress: row.get(4)?,
        message: row.get(5)?,
        error: row.get(6)?,
        attempts: row.get(7)?,
        max_attempts: row.get(8)?,
        payload: payload_raw.and_then(|raw| serde_json::from_str(&raw).ok()),
        result: result_raw.and_then(|raw| serde_json::from_str(&raw).ok()),
        cancel_requested: cancel_requested != 0,
        next_retry_at: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
        finished_at: row.get(15)?,
    })
}

pub fn get_task(conn: &Connection, id: &str) -> AppResult<Task> {
    let sql = format!("SELECT {TASK_COLUMNS} FROM tasks WHERE id = ?1");
    conn.query_row(&sql, params![id], map_task)
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found(format!("任务不存在：{id}")),
            other => other.into(),
        })
}

fn check_status(task: &Task, expected: &[&str], action: &str) -> AppResult<()> {
    if expected.contains(&task.status.as_str()) {
        Ok(())
    } else {
        Err(AppError::conflict(format!(
            "任务当前状态为 {}，无法{action}",
            task.status
        )))
    }
}

pub fn create(
    conn: &Connection,
    plugin_id: Option<&str>,
    title: &str,
    max_attempts: Option<i64>,
    payload: Option<Value>,
) -> AppResult<Task> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::validation("任务标题不能为空"));
    }
    if title.chars().count() > 140 {
        return Err(AppError::validation("任务标题不能超过 140 个字符"));
    }
    if let Some(plugin) = plugin_id {
        crate::storage::validate_identifier("插件 id", plugin)?;
    }
    let max_attempts = max_attempts.unwrap_or(3).clamp(1, 5);
    let payload_raw = match payload {
        Some(value) if !value.is_null() => Some(serde_json::to_string(&value)?),
        _ => None,
    };
    let id = new_id("task");
    let now = now_iso();
    conn.execute(
        "INSERT INTO tasks(id, plugin_id, title, status, progress, message, error, attempts, max_attempts, payload, result, cancel_requested, next_retry_at, created_at, updated_at, finished_at)
         VALUES (?1, ?2, ?3, 'queued', 0, '等待执行', NULL, 0, ?4, ?5, NULL, 0, NULL, ?6, ?6, NULL)",
        params![id, plugin_id, title, max_attempts, payload_raw, now],
    )?;
    get_task(conn, &id)
}

/// 认领一个可运行任务：queued 或已到期的 retry_wait。不可运行时原样返回。
pub fn claim(conn: &Connection, id: &str) -> AppResult<Task> {
    let task = get_task(conn, id)?;
    if task.cancel_requested {
        return Ok(task);
    }
    let runnable = match task.status.as_str() {
        "queued" => true,
        "retry_wait" => task
            .next_retry_at
            .as_deref()
            .map(|at| at <= now_iso().as_str())
            .unwrap_or(true),
        _ => false,
    };
    if !runnable {
        return Ok(task);
    }
    let now = now_iso();
    conn.execute(
        "UPDATE tasks SET status = 'running', attempts = attempts + 1, error = NULL,
            next_retry_at = NULL, message = '正在执行', updated_at = ?1
         WHERE id = ?2 AND status IN ('queued', 'retry_wait')",
        params![now, id],
    )?;
    get_task(conn, id)
}

pub fn progress(conn: &Connection, id: &str, progress: f64, message: Option<&str>) -> AppResult<Task> {
    let task = get_task(conn, id)?;
    if task.status != "running" {
        return Ok(task);
    }
    let clamped = if progress.is_finite() {
        progress.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let text = message
        .map(|value| truncate_chars(value.trim(), 300))
        .filter(|value| !value.is_empty())
        .unwrap_or(task.message);
    conn.execute(
        "UPDATE tasks SET progress = ?1, message = ?2, updated_at = ?3 WHERE id = ?4 AND status = 'running'",
        params![clamped, text, now_iso(), id],
    )?;
    get_task(conn, id)
}

pub fn complete(conn: &Connection, id: &str, result: Option<Value>) -> AppResult<Task> {
    let task = get_task(conn, id)?;
    check_status(&task, &["running"], "完成")?;
    let result_raw = match result {
        Some(value) if !value.is_null() => Some(serde_json::to_string(&value)?),
        _ => None,
    };
    let now = now_iso();
    conn.execute(
        "UPDATE tasks SET status = 'completed', progress = 1, message = '已完成', error = NULL,
            result = ?1, cancel_requested = 0, next_retry_at = NULL, updated_at = ?2, finished_at = ?2
         WHERE id = ?3",
        params![result_raw, now, id],
    )?;
    get_task(conn, id)
}

pub fn fail(conn: &Connection, id: &str, error: &str, retryable: bool) -> AppResult<Task> {
    let task = get_task(conn, id)?;
    check_status(&task, &["running"], "记录失败")?;
    let error_text = if error.trim().is_empty() {
        "未知错误".to_string()
    } else {
        truncate_chars(error.trim(), 1000)
    };
    let now_dt = Utc::now();
    let now = now_iso();
    if task.cancel_requested {
        conn.execute(
            "UPDATE tasks SET status = 'cancelled', message = '已取消', error = ?1,
                next_retry_at = NULL, updated_at = ?2, finished_at = ?2 WHERE id = ?3",
            params![error_text, now, id],
        )?;
        return get_task(conn, id);
    }
    if retryable && task.attempts < task.max_attempts {
        let shift = (task.attempts - 1).clamp(0, 5) as u32;
        let backoff = (1i64 << shift).clamp(1, 30);
        let next = (now_dt + Duration::seconds(backoff)).to_rfc3339_opts(SecondsFormat::Millis, true);
        conn.execute(
            "UPDATE tasks SET status = 'retry_wait', message = ?1, error = ?2,
                next_retry_at = ?3, updated_at = ?4 WHERE id = ?5",
            params![
                format!("第 {} 次尝试失败，{} 秒后自动重试", task.attempts, backoff),
                error_text,
                next,
                now,
                id
            ],
        )?;
    } else {
        let message = if task.attempts >= task.max_attempts && task.max_attempts > 1 {
            format!("执行失败（已尝试 {} 次）", task.attempts)
        } else {
            "执行失败".to_string()
        };
        conn.execute(
            "UPDATE tasks SET status = 'failed', message = ?1, error = ?2, next_retry_at = NULL,
                updated_at = ?3, finished_at = ?3 WHERE id = ?4",
            params![message, error_text, now, id],
        )?;
    }
    get_task(conn, id)
}

/// 请求取消：排队中立即取消；运行中只打标记，由前端 abort 后调用 finish_cancel。
pub fn cancel(conn: &Connection, id: &str) -> AppResult<Task> {
    let task = get_task(conn, id)?;
    let now = now_iso();
    match task.status.as_str() {
        "queued" | "retry_wait" => {
            conn.execute(
                "UPDATE tasks SET status = 'cancelled', cancel_requested = 1, message = '已取消',
                    next_retry_at = NULL, updated_at = ?1, finished_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
        }
        "running" => {
            conn.execute(
                "UPDATE tasks SET cancel_requested = 1, message = '正在取消…', updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
        }
        _ => {}
    }
    get_task(conn, id)
}

pub fn finish_cancel(conn: &Connection, id: &str) -> AppResult<Task> {
    let task = get_task(conn, id)?;
    if !matches!(task.status.as_str(), "completed" | "failed" | "cancelled") {
        let now = now_iso();
        conn.execute(
            "UPDATE tasks SET status = 'cancelled', cancel_requested = 1, message = '已取消',
                next_retry_at = NULL, updated_at = ?1, finished_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
    }
    get_task(conn, id)
}

pub fn retry(conn: &Connection, id: &str) -> AppResult<Task> {
    let task = get_task(conn, id)?;
    check_status(&task, &["failed", "cancelled"], "重试")?;
    conn.execute(
        "UPDATE tasks SET status = 'queued', progress = 0, message = '等待重试', error = NULL,
            attempts = 0, result = NULL, cancel_requested = 0, next_retry_at = NULL,
            finished_at = NULL, updated_at = ?1 WHERE id = ?2",
        params![now_iso(), id],
    )?;
    get_task(conn, id)
}

/// 应用启动时调用：上一次会话遗留的未完成任务无法恢复 JS 执行上下文，统一标记失败。
pub fn recover_stale(conn: &Connection, reason: &str) -> AppResult<usize> {
    let now = now_iso();
    Ok(conn.execute(
        "UPDATE tasks SET status = 'failed', error = ?1, message = '会话中断',
            cancel_requested = 0, next_retry_at = NULL, updated_at = ?2, finished_at = ?2
         WHERE status IN ('queued', 'running', 'retry_wait')",
        params![truncate_chars(reason, 500), now],
    )?)
}

pub fn list(conn: &Connection, limit: i64) -> AppResult<Vec<Task>> {
    let sql = format!("SELECT {TASK_COLUMNS} FROM tasks ORDER BY created_at DESC, id DESC LIMIT ?1");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![limit.clamp(1, 500)], map_task)?;
    let mut tasks = Vec::new();
    for row in rows {
        tasks.push(row?);
    }
    Ok(tasks)
}

pub fn clear_finished(conn: &Connection) -> AppResult<usize> {
    Ok(conn.execute(
        "DELETE FROM tasks WHERE status IN ('completed', 'failed', 'cancelled')",
        [],
    )?)
}

/* ────────────────────────────── Tauri commands ────────────────────────────── */

#[tauri::command]
pub fn task_create(
    state: State<'_, AppState>,
    plugin_id: Option<String>,
    title: String,
    max_attempts: Option<i64>,
    payload: Option<Value>,
) -> AppResult<Task> {
    let task = {
        let conn = state.db()?;
        create(&conn, plugin_id.as_deref(), &title, max_attempts, payload)?
    };
    let _ = logs::append_internal(
        &state,
        "debug",
        "kernel.tasks",
        "task.created",
        &format!("任务已入队：{}", task.title),
        Some(json!({ "taskId": task.id, "pluginId": task.plugin_id, "maxAttempts": task.max_attempts })),
        task.plugin_id.as_deref(),
    );
    Ok(task)
}

#[tauri::command]
pub fn task_claim(state: State<'_, AppState>, id: String) -> AppResult<Task> {
    let conn = state.db()?;
    claim(&conn, &id)
}

#[tauri::command]
pub fn task_progress(
    state: State<'_, AppState>,
    id: String,
    progress: f64,
    message: Option<String>,
) -> AppResult<Task> {
    let conn = state.db()?;
    super::tasks::progress(&conn, &id, progress, message.as_deref())
}

#[tauri::command]
pub fn task_complete(state: State<'_, AppState>, id: String, result: Option<Value>) -> AppResult<Task> {
    let task = {
        let conn = state.db()?;
        complete(&conn, &id, result)?
    };
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.tasks",
        "task.completed",
        &format!("任务完成：{}", task.title),
        Some(json!({ "taskId": task.id, "attempts": task.attempts })),
        task.plugin_id.as_deref(),
    );
    Ok(task)
}

#[tauri::command]
pub fn task_fail(
    state: State<'_, AppState>,
    id: String,
    error: String,
    retryable: Option<bool>,
) -> AppResult<Task> {
    let task = {
        let conn = state.db()?;
        fail(&conn, &id, &error, retryable.unwrap_or(true))?
    };
    let (level, event, message) = match task.status.as_str() {
        "retry_wait" => (
            "warn",
            "task.retry_scheduled",
            format!("任务将在稍后重试：{}", task.title),
        ),
        "cancelled" => ("info", "task.cancelled", format!("任务已取消：{}", task.title)),
        _ => ("error", "task.failed", format!("任务失败：{}", task.title)),
    };
    let _ = logs::append_internal(
        &state,
        level,
        "kernel.tasks",
        event,
        &message,
        Some(json!({
            "taskId": task.id,
            "attempts": task.attempts,
            "maxAttempts": task.max_attempts,
            "error": task.error,
            "nextRetryAt": task.next_retry_at
        })),
        task.plugin_id.as_deref(),
    );
    Ok(task)
}

#[tauri::command]
pub fn task_cancel(state: State<'_, AppState>, id: String) -> AppResult<Task> {
    let task = {
        let conn = state.db()?;
        cancel(&conn, &id)?
    };
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.tasks",
        "task.cancel_requested",
        &format!("已请求取消任务：{}", task.title),
        Some(json!({ "taskId": task.id, "status": task.status })),
        task.plugin_id.as_deref(),
    );
    Ok(task)
}

#[tauri::command]
pub fn task_finish_cancel(state: State<'_, AppState>, id: String) -> AppResult<Task> {
    let task = {
        let conn = state.db()?;
        finish_cancel(&conn, &id)?
    };
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.tasks",
        "task.cancelled",
        &format!("任务已取消：{}", task.title),
        Some(json!({ "taskId": task.id })),
        task.plugin_id.as_deref(),
    );
    Ok(task)
}

#[tauri::command]
pub fn task_retry(state: State<'_, AppState>, id: String) -> AppResult<Task> {
    let task = {
        let conn = state.db()?;
        retry(&conn, &id)?
    };
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.tasks",
        "task.retry_requested",
        &format!("已重新排队任务：{}", task.title),
        Some(json!({ "taskId": task.id })),
        task.plugin_id.as_deref(),
    );
    Ok(task)
}

#[tauri::command]
pub fn task_recover_stale(state: State<'_, AppState>, reason: Option<String>) -> AppResult<usize> {
    let count = {
        let conn = state.db()?;
        recover_stale(
            &conn,
            reason.as_deref().unwrap_or("应用上次退出时任务尚未完成，执行上下文已丢失"),
        )?
    };
    if count > 0 {
        let _ = logs::append_internal(
            &state,
            "warn",
            "kernel.tasks",
            "tasks.recovered",
            &format!("已收敛 {count} 个上次会话遗留的未完成任务"),
            Some(json!({ "count": count })),
            None,
        );
    }
    Ok(count)
}

#[tauri::command]
pub fn task_list(state: State<'_, AppState>, limit: Option<i64>) -> AppResult<Vec<Task>> {
    let conn = state.db()?;
    list(&conn, limit.unwrap_or(200))
}

#[tauri::command]
pub fn task_clear_finished(state: State<'_, AppState>) -> AppResult<usize> {
    let conn = state.db()?;
    clear_finished(&conn)
}
