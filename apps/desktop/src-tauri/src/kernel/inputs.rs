//! 通用输入层：每条输入一个可读 JSON 文件，保存在 `<data_dir>/inbox/`。
//! 输入内容属于长期用户数据，不写入 SQLite；SQLite 仅记录操作日志和运行时状态。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Emitter, State};

use crate::error::{AppError, AppResult};
use crate::files::{safe_component, write_atomic};
use crate::kernel::logs;
use crate::models::{CaptureInputRequest, InputItem, InputSummary};
use crate::state::{new_id, now_iso, AppState};

pub const MAX_INPUT_BYTES: usize = 2 * 1024 * 1024;
const CLIPBOARD_DEDUPE_SECS: i64 = 60;

fn truncate_chars(value: &str, max: usize) -> String {
    let mut result: String = value.chars().take(max).collect();
    if value.chars().count() > max {
        result.push('…');
    }
    result
}

/// 稳定、轻量的内容指纹（FNV-1a 64 位），用于剪贴板去重。
pub fn fingerprint(text: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn build_preview(content: &str) -> String {
    let collapsed = content.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_chars(&collapsed, 240)
}

fn build_clipboard_title(text: &str) -> String {
    let first_line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("剪贴板文本");
    truncate_chars(first_line, 48)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InboxFile {
    id: String,
    kind: String,
    source: String,
    title: String,
    mime: String,
    content: String,
    content_hash: String,
    size: i64,
    metadata: Value,
    created_at: String,
    consumed_at: Option<String>,
}

impl InboxFile {
    fn into_item(self) -> InputItem {
        InputItem {
            id: self.id,
            kind: self.kind,
            source: self.source,
            title: self.title,
            mime: self.mime,
            content: self.content,
            size: self.size,
            metadata: self.metadata,
            created_at: self.created_at,
            consumed_at: self.consumed_at,
        }
    }
}

fn validate_inbox_id(id: &str) -> AppResult<()> {
    crate::storage::validate_identifier("输入 id", id)?;
    if id.ends_with('.') {
        return Err(AppError::validation("输入 id 不能以 . 结尾"));
    }
    Ok(())
}

fn inbox_path(inbox_dir: &Path, id: &str) -> AppResult<PathBuf> {
    validate_inbox_id(id)?;
    Ok(inbox_dir.join(format!("{}.json", safe_component(id))))
}

fn write_file(inbox_dir: &Path, file: &InboxFile) -> AppResult<()> {
    let path = inbox_path(inbox_dir, &file.id)?;
    let mut bytes = serde_json::to_vec_pretty(file)?;
    bytes.push(b'\n');
    write_atomic(&path, &bytes)
}

fn read_file(path: &Path) -> AppResult<Option<InboxFile>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    Ok(Some(serde_json::from_slice(&bytes)?))
}

/// 读取收件箱目录中的全部合法输入文件；损坏文件跳过，保证列表仍可使用。
fn read_all_files(inbox_dir: &Path) -> AppResult<Vec<InboxFile>> {
    let entries = match fs::read_dir(inbox_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if !entry.file_type()?.is_file()
            || path.extension().and_then(|value| value.to_str()) != Some("json")
        {
            continue;
        }
        if let Ok(Some(file)) = read_file(&path) {
            files.push(file);
        }
    }
    files.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(files)
}

pub fn capture(inbox_dir: &Path, req: CaptureInputRequest) -> AppResult<InputItem> {
    let kind = req.kind.trim();
    if !matches!(kind, "text" | "file" | "clipboard") {
        return Err(AppError::validation("输入类型仅支持 text / file / clipboard"));
    }
    let source = req.source.trim();
    if !matches!(source, "manual" | "clipboard" | "file" | "plugin") {
        return Err(AppError::validation("输入来源仅支持 manual / clipboard / file / plugin"));
    }
    if req.content.len() > MAX_INPUT_BYTES {
        return Err(AppError::validation("输入内容超过 2 MB 上限，请先在外部拆分"));
    }
    if kind != "file" && req.content.trim().is_empty() {
        return Err(AppError::validation("输入内容不能为空"));
    }
    let metadata = match req.metadata {
        Value::Null => json!({}),
        Value::Object(map) => Value::Object(map),
        _ => return Err(AppError::validation("metadata 必须是对象")),
    };
    let fallback_title = match kind {
        "clipboard" => "剪贴板文本",
        "file" => "未命名文件",
        _ => "手动录入",
    };
    let raw_title = req.title.trim();
    let title = if raw_title.is_empty() {
        fallback_title.to_string()
    } else {
        truncate_chars(raw_title, 140)
    };
    let mime = {
        let trimmed = req.mime.trim();
        if trimmed.is_empty() {
            "text/plain".to_string()
        } else {
            truncate_chars(trimmed, 120)
        }
    };
    let metadata_size = metadata.get("size").and_then(Value::as_i64).filter(|value| *value >= 0);
    let content_size = i64::try_from(req.content.len()).unwrap_or(i64::MAX);
    let size = metadata_size.unwrap_or(content_size);
    let file = InboxFile {
        id: new_id("inp"),
        kind: kind.to_string(),
        source: source.to_string(),
        title,
        mime,
        content_hash: fingerprint(&req.content),
        content: req.content,
        size,
        metadata,
        created_at: now_iso(),
        consumed_at: None,
    };
    write_file(inbox_dir, &file)?;
    Ok(file.into_item())
}

/// 直接写入迁移得到的输入（保留原始 id、哈希与时间）。
pub fn write_imported_item(inbox_dir: &Path, item: &InputItem, content_hash: &str) -> AppResult<()> {
    validate_inbox_id(&item.id)?;
    let file = InboxFile {
        id: item.id.clone(),
        kind: item.kind.clone(),
        source: item.source.clone(),
        title: item.title.clone(),
        mime: item.mime.clone(),
        content: item.content.clone(),
        content_hash: content_hash.to_string(),
        size: item.size,
        metadata: item.metadata.clone(),
        created_at: item.created_at.clone(),
        consumed_at: item.consumed_at.clone(),
    };
    write_file(inbox_dir, &file)
}

pub fn get(inbox_dir: &Path, id: &str) -> AppResult<Option<InputItem>> {
    let path = inbox_path(inbox_dir, id)?;
    Ok(read_file(&path)?.map(InboxFile::into_item))
}

pub fn list(inbox_dir: &Path, limit: i64, offset: i64) -> AppResult<Vec<InputSummary>> {
    let files = read_all_files(inbox_dir)?;
    let offset = usize::try_from(offset.max(0)).unwrap_or(usize::MAX);
    let limit = usize::try_from(limit.clamp(1, 500)).unwrap_or(500);
    Ok(files
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|file| InputSummary {
            id: file.id,
            kind: file.kind,
            source: file.source,
            title: file.title,
            mime: file.mime,
            preview: build_preview(&file.content),
            size: file.size,
            metadata: file.metadata,
            created_at: file.created_at,
            consumed_at: file.consumed_at,
        })
        .collect())
}

pub fn delete(inbox_dir: &Path, id: &str) -> AppResult<bool> {
    let path = inbox_path(inbox_dir, id)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub fn clear(inbox_dir: &Path) -> AppResult<usize> {
    let entries = match fs::read_dir(inbox_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error.into()),
    };
    let mut removed = 0;
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if !entry.file_type()?.is_file()
            || path.extension().and_then(|value| value.to_str()) != Some("json")
        {
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => removed += 1,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(removed)
}

/// 捕获一段剪贴板文本；60 秒内相同内容只保留一条。
/// 返回 (输入项, 是否新建)。
pub fn capture_clipboard_text(inbox_dir: &Path, text: &str) -> AppResult<(InputItem, bool)> {
    if text.trim().is_empty() {
        return Err(AppError::validation("剪贴板中没有可捕获的文本"));
    }
    if text.len() > MAX_INPUT_BYTES {
        return Err(AppError::validation("剪贴板文本超过 2 MB 上限"));
    }
    let fp = fingerprint(text);
    let cutoff = (chrono::Utc::now() - chrono::Duration::seconds(CLIPBOARD_DEDUPE_SECS))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    if let Some(existing) = read_all_files(inbox_dir)?.into_iter().find(|file| {
        file.kind == "clipboard" && file.content_hash == fp && file.created_at.as_str() >= cutoff.as_str()
    }) {
        return Ok((existing.into_item(), false));
    }
    let chars = text.chars().count() as i64;
    let item = capture(
        inbox_dir,
        CaptureInputRequest {
            kind: "clipboard".to_string(),
            source: "clipboard".to_string(),
            title: build_clipboard_title(text),
            mime: "text/plain".to_string(),
            content: text.to_string(),
            metadata: json!({ "chars": chars, "hash": fp }),
        },
    )?;
    Ok((item, true))
}

pub fn store_stats(inbox_dir: &Path) -> AppResult<(i64, i64)> {
    let entries = match fs::read_dir(inbox_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok((0, 0)),
        Err(error) => return Err(error.into()),
    };
    let mut count = 0i64;
    let mut bytes = 0i64;
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if !entry.file_type()?.is_file()
            || path.extension().and_then(|value| value.to_str()) != Some("json")
        {
            continue;
        }
        let Ok(file) = fs::read(&path) else { continue };
        if serde_json::from_slice::<InboxFile>(&file).is_ok() {
            count += 1;
            bytes = bytes.saturating_add(file.len() as i64);
        }
    }
    Ok((count, bytes))
}

pub fn read_clipboard_text() -> AppResult<String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|error| AppError::io(format!("无法访问系统剪贴板：{error}")))?;
    clipboard
        .get_text()
        .map_err(|error| AppError::io(format!("剪贴板中没有可读取的文本：{error}")))
}

pub fn write_clipboard_text(text: &str) -> AppResult<()> {
    if text.len() > MAX_INPUT_BYTES {
        return Err(AppError::validation("待复制文本超过 2 MB 上限"));
    }
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|error| AppError::io(format!("无法访问系统剪贴板：{error}")))?;
    clipboard
        .set_text(text.to_string())
        .map_err(|error| AppError::io(format!("写入系统剪贴板失败：{error}")))
}

/// 读取系统剪贴板并写入收件箱（带去重、日志与事件广播）。
pub fn capture_from_system_clipboard(state: &AppState) -> AppResult<(InputItem, bool)> {
    let text = read_clipboard_text()?;
    let (item, created) = capture_clipboard_text(&state.paths.inbox_dir, &text)?;
    if created {
        let _ = logs::append_internal(
            state,
            "info",
            "kernel.input",
            "input.captured",
            &format!("已捕获剪贴板文本：{}", item.title),
            Some(json!({ "inputId": item.id, "source": "clipboard", "size": item.size })),
            None,
        );
        let _ = state.app.emit("workbench://input-captured", &item);
    }
    Ok((item, created))
}

#[tauri::command]
pub fn inputs_capture(state: State<'_, AppState>, input: CaptureInputRequest) -> AppResult<InputItem> {
    let item = capture(&state.paths.inbox_dir, input)?;
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.input",
        "input.captured",
        &format!("输入已进入收件箱：{}", item.title),
        Some(json!({ "inputId": item.id, "source": item.source, "kind": item.kind, "size": item.size })),
        None,
    );
    let _ = state.app.emit("workbench://input-captured", &item);
    Ok(item)
}

#[tauri::command]
pub fn input_capture_clipboard(state: State<'_, AppState>) -> AppResult<InputItem> {
    let (item, _) = capture_from_system_clipboard(&state)?;
    Ok(item)
}

#[tauri::command]
pub fn clipboard_write_text(text: String) -> AppResult<()> {
    write_clipboard_text(&text)
}

#[tauri::command]
pub fn inputs_list(state: State<'_, AppState>, limit: Option<i64>, offset: Option<i64>) -> AppResult<Vec<InputSummary>> {
    list(&state.paths.inbox_dir, limit.unwrap_or(100), offset.unwrap_or(0))
}

#[tauri::command]
pub fn inputs_get(state: State<'_, AppState>, id: String) -> AppResult<InputItem> {
    get(&state.paths.inbox_dir, &id)?.ok_or_else(|| AppError::not_found("该输入项不存在或已被删除"))
}

#[tauri::command]
pub fn inputs_delete(state: State<'_, AppState>, id: String) -> AppResult<bool> {
    delete(&state.paths.inbox_dir, &id)
}

#[tauri::command]
pub fn inputs_clear(state: State<'_, AppState>) -> AppResult<usize> {
    let removed = clear(&state.paths.inbox_dir)?;
    if removed > 0 {
        let _ = logs::append_internal(
            &state,
            "info",
            "kernel.input",
            "inputs.cleared",
            &format!("已清空输入收件箱（{removed} 条）"),
            Some(json!({ "removed": removed })),
            None,
        );
    }
    Ok(removed)
}
