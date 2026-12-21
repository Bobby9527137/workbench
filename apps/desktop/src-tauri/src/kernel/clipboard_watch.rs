use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::kernel::inputs;
use crate::state::AppState;

/// 剪贴板监听：仅当设置 input.clipboardWatch = true 时工作。
/// 启用后的第一次读取只用于建立基线，不会把启用前已有的剪贴板内容收进收件箱。
pub fn start(app: AppHandle) {
    thread::Builder::new()
        .name("workbench-clipboard-watch".to_string())
        .spawn(move || {
            let mut armed = false;
            let mut last_fingerprint = String::new();

            loop {
                {
                    let state = app.state::<AppState>();
                    let enabled = state.clipboard_watch.load(Ordering::Relaxed);
                    if !enabled {
                        armed = false;
                        last_fingerprint.clear();
                    } else {
                        match inputs::read_clipboard_text() {
                            Ok(text) if !text.trim().is_empty() => {
                                let fingerprint = inputs::fingerprint(&text);
                                if !armed {
                                    armed = true;
                                    last_fingerprint = fingerprint;
                                } else if fingerprint != last_fingerprint {
                                    last_fingerprint = fingerprint;
                                    if text.len() <= inputs::MAX_INPUT_BYTES {
                                        if let Err(error) =
                                            inputs::capture_from_system_clipboard(&state)
                                        {
                                            // 去重命中不是错误；只有真正的写入失败才记录。
                                            if error.code != "validation_error" {
                                                eprintln!(
                                                    "[workbench] clipboard capture skipped: {error}"
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                            _ => {
                                // 剪贴板暂时被其他程序占用或内容不是文本，下一轮再试。
                            }
                        }
                    }
                }
                thread::sleep(Duration::from_millis(700));
            }
        })
        .expect("failed to spawn clipboard watcher thread");
}
