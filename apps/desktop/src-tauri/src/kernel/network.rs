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
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};

use crate::error::{AppError, AppResult};

const FUYAO_BASE: &str = "https://fuyao.aicubes.cn";
const IFIND_QUANT_BASE: &str = "https://quantapi.51ifind.com";
const IFIND_FT_BASE: &str = "https://ft.10jqka.com.cn";
const QEUBEE_MCP_URL: &str = "https://data-api.qeubee.cn/sumscope/common/mcp/stream";
const QEUBEE_PROTOCOL_VERSION: &str = "2025-03-26";
const CHINABOND_BASE: &str = "https://www.chinabond.com.cn";
/// 中债指数公开每日指标（免登录）：固定域名 + 固定路径 + 固定查询串，只有 indexid 来自白名单。
const YIELD_CHINABOND_BASE: &str = "https://yield.chinabond.com.cn";
const YIELD_INDEX_RESULT_URL: &str = "https://yield.chinabond.com.cn/cbweb-mn/indices/singleIndexQueryResult";
const YIELD_INDEX_REFERER: &str = "https://yield.chinabond.com.cn/cbweb-mn/indices/single_index_query?locale=zh_CN";
/// 中债指数白名单（indexid → 指数名称）：仅这些指数可通过内核读取平均市值法久期 / 平均现金流法久期 / 总市值。
const CHINABOND_INDEX_DURATION_ALLOWLIST: &[(&str, &str)] = &[
    ("2c9081e50e8767dc010e879acb220021", "中债-国债总指数"),
    ("8a8b2ca0447ffe14014486b77f2a0002", "中债-地方政府债指数"),
    ("2c908188111fac07011125068f91044d", "中债-国开行债券总指数"),
    ("8a8b2ca0540790160154091b513d370e", "中债-农发行债券总指数"),
    ("8a8b2ca054ef4e4e0154f0c515eb0002", "中债-进出口行债券总指数"),
    ("2c9081e918ad26f401195c3a76a7210f", "中债-商业银行债券指数"),
    ("2c90818811d3f4fa01123837e6b30d4a", "中债-企业债总指数"),
];
const SHCH_BASE: &str = "https://www.shclearing.com.cn";
const SHCH_APP_BASE: &str = "https://www.shclearing.com.cn/shchapp/web/";
const SHCH_DOWNLOAD_BASE: &str =
    "https://www.shclearing.com.cn/wcm/shch/pages/client/download/download.jsp?FileName=";
const OFFICIAL_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const MAX_OFFICIAL_HTML_BYTES: usize = 2 * 1024 * 1024;
const SHCH_STAT_MONTH_CHANNEL: &str = "ff80808140a43ba80140a45b17320007";
const SHCH_DISCLOSURE_CHANNELS: &[&str] = &["1205", "144", "155", "166", "177", "189", "194", "195", "1332"];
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

fn official_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(45))
            .connect_timeout(Duration::from_secs(10))
            .redirect(Policy::none())
            .user_agent(OFFICIAL_UA)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

async fn read_official_bytes(response: reqwest::Response) -> AppResult<(u16, Vec<u8>, Option<String>)> {
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = response
        .bytes()
        .await
        .map_err(|error| AppError::new("network_error", format!("读取官方站响应失败：{error}")))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err(AppError::new("network_error", "官方站响应超过 8 MB 上限，已中止读取"));
    }
    if !status.is_success() {
        let snippet = String::from_utf8_lossy(&bytes[..bytes.len().min(160)]).replace('\n', " ");
        return Err(AppError::new(
            "network_error",
            format!("官方站返回 HTTP {}：{}", status.as_u16(), snippet.trim()),
        ));
    }
    Ok((status.as_u16(), bytes.to_vec(), content_type))
}

async fn official_get_text(url: &str, referer: &str) -> AppResult<String> {
    let response = official_client()
        .get(url)
        .header("Referer", referer)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求官方站页面失败：{error}")))?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    if bytes.len() > MAX_OFFICIAL_HTML_BYTES {
        return Err(AppError::new("network_error", "官方站页面超过 2 MB 上限，已中止读取"));
    }
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

async fn official_post_form(url: &str, referer: &str, form: &[(String, String)]) -> AppResult<reqwest::Response> {
    official_client()
        .post(url)
        .header("Referer", referer)
        .header("Origin", "https://www.chinabond.com.cn")
        .header("Accept", "application/json, text/plain, */*")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .header("X-Requested-With", "XMLHttpRequest")
        .form(form)
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求官方站数据接口失败：{error}")))
}

async fn official_post_shch(url: &str, referer: &str, form: &[(String, String)]) -> AppResult<reqwest::Response> {
    official_client()
        .post(url)
        .header("Referer", referer)
        .header("Origin", SHCH_BASE)
        .header("Accept", "application/json, text/plain, */*")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .header("X-Requested-With", "XMLHttpRequest")
        .form(form)
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求上海清算所接口失败：{error}")))
}

fn official_json_bytes(bytes: &[u8]) -> AppResult<Value> {
    serde_json::from_slice(bytes).map_err(|error| {
        let snippet = String::from_utf8_lossy(&bytes[..bytes.len().min(160)]).replace('\n', " ");
        AppError::new(
            "network_error",
            format!("官方站返回内容不是合法 JSON：{error}；片段：{}", snippet.trim()),
        )
    })
}

fn payload_string(payload: &Option<Value>, key: &str) -> Option<String> {
    payload
        .as_ref()
        .and_then(|value| value.get(key))
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
}

fn official_year_month(payload: &Option<Value>) -> AppResult<(String, String)> {
    let year = payload_string(payload, "year").unwrap_or_default();
    let mut month = payload_string(payload, "month").unwrap_or_default();
    if year.len() != 4 || !year.chars().all(|ch| ch.is_ascii_digit()) {
        return Err(AppError::validation("年份格式不正确，应为 4 位数字"));
    }
    if month.len() == 1 {
        month = format!("0{month}");
    }
    if month.len() != 2
        || !month.chars().all(|ch| ch.is_ascii_digit())
        || month.as_str() < "01"
        || month.as_str() > "12"
    {
        return Err(AppError::validation("月份格式不正确，应为 01–12"));
    }
    Ok((year, month))
}

fn official_date(value: &str) -> AppResult<()> {
    if value.is_empty() {
        return Ok(());
    }
    if value.len() != 10
        || value.chars().enumerate().any(|(index, ch)| {
            if index == 4 || index == 7 {
                ch != '-'
            } else {
                !ch.is_ascii_digit()
            }
        })
    {
        return Err(AppError::validation("日期格式不正确，应为 YYYY-MM-DD"));
    }
    Ok(())
}

fn validate_official_url(url: &str, prefixes: &[&str]) -> AppResult<String> {
    let allowed = prefixes.iter().any(|prefix| url.starts_with(prefix));
    if !allowed
        || url.len() > 600
        || url.contains("..")
        || url.contains('\\')
        || url.contains('?')
        || url.contains('#')
        || url.chars().any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(AppError::validation("请求地址不在官方站白名单内"));
    }
    Ok(url.to_string())
}

fn official_binary_response(bytes: Vec<u8>, filename: &str, content_type: Option<String>) -> NetworkResponse {
    NetworkResponse {
        status: 200,
        ok: true,
        body: json!({
            "filename": filename,
            "bytes": bytes.len(),
            "contentType": content_type.unwrap_or_else(|| "application/octet-stream".to_string()),
            "base64": BASE64_STANDARD.encode(bytes)
        }),
    }
}

async fn chinabond_monthly_range(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let special = payload_string(&payload, "kind").as_deref() == Some("Z");
    let (path, referer) = if special {
        ("/cbiw/GetMonthReport/QueryZxtjETJ", "https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_zxtj/")
    } else {
        ("/cbiw/GetMonthReport/QueryTjybETJ", "https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_tjyb/")
    };
    let form = vec![("language".to_string(), "CN".to_string())];
    let response = official_post_form(&format!("{CHINABOND_BASE}{path}"), referer, &form).await?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    let value = official_json_bytes(&bytes)?;
    let first = value.as_array().and_then(|items| items.first()).cloned().unwrap_or(Value::Null);
    let start = first.get("btime").and_then(Value::as_str).unwrap_or("");
    let end = first.get("etime").and_then(Value::as_str).unwrap_or("");
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({
            "kind": if special { "Z" } else { "T" },
            "start": start,
            "end": end
        }),
    })
}

async fn chinabond_monthly_list(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let (year, month) = official_year_month(&payload)?;
    let special = payload_string(&payload, "kind").as_deref() == Some("Z");
    let (flag, referer) = if special {
        ("Z", "https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_zxtj/")
    } else {
        ("T", "https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_tjyb/")
    };
    let form = vec![
        ("language".to_string(), "CN".to_string()),
        ("reportFlag".to_string(), flag.to_string()),
        ("sMonth".to_string(), month.clone()),
        ("sYear".to_string(), year.clone()),
    ];
    let response = official_post_form(
        &format!("{CHINABOND_BASE}/cbiw/GetMonthReport/queryContent"),
        referer,
        &form,
    )
    .await?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    let value = official_json_bytes(&bytes)?;
    let items: Vec<Value> = value
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|item| {
            let code = item.get("bbbh").and_then(Value::as_str)?;
            let name = item.get("bbmc").and_then(Value::as_str).unwrap_or("");
            Some(json!({ "code": code, "name": name }))
        })
        .collect();
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({
            "kind": flag,
            "year": year,
            "month": month,
            "items": items
        }),
    })
}

async fn chinabond_monthly_file(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let payload = payload.ok_or_else(|| AppError::validation("缺少报表下载参数"))?;
    let (year, month) = official_year_month(&Some(payload.clone()))?;
    let code = payload_string(&Some(payload.clone()), "code").unwrap_or_default();
    if code.is_empty() || code.len() > 8 || !code.chars().all(|ch| ch.is_ascii_alphanumeric()) {
        return Err(AppError::validation("报表编号格式不正确"));
    }
    let format = payload_string(&Some(payload.clone()), "format")
        .unwrap_or_else(|| "xlsx".to_string())
        .to_ascii_lowercase();
    if format != "pdf" && format != "xlsx" {
        return Err(AppError::validation("只支持 xlsx 或 pdf 导出"));
    }
    let year_month = format!("{year}{month}");
    let wjlx = if format == "pdf" {
        "0"
    } else if year_month.as_str() < "201509" {
        "1"
    } else {
        "3"
    };
    let referer = if payload_string(&Some(payload.clone()), "kind").as_deref() == Some("Z") {
        "https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_zxtj/"
    } else {
        "https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_tjyb/"
    };
    let form = vec![
        ("sBbly".to_string(), year_month.clone()),
        ("sCode".to_string(), code.clone()),
        ("sWjlx".to_string(), wjlx.to_string()),
    ];
    let response = official_post_form(
        &format!("{CHINABOND_BASE}/cbiw/GetMonthReport/GetDataByte"),
        referer,
        &form,
    )
    .await?;
    let (_status, bytes, content_type) = read_official_bytes(response).await?;
    if bytes.is_empty() {
        return Err(AppError::new(
            "empty_file",
            "该月份或报表暂无可下载文件（官方站返回空内容）",
        ));
    }
    let is_pdf = bytes.starts_with(b"%PDF");
    let is_zip = bytes.starts_with(b"PK");
    if format == "pdf" && !is_pdf {
        return Err(AppError::new("invalid_file", "官方站未返回 PDF 文件"));
    }
    let actual_format = if format == "pdf" {
        "pdf"
    } else if is_zip {
        "xlsx"
    } else {
        "xls"
    };
    let filename = payload_string(&Some(payload), "filename").unwrap_or_else(|| {
        format!("chinabond-{year_month}-{code}.{actual_format}")
    });
    Ok(official_binary_response(bytes, &filename, content_type))
}

async fn chinabond_research_index(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let category = payload_string(&payload, "category").unwrap_or_else(|| "monthly".to_string());
    let path = match category.as_str() {
        "monthly" => "yjfx/yjfx_zzfx/zzfx_yb/",
        "quarterly" => "yjfx/yjfx_zzfx/zzfx_jb/",
        "annual" => "yjfx/yjfx_zzfx/zzfx_nb/",
        "reports" => "yjfx/yjfx_zzyb/zzyb_yjbg/",
        "topics" => "yjfx/yjfx_zzyb/zzyb_ztbg_ath/",
        _ => return Err(AppError::validation("未知的研究报告分类")),
    };
    let page = payload
        .as_ref()
        .and_then(|value| value.get("page"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(200);
    let base = format!("{CHINABOND_BASE}/{path}");
    let url = if page == 0 {
        base.clone()
    } else {
        format!("{base}index_{page}.html")
    };
    let html = official_get_text(&url, &base).await?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "url": url, "html": html }),
    })
}

async fn chinabond_research_detail(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let url = payload_string(&payload, "url").unwrap_or_default();
    let url = validate_official_url(&url, &["https://www.chinabond.com.cn/yjfx/"])?;
    let html = official_get_text(&url, "https://www.chinabond.com.cn/yjfx/").await?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "url": url, "html": html }),
    })
}

async fn chinabond_settlement_index(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let page = payload
        .as_ref()
        .and_then(|value| value.get("page"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(1000);
    let base = format!("{CHINABOND_BASE}/zzsj/zzsj_tjsj/tjsj_jsrb_ath/");
    let url = if page == 0 {
        base.clone()
    } else {
        format!("{base}index_{page}.html")
    };
    let html = official_get_text(&url, &base).await?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "url": url, "html": html }),
    })
}

async fn chinabond_settlement_detail(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let url = payload_string(&payload, "url").unwrap_or_default();
    let url = validate_official_url(&url, &["https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_jsrb_ath/"])?;
    let html = official_get_text(&url, "https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_jsrb_ath/").await?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "url": url, "html": html }),
    })
}

fn chinabond_index_id(payload: &Option<Value>) -> AppResult<(&'static str, &'static str)> {
    let index_id = payload_string(payload, "indexId").unwrap_or_default();
    CHINABOND_INDEX_DURATION_ALLOWLIST
        .iter()
        .copied()
        .find(|(allow_id, _)| *allow_id == index_id)
        .ok_or_else(|| AppError::validation("中债指数 indexid 不在插件白名单内"))
}

fn yield_index_url(index_id: &str) -> String {
    format!(
        "{YIELD_INDEX_RESULT_URL}?indexid={index_id}&&qxlxt=00&&ltcslx=&&zslxt=PJSZFJQ,PJXJLFJQ,ZSZSZ&&zslxt1=&&lx=1&locale=zh_CN"
    )
}

async fn chinabond_index_duration(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let (index_id, index_name) = chinabond_index_id(&payload)?;
    let response = official_client()
        .post(yield_index_url(index_id))
        .header("Referer", YIELD_INDEX_REFERER)
        .header("Origin", YIELD_CHINABOND_BASE)
        .header("Accept", "application/json, text/plain, */*")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .header("X-Requested-With", "XMLHttpRequest")
        .body(Vec::<u8>::new())
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("请求中债指数公开接口失败：{error}")))?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    let payload = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let value = official_json_bytes(payload)?;
    if let Some(message) = value.get("emsg").and_then(Value::as_str).map(str::trim) {
        if !message.is_empty() {
            return Err(AppError::new("network_error", format!("中债指数公开接口返回错误：{message}")));
        }
    }
    if !value.is_object() {
        return Err(AppError::new("network_error", "中债指数公开接口返回内容不是对象"));
    }
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "indexId": index_id, "indexName": index_name, "data": value }),
    })
}

async fn chinabond_attachment(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let payload = payload.ok_or_else(|| AppError::validation("缺少附件下载参数"))?;
    let url = payload_string(&Some(payload.clone()), "url").unwrap_or_default();
    let url = validate_official_url(
        &url,
        &[
            "https://www.chinabond.com.cn/yjfx/",
            "https://www.chinabond.com.cn/zzsj/",
        ],
    )?;
    let filename = payload_string(&Some(payload), "filename")
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "chinabond-attachment".to_string());
    let response = official_client()
        .get(&url)
        .header("Referer", "https://www.chinabond.com.cn/")
        .header("Accept", "*/*")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("下载中债登附件失败：{error}")))?;
    let (_status, bytes, content_type) = read_official_bytes(response).await?;
    if bytes.is_empty() {
        return Err(AppError::new("empty_file", "中债登附件为空"));
    }
    Ok(official_binary_response(bytes, &filename, content_type))
}

async fn shch_daily_max(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let _ = payload;
    let form: Vec<(String, String)> = Vec::new();
    let response = official_post_shch(
        &format!("{SHCH_APP_BASE}dRClient/getMaxDate"),
        "https://www.shclearing.com.cn/cpyyw/ywsj/tjrb/mrywtj/",
        &form,
    )
    .await?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    let value = official_json_bytes(&bytes)?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "date": value.as_str().unwrap_or("").trim() }),
    })
}

async fn shch_daily_report(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let date = payload_string(&payload, "date").unwrap_or_default();
    official_date(&date)?;
    if date.is_empty() {
        return Err(AppError::validation("请提供查询日期 YYYY-MM-DD"));
    }
    let form = vec![("stateDate".to_string(), date)];
    let response = official_post_shch(
        &format!("{SHCH_APP_BASE}dRClient/getDailyReport"),
        "https://www.shclearing.com.cn/cpyyw/ywsj/tjrb/mrywtj/",
        &form,
    )
    .await?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    let value = official_json_bytes(&bytes)?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: value,
    })
}

async fn shch_monthly_list(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let (year, month) = official_year_month(&payload)?;
    let oper_time = format!("{year}-{month}");
    let form = vec![
        ("title".to_string(), String::new()),
        ("operTime".to_string(), oper_time.clone()),
        ("channelId".to_string(), SHCH_STAT_MONTH_CHANNEL.to_string()),
        ("limit".to_string(), "30".to_string()),
        ("start".to_string(), "0".to_string()),
    ];
    let response = official_post_shch(
        &format!("{SHCH_APP_BASE}sdocClient/monthListPage"),
        "https://www.shclearing.com.cn/cpyyw/ywsj/tjyb/",
        &form,
    )
    .await?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    let value = official_json_bytes(&bytes)?;
    let items: Vec<Value> = value
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|item| {
            let excel = item.get("downloadExcelUrl").and_then(Value::as_str).unwrap_or("");
            let pdf = item.get("downloadPdfUrl").and_then(Value::as_str).unwrap_or("");
            let relative = if !excel.is_empty() { excel } else { pdf };
            json!({
                "id": item.get("id").and_then(Value::as_str).unwrap_or(""),
                "title": item.get("title").and_then(Value::as_str).unwrap_or(""),
                "fileName": item.get("attachmentName").and_then(Value::as_str).unwrap_or(""),
                "kind": if !excel.is_empty() { "xlsx" } else if !pdf.is_empty() { "pdf" } else { "other" },
                "downloadUrl": format!("{SHCH_APP_BASE}{relative}"),
                "pageUrl": item.get("pubUrl").and_then(Value::as_str).unwrap_or(""),
                "date": item.get("dayDate").and_then(Value::as_str).unwrap_or("")
            })
        })
        .collect();
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "year": year, "month": month, "items": items }),
    })
}

async fn shch_attachment(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let payload = payload.ok_or_else(|| AppError::validation("缺少附件下载参数"))?;
    let url = payload_string(&Some(payload.clone()), "url").unwrap_or_default();
    let url = if let Some(name) = url.strip_prefix(SHCH_DOWNLOAD_BASE) {
        if name.is_empty()
            || name.len() > 200
            || name.contains("..")
            || name.contains('/')
            || name.contains('\\')
            || name.contains('&')
            || name.contains('#')
            || name
                .chars()
                .any(|ch| !(ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '%')))
        {
            return Err(AppError::validation("上海清算所附件下载地址格式不正确"));
        }
        url
    } else {
        validate_official_url(
            &url,
            &[
                "https://www.shclearing.com.cn/shchapp/web/sattaClient/download/",
                "https://www.shclearing.com.cn/xxpl/",
                "https://www.shclearing.com.cn/cpyyw/",
            ],
        )?
    };
    let filename = payload_string(&Some(payload), "filename")
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "shch-attachment".to_string());
    let response = official_client()
        .get(&url)
        .header("Referer", "https://www.shclearing.com.cn/")
        .header("Accept", "*/*")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .send()
        .await
        .map_err(|error| AppError::new("network_error", format!("下载上海清算所附件失败：{error}")))?;
    let (_status, bytes, content_type) = read_official_bytes(response).await?;
    if bytes.is_empty() {
        return Err(AppError::new("empty_file", "上海清算所附件为空"));
    }
    Ok(official_binary_response(bytes, &filename, content_type))
}

async fn shch_analysis_index(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let page = payload
        .as_ref()
        .and_then(|value| value.get("page"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(100);
    let base = format!("{SHCH_BASE}/cpyyw/ywsj/ywfx/");
    let url = if page == 0 {
        base.clone()
    } else {
        format!("{base}index_{page}.html")
    };
    let html = official_get_text(&url, &base).await?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "url": url, "html": html }),
    })
}

async fn shch_analysis_detail(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let url = payload_string(&payload, "url").unwrap_or_default();
    let url = validate_official_url(&url, &["https://www.shclearing.com.cn/cpyyw/ywsj/ywfx/"])?;
    let html = official_get_text(&url, "https://www.shclearing.com.cn/cpyyw/ywsj/ywfx/").await?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "url": url, "html": html }),
    })
}

async fn shch_disclosure_search(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let payload = payload.ok_or_else(|| AppError::validation("缺少披露检索参数"))?;
    let keyword: String = payload_string(&Some(payload.clone()), "keyword")
        .unwrap_or_default()
        .chars()
        .take(100)
        .collect();
    let channel_id = payload_string(&Some(payload.clone()), "channelId").unwrap_or_else(|| "177".to_string());
    if !SHCH_DISCLOSURE_CHANNELS.contains(&channel_id.as_str()) {
        return Err(AppError::validation("披露栏目不在白名单内"));
    }
    let limit = payload
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(20)
        .clamp(1, 50)
        .to_string();
    let start = payload
        .get("start")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(100_000)
        .to_string();
    let start_date = payload_string(&Some(payload.clone()), "startDate").unwrap_or_default();
    let end_date = payload_string(&Some(payload.clone()), "endDate").unwrap_or_default();
    official_date(&start_date)?;
    official_date(&end_date)?;
    let licence = payload_string(&Some(payload), "licenceCode").unwrap_or_default();
    if licence.len() > 128 || !licence.chars().all(|ch| ch.is_ascii_graphic()) {
        return Err(AppError::validation("翻页凭据格式不正确"));
    }
    let mut form: Vec<(String, String)> = vec![
        ("keyword".to_string(), keyword),
        ("channelId".to_string(), channel_id),
        ("limit".to_string(), limit),
        ("start".to_string(), start),
    ];
    if !start_date.is_empty() {
        form.push(("startDate".to_string(), start_date));
    }
    if !end_date.is_empty() {
        form.push(("endDate".to_string(), end_date));
    }
    if !licence.is_empty() {
        form.push(("licenceCode".to_string(), licence));
    }
    let response = official_post_shch(
        &format!("{SHCH_APP_BASE}disclosureForTrsServer/search"),
        "https://www.shclearing.com.cn/xxpl/xypj/",
        &form,
    )
    .await?;
    let (_status, bytes, _content_type) = read_official_bytes(response).await?;
    let value = official_json_bytes(&bytes)?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: value,
    })
}

async fn shch_disclosure_detail(payload: Option<Value>) -> AppResult<NetworkResponse> {
    let url = payload_string(&payload, "url").unwrap_or_default();
    let url = validate_official_url(&url, &["https://www.shclearing.com.cn/xxpl/"])?;
    let html = official_get_text(&url, "https://www.shclearing.com.cn/xxpl/").await?;
    Ok(NetworkResponse {
        status: 200,
        ok: true,
        body: json!({ "url": url, "html": html }),
    })
}

async fn chinabond_request(endpoint: &str, payload: Option<Value>) -> AppResult<NetworkResponse> {
    match endpoint {
        "monthly_range" => chinabond_monthly_range(payload).await,
        "monthly_list" => chinabond_monthly_list(payload).await,
        "monthly_file" => chinabond_monthly_file(payload).await,
        "research_index" => chinabond_research_index(payload).await,
        "research_detail" => chinabond_research_detail(payload).await,
        "settlement_index" => chinabond_settlement_index(payload).await,
        "settlement_detail" => chinabond_settlement_detail(payload).await,
        "index_duration" => chinabond_index_duration(payload).await,
        "attachment" => chinabond_attachment(payload).await,
        _ => Err(AppError::validation(format!("中债登动作不在白名单内：{endpoint}"))),
    }
}

async fn shch_request(endpoint: &str, payload: Option<Value>) -> AppResult<NetworkResponse> {
    match endpoint {
        "daily_max" => shch_daily_max(payload).await,
        "daily_report" => shch_daily_report(payload).await,
        "monthly_list" => shch_monthly_list(payload).await,
        "attachment" => shch_attachment(payload).await,
        "analysis_index" => shch_analysis_index(payload).await,
        "analysis_detail" => shch_analysis_detail(payload).await,
        "disclosure_search" => shch_disclosure_search(payload).await,
        "disclosure_detail" => shch_disclosure_detail(payload).await,
        _ => Err(AppError::validation(format!("上海清算所动作不在白名单内：{endpoint}"))),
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
        "chinabond" => {
            let endpoint = request
                .endpoint
                .as_deref()
                .ok_or_else(|| AppError::validation("中债登请求必须提供动作 endpoint"))?;
            chinabond_request(endpoint, request.payload).await
        }
        "shch" => {
            let endpoint = request
                .endpoint
                .as_deref()
                .ok_or_else(|| AppError::validation("上海清算所请求必须提供动作 endpoint"))?;
            shch_request(endpoint, request.payload).await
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
    fn official_data_validators_accept_expected_shapes_only() {
        let valid = Some(json!({ "year": "2026", "month": "11" }));
        assert_eq!(official_year_month(&valid).unwrap(), ("2026".to_string(), "11".to_string()));
        assert!(official_year_month(&Some(json!({ "year": "26", "month": "11" }))).is_err());
        assert!(official_year_month(&Some(json!({ "year": "2026", "month": "13" }))).is_err());
        assert!(official_date("2026-12-23").is_ok());
        assert!(official_date("2026/12/23").is_err());
        assert!(validate_official_url(
            "https://www.shclearing.com.cn/xxpl/xypj/202612/t20261223_1927264.html",
            &["https://www.shclearing.com.cn/xxpl/"]
        )
        .is_ok());
        assert!(validate_official_url(
            "https://www.shclearing.com.cn/xxpl/../etc/passwd",
            &["https://www.shclearing.com.cn/xxpl/"]
        )
        .is_err());
        assert!(validate_official_url(
            "https://evil.example/xxpl/x",
            &["https://www.shclearing.com.cn/xxpl/"]
        )
        .is_err());
        assert!(!SHCH_DISCLOSURE_CHANNELS.contains(&"999"));
    }

    #[test]
    fn chinabond_index_allowlist_accepts_listed_ids_only() {
        assert_eq!(CHINABOND_INDEX_DURATION_ALLOWLIST.len(), 7);
        let treasury = chinabond_index_id(&Some(json!({ "indexId": "2c9081e50e8767dc010e879acb220021" }))).unwrap();
        assert_eq!(treasury.0, "2c9081e50e8767dc010e879acb220021");
        assert_eq!(treasury.1, "中债-国债总指数");
        for id in [
            "8a8b2ca0447ffe14014486b77f2a0002",
            "2c908188111fac07011125068f91044d",
            "8a8b2ca0540790160154091b513d370e",
            "8a8b2ca054ef4e4e0154f0c515eb0002",
            "2c9081e918ad26f401195c3a76a7210f",
            "2c90818811d3f4fa01123837e6b30d4a",
        ] {
            assert!(chinabond_index_id(&Some(json!({ "indexId": id }))).is_ok(), "白名单应包含 {id}");
        }
        assert!(chinabond_index_id(&None).is_err());
        assert!(chinabond_index_id(&Some(json!({}))).is_err());
        assert!(chinabond_index_id(&Some(json!({ "indexId": 123 }))).is_err());
        assert!(chinabond_index_id(&Some(json!({ "indexId": "2c9081e50e8767dc010e879acb220021&x=1" }))).is_err());
        assert!(chinabond_index_id(&Some(json!({ "indexId": "https://evil.example/x" }))).is_err());
        // 任意 URL / 额外参数不会被使用：只读白名单 indexid，其余由内核固定拼接。
        let url = yield_index_url("2c9081e50e8767dc010e879acb220021");
        assert_eq!(
            url,
            "https://yield.chinabond.com.cn/cbweb-mn/indices/singleIndexQueryResult?indexid=2c9081e50e8767dc010e879acb220021&&qxlxt=00&&ltcslx=&&zslxt=PJSZFJQ,PJXJLFJQ,ZSZSZ&&zslxt1=&&lx=1&locale=zh_CN"
        );
        assert!(url.starts_with("https://yield.chinabond.com.cn/cbweb-mn/indices/singleIndexQueryResult?"));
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
