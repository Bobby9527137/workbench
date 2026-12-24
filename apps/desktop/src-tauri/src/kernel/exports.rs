use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use chrono::{DateTime, Utc};
use serde_json::json;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::kernel::logs;
use crate::models::ExportFile;
use crate::state::{now_iso, AppState};

const MAX_EXPORT_BYTES: usize = 25 * 1024 * 1024;

fn extension_for(format: &str) -> Option<&'static str> {
    match format.to_ascii_lowercase().as_str() {
        "md" | "markdown" => Some("md"),
        "csv" => Some("csv"),
        "tsv" => Some("tsv"),
        "json" => Some("json"),
        "xlsx" => Some("xlsx"),
        "xls" => Some("xls"),
        "pdf" => Some("pdf"),
        "doc" => Some("doc"),
        "docx" => Some("docx"),
        "zip" => Some("zip"),
        "txt" | "text" => Some("txt"),
        "html" | "htm" => Some("html"),
        _ => None,
    }
}

/// 仅保留文件名部分并过滤非法字符，保证最终路径一定位于导出目录内。
pub fn normalize_filename(input: &str, format: &str) -> AppResult<String> {
    let ext = extension_for(format).ok_or_else(|| AppError::validation("不支持的导出格式"))?;
    let base = input.rsplit(['/', '\\']).next().unwrap_or("");
    let mut cleaned = String::new();
    let mut last_dash = false;
    for ch in base.chars() {
        let mapped = if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
            '-'
        } else if ch.is_whitespace() {
            '-'
        } else {
            ch
        };
        if mapped == '-' {
            if !last_dash && !cleaned.is_empty() {
                cleaned.push('-');
                last_dash = true;
            }
        } else {
            cleaned.push(mapped);
            last_dash = false;
        }
    }
    let mut cleaned = cleaned
        .trim_matches(|c: char| c == '.' || c == '-' || c.is_whitespace())
        .to_string();
    let suffix = format!(".{ext}");
    let lower = cleaned.to_ascii_lowercase();
    if lower.ends_with(&suffix) {
        cleaned.truncate(cleaned.len() - suffix.len());
    }
    let max_stem_chars = 100usize;
    let mut stem: String = cleaned.chars().take(max_stem_chars).collect();
    stem = stem.trim_matches(|c: char| c == '.' || c == '-' || c.is_whitespace()).to_string();
    if stem.is_empty() {
        stem = "workbench-export".to_string();
    }
    Ok(format!("{stem}{suffix}"))
}

fn unique_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = match filename.rsplit_once('.') {
        Some((stem, ext)) => (stem, format!(".{ext}")),
        None => (filename, String::new()),
    };
    for index in 2..10_000u32 {
        let next = dir.join(format!("{stem}-{index}{ext}"));
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{stem}-{}", uuid::Uuid::new_v4().simple()))
}

pub fn save_to_dir(
    dir: &Path,
    filename: &str,
    format: &str,
    content: &str,
    encoding: Option<&str>,
) -> AppResult<ExportFile> {
    let normalized_format = extension_for(format)
        .ok_or_else(|| AppError::validation("不支持的导出格式"))?
        .to_string();
    let bytes: Vec<u8> = match encoding.unwrap_or("utf8") {
        "utf8" | "text" => content.as_bytes().to_vec(),
        "base64" => base64::engine::general_purpose::STANDARD
            .decode(content.trim())
            .map_err(|_| AppError::validation("导出内容不是合法的 base64 数据"))?,
        other => {
            return Err(AppError::validation(format!(
                "不支持的导出编码：{other}（仅支持 utf8 / base64）"
            )))
        }
    };
    if bytes.len() > MAX_EXPORT_BYTES {
        return Err(AppError::validation("导出文件超过 25 MB 上限"));
    }
    fs::create_dir_all(dir)?;
    let filename = normalize_filename(filename, &normalized_format)?;
    let path = unique_path(dir, &filename);
    fs::write(&path, &bytes)?;
    let filename = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or(filename);
    Ok(ExportFile {
        filename,
        path: path.to_string_lossy().to_string(),
        format: normalized_format,
        bytes: i64::try_from(bytes.len()).unwrap_or(0),
        created_at: now_iso(),
    })
}

pub fn list_dir(dir: &Path) -> AppResult<Vec<ExportFile>> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let filename = entry.file_name().to_string_lossy().to_string();
        let format = path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let modified: DateTime<Utc> = metadata
            .modified()
            .map(DateTime::<Utc>::from)
            .unwrap_or_else(|_| Utc::now());
        files.push(ExportFile {
            filename,
            path: path.to_string_lossy().to_string(),
            format,
            bytes: i64::try_from(metadata.len()).unwrap_or(0),
            created_at: modified.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        });
    }
    files.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    files.truncate(100);
    Ok(files)
}

#[tauri::command]
pub fn exports_save(
    state: State<'_, AppState>,
    filename: String,
    format: String,
    content: String,
    encoding: Option<String>,
) -> AppResult<ExportFile> {
    let file = save_to_dir(
        &state.paths.exports_dir,
        &filename,
        &format,
        &content,
        encoding.as_deref(),
    )?;
    let _ = logs::append_internal(
        &state,
        "info",
        "kernel.exports",
        "export.saved",
        &format!("已导出 {}（{} 字节）", file.filename, file.bytes),
        Some(json!({ "filename": file.filename, "format": file.format, "bytes": file.bytes, "path": file.path })),
        None,
    );
    Ok(file)
}

#[tauri::command]
pub fn exports_list(state: State<'_, AppState>) -> AppResult<Vec<ExportFile>> {
    list_dir(&state.paths.exports_dir)
}
