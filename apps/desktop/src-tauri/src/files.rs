//! 长期数据文件存储：一条记录一个可读 JSON 文件。
//!
//! 目录布局：`<data_dir>/records/<namespace 各段>/<collection>/<id>.json`。
//! 业务长期数据不进入 SQLite；SQLite 只保存运行时状态（设置、插件状态、任务与日志）。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::{CollectionStat, DataRecord};
use crate::state::{new_id, now_iso};
use crate::storage;

/// 写入文件时使用的路径安全编码。标识符字符集限定为字母数字与 `_ - . :`，
/// 其中冒号在 Windows 文件名中非法，而 `~` 不在允许字符集中，因此替换无碰撞。
pub fn safe_component(value: &str) -> String {
    value.replace(':', "~")
}

fn validate_path_component(kind: &str, value: &str) -> AppResult<()> {
    storage::validate_identifier(kind, value)?;
    if value.ends_with('.') {
        return Err(AppError::validation(format!(
            "{kind} 不能以 . 结尾（Windows 会裁掉尾部点号）"
        )));
    }
    Ok(())
}

pub fn validate_namespace(value: &str) -> AppResult<()> {
    storage::validate_identifier("命名空间", value)?;
    for part in value.split(':') {
        validate_path_component("命名空间段", part)?;
    }
    Ok(())
}

fn collection_dir(records_root: &Path, namespace: &str, collection: &str) -> AppResult<PathBuf> {
    validate_namespace(namespace)?;
    validate_path_component("集合名", collection)?;
    let mut path = records_root.to_path_buf();
    for part in namespace.split(':') {
        path.push(safe_component(part));
    }
    path.push(safe_component(collection));
    Ok(path)
}

fn record_path(
    records_root: &Path,
    namespace: &str,
    collection: &str,
    id: &str,
) -> AppResult<PathBuf> {
    validate_path_component("记录 id", id)?;
    Ok(collection_dir(records_root, namespace, collection)?.join(format!("{}.json", safe_component(id))))
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordFile {
    id: String,
    namespace: String,
    collection: String,
    data: Value,
    created_at: String,
    updated_at: String,
    revision: i64,
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::internal("记录文件缺少父目录"))?;
    fs::create_dir_all(parent)?;
    let filename = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| AppError::internal("记录文件名无效"))?;
    let tmp = parent.join(format!(".{filename}.{}.tmp", uuid::Uuid::new_v4().simple()));
    fs::write(&tmp, bytes)?;
    if path.exists() {
        if let Err(error) = fs::remove_file(path) {
            let _ = fs::remove_file(&tmp);
            return Err(error.into());
        }
    }
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(error.into());
    }
    Ok(())
}

fn encode_record_file(record: &DataRecord) -> AppResult<Vec<u8>> {
    let file = RecordFile {
        id: record.id.clone(),
        namespace: record.namespace.clone(),
        collection: record.collection.clone(),
        data: record.data.clone(),
        created_at: record.created_at.clone(),
        updated_at: record.updated_at.clone(),
        revision: record.revision,
    };
    let mut bytes = serde_json::to_vec_pretty(&file)?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn read_record_file(path: &Path) -> AppResult<Option<DataRecord>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let file: RecordFile = serde_json::from_slice(&bytes)?;
    Ok(Some(DataRecord {
        namespace: file.namespace,
        collection: file.collection,
        id: file.id,
        data: file.data,
        created_at: file.created_at,
        updated_at: file.updated_at,
        revision: file.revision,
    }))
}

/// 直接写入一条已有版本的记录，用于旧库迁移。
pub fn write_imported_record(records_root: &Path, record: &DataRecord) -> AppResult<()> {
    let path = record_path(records_root, &record.namespace, &record.collection, &record.id)?;
    write_atomic(&path, &encode_record_file(record)?)
}

pub fn record_put(
    records_root: &Path,
    namespace: &str,
    collection: &str,
    id: Option<&str>,
    data: &Value,
) -> AppResult<DataRecord> {
    let record_id = match id {
        Some(value) => {
            validate_path_component("记录 id", value)?;
            value.to_string()
        }
        None => new_id("rec"),
    };
    let path = record_path(records_root, namespace, collection, &record_id)?;
    let existing = read_record_file(&path)?;
    let now = now_iso();
    let record = DataRecord {
        namespace: namespace.to_string(),
        collection: collection.to_string(),
        id: record_id,
        data: data.clone(),
        created_at: existing
            .as_ref()
            .map(|value| value.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
        revision: existing.map(|value| value.revision + 1).unwrap_or(1),
    };
    write_atomic(&path, &encode_record_file(&record)?)?;
    Ok(record)
}

pub fn record_get(
    records_root: &Path,
    namespace: &str,
    collection: &str,
    id: &str,
) -> AppResult<Option<DataRecord>> {
    let path = record_path(records_root, namespace, collection, id)?;
    read_record_file(&path)
}

pub fn record_delete(
    records_root: &Path,
    namespace: &str,
    collection: &str,
    id: &str,
) -> AppResult<bool> {
    let path = record_path(records_root, namespace, collection, id)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub fn record_clear_collection(
    records_root: &Path,
    namespace: &str,
    collection: &str,
) -> AppResult<usize> {
    let dir = collection_dir(records_root, namespace, collection)?;
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error.into()),
    };
    let mut removed = 0;
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|value| value.to_str()) != Some("json") {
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

fn walk_json_records(dir: &Path, output: &mut Vec<DataRecord>) -> AppResult<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            walk_json_records(&path, output)?;
            continue;
        }
        if !file_type.is_file() || path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        // 单个损坏文件只跳过，不让整个数据浏览器不可用。
        if let Ok(Some(record)) = read_record_file(&path) {
            output.push(record);
        }
    }
    Ok(())
}

fn sort_records(records: &mut [DataRecord]) {
    records.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| left.id.cmp(&right.id))
    });
}

pub fn record_list(
    records_root: &Path,
    namespace: Option<&str>,
    collection: Option<&str>,
    search: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<DataRecord>> {
    let mut records = Vec::new();
    match (namespace, collection) {
        (Some(ns), Some(col)) => {
            walk_json_records(&collection_dir(records_root, ns, col)?, &mut records)?;
        }
        (Some(ns), None) => {
            validate_namespace(ns)?;
            let mut path = records_root.to_path_buf();
            for part in ns.split(':') {
                path.push(safe_component(part));
            }
            walk_json_records(&path, &mut records)?;
        }
        (None, None) => walk_json_records(records_root, &mut records)?,
        (None, Some(_)) => {
            return Err(AppError::validation("读取记录集合时必须同时指定命名空间"));
        }
    }
    if let Some(ns) = namespace {
        records.retain(|record| record.namespace == ns);
    }
    if let Some(col) = collection {
        records.retain(|record| record.collection == col);
    }
    if let Some(keyword) = search.map(str::trim).filter(|value| !value.is_empty()) {
        let needle = keyword.to_lowercase();
        records.retain(|record| {
            record.id.to_lowercase().contains(&needle)
                || record.data.to_string().to_lowercase().contains(&needle)
        });
    }
    sort_records(&mut records);
    let offset = usize::try_from(offset.max(0)).unwrap_or(usize::MAX);
    let limit = usize::try_from(limit.clamp(1, 500)).unwrap_or(500);
    Ok(records.into_iter().skip(offset).take(limit).collect())
}

pub struct RecordStoreStats {
    pub bytes: i64,
    pub total_records: i64,
    pub collections: Vec<CollectionStat>,
}

pub fn store_stats(records_root: &Path) -> AppResult<RecordStoreStats> {
    let mut records = Vec::new();
    walk_json_records(records_root, &mut records)?;
    let mut grouped: BTreeMap<(String, String), CollectionStat> = BTreeMap::new();
    let mut bytes = 0i64;
    for record in &records {
        // 以磁盘上的实际 JSON 文件大小统计；损坏/被跳过的文件不计。
        if let Ok(path) = record_path(records_root, &record.namespace, &record.collection, &record.id) {
            if let Ok(metadata) = fs::metadata(path) {
                bytes = bytes.saturating_add(metadata.len() as i64);
            }
        }
        let entry = grouped
            .entry((record.namespace.clone(), record.collection.clone()))
            .or_insert_with(|| CollectionStat {
                namespace: record.namespace.clone(),
                collection: record.collection.clone(),
                count: 0,
                bytes: 0,
                updated_at: None,
            });
        entry.count += 1;
        let file_bytes = encode_record_file(record).map(|value| value.len() as i64).unwrap_or(0);
        entry.bytes = entry.bytes.saturating_add(file_bytes);
        if entry
            .updated_at
            .as_deref()
            .map(|current| record.updated_at.as_str() > current)
            .unwrap_or(true)
        {
            entry.updated_at = Some(record.updated_at.clone());
        }
    }
    Ok(RecordStoreStats {
        bytes,
        total_records: records.len() as i64,
        collections: grouped.into_values().collect(),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn temp_root() -> PathBuf {
        std::env::temp_dir().join(format!("workbench-records-test-{}", uuid::Uuid::new_v4().simple()))
    }

    #[test]
    fn record_files_roundtrip_and_are_human_readable() {
        let root = temp_root();
        let first = record_put(&root, "plugin:workbench.lab", "probes", Some("probe-1"), &json!({ "n": 1 })).unwrap();
        assert_eq!(first.revision, 1);
        let second = record_put(&root, "plugin:workbench.lab", "probes", Some("probe-1"), &json!({ "n": 2 })).unwrap();
        assert_eq!(second.revision, 2);
        assert_eq!(second.created_at, first.created_at);
        let path = root.join("plugin").join("workbench.lab").join("probes").join("probe-1.json");
        assert!(path.is_file(), "expected file at {}", path.display());
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"namespace\": \"plugin:workbench.lab\""));
        assert!(raw.contains("\"n\": 2"));
        let _ = fs::remove_dir_all(&root);
    }
}
