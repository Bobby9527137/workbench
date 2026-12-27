use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

use rusqlite::params;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};
use crate::kernel::{network, plugins, tasks};
use crate::state::{open_database, AppPaths};

pub const AGENT_SCHEMA: &str = "workbench.agent/v1";
pub const AGENT_CONTRACT: &str = "0.3";
const BASE_PORT: u16 = 38473;
const MAX_BODY: usize = 8 * 1024 * 1024;

type PendingMap = HashMap<String, mpsc::Sender<Result<Value, String>>>;

static PENDING: OnceLock<Mutex<PendingMap>> = OnceLock::new();

fn pending() -> &'static Mutex<PendingMap> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn ok(value: Value) -> (u16, Value) {
    (200, value)
}

fn err(status: u16, code: &str, message: &str) -> (u16, Value) {
    (
        status,
        json!({
            "error": { "code": code, "message": message, "retryable": false },
            "status": status
        }),
    )
}

pub fn constitution() -> &'static str {
    r#"# Workbench Agent Constitution (contract 0.3)

这些规则不是建议，而是 Agent 调用 Workbench 前必须遵守的运行时契约。

1. 先发现再行动：先读 manifest、契约版本与目标动作描述；能力不存在时使用 extension.request，不猜接口、不硬改文件。
2. 只通过 Action 操作：不直接编辑 SQLite、records、exports、密钥文件或插件源码；UI 按钮与 Agent 共用同一个 ActionRegistry / dispatcher。
3. 最小权限：只申请完成目标所需权限；不得把启用插件当作默认授予全部能力。
4. 凭据只写不读：Token / API Key 只进入安全存储；读取只返回 configured 布尔状态，不回显原始值，不写入日志、错误或 manifest。
5. 读优先，写可分两段：有副作用的动作先读描述/计划，再执行；传入 idempotency_key，重试不得重复产生副作用。
6. 后果要确认：清除凭据、卸载插件、清理数据必须由用户在 Workbench 内确认；Agent 不得自行替代用户确认。
7. 留痕、自检、回滚：变更返回 audit_id / request_id；失败恢复固定版本或原状态，不把失败静默留给用户。
8. 命名空间与数据所有权：插件只访问清单声明的数据集合；删除代码默认保留数据，显式 purge 前必须先归档。
9. 优化有证据：只调整清单声明的 policy knob；记录前后基线，性能回退超过阈值必须回滚。
10. 不越权扩展：需要新能力时新增插件或动作并走兼容性测试，不能绕过 dispatcher / 权限检查。
"#
}

fn actions() -> Vec<Value> {
    vec![
        json!({
            "id": "system.status", "label": "系统状态", "description": "读取 Workbench 版本、契约版本与数据目录摘要。",
            "surface": "backend", "flow": "agent.bootstrap", "effects": ["read"], "permission": "read:system",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "properties": {}},
            "output_schema": {"type": "object", "properties": {"version": {"type": "string"}, "contract": {"type": "string"}}},
            "errors": ["bridge_unavailable"]
        }),
        json!({
            "id": "plugins.list", "label": "插件列表", "description": "读取已发现插件的启用状态、授权版本与清单摘要。",
            "surface": "plugin_center", "flow": "plugin.enable", "effects": ["read"], "permission": "read:plugins",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "properties": {}},
            "output_schema": {"type": "array"}, "errors": []
        }),
        json!({
            "id": "plugin.enable", "label": "启用", "description": "启用插件，并按 granted_permissions 授予权限；实际加载由前端插件运行时执行。",
            "surface": "plugin_center.card", "flow": "plugin.enable", "effects": ["state.write", "permission.grant"], "permission": "plugin:enable",
            "confirm": "ui.permission_dialog", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "required": ["plugin_id"], "properties": {"plugin_id": {"type": "string"}, "permissions": {"type": "array", "items": {"type": "string"}}}},
            "output_schema": {"type": "object"}, "errors": ["plugin_not_found", "plugin_incompatible", "permission_denied"]
        }),
        json!({
            "id": "plugin.disable", "label": "停用", "description": "停用插件并撤销运行中的贡献；保留插件数据与权限配置。",
            "surface": "plugin_center.card", "flow": "plugin.remove", "effects": ["state.write"], "permission": "plugin:disable",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "required": ["plugin_id"], "properties": {"plugin_id": {"type": "string"}}},
            "output_schema": {"type": "object"}, "errors": ["plugin_not_found"]
        }),
        json!({
            "id": "plugin.reload", "label": "重新加载", "description": "重新初始化前端插件运行时，按持久化状态重新装载插件。",
            "surface": "plugin_center", "flow": "plugin.enable", "effects": ["state.write", "runtime.reload"], "permission": "plugin:reload",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "properties": {}},
            "output_schema": {"type": "object"}, "errors": ["bridge_unavailable"]
        }),
        json!({
            "id": "plugin.run_command", "label": "运行插件命令", "description": "调用当前已激活插件暴露的命令；命令 id 来自 plugins 资源中的 commands。",
            "surface": "command_palette", "flow": "plugin.run_command", "effects": ["plugin.command"], "permission": "plugin:invoke",
            "confirm": "policy", "agent_exposed": true, "idempotent": false,
            "input_schema": {"type": "object", "required": ["plugin_id", "command_id"], "properties": {"plugin_id": {"type": "string"}, "command_id": {"type": "string"}}},
            "output_schema": {"type": "object"}, "errors": ["plugin_inactive", "command_not_found", "bridge_unavailable"]
        }),
        json!({
            "id": "connections.list", "label": "连接状态", "description": "读取内置数据提供方的凭据配置状态；永远不返回密钥值。",
            "surface": "settings.connections", "flow": "connection.use", "effects": ["read"], "permission": "read:connections",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "properties": {}},
            "output_schema": {"type": "array"}, "errors": []
        }),
        json!({
            "id": "tasks.list", "label": "任务列表", "description": "读取任务账本，含状态、进度、重试次数、错误与所属插件。",
            "surface": "tasks", "flow": "agent.bootstrap", "effects": ["read"], "permission": "read:tasks",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "properties": {"limit": {"type": "integer", "minimum": 1, "maximum": 500}}},
            "output_schema": {"type": "array"}, "errors": []
        }),
        json!({
            "id": "logs.query", "label": "日志查询", "description": "读取最近的脱敏运行时日志；只读，不提供清空。",
            "surface": "logs", "flow": "agent.optimize", "effects": ["read"], "permission": "read:logs",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "properties": {"limit": {"type": "integer", "minimum": 1, "maximum": 1000}}},
            "output_schema": {"type": "array"}, "errors": []
        }),
        json!({
            "id": "extension.request", "label": "申请扩展", "description": "当现有动作无法完成目标时记录扩展请求；不自动安装或执行任何代码。",
            "surface": "agent_gateway", "flow": "extension.request", "effects": ["audit.write"], "permission": "write:extension_request",
            "confirm": "never", "agent_exposed": true, "idempotent": true,
            "input_schema": {"type": "object", "required": ["summary"], "properties": {"summary": {"type": "string"}, "plugin_id": {"type": "string"}, "details": {"type": "object"}}},
            "output_schema": {"type": "object"}, "errors": ["validation_error"]
        }),
    ]
}

fn flows() -> Value {
    json!([
        {"id": "agent.bootstrap", "title": "陌生 Agent 接入", "steps": [
            {"action": "GET /agent/v1/manifest", "description": "读取契约版本、资源地址与 read_first"},
            {"action": "GET /agent/v1/constitution", "description": "读取并遵守 Agent Constitution"},
            {"action": "GET /agent/v1/plugins", "description": "读取插件与命令的当前状态"},
            {"action": "GET /agent/v1/actions", "description": "按 id 选择动作，不存在的动作走 extension.request"}
        ]},
        {"id": "plugin.enable", "title": "启用插件", "steps": [
            {"action": "plugins.list", "description": "确认插件存在且未启用"},
            {"action": "plugin.enable", "description": "传入最小 permissions，由前端运行时校验、加载并进入 active"},
            {"action": "plugins.list", "description": "确认返回状态，失败时读取错误并修复"}
        ]},
        {"id": "plugin.remove", "title": "停用与删除", "steps": [
            {"action": "plugin.disable", "description": "先停用，保留数据"},
            {"action": "archives", "description": "删除代码前归档；清理数据必须用户显式确认"}
        ]},
        {"id": "plugin.run_command", "title": "运行插件命令", "steps": [
            {"action": "plugins.list", "description": "读取插件 enabled 状态与 commands"},
            {"action": "plugin.run_command", "description": "传入 plugin_id 与 command_id"},
            {"action": "logs.query", "description": "读取 plugin:<id> 日志验证结果或定位错误"}
        ]},
        {"id": "connection.use", "title": "使用自己的凭据", "steps": [
            {"action": "connections.list", "description": "只读取 configured 状态，不读取原始值"},
            {"action": "UI 设置 / 插件凭据页", "description": "由用户在界面安全写入 Token / API Key"},
            {"action": "plugin.run_command", "description": "用已配置凭据运行插件动作"}
        ]},
        {"id": "agent.optimize", "title": "基于证据优化", "steps": [
            {"action": "tasks.list", "description": "定位失败、重试与耗时异常"},
            {"action": "logs.query", "description": "查看结构化错误与事件"},
            {"action": "extension.request", "description": "缺少可调旋钮时提出扩展请求，而不是直接改源码或数据"}
        ]},
        {"id": "extension.request", "title": "扩展能力", "steps": [
            {"action": "extension.request", "description": "记录缺失能力、期望输入输出与目标流程"},
            {"action": "人工 / 新版本", "description": "由开发者实现、测试并通过新版本发布，不即时执行外部代码"}
        ]}
    ])
}

pub fn manifest(paths: &AppPaths) -> Value {
    json!({
        "schema": AGENT_SCHEMA,
        "workbench": version(),
        "contract": AGENT_CONTRACT,
        "kernel_contract": crate::state::KERNEL_VERSION,
        "auth": {"type": "bearer", "token_source": "agent/connect.json", "loopback_only": true},
        "read_first": ["constitution", "actions", "flows", "plugins", "connections"],
        "resources": {
            "constitution": "/agent/v1/constitution",
            "actions": "/agent/v1/actions",
            "flows": "/agent/v1/flows",
            "plugins": "/agent/v1/plugins",
            "connections": "/agent/v1/connections",
            "openapi": "/agent/v1/openapi.json"
        },
        "confirmation": "required_for_consequential",
        "limits": {"max_body_mb": 8, "request_timeout_seconds": 30, "data_dir": paths.data_dir.file_name().and_then(|v| v.to_str()).unwrap_or("app-data")}
    })
}

fn openapi() -> Value {
    json!({
        "openapi": "3.1.0",
        "info": {"title": "Workbench Local Agent Gateway", "version": version(), "description": "Loopback-only authenticated gateway. Start at /agent/v1/manifest."},
        "servers": [{"url": "/"}],
        "security": [{"bearerAuth": []}],
        "components": {"securitySchemes": {"bearerAuth": {"type": "http", "scheme": "bearer"}}},
        "paths": {
            "/agent/v1/manifest": {"get": {"summary": "Read first"}},
            "/agent/v1/constitution": {"get": {"summary": "Agent rules"}},
            "/agent/v1/actions": {"get": {"summary": "Action catalog"}},
            "/agent/v1/actions/{id}/invoke": {"post": {"summary": "Invoke an action", "parameters": [{"name": "id", "in": "path", "required": true, "schema": {"type": "string"}}]}},
            "/agent/v1/flows": {"get": {"summary": "Flow catalog"}},
            "/agent/v1/plugins": {"get": {"summary": "Plugin runtime state"}},
            "/agent/v1/connections": {"get": {"summary": "Credential configured state (masked)"}},
            "/agent/v1/openapi.json": {"get": {"summary": "This document"}}
        }
    })
}

fn plugins_list(paths: &AppPaths) -> Result<Value, String> {
    let conn = open_database(&paths.db_path).map_err(|e| format!("db_error: {}", e.message))?;
    let states = plugins::list(&conn).map_err(|e| format!("db_error: {}", e.message))?;
    serde_json::to_value(states).map_err(|e| e.to_string())
}

fn tasks_list(paths: &AppPaths, input: &Value) -> Result<Value, String> {
    let limit = input.get("limit").and_then(Value::as_i64).unwrap_or(50);
    let conn = open_database(&paths.db_path).map_err(|e| format!("db_error: {}", e.message))?;
    let rows = tasks::list(&conn, limit).map_err(|e| format!("db_error: {}", e.message))?;
    serde_json::to_value(rows).map_err(|e| e.to_string())
}

fn logs_query(paths: &AppPaths, input: &Value) -> Result<Value, String> {
    let limit = input.get("limit").and_then(Value::as_i64).unwrap_or(100).clamp(1, 1000);
    let conn = open_database(&paths.db_path).map_err(|e| format!("db_error: {}", e.message))?;
    let mut stmt = conn
        .prepare("SELECT id, ts, level, source, event, message, detail, plugin_id FROM logs ORDER BY id DESC LIMIT ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit], |row| {
            let detail: Option<String> = row.get(6)?;
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "ts": row.get::<_, String>(1)?,
                "level": row.get::<_, String>(2)?,
                "source": row.get::<_, String>(3)?,
                "event": row.get::<_, String>(4)?,
                "message": row.get::<_, String>(5)?,
                "detail": detail.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()),
                "plugin_id": row.get::<_, Option<String>>(7)?
            }))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(Value::Array(out))
}

fn dispatch_ui(app: &AppHandle, action_id: &str, input: &Value) -> Result<Value, String> {
    let request_id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel();
    pending()
        .lock()
        .map_err(|_| "bridge_locked".to_string())?
        .insert(request_id.clone(), tx);
    let payload = json!({"request_id": request_id, "action_id": action_id, "input": input});
    if let Err(error) = app.emit("workbench://agent-invoke", payload) {
        pending().lock().ok().map(|mut map| map.remove(&request_id));
        return Err(format!("bridge_unavailable: {error}"));
    }
    match rx.recv_timeout(Duration::from_secs(30)) {
        Ok(result) => result,
        Err(_) => {
            pending().lock().ok().map(|mut map| map.remove(&request_id));
            Err("bridge_unavailable: plugin runtime did not answer within 30s".to_string())
        }
    }
}

fn extension_request(paths: &AppPaths, input: &Value) -> Result<Value, String> {
    let summary = input
        .get("summary")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "validation_error: summary is required".to_string())?;
    let dir = paths.data_dir.join("agent").join("requests");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let record = json!({"id": id, "summary": summary, "plugin_id": input.get("plugin_id"), "details": input.get("details"), "status": "open"});
    std::fs::write(
        dir.join(format!("{id}.json")),
        serde_json::to_string_pretty(&record).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(record)
}

fn invoke(paths: &AppPaths, app: Option<&AppHandle>, action_id: &str, input: &Value) -> Result<Value, String> {
    match action_id {
        "system.status" => Ok(json!({
            "name": "Workbench", "version": version(), "contract": AGENT_CONTRACT,
            "kernel_contract": crate::state::KERNEL_VERSION,
            "status": "ok"
        })),
        "plugins.list" => plugins_list(paths),
        "plugin.enable" | "plugin.disable" | "plugin.reload" | "plugin.run_command" => {
            let app = app.ok_or_else(|| "bridge_unavailable: no desktop window".to_string())?;
            dispatch_ui(app, action_id, input)
        }
        "connections.list" => serde_json::to_value(network::network_secret_status()).map_err(|e| e.to_string()),
        "tasks.list" => tasks_list(paths, input),
        "logs.query" => logs_query(paths, input),
        "extension.request" => extension_request(paths, input),
        other => Err(format!("action_not_found: {other}")),
    }
}

fn route(method: &str, path: &str, body: &str, paths: &AppPaths, app: Option<&AppHandle>) -> (u16, Value) {
    let path_only = path.split('?').next().unwrap_or(path);
    match (method, path_only) {
        ("GET", "/agent/v1/manifest") => ok(manifest(paths)),
        ("GET", "/agent/v1/constitution") => ok(json!({"contract": AGENT_CONTRACT, "format": "markdown", "markdown": constitution()})),
        ("GET", "/agent/v1/actions") => ok(json!({"schema": AGENT_SCHEMA, "contract": AGENT_CONTRACT, "actions": actions()})),
        ("GET", "/agent/v1/flows") => ok(json!({"schema": AGENT_SCHEMA, "flows": flows()})),
        ("GET", "/agent/v1/openapi.json") => ok(openapi()),
        ("GET", "/agent/v1/plugins") => match plugins_list(paths) {
            Ok(value) => ok(json!({"plugins": value})),
            Err(message) => err(500, "db_error", &message),
        },
        ("GET", "/agent/v1/connections") => ok(json!({"connections": serde_json::to_value(network::network_secret_status()).unwrap_or_default()})),
        ("POST", _) if path_only.starts_with("/agent/v1/actions/") && path_only.ends_with("/invoke") => {
            let action_id = &path_only["/agent/v1/actions/".len()..path_only.len() - "/invoke".len()];
            if action_id.is_empty() || action_id.contains('/') {
                return err(404, "action_not_found", "invalid action id");
            }
            let payload: Value = if body.trim().is_empty() {
                json!({})
            } else {
                match serde_json::from_str(body) {
                    Ok(value) => value,
                    Err(_) => return err(400, "validation_error", "request body must be JSON"),
                }
            };
            let input = payload.get("input").cloned().unwrap_or(Value::Null);
            match invoke(paths, app, action_id, &input) {
                Ok(result) => ok(json!({"ok": true, "action_id": action_id, "result": result})),
                Err(message) => {
                    let code = message.split(':').next().unwrap_or("action_error").trim().to_string();
                    let status = match code.as_str() {
                        "action_not_found" => 404,
                        "validation_error" => 400,
                        "bridge_unavailable" => 503,
                        _ => 500,
                    };
                    err(status, &code, &message)
                }
            }
        }
        ("GET", _) => err(404, "not_found", "unknown agent resource"),
        _ => err(405, "method_not_allowed", "unsupported method for this resource"),
    }
}

fn read_request(stream: &mut TcpStream) -> Option<(String, String, String, HashMap<String, String>)> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
    let mut raw = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            return None;
        }
        raw.extend_from_slice(&chunk[..read]);
        if raw.len() > MAX_BODY + 65536 {
            return None;
        }
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
    };
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let length: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if length > MAX_BODY {
        return None;
    }
    let body_start = header_end + 4;
    while raw.len() < body_start + length {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..read]);
    }
    let body = String::from_utf8_lossy(&raw[body_start..raw.len().min(body_start + length)]).to_string();
    Some((method, path, body, headers))
}

fn reply(stream: &mut TcpStream, status: u16, body: &Value) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    };
    let bytes = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
        bytes.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&bytes);
    let _ = stream.flush();
}

fn handle_connection(mut stream: TcpStream, paths: AppPaths, app: AppHandle, token: String) {
    let Some((method, path, body, headers)) = read_request(&mut stream) else {
        reply(&mut stream, 400, &json!({"error": {"code": "bad_request"}}));
        return;
    };
    let path_only = path.split('?').next().unwrap_or(&path);
    let authorized = headers
        .get("authorization")
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|value| value == token)
        .unwrap_or(false);
    if path_only != "/agent/v1/health" && !authorized {
        reply(&mut stream, 401, &json!({"error": {"code": "unauthorized", "message": "Bearer agent token from agent/connect.json is required"}}));
        return;
    }
    let (status, body) = if path_only == "/agent/v1/health" {
        (200, json!({"status": "ok", "schema": AGENT_SCHEMA}))
    } else {
        route(&method, &path, &body, &paths, Some(&app))
    };
    reply(&mut stream, status, &body);
}

fn load_or_create_token(paths: &AppPaths) -> Result<String, String> {
    let dir = paths.data_dir.join("agent");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let token_path = dir.join("token");
    let token = match std::fs::read_to_string(&token_path) {
        Ok(value) if value.trim().len() >= 24 => value.trim().to_string(),
        _ => format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple()),
    };
    std::fs::write(&token_path, format!("{token}\n")).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&token_path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(token)
}

pub fn start(app: AppHandle, paths: AppPaths) {
    let token = match load_or_create_token(&paths) {
        Ok(token) => token,
        Err(_) => return,
    };
    let port = (BASE_PORT..BASE_PORT + 20).find_map(|port| TcpListener::bind(("127.0.0.1", port)).ok().map(|listener| (port, listener)));
    let Some((port, listener)) = port else { return };
    let connect = json!({
        "schema": AGENT_SCHEMA, "url": format!("http://127.0.0.1:{port}"),
        "token": token, "manifest": format!("http://127.0.0.1:{port}/agent/v1/manifest")
    });
    let _ = std::fs::write(
        paths.data_dir.join("agent").join("connect.json"),
        serde_json::to_string_pretty(&connect).unwrap_or_else(|_| "{}".to_string()),
    );
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let paths = paths.clone();
            let app = app.clone();
            let token = token.clone();
            std::thread::spawn(move || handle_connection(stream, paths, app, token));
        }
    });
}

#[tauri::command]
pub fn agent_response(request_id: String, ok: bool, result: Option<Value>, error: Option<String>) -> AppResult<bool> {
    let sender = pending().lock().map_err(|_| AppError::internal("agent bridge lock poisoned"))?.remove(&request_id);
    if let Some(sender) = sender {
        let value = if ok {
            Ok(result.unwrap_or(Value::Null))
        } else {
            Err(error.unwrap_or_else(|| "plugin runtime error".to_string()))
        };
        let _ = sender.send(value);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub fn agent_connect_info(paths: tauri::State<'_, crate::state::AppState>) -> AppResult<Value> {
    let path = paths.paths.data_dir.join("agent").join("connect.json");
    let raw = std::fs::read_to_string(path)?;
    Ok(serde_json::from_str(&raw)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths() -> AppPaths {
        let dir = std::env::temp_dir().join(format!("workbench-agent-test-{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::from_data_dir(dir);
        std::fs::create_dir_all(&paths.data_dir).unwrap();
        open_database(&paths.db_path).unwrap();
        paths
    }

    #[test]
    fn manifest_points_to_all_resources() {
        let paths = temp_paths();
        let value = manifest(&paths);
        assert_eq!(value["schema"], AGENT_SCHEMA);
        assert_eq!(value["contract"], AGENT_CONTRACT);
        assert_eq!(value["resources"]["actions"], "/agent/v1/actions");
        let _ = std::fs::remove_dir_all(&paths.data_dir);
    }

    #[test]
    fn plugin_list_route_returns_empty_array_for_fresh_db() {
        let paths = temp_paths();
        let (status, body) = route("GET", "/agent/v1/plugins", "", &paths, None);
        assert_eq!(status, 200);
        assert_eq!(body["plugins"], json!([]));
        let _ = std::fs::remove_dir_all(&paths.data_dir);
    }

    #[test]
    fn unknown_action_is_structured_not_panic() {
        let paths = temp_paths();
        let (status, body) = route("POST", "/agent/v1/actions/no.such.action/invoke", "{\"input\":{}}", &paths, None);
        assert_eq!(status, 404);
        assert_eq!(body["error"]["code"], "action_not_found");
        let _ = std::fs::remove_dir_all(&paths.data_dir);
    }

    #[test]
    fn extension_request_writes_auditable_record() {
        let paths = temp_paths();
        let (status, body) = route("POST", "/agent/v1/actions/extension.request/invoke", "{\"input\":{\"summary\":\"need avcmp\"}}", &paths, None);
        assert_eq!(status, 200);
        let id = body["result"]["id"].as_str().unwrap();
        assert!(paths.data_dir.join("agent").join("requests").join(format!("{id}.json")).exists());
        let _ = std::fs::remove_dir_all(&paths.data_dir);
    }
}
