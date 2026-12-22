//! 受控外网与凭据保管。
//!
//! 安全边界：
//! - 凭据只保存在工作区外的用户密钥目录（或 WORKBENCH_SECRET_DIR 覆盖的隔离目录）；
//! - 只允许清单化的 Fuyao REST 路径与 iFinD 函数名，不接受任意 URL；
//! - 凭据由 Rust 注入请求头，不返回给前端、不写入日志；
//! - iFinD refresh_token 仅在内核换取 access_token，access_token 只缓存在内存中。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

const FUYAO_BASE: &str = "https://fuyao.aicubes.cn";
const IFIND_QUANT_BASE: &str = "https://quantapi.51ifind.com";
const IFIND_FT_BASE: &str = "https://ft.10jqka.com.cn";
const QEUBEE_MCP_URL: &str = "https://data-api.qeubee.cn/sumscope/common/mcp/stream";
const QEUBEE_PROTOCOL_VERSION: &str = "2025-03-26";
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_MCP_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const MAX_SECRET_CHARS: usize = 4096;

/// 与产品范围一致的 Fuyao 白名单：只包含一期保留能力使用的端点。
const FUYAO_ALLOWLIST: &[&str] = &[
    "/api/meta/tickers/search",
    "/api/a-share/prices/snapshot",
    "/api/a-share/prices/historical-batch",
    "/api/a-share/financials/indicators",
    "/api/a-share-index/prices/snapshot",
    "/api/a-share-index/prices/historical",
    "/api/fund/market/snapshot",
    "/api/fund/market/historical",
    "/api/fund/profile/detail",
    "/api/fund/performance/nav",
    "/api/fund/performance/returns",
    "/api/fund/performance/drawdowns",
    "/api/fund/portfolio/asset-allocation",
    "/api/fund/portfolio/holdings",
    "/api/fund/portfolio/bond-report-dates",
    "/api/fund/portfolio/bond-history",
    "/api/futures/contracts/list",
    "/api/futures/contracts/detail",
    "/api/futures/prices/daily",
    "/api/futures/prices/intraday",
    "/api/news/flash/list",
    "/api/news/notice/list",
    "/api/news/notice/detail",
];

/// iFinD HTTP API 函数白名单（数据类走 quantapi，行情序列走 ft）。
const IFIND_QUANT_ENDPOINTS: &[&str] = &[
    "basic_data_service",
    "date_sequence",
    "real_time_quotation",
    "edb_service",
    "data_pool",
    "portfolio_manage",
    "fund_valuation",
    "final_fund_valuation",
];
const IFIND_FT_ENDPOINTS: &[&str] = &["cmd_history_quotation", "high_frequency"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSecretStatus {
    pub provider: String,
    pub configured: bool,
    pub fields: HashMap<String, bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRequest {
    pub provider: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub payload: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkResponse {
    pub status: u16,
    pub ok: bool,
    pub body: Value,
}

fn secret_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("WORKBENCH_SECRET_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".workbench").join("secrets")
}

fn secret_path(file: &str) -> PathBuf {
    secret_dir().join(file)
}

fn read_secret_file(file: &str) -> Option<String> {
    std::fs::read_to_string(secret_path(file))
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn write_secret_file(file: &str, value: &str) -> AppResult<()> {
    let dir = secret_dir();
    std::fs::create_dir_all(&dir)?;
    let target = dir.join(file);
    let tmp = dir.join(format!("{file}.tmp"));
    std::fs::write(&tmp, format!("{value}\n"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    std::fs::rename(&tmp, &target)?;
    Ok(())
}

fn remove_secret_file(file: &str) {
    let _ = std::fs::remove_file(secret_path(file));
}

fn validate_secret_value(value: &str) -> AppResult<String> {
    let clean = value.trim();
    if clean.len() < 8 || clean.chars().count() > MAX_SECRET_CHARS {
        return Err(AppError::validation("凭据长度不正确：需要 8 到 4096 个字符"));
    }
    if !clean.chars().all(|ch| ch.is_ascii_graphic()) {
        return Err(AppError::validation("凭据只能包含 ASCII 可见字符，不能包含空白或换行"));
    }
    Ok(clean.to_string())
}

fn fuyao_api_key() -> Option<String> {
    read_secret_file("fuyao.key").or_else(|| read_secret_file("tonghuashun.key"))
}

fn ifind_refresh_token() -> Option<String> {
    read_secret_file("ifind.refresh_token")
}

fn ifind_access_token_file() -> Option<String> {
    read_secret_file("ifind.access_token")
}

fn qeubee_access_key() -> Option<String> {
    read_secret_file("qeubee.access_key")
}

fn qeubee_access_token() -> Option<String> {
    read_secret_file("qeubee.access_token")
}

fn secret_statuses() -> Vec<NetworkSecretStatus> {
    let fuyao = fuyao_api_key().is_some();
    let refresh = ifind_refresh_token().is_some();
    let access = ifind_access_token_file().is_some();
    let qeubee_key = qeubee_access_key().is_some();
    let qeubee_token = qeubee_access_token().is_some();
    vec![
        NetworkSecretStatus {
            provider: "fuyao".to_string(),
            configured: fuyao,
            fields: HashMap::from([("apiKey".to_string(), fuyao)]),
        },
        NetworkSecretStatus {
            provider: "ifind".to_string(),
            configured: refresh || access,
            fields: HashMap::from([
                ("refreshToken".to_string(), refresh),
                ("accessToken".to_string(), access),
            ]),
        },
        NetworkSecretStatus {
            provider: "qeubee".to_string(),
            configured: qeubee_key || qeubee_token,
            fields: HashMap::from([
                ("accessKey".to_string(), qeubee_key),
                ("accessToken".to_string(), qeubee_token),
            ]),
        },
    ]
}

#[tauri::command]
pub fn network_secret_status() -> Vec<NetworkSecretStatus> {
    secret_statuses()
}

#[tauri::command]
pub fn network_secret_set(provider: String, field: String, value: String) -> AppResult<Vec<NetworkSecretStatus>> {
    let clean = validate_secret_value(&value)?;
    match (provider.as_str(), field.as_str()) {
        ("fuyao", "apiKey") => write_secret_file("fuyao.key", &clean)?,
        ("ifind", "refreshToken") => {
            write_secret_file("ifind.refresh_token", &clean)?;
            clear_ifind_token_cache();
        }
        ("ifind", "accessToken") => {
            write_secret_file("ifind.access_token", &clean)?;
            clear_ifind_token_cache();
        }
        ("qeubee", "accessKey") => {
            write_secret_file("qeubee.access_key", &clean)?;
            clear_qeubee_session();
        }
        ("qeubee", "accessToken") => {
            write_secret_file("qeubee.access_token", &clean)?;
            clear_qeubee_session();
        }
        _ => return Err(AppError::validation("不支持的凭据提供方或字段")),
    }
    Ok(secret_statuses())
}

#[tauri::command]
pub fn network_secret_clear(provider: String, field: Option<String>) -> AppResult<Vec<NetworkSecretStatus>> {
    match provider.as_str() {
        "fuyao" => {
            // 用户明确清除时同时删除旧名 tonghuashun.key，避免旧凭据被再次识别。
            remove_secret_file("fuyao.key");
            remove_secret_file("tonghuashun.key");
        }
        "ifind" => match field.as_deref() {
            Some("refreshToken") => remove_secret_file("ifind.refresh_token"),
            Some("accessToken") => remove_secret_file("ifind.access_token"),
            None => {
                remove_secret_file("ifind.refresh_token");
                remove_secret_file("ifind.access_token");
            }
            _ => return Err(AppError::validation("不支持的 iFinD 凭据字段")),
        },
        "qeubee" => match field.as_deref() {
            Some("accessKey") => remove_secret_file("qeubee.access_key"),
            Some("accessToken") => remove_secret_file("qeubee.access_token"),
            None => {
                remove_secret_file("qeubee.access_key");
                remove_secret_file("qeubee.access_token");
            }
            _ => return Err(AppError::validation("不支持的 QB 凭据字段")),
        },
        _ => return Err(AppError::validation("不支持的凭据提供方")),
    }
    clear_ifind_token_cache();
    Ok(secret_statuses())
}

fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(8))
            .redirect(Policy::none())
            .user_agent("Workbench/0.1.0 (local research workbench)")
            .build()
            .expect("build Workbench HTTP client")
    })
}

fn normalize_fuyao_path(path: &str) -> AppResult<String> {
    if path.len() > 2048
        || !path.starts_with("/api/")
        || path.contains("..")
        || path.contains("://")
        || path.contains('\\')
        || path.contains('#')
        || path.chars().any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(AppError::validation("Fuyao 请求路径格式不正确"));
    }
    let route = path.split('?').next().unwrap_or(path);
    if !FUYAO_ALLOWLIST.contains(&route) {
        return Err(AppError::validation(format!("Fuyao 路径不在插件白名单内：{route}")));
    }
    Ok(format!("{FUYAO_BASE}{path}"))
}

fn ifind_gateway(endpoint: &str) -> AppResult<&'static str> {
    if IFIND_QUANT_ENDPOINTS.contains(&endpoint) {
        Ok(IFIND_QUANT_BASE)
    } else if IFIND_FT_ENDPOINTS.contains(&endpoint) {
        Ok(IFIND_FT_BASE)
    } else {
        Err(AppError::validation(format!("iFinD 函数不在插件白名单内：{endpoint}")))
    }
}

fn ifind_token_cache() -> &'static Mutex<Option<String>> {
    static CACHE: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn clear_ifind_token_cache() {
    if let Ok(mut guard) = ifind_token_cache().lock() {
        *guard = None;
    }
}

fn cached_ifind_access_token() -> Option<String> {
    ifind_token_cache().lock().ok().and_then(|guard| guard.clone())
}

fn store_ifind_access_token(token: &str) {
    if let Ok(mut guard) = ifind_token_cache().lock() {
        *guard = Some(token.to_string());
    }
}

async fn read_json_response(response: reqwest::Response) -> AppResult<NetworkResponse> {
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| AppError::new("network_error", format!("读取上游响应失败：{error}")))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err(AppError::new("network_error", "上游响应超过 8 MB 上限，已中止读取"));
    }
    let body: Value = serde_json::from_slice(&bytes)
        .map_err(|error| AppError::new("network_error", format!("上游返回内容不是合法 JSON：{error}")))?;
    Ok(NetworkResponse {
        status: status.as_u16(),
        ok: status.is_success(),
        body,
    })
}

async fn fuyao_request(path: &str) -> AppResult<NetworkResponse> {
    let url = normalize_fuyao_path(path)?;
    let api_key = fuyao_api_key().ok_or_else(|| AppError::new("secret_missing", "尚未保存 Fuyao API Key"))?;
    let response = http_client()
        .get(url)
        .header("X-api-key", api_key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求同花顺数据 API 失败：{error}")))?;
    read_json_response(response).await
}

async fn exchange_ifind_token(endpoint: &str, refresh_token: &str) -> AppResult<String> {
    let url = format!("{IFIND_QUANT_BASE}/api/v1/{endpoint}");
    let response = http_client()
        .post(url)
        .header("refresh_token", refresh_token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求 iFinD 令牌接口失败：{error}")))?;
    let parsed = read_json_response(response).await?;
    let code = parsed.body.get("errorcode").and_then(Value::as_i64).unwrap_or(0);
    let token = parsed.body.pointer("/data/access_token").and_then(Value::as_str);
    match (code, token) {
        (0, Some(token)) if !token.is_empty() => Ok(token.to_string()),
        (code, _) => {
            let message = parsed
                .body
                .get("errmsg")
                .and_then(Value::as_str)
                .unwrap_or("令牌接口未返回 access_token");
            Err(AppError::new(
                "ifind_auth",
                format!("iFinD 令牌接口返回错误 {code}：{message}"),
            ))
        }
    }
}

async fn ifind_access_token(force_new: bool) -> AppResult<String> {
    if !force_new {
        if let Some(token) = cached_ifind_access_token() {
            return Ok(token);
        }
    }
    let refresh = ifind_refresh_token();
    if let Some(refresh_token) = refresh.as_deref() {
        let endpoint = if force_new { "update_access_token" } else { "get_access_token" };
        let token = exchange_ifind_token(endpoint, refresh_token).await?;
        store_ifind_access_token(&token);
        return Ok(token);
    }
    if force_new {
        return Err(AppError::new(
            "ifind_auth",
            "access_token 已失效，且未保存 refresh_token；请在 Token 功能页保存新的 access_token 或 refresh_token",
        ));
    }
    if let Some(token) = ifind_access_token_file() {
        store_ifind_access_token(&token);
        return Ok(token);
    }
    Err(AppError::new("secret_missing", "尚未保存 iFinD Token（refresh_token 或 access_token）"))
}

fn is_ifind_auth_error(body: &Value) -> bool {
    matches!(
        body.get("errorcode").and_then(Value::as_i64),
        Some(-1010 | -1003 | -1300 | -1302 | -1303)
    )
}

async fn ifind_post(endpoint: &str, token: &str, payload: &Value) -> AppResult<NetworkResponse> {
    let base = ifind_gateway(endpoint)?;
    let url = format!("{base}/api/v1/{endpoint}");
    let response = http_client()
        .post(url)
        .header("access_token", token)
        .json(payload)
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求 iFinD HTTP API 失败：{error}")))?;
    let parsed = read_json_response(response).await?;
    // 部分版本的历史行情/高频接口落在 ft 网关；只有网关类 404/405 才回退到主域名。
    if !parsed.ok && matches!(parsed.status, 404 | 405) && IFIND_FT_ENDPOINTS.contains(&endpoint) {
        let fallback_url = format!("{IFIND_QUANT_BASE}/api/v1/{endpoint}");
        let fallback = http_client()
            .post(fallback_url)
            .header("access_token", token)
            .json(payload)
            .send()
            .await
            .map_err(|error| AppError::new("network_error", format!("请求 iFinD HTTP API 失败：{error}")))?;
        return read_json_response(fallback).await;
    }
    Ok(parsed)
}

async fn ifind_request(endpoint: &str, payload: Option<Value>) -> AppResult<NetworkResponse> {
    ifind_gateway(endpoint)?;
    let payload = match payload {
        Some(Value::Object(map)) => Value::Object(map),
        Some(_) => return Err(AppError::validation("iFinD 请求体必须是 JSON 对象")),
        None => json!({}),
    };
    if !payload.is_object() {
        return Err(AppError::validation("iFinD 请求体必须是 JSON 对象"));
    }
    let mut token = ifind_access_token(false).await?;
    let mut parsed = ifind_post(endpoint, &token, &payload).await?;
    if is_ifind_auth_error(&parsed.body) && ifind_refresh_token().is_some() {
        // access_token 过期/失效时，用 refresh_token 生成新令牌并重试一次。
        token = ifind_access_token(true).await?;
        parsed = ifind_post(endpoint, &token, &payload).await?;
    }
    Ok(parsed)
}

#[derive(Debug, Clone, Default)]
struct QeubeeSession {
    initialized: bool,
    session_id: Option<String>,
    protocol_version: Option<String>,
}

fn qeubee_session() -> &'static Mutex<QeubeeSession> {
    static SESSION: OnceLock<Mutex<QeubeeSession>> = OnceLock::new();
    SESSION.get_or_init(|| Mutex::new(QeubeeSession::default()))
}

fn clear_qeubee_session() {
    if let Ok(mut guard) = qeubee_session().lock() {
        *guard = QeubeeSession::default();
    }
}

fn qeubee_snapshot() -> QeubeeSession {
    qeubee_session().lock().map(|guard| guard.clone()).unwrap_or_default()
}

fn qeubee_next_id() -> u64 {
    static NEXT_ID: OnceLock<AtomicU64> = OnceLock::new();
    NEXT_ID
        .get_or_init(|| AtomicU64::new(1))
        .fetch_add(1, Ordering::SeqCst)
}

fn mcp_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(75))
            .connect_timeout(Duration::from_secs(8))
            .redirect(Policy::none())
            .user_agent(format!("Workbench/{} (qeubee MCP)", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("build Workbench MCP client")
    })
}

/// 解析 MCP Streamable HTTP 的 JSON / SSE 响应，返回匹配 id 的 JSON-RPC 消息。
fn parse_sse_json(bytes: &[u8], expected_id: Option<u64>) -> AppResult<Value> {
    let text = String::from_utf8_lossy(bytes);
    let mut events: Vec<Value> = Vec::new();
    let mut data = String::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            if !data.trim().is_empty() {
                if let Ok(value) = serde_json::from_str::<Value>(data.trim()) {
                    events.push(value);
                }
                data.clear();
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(rest.trim_start());
        }
    }
    if !data.trim().is_empty() {
        if let Ok(value) = serde_json::from_str::<Value>(data.trim()) {
            events.push(value);
        }
    }
    if events.is_empty() {
        return Err(AppError::new("network_error", "MCP SSE 响应为空或内容不是合法 JSON"));
    }
    if let Some(id) = expected_id {
        if let Some(found) = events
            .iter()
            .find(|value| value.get("id").and_then(Value::as_u64) == Some(id))
        {
            return Ok(found.clone());
        }
    }
    events
        .pop()
        .ok_or_else(|| AppError::new("network_error", "MCP SSE 响应没有可用事件"))
}

fn qeubee_error_text(body: &Value) -> String {
    if let Some(message) = body.get("message").and_then(Value::as_str) {
        return message.to_string();
    }
    if let Some(message) = body
        .get("error")
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
    {
        return message.to_string();
    }
    if let Some(text) = body.as_str() {
        return text.chars().take(240).collect();
    }
    "未返回错误详情".to_string()
}

fn qeubee_extract_result(status: u16, body: &Value) -> AppResult<Value> {
    if status == 401 || status == 403 {
        return Err(AppError::new(
            "qeubee_auth",
            format!(
                "QB MCP 认证失败（HTTP {status}）：{}。请检查 Access Key / OAuth Token 以及账号的 MCP 数据授权。",
                qeubee_error_text(body)
            ),
        ));
    }
    if !(200..=299).contains(&status) {
        let message = qeubee_error_text(body);
        let lower = message.to_ascii_lowercase();
        let code = if matches!(status, 400 | 404) && lower.contains("session") {
            "qeubee_session"
        } else {
            "qeubee_mcp"
        };
        return Err(AppError::new(
            code,
            format!("QB MCP 请求失败（HTTP {status}）：{message}"),
        ));
    }
    if let Some(error) = body.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("未知 MCP 错误");
        let lower = message.to_ascii_lowercase();
        let code = if lower.contains("session") {
            "qeubee_session"
        } else {
            "qeubee_mcp"
        };
        return Err(AppError::new(code, format!("QB MCP 返回错误：{message}")));
    }
    if let Some(result) = body.get("result") {
        return Ok(result.clone());
    }
    if body.is_null() {
        return Ok(Value::Null);
    }
    Ok(body.clone())
}

async fn qeubee_send_message(
    session_id: Option<&str>,
    protocol_version: &str,
    message: &Value,
    expected_id: Option<u64>,
) -> AppResult<(u16, Option<String>, Value)> {
    let mut request = mcp_client()
        .post(QEUBEE_MCP_URL)
        .header("Accept", "application/json, text/event-stream")
        .header("Content-Type", "application/json")
        .header("MCP-Protocol-Version", protocol_version);
    if let Some(session_id) = session_id {
        request = request.header("Mcp-Session-Id", session_id);
    }
    if let Some(access_key) = qeubee_access_key() {
        request = request.header("X-Access-Key", access_key);
    }
    if let Some(access_token) = qeubee_access_token() {
        request = request.header("Authorization", format!("Bearer {access_token}"));
    }
    let response = request
        .json(message)
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求 QB MCP 失败：{error}")))?;
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let session_id = response
        .headers()
        .get("mcp-session-id")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_string());
    let bytes = response
        .bytes()
        .await
        .map_err(|error| AppError::new("network_error", format!("读取 QB MCP 响应失败：{error}")))?;
    if bytes.len() > MAX_MCP_RESPONSE_BYTES {
        return Err(AppError::new("network_error", "QB MCP 响应超过 16 MB 上限，已中止读取"));
    }
    if bytes.is_empty() {
        return Ok((status.as_u16(), session_id, Value::Null));
    }
    let parsed = if content_type.to_ascii_lowercase().contains("text/event-stream") {
        parse_sse_json(&bytes, expected_id)
    } else {
        serde_json::from_slice::<Value>(&bytes)
            .map_err(|error| AppError::new("network_error", format!("QB MCP 返回内容不是合法 JSON：{error}")))
    };
    match parsed {
        Ok(value) => Ok((status.as_u16(), session_id, value)),
        Err(_error) if !status.is_success() => {
            let preview = String::from_utf8_lossy(&bytes)
                .chars()
                .take(240)
                .collect::<String>();
            Ok((
                status.as_u16(),
                session_id,
                json!({ "message": preview.trim().to_string() }),
            ))
        }
        Err(error) => Err(error),
    }
}

async fn qeubee_initialize(force: bool) -> AppResult<QeubeeSession> {
    if !force {
        let current = qeubee_snapshot();
        if current.initialized {
            return Ok(current);
        }
    }
    clear_qeubee_session();
    if qeubee_access_key().is_none() && qeubee_access_token().is_none() {
        return Err(AppError::new(
            "secret_missing",
            "尚未保存 QB MCP 凭据（Access Key 或 OAuth Access Token）",
        ));
    }
    let id = qeubee_next_id();
    let message = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "initialize",
        "params": {
            "protocolVersion": QEUBEE_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {
                "name": "workbench",
                "version": env!("CARGO_PKG_VERSION")
            }
        }
    });
    let (status, session_id, body) =
        qeubee_send_message(None, QEUBEE_PROTOCOL_VERSION, &message, Some(id)).await?;
    let result = qeubee_extract_result(status, &body)?;
    let protocol_version = result
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or(QEUBEE_PROTOCOL_VERSION)
        .to_string();
    let session = QeubeeSession {
        initialized: true,
        session_id: session_id.clone(),
        protocol_version: Some(protocol_version.clone()),
    };
    if let Ok(mut guard) = qeubee_session().lock() {
        *guard = session.clone();
    }
    let notification = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let (note_status, _, note_body) =
        qeubee_send_message(session_id.as_deref(), &protocol_version, &notification, None).await?;
    if !(200..=299).contains(&note_status) {
        let _ = qeubee_extract_result(note_status, &note_body);
        clear_qeubee_session();
        return Err(AppError::new(
            "qeubee_mcp",
            format!("QB MCP 初始化握手未完成（HTTP {note_status}）"),
        ));
    }
    Ok(session)
}

async fn qeubee_rpc_once(method: &str, params: Value) -> AppResult<Value> {
    let session = qeubee_initialize(false).await?;
    let id = qeubee_next_id();
    let message = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params
    });
    let (status, _session_id, body) = qeubee_send_message(
        session.session_id.as_deref(),
        session
            .protocol_version
            .as_deref()
            .unwrap_or(QEUBEE_PROTOCOL_VERSION),
        &message,
        Some(id),
    )
    .await?;
    qeubee_extract_result(status, &body)
}

async fn qeubee_rpc(method: &str, params: Value) -> AppResult<Value> {
    match qeubee_rpc_once(method, params.clone()).await {
        Ok(value) => Ok(value),
        Err(error) if error.code == "qeubee_session" => {
            clear_qeubee_session();
            qeubee_rpc_once(method, params).await
        }
        Err(error) => Err(error),
    }
}

async fn qeubee_request(endpoint: &str, payload: Option<Value>) -> AppResult<NetworkResponse> {
    match endpoint {
        "connect" => {
            let session = qeubee_initialize(true).await?;
            Ok(NetworkResponse {
                status: 200,
                ok: true,
                body: json!({
                    "connected": true,
                    "protocolVersion": session.protocol_version,
                    "hasSession": session.session_id.is_some()
                }),
            })
        }
        "list_tools" => {
            let params = payload
                .as_ref()
                .and_then(|value| value.get("cursor"))
                .and_then(Value::as_str)
                .map(|cursor| json!({ "cursor": cursor }))
                .unwrap_or_else(|| json!({}));
            let result = qeubee_rpc("tools/list", params).await?;
            Ok(NetworkResponse {
                status: 200,
                ok: true,
                body: result,
            })
        }
        "call_tool" => {
            let payload = payload
                .as_ref()
                .and_then(Value::as_object)
                .ok_or_else(|| AppError::validation("QB MCP call_tool 请求体必须是 JSON 对象"))?;
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .ok_or_else(|| AppError::validation("QB MCP call_tool 缺少工具名 name"))?;
            if name.len() > 200 || !name.chars().all(|ch| ch.is_ascii_graphic()) {
                return Err(AppError::validation("QB MCP 工具名格式不正确"));
            }
            let arguments = payload
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !arguments.is_object() {
                return Err(AppError::validation("QB MCP 工具 arguments 必须是 JSON 对象"));
            }
            let result = qeubee_rpc(
                "tools/call",
                json!({
                    "name": name,
                    "arguments": arguments
                }),
            )
            .await?;
            Ok(NetworkResponse {
                status: 200,
                ok: true,
                body: result,
            })
        }
        _ => Err(AppError::validation(format!(
            "QB MCP 动作不在白名单内：{endpoint}"
        ))),
    }
}

#[tauri::command]
pub async fn network_request(request: NetworkRequest) -> AppResult<NetworkResponse> {
    match request.provider.as_str() {
        "fuyao" => {
            let path = request
                .path
                .as_deref()
                .ok_or_else(|| AppError::validation("Fuyao 请求必须提供 path"))?;
            fuyao_request(path).await
        }
        "ifind" => {
            let endpoint = request
                .endpoint
                .as_deref()
                .ok_or_else(|| AppError::validation("iFinD 请求必须提供 endpoint"))?;
            ifind_request(endpoint, request.payload).await
        }
        "qeubee" => {
            let endpoint = request
                .endpoint
                .as_deref()
                .ok_or_else(|| AppError::validation("QB MCP 请求必须提供动作 connect / list_tools / call_tool"))?;
            qeubee_request(endpoint, request.payload).await
        }
        _ => Err(AppError::validation("未知的数据提供方")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fuyao_allowlist_accepts_kept_endpoints_only() {
        assert!(normalize_fuyao_path("/api/futures/prices/daily?thscode=T2703.CFE&time_period=day_1").is_ok());
        assert!(normalize_fuyao_path("/api/news/notice/list?thscode=000002.SZ&ctime=0&limit=3&classify=all").is_ok());
        assert!(normalize_fuyao_path("/api/a-share-index/prices/snapshot?thscodes=000012.SH%2C000300.SH").is_ok());
        assert!(normalize_fuyao_path("/api/futures/basis/main-continuous-latest").is_err());
        assert!(normalize_fuyao_path("/api/a-share/special-data/limit-up-statistics").is_err());
        assert!(normalize_fuyao_path("/api/meta/tickers/search?q=x#fragment").is_err());
        assert!(normalize_fuyao_path("/api/meta/tickers/search?q=../x").is_err());
        assert!(normalize_fuyao_path("https://evil.example/api/meta/tickers/search").is_err());
    }

    #[test]
    fn ifind_endpoint_allowlist_routes_gateways() {
        assert_eq!(ifind_gateway("cmd_history_quotation").unwrap(), IFIND_FT_BASE);
        assert_eq!(ifind_gateway("edb_service").unwrap(), IFIND_QUANT_BASE);
        assert!(ifind_gateway("get_access_token").is_err());
        assert!(ifind_gateway("https://evil.example").is_err());
    }

    #[test]
    fn secret_value_validation_rejects_whitespace_and_controls() {
        assert!(validate_secret_value("  abcdefghijk  ").is_ok());
        assert!(validate_secret_value("short").is_err());
        assert!(validate_secret_value("line\nbreak").is_err());
        assert!(validate_secret_value("non-ascii-密钥").is_err());
    }

    #[test]
    fn qeubee_sse_parser_matches_jsonrpc_response_id() {
        let sse = b"event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\ndata: {\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"tools\":[{\"name\":\"queryData\"}]}}\n\n";
        let value = parse_sse_json(sse, Some(7)).unwrap();
        assert_eq!(value["result"]["tools"][0]["name"], "queryData");
    }

    #[test]
    fn qeubee_result_extraction_maps_auth_and_session_errors() {
        let auth = qeubee_extract_result(401, &json!({"message": "missing X-Access-Key"})).unwrap_err();
        assert_eq!(auth.code, "qeubee_auth");
        let session = qeubee_extract_result(
            200,
            &json!({"error": {"code": -32000, "message": "Session not found"}}),
        )
        .unwrap_err();
        assert_eq!(session.code, "qeubee_session");
        let ok = qeubee_extract_result(200, &json!({"result": {"content": []}})).unwrap();
        assert_eq!(ok["content"], json!([]));
    }
}
