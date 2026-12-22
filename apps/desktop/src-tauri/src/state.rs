use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use chrono::{SecondsFormat, Utc};
use rusqlite::Connection;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::files;
use crate::kernel::inputs;
use crate::models::{DataRecord, InputItem};
use crate::storage;

pub const KERNEL_VERSION: &str = "0.2.0";

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub records_dir: PathBuf,
    pub inbox_dir: PathBuf,
    pub exports_dir: PathBuf,
    pub plugins_dir: PathBuf,
}

impl AppPaths {
    pub(crate) fn from_data_dir(data_dir: PathBuf) -> Self {
        Self {
            db_path: data_dir.join("workbench.sqlite3"),
            records_dir: data_dir.join("records"),
            inbox_dir: data_dir.join("inbox"),
            exports_dir: data_dir.join("exports"),
            plugins_dir: data_dir.join("plugins"),
            data_dir,
        }
    }

    fn ensure_dirs(&self) -> AppResult<()> {
        std::fs::create_dir_all(&self.data_dir)?;
        std::fs::create_dir_all(&self.records_dir)?;
        std::fs::create_dir_all(&self.inbox_dir)?;
        std::fs::create_dir_all(&self.exports_dir)?;
        std::fs::create_dir_all(&self.plugins_dir)?;
        Ok(())
    }

    /// 允许通过 WORKBENCH_DATA_DIR 覆盖数据目录，便于隔离测试与便携运行。
    fn discover(app: &AppHandle) -> AppResult<Self> {
        let data_dir = match std::env::var("WORKBENCH_DATA_DIR") {
            Ok(value) if !value.trim().is_empty() => PathBuf::from(value),
            _ => app
                .path()
                .app_data_dir()
                .map_err(|error| AppError::io(format!("无法解析应用数据目录：{error}")))?,
        };
        let paths = Self::from_data_dir(data_dir);
        paths.ensure_dirs()?;
        Ok(paths)
    }
}

pub struct AppState {
    pub app: AppHandle,
    pub db: Mutex<Connection>,
    pub paths: AppPaths,
    pub clipboard_watch: AtomicBool,
    pub started_at: String,
}

impl AppState {
    pub fn initialize(app: &AppHandle) -> AppResult<Self> {
        let paths = AppPaths::discover(app)?;
        let conn = open_database(&paths.db_path)?;
        migrate_legacy_data(&conn, &paths)?;
        let watch_enabled = storage::settings_get_bool(&conn, "input.clipboardWatch", false).unwrap_or(false);
        Ok(Self {
            app: app.clone(),
            db: Mutex::new(conn),
            paths,
            clipboard_watch: AtomicBool::new(watch_enabled),
            started_at: now_iso(),
        })
    }

    pub fn db(&self) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| AppError::internal("数据库连接锁已损坏，请重启 Workbench"))
    }
}

pub fn open_database(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    storage::migrate(&conn)?;
    Ok(conn)
}

fn table_exists(conn: &Connection, name: &str) -> AppResult<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [name],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

/// v1 → v2：把旧库里的长期数据（records / inputs）导出为本地 JSON 文件，
/// 然后从 SQLite 删除这两张表；设置、插件状态、任务与日志保留。
/// 任一步骤失败都保持 user_version = 1，下次启动可以安全重试。
pub(crate) fn migrate_legacy_data(conn: &Connection, paths: &AppPaths) -> AppResult<()> {
    if storage::schema_version(conn)? >= 2 {
        return Ok(());
    }

    let legacy_records: Vec<DataRecord> = if table_exists(conn, "records")? {
        let mut stmt = conn.prepare(
            "SELECT namespace, collection, id, data, created_at, updated_at, revision
             FROM records ORDER BY updated_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })?;
        let mut records = Vec::new();
        for row in rows {
            let (namespace, collection, id, data_raw, created_at, updated_at, revision) = row?;
            let data: Value = serde_json::from_str(&data_raw)?;
            records.push(DataRecord {
                namespace,
                collection,
                id,
                data,
                created_at,
                updated_at,
                revision,
            });
        }
        records
    } else {
        Vec::new()
    };

    let legacy_inputs: Vec<(InputItem, String)> = if table_exists(conn, "inputs")? {
        let mut stmt = conn.prepare(
            "SELECT id, kind, source, title, mime, content, content_hash, size, metadata, created_at, consumed_at
             FROM inputs ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, Option<String>>(10)?,
            ))
        })?;
        let mut items = Vec::new();
        for row in rows {
            let (id, kind, source, title, mime, content, content_hash, size, metadata_raw, created_at, consumed_at) = row?;
            items.push((
                InputItem {
                    id,
                    kind,
                    source,
                    title,
                    mime,
                    content,
                    size,
                    metadata: serde_json::from_str(&metadata_raw).unwrap_or_else(|_| json!({})),
                    created_at,
                    consumed_at,
                },
                content_hash,
            ));
        }
        items
    } else {
        Vec::new()
    };

    // 先写文件，再删旧表；使用直接写入以保留原始版本与时间。
    for record in &legacy_records {
        files::write_imported_record(&paths.records_dir, record)?;
    }
    for (item, hash) in &legacy_inputs {
        inputs::write_imported_item(&paths.inbox_dir, item, hash)?;
    }

    conn.execute_batch(
        r#"
        BEGIN;
        DROP TABLE IF EXISTS records;
        DROP TABLE IF EXISTS inputs;
        PRAGMA user_version = 2;
        COMMIT;
        "#,
    )?;
    Ok(())
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn new_id(prefix: &str) -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}_{}", &raw[..16])
}
