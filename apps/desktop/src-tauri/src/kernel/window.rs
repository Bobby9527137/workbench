use tauri::WebviewWindow;

use crate::error::{AppError, AppResult};
use crate::models::WindowSnapshot;

/// 窗口模块：为自定义标题栏提供当前窗口状态快照。
#[tauri::command]
pub fn window_snapshot(window: WebviewWindow) -> AppResult<WindowSnapshot> {
    Ok(WindowSnapshot {
        maximized: window
            .is_maximized()
            .map_err(|error| AppError::internal(format!("读取窗口最大化状态失败：{error}")))?,
        fullscreen: window
            .is_fullscreen()
            .map_err(|error| AppError::internal(format!("读取窗口全屏状态失败：{error}")))?,
        focused: window
            .is_focused()
            .map_err(|error| AppError::internal(format!("读取窗口焦点状态失败：{error}")))?,
    })
}
