use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::error::AppResult;
use crate::kernel::logs;
use crate::models::UpdateCheckResult;
use crate::state::{AppState, KERNEL_VERSION};

const BUNDLED_FEEDS: &str = include_str!("../../update-sources.json");

#[derive(Debug, Clone, Deserialize)]
pub struct Feed {
    name: String,
    url: String,
}

#[derive(Debug, Clone)]
pub struct ReleaseInfo {
    pub version: String,
    pub url: Option<String>,
    pub notes: Option<String>,
}

fn parse_feed_value(value: &Value) -> Vec<Feed> {
    let list = if let Some(array) = value.as_array() {
        array.clone()
    } else if let Some(array) = value.get("feeds").and_then(Value::as_array) {
        array.clone()
    } else {
        return Vec::new();
    };
    let mut feeds = Vec::new();
    for (index, item) in list.iter().enumerate() {
        match item {
            Value::String(url) => feeds.push(Feed {
                name: format!("feed-{}", index + 1),
                url: url.clone(),
            }),
            Value::Object(map) => {
                if let Some(url) = map.get("url").and_then(Value::as_str) {
                    feeds.push(Feed {
                        name: map
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("feed")
                            .to_string(),
                        url: url.to_string(),
                    });
                }
            }
            _ => {}
        }
    }
    feeds.into_iter().filter(|feed| feed.url.starts_with("https://")).collect()
}

/// 发布源优先级：运行时环境变量 WORKBENCH_UPDATE_FEEDS > 构建内置 update-sources.json。
pub fn configured_feeds() -> Vec<Feed> {
    let raw = std::env::var("WORKBENCH_UPDATE_FEEDS").unwrap_or_else(|_| BUNDLED_FEEDS.to_string());
    match serde_json::from_str::<Value>(&raw) {
        Ok(value) => parse_feed_value(&value),
        Err(_) => Vec::new(),
    }
}

fn parse_version(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or("");
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let major = parts[0].parse::<u64>().ok()?;
    let minor = parts[1].parse::<u64>().ok()?;
    let patch = parts[2].parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn normalize_version(raw: &str) -> Option<String> {
    let (major, minor, patch) = parse_version(raw)?;
    Some(format!("{major}.{minor}.{patch}"))
}

/// 仅在两者都可解析时返回比较结果。
pub fn is_newer(candidate: &str, current: &str) -> Option<bool> {
    let candidate = parse_version(candidate)?;
    let current = parse_version(current)?;
    Some(candidate > current)
}

fn asset_matches_platform(name: &str, os: &str, arch: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let os_ok = match os {
        "windows" => lower.contains("windows") || lower.contains("win") || lower.contains("nsis"),
        "macos" => {
            lower.contains("macos")
                || lower.contains("mac")
                || lower.contains("darwin")
                || lower.contains("dmg")
        }
        "linux" => lower.contains("linux") || lower.contains("appimage") || lower.contains("deb"),
        _ => true,
    };
    let arch_ok = match arch {
        "aarch64" => {
            lower.contains("aarch64") || lower.contains("arm64") || lower.contains("universal")
        }
        "x86_64" => {
            lower.contains("x86_64") || lower.contains("x64") || lower.contains("amd64") || lower.contains("intel")
        }
        _ => true,
    };
    os_ok && arch_ok
}

/// 当前应用构建的发行版本：core = 仅本体；full = 本体 + 插件包（默认）。
fn current_edition() -> &'static str {
    match option_env!("WORKBENCH_EDITION") {
        Some("core") => "core",
        _ => "full",
    }
}

fn asset_edition(name_lower: &str) -> Option<&'static str> {
    if name_lower.contains("with-plugins") || name_lower.contains("with_plugins") {
        Some("full")
    } else if name_lower.contains("core-only") || name_lower.contains("_core_") || name_lower.contains("-core-") {
        Some("core")
    } else {
        None
    }
}

fn select_asset_url(payload: &Value, os: &str, arch: &str, edition: &str) -> Option<String> {
    let assets = payload.get("assets").and_then(Value::as_array)?;
    let mut preferred: Option<String> = None;
    let mut legacy: Option<String> = None;
    for asset in assets {
        let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
        if !asset_matches_platform(name, os, arch) {
            continue;
        }
        let url = asset
            .get("browser_download_url")
            .and_then(Value::as_str)
            .or_else(|| asset.get("download_url").and_then(Value::as_str));
        let Some(url) = url else { continue };
        let lower = name.to_ascii_lowercase();
        match asset_edition(&lower) {
            Some(tag) if tag == edition && preferred.is_none() => preferred = Some(url.to_string()),
            // 兼容 v0.1.0 等未带发行版标识的历史资产：仅在找不到匹配发行版时使用。
            None if legacy.is_none() => legacy = Some(url.to_string()),
            _ => {}
        }
    }
    preferred.or(legacy)
}

fn extract_release(payload: &Value, feed: &Feed) -> Result<ReleaseInfo, String> {
    let version_raw = payload
        .get("tag_name")
        .and_then(Value::as_str)
        .or_else(|| payload.get("version").and_then(Value::as_str))
        .or_else(|| payload.get("name").and_then(Value::as_str))
        .ok_or_else(|| format!("{} 未返回 tag_name / version", feed.name))?;
    let version = normalize_version(version_raw)
        .ok_or_else(|| format!("{} 返回的版本号无法解析：{version_raw}", feed.name))?;
    let html_url = payload
        .get("html_url")
        .and_then(Value::as_str)
        .map(str::to_string);
    let asset_url = select_asset_url(payload, std::env::consts::OS, std::env::consts::ARCH, current_edition());
    let notes = payload
        .get("body")
        .or_else(|| payload.get("description"))
        .and_then(Value::as_str)
        .map(|text| text.chars().take(600).collect::<String>());
    Ok(ReleaseInfo {
        version,
        url: asset_url.or_else(|| html_url.clone()),
        notes,
    })
}

async fn fetch_feed(client: &reqwest::Client, feed: &Feed) -> Result<ReleaseInfo, String> {
    let response = client
        .get(&feed.url)
        .header("Accept", "application/vnd.github+json, application/json")
        .send()
        .await
        .map_err(|error| format!("{} 请求失败：{error}", feed.name))?;
    if !response.status().is_success() {
        return Err(format!("{} 返回 HTTP {}", feed.name, response.status().as_u16()));
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|error| format!("{} 响应不是合法 JSON：{error}", feed.name))?;
    extract_release(&payload, feed)
}

fn error_result(current: &str, feeds_configured: usize, message: String) -> UpdateCheckResult {
    UpdateCheckResult {
        status: "error".to_string(),
        current_version: current.to_string(),
        latest_version: None,
        url: None,
        source: None,
        message,
        checked_at: crate::state::now_iso(),
        feeds_configured,
        notes: None,
    }
}

#[tauri::command]
pub async fn update_check(app: AppHandle, current_version: Option<String>) -> UpdateCheckResult {
    let current = current_version
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| app.package_info().version.to_string());
    let feeds = configured_feeds();
    let result = if feeds.is_empty() {
        UpdateCheckResult {
            status: "unconfigured".to_string(),
            current_version: current.clone(),
            latest_version: None,
            url: None,
            source: None,
            message: "尚未配置更新发布源。发布时请在 update-sources.json 或 WORKBENCH_UPDATE_FEEDS 中填写 GitHub / GitCode Release API 地址。".to_string(),
            checked_at: crate::state::now_iso(),
            feeds_configured: 0,
            notes: None,
        }
    } else {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .user_agent(format!("Workbench-Updater/{KERNEL_VERSION}"))
            .build()
        {
            Ok(client) => client,
            Err(error) => {
                let result = error_result(&current, feeds.len(), format!("无法创建网络客户端：{error}"));
                log_update(&app, &result);
                return result;
            }
        };
        let mut successes: Vec<(Feed, ReleaseInfo)> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        for feed in &feeds {
            match fetch_feed(&client, feed).await {
                Ok(release) => successes.push((feed.clone(), release)),
                Err(message) => errors.push(message),
            }
        }
        if successes.is_empty() {
            error_result(&current, feeds.len(), format!("发布源均不可用：{}", errors.join("；")))
        } else {
            let best = successes
                .iter()
                .filter(|(_, release)| is_newer(&release.version, &current).unwrap_or(false))
                .max_by(|(_, a), (_, b)| {
                    parse_version(&a.version)
                        .unwrap_or((0, 0, 0))
                        .cmp(&parse_version(&b.version).unwrap_or((0, 0, 0)))
                });
            match best {
                Some((feed, release)) => UpdateCheckResult {
                    status: "update_available".to_string(),
                    current_version: current.clone(),
                    latest_version: Some(release.version.clone()),
                    url: release.url.clone(),
                    source: Some(feed.name.clone()),
                    message: format!(
                        "发现新版本 {}（当前 {}），来自 {}",
                        release.version, current, feed.name
                    ),
                    checked_at: crate::state::now_iso(),
                    feeds_configured: feeds.len(),
                    notes: release.notes.clone(),
                },
                None => {
                    let latest = successes
                        .iter()
                        .max_by(|(_, a), (_, b)| {
                            parse_version(&a.version)
                                .unwrap_or((0, 0, 0))
                                .cmp(&parse_version(&b.version).unwrap_or((0, 0, 0)))
                        })
                        .map(|(_, release)| release.version.clone());
                    let note = if errors.is_empty() {
                        None
                    } else {
                        Some(errors.join("；"))
                    };
                    UpdateCheckResult {
                        status: "up_to_date".to_string(),
                        current_version: current.clone(),
                        latest_version: latest.clone(),
                        url: None,
                        source: None,
                        message: format!(
                            "已是最新版本（{}）；发布源最新为 {}",
                            current,
                            latest.unwrap_or_else(|| current.clone())
                        ),
                        checked_at: crate::state::now_iso(),
                        feeds_configured: feeds.len(),
                        notes: note,
                    }
                }
            }
        }
    };
    log_update(&app, &result);
    result
}

fn log_update(app: &AppHandle, result: &UpdateCheckResult) {
    let state = app.state::<AppState>();
    let level = if result.status == "error" { "warn" } else { "info" };
    let _ = logs::append_internal(
        &state,
        level,
        "kernel.update",
        "update.checked",
        &format!("更新检查：{}", result.message),
        Some(json!({
            "status": result.status,
            "currentVersion": result.current_version,
            "latestVersion": result.latest_version,
            "source": result.source,
            "feedsConfigured": result.feeds_configured
        })),
        None,
    );
}

#[tauri::command]
pub fn update_feeds_configured() -> AppResult<usize> {
    Ok(configured_feeds().len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_comparison_handles_v_prefix_and_prerelease() {
        assert_eq!(is_newer("v0.2.0", "0.1.0"), Some(true));
        assert_eq!(is_newer("0.1.0", "0.1.0"), Some(false));
        assert_eq!(is_newer("0.0.9", "0.1.0"), Some(false));
        assert_eq!(is_newer("1.0.0-beta.1", "0.9.9"), Some(true));
        assert_eq!(is_newer("nightly", "0.1.0"), None);
        assert_eq!(normalize_version("v0.2.0"), Some("0.2.0".to_string()));
    }

    #[test]
    fn feed_value_accepts_array_and_object_and_requires_https() {
        let feeds = parse_feed_value(&json!([
            { "name": "GitHub", "url": "https://api.github.com/repos/example/workbench/releases/latest" },
            { "name": "Insecure", "url": "http://example.com/release" },
            "https://api.gitcode.com/repos/example/workbench/releases/latest"
        ]));
        expect_feeds(feeds);
        let feeds = parse_feed_value(&json!({
            "feeds": [{ "name": "GH", "url": "https://example.com/latest" }]
        }));
        assert_eq!(feeds.len(), 1);
    }

    fn expect_feeds(feeds: Vec<Feed>) {
        assert_eq!(feeds.len(), 2);
        assert_eq!(feeds[0].name, "GitHub");
        assert_eq!(feeds[1].name, "feed-3");
    }

    #[test]
    fn extract_release_prefers_matching_asset() {
        let feed = Feed {
            name: "GitHub".to_string(),
            url: "https://example.com".to_string(),
        };
        let payload = json!({
            "tag_name": "v0.2.0",
            "html_url": "https://example.com/releases/v0.2.0",
            "body": "release notes",
            "assets": [
                { "name": "Workbench_0.2.0_macos-aarch64.dmg", "browser_download_url": "https://example.com/mac.dmg" },
                { "name": "Workbench_0.2.0_windows-x64-setup.exe", "browser_download_url": "https://example.com/win.exe" }
            ]
        });
        let release = extract_release(&payload, &feed).expect("release");
        assert_eq!(release.version, "0.2.0");
        assert_eq!(release.notes.as_deref(), Some("release notes"));
        // URL 取决于测试运行平台，但必定来自匹配当前平台的资产或 Release 页面。
        assert!(release.url.is_some());
    }

    #[test]
    fn update_asset_matches_build_edition() {
        let payload = json!({
            "assets": [
                { "name": "Workbench_0.2.0_core-only_windows-x64-setup.exe", "browser_download_url": "https://example.com/core.exe" },
                { "name": "Workbench_0.2.0_with-plugins_0.1.0_windows-x64-setup.exe", "browser_download_url": "https://example.com/full.exe" },
                { "name": "Workbench_0.2.0_core-only_macos-aarch64.dmg", "browser_download_url": "https://example.com/core.dmg" },
                { "name": "Workbench_0.2.0_with-plugins_0.1.0_macos-aarch64.dmg", "browser_download_url": "https://example.com/full.dmg" },
                { "name": "SHA256SUMS.txt", "browser_download_url": "https://example.com/sha.txt" },
                { "name": "downloads.json", "browser_download_url": "https://example.com/downloads.json" }
            ]
        });
        assert_eq!(
            select_asset_url(&payload, "windows", "x86_64", "core").as_deref(),
            Some("https://example.com/core.exe")
        );
        assert_eq!(
            select_asset_url(&payload, "windows", "x86_64", "full").as_deref(),
            Some("https://example.com/full.exe")
        );
        assert_eq!(
            select_asset_url(&payload, "macos", "aarch64", "core").as_deref(),
            Some("https://example.com/core.dmg")
        );
        assert_eq!(
            select_asset_url(&payload, "macos", "aarch64", "full").as_deref(),
            Some("https://example.com/full.dmg")
        );
        // 只有另一种发行版时不误选，交给 Release 页面。
        assert_eq!(
            select_asset_url(&json!({ "assets": [{ "name": "Workbench_0.2.0_core-only_windows-x64-setup.exe", "browser_download_url": "https://example.com/core.exe" }] }), "windows", "x86_64", "full"),
            None
        );
    }
}
