use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapInfo {
    pub app_name: String,
    pub app_version: String,
    pub kernel_version: String,
    pub schema_version: i64,
    pub platform: String,
    pub arch: String,
    pub runtime: String,
    pub data_dir: String,
    pub db_path: String,
    pub records_dir: String,
    pub inbox_dir: String,
    pub exports_dir: String,
    pub plugins_dir: String,
    pub db_bytes: i64,
    pub started_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSnapshot {
    pub maximized: bool,
    pub fullscreen: bool,
    pub focused: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginState {
    pub plugin_id: String,
    pub enabled: bool,
    pub granted_permissions: Vec<String>,
    pub installed_version: Option<String>,
    pub manifest: Option<Value>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataRecord {
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub data: Value,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionStat {
    pub namespace: String,
    pub collection: String,
    pub count: i64,
    pub bytes: i64,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataStats {
    pub db_bytes: i64,
    /// 长期数据文件（records JSON + 输入收件箱 JSON）的总字节数。
    pub files_bytes: i64,
    pub total_records: i64,
    pub total_inputs: i64,
    pub total_tasks: i64,
    pub total_logs: i64,
    pub schema_version: i64,
    pub collections: Vec<CollectionStat>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInputRequest {
    pub kind: String,
    pub source: String,
    pub title: String,
    #[serde(default = "default_mime")]
    pub mime: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub metadata: Value,
}

fn default_mime() -> String {
    "text/plain".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputSummary {
    pub id: String,
    pub kind: String,
    pub source: String,
    pub title: String,
    pub mime: String,
    pub preview: String,
    pub size: i64,
    pub metadata: Value,
    pub created_at: String,
    pub consumed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputItem {
    pub id: String,
    pub kind: String,
    pub source: String,
    pub title: String,
    pub mime: String,
    pub content: String,
    pub size: i64,
    pub metadata: Value,
    pub created_at: String,
    pub consumed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub plugin_id: Option<String>,
    pub title: String,
    pub status: String,
    pub progress: f64,
    pub message: String,
    pub error: Option<String>,
    pub attempts: i64,
    pub max_attempts: i64,
    pub payload: Option<Value>,
    pub result: Option<Value>,
    pub cancel_requested: bool,
    pub next_retry_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: i64,
    pub ts: String,
    pub level: String,
    pub source: String,
    pub event: String,
    pub message: String,
    pub detail: Option<Value>,
    pub plugin_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFile {
    pub filename: String,
    pub path: String,
    pub format: String,
    pub bytes: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub url: Option<String>,
    pub source: Option<String>,
    pub message: String,
    pub checked_at: String,
    pub feeds_configured: usize,
    pub notes: Option<String>,
}
