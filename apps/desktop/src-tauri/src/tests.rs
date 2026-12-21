use serde_json::json;

use crate::files;
use crate::kernel::{exports, inputs, plugins, tasks};
use crate::models::CaptureInputRequest;
use crate::state::{migrate_legacy_data, AppPaths};
use crate::storage;

fn temp_data_dir(label: &str) -> AppPaths {
    let dir = std::env::temp_dir().join(format!("workbench-{label}-{}", uuid::Uuid::new_v4().simple()));
    AppPaths::from_data_dir(dir)
}

#[test]
fn settings_roundtrip_and_bad_keys_rejected() {
    let conn = storage::memory_db();
    storage::settings_set(&conn, "ui.theme", &json!("dark")).unwrap();
    storage::settings_set(&conn, "ui.theme", &json!("light")).unwrap();
    storage::settings_set(&conn, "input.clipboardWatch", &json!(true)).unwrap();
    let all = storage::settings_get_all(&conn).unwrap();
    assert_eq!(all.get("ui.theme"), Some(&json!("light")));
    assert!(storage::settings_get_bool(&conn, "input.clipboardWatch", false).unwrap());
    assert_eq!(storage::settings_get_bool(&conn, "missing", true).unwrap(), true);
    assert!(storage::settings_set(&conn, "bad key!", &json!(1)).is_err());
    assert!(storage::settings_set(&conn, "", &json!(1)).is_err());
}

#[test]
fn record_files_upsert_preserve_revision_and_isolate_namespaces() {
    let paths = temp_data_dir("records-test");
    let first = files::record_put(&paths.records_dir, "plugin:workbench.lab", "probes", Some("probe-1"), &json!({ "n": 1 })).unwrap();
    assert_eq!(first.revision, 1);
    let second = files::record_put(&paths.records_dir, "plugin:workbench.lab", "probes", Some("probe-1"), &json!({ "n": 2 })).unwrap();
    assert_eq!(second.revision, 2);
    assert_eq!(second.created_at, first.created_at);
    assert_eq!(second.data, json!({ "n": 2 }));

    // 长期数据以可读 JSON 文件保存在 records/<命名空间>/<集合>/<id>.json。
    let record_file = paths
        .records_dir
        .join("plugin")
        .join("workbench.lab")
        .join("probes")
        .join("probe-1.json");
    assert!(record_file.is_file(), "expected {}", record_file.display());
    let raw = std::fs::read_to_string(&record_file).unwrap();
    assert!(raw.contains("\"namespace\": \"plugin:workbench.lab\""));
    assert!(raw.contains("\"revision\": 2"));

    files::record_put(&paths.records_dir, "plugin:other", "probes", Some("probe-2"), &json!({ "n": 3 })).unwrap();
    let scoped = files::record_list(&paths.records_dir, Some("plugin:workbench.lab"), Some("probes"), None, 50, 0).unwrap();
    assert_eq!(scoped.len(), 1);
    let all = files::record_list(&paths.records_dir, None, None, None, 50, 0).unwrap();
    assert_eq!(all.len(), 2);
    let searched = files::record_list(&paths.records_dir, None, None, Some("probe-2"), 50, 0).unwrap();
    assert_eq!(searched.len(), 1);
    assert_eq!(searched[0].data, json!({ "n": 3 }));

    let stats = files::store_stats(&paths.records_dir).unwrap();
    assert_eq!(stats.total_records, 2);
    assert_eq!(stats.collections.len(), 2);
    assert!(stats.bytes > 0);

    assert!(files::record_delete(&paths.records_dir, "plugin:workbench.lab", "probes", "probe-1").unwrap());
    assert!(!files::record_delete(&paths.records_dir, "plugin:workbench.lab", "probes", "probe-1").unwrap());
    assert_eq!(files::record_clear_collection(&paths.records_dir, "plugin:other", "probes").unwrap(), 1);
    assert_eq!(files::store_stats(&paths.records_dir).unwrap().total_records, 0);
    let _ = std::fs::remove_dir_all(&paths.data_dir);
}

#[test]
fn identifiers_block_path_traversal_shapes() {
    let paths = temp_data_dir("records-bad-test");
    for bad in ["a b", "a'; DROP TABLE records;--", "", "a/b", "../escape", "a\\b", "trail."] {
        assert!(files::record_put(&paths.records_dir, "ns", "col", Some(bad), &json!({})).is_err(), "id {bad:?}");
        assert!(files::record_list(&paths.records_dir, None, None, None, 10, 0).is_ok());
    }
    assert!(files::record_put(&paths.records_dir, "ns", "bad/col", Some("ok"), &json!({})).is_err());
    assert!(files::record_put(&paths.records_dir, "ns", "../col", Some("ok"), &json!({})).is_err());
    assert!(files::record_put(&paths.records_dir, "plugin:../evil", "col", Some("ok"), &json!({})).is_err());
    assert!(files::record_list(&paths.records_dir, Some("../evil"), None, None, 10, 0).is_err());
    assert_eq!(files::store_stats(&paths.records_dir).unwrap().total_records, 0);
    // 合法的冒号记录 id 被编码为 ~，仍可读回。
    let encoded = files::record_put(&paths.records_dir, "ns", "col", Some("probe:1"), &json!({ "ok": true })).unwrap();
    assert_eq!(files::record_get(&paths.records_dir, "ns", "col", "probe:1").unwrap().unwrap().id, encoded.id);
    assert!(paths.records_dir.join("ns").join("col").join("probe~1.json").is_file());
    let _ = std::fs::remove_dir_all(&paths.data_dir);
}

#[test]
fn plugin_sync_preserves_state_and_permissions_are_normalized() {
    let conn = storage::memory_db();
    let manifest_v1 = json!({ "id": "workbench.lab", "version": "0.1.0" });
    let states = plugins::sync(&conn, &[manifest_v1.clone()]).unwrap();
    assert_eq!(states.len(), 1);
    assert!(!states[0].enabled);

    let updated = plugins::set_enabled(
        &conn,
        "workbench.lab",
        true,
        Some(vec!["tasks".into(), "storage".into(), "storage".into()]),
    )
    .unwrap();
    assert!(updated.enabled);
    assert_eq!(updated.granted_permissions, vec!["storage", "tasks"]);

    // 再次同步新版本清单时，不覆盖启用状态与授权。
    let states = plugins::sync(&conn, &[json!({ "id": "workbench.lab", "version": "0.2.0" })]).unwrap();
    assert!(states[0].enabled);
    assert_eq!(states[0].installed_version.as_deref(), Some("0.2.0"));
    assert_eq!(states[0].granted_permissions, vec!["storage", "tasks"]);

    let updated = plugins::set_permissions(&conn, "workbench.lab", vec!["tasks".into()]).unwrap();
    assert_eq!(updated.granted_permissions, vec!["tasks"]);
    assert!(plugins::set_enabled(&conn, "missing.plugin", true, None).is_err());
}

#[test]
fn inputs_capture_metadata_and_clipboard_dedupe() {
    let paths = temp_data_dir("inbox-test");
    let item = inputs::capture(
        &paths.inbox_dir,
        CaptureInputRequest {
            kind: "file".into(),
            source: "file".into(),
            title: "  示例.txt  ".into(),
            mime: "text/plain".into(),
            content: "hello".into(),
            metadata: json!({ "size": 2048, "name": "示例.txt" }),
        },
    )
    .unwrap();
    assert_eq!(item.title, "示例.txt");
    assert_eq!(item.size, 2048);
    assert_eq!(item.metadata["name"], "示例.txt");
    assert!(paths.inbox_dir.join(format!("{}.json", item.id)).is_file());
    let raw = std::fs::read_to_string(paths.inbox_dir.join(format!("{}.json", item.id))).unwrap();
    assert!(raw.contains("\"content\": \"hello\""));
    assert!(raw.contains("\"contentHash\""));

    let empty = inputs::capture(
        &paths.inbox_dir,
        CaptureInputRequest {
            kind: "text".into(),
            source: "manual".into(),
            title: "bad".into(),
            mime: "text/plain".into(),
            content: "   ".into(),
            metadata: json!({}),
        },
    );
    assert!(empty.is_err());
    let bad_kind = inputs::capture(
        &paths.inbox_dir,
        CaptureInputRequest {
            kind: "manual".into(),
            source: "manual".into(),
            title: "bad".into(),
            mime: "text/plain".into(),
            content: "hello".into(),
            metadata: json!({}),
        },
    );
    assert!(bad_kind.is_err());

    let (first, created_first) = inputs::capture_clipboard_text(&paths.inbox_dir, "clipboard alpha").unwrap();
    assert!(created_first);
    let (second, created_second) = inputs::capture_clipboard_text(&paths.inbox_dir, "clipboard alpha").unwrap();
    assert!(!created_second);
    assert_eq!(first.id, second.id);
    let (third, created_third) = inputs::capture_clipboard_text(&paths.inbox_dir, "clipboard beta").unwrap();
    assert!(created_third);
    assert_ne!(first.id, third.id);

    let listed = inputs::list(&paths.inbox_dir, 100, 0).unwrap();
    assert_eq!(listed.len(), 3);
    assert!(listed.iter().any(|row| row.kind == "clipboard" && row.preview.contains("clipboard")));
    let fetched = inputs::get(&paths.inbox_dir, &first.id).unwrap().unwrap();
    assert_eq!(fetched.content, "clipboard alpha");
    assert_eq!(inputs::store_stats(&paths.inbox_dir).unwrap().0, 3);

    assert!(inputs::delete(&paths.inbox_dir, &first.id).unwrap());
    assert!(inputs::get(&paths.inbox_dir, &first.id).unwrap().is_none());
    assert!(inputs::clear(&paths.inbox_dir).unwrap() >= 2);
    assert_eq!(inputs::list(&paths.inbox_dir, 100, 0).unwrap().len(), 0);
    let _ = std::fs::remove_dir_all(&paths.data_dir);
}

#[test]
fn legacy_v1_tables_are_migrated_to_json_files() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(
        r#"
        CREATE TABLE records (
            namespace TEXT NOT NULL, collection TEXT NOT NULL, id TEXT NOT NULL,
            data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (namespace, collection, id)
        );
        CREATE TABLE inputs (
            id TEXT PRIMARY KEY, kind TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL,
            mime TEXT NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL, size INTEGER NOT NULL,
            metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, consumed_at TEXT
        );
        INSERT INTO records VALUES ('plugin:lab', 'probes', 'p1', '{"n":1}', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 3);
        INSERT INTO inputs VALUES ('inp_old', 'clipboard', 'clipboard', '旧剪贴板', 'text/plain', 'legacy text', 'abc123', 11, '{"hash":"abc123"}', '2026-01-01T00:00:00.000Z', NULL);
        PRAGMA user_version = 1;
        "#,
    )
    .unwrap();
    let paths = temp_data_dir("legacy-migration-test");
    migrate_legacy_data(&conn, &paths).unwrap();
    assert_eq!(storage::schema_version(&conn).unwrap(), 2);
    let record = files::record_get(&paths.records_dir, "plugin:lab", "probes", "p1").unwrap().unwrap();
    assert_eq!(record.revision, 3);
    assert_eq!(record.data, json!({ "n": 1 }));
    let item = inputs::get(&paths.inbox_dir, "inp_old").unwrap().unwrap();
    assert_eq!(item.content, "legacy text");
    assert_eq!(inputs::store_stats(&paths.inbox_dir).unwrap().0, 1);
    let tables: i64 = conn
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('records','inputs')", [], |row| row.get(0))
        .unwrap();
    assert_eq!(tables, 0);
    // 再执行一次是幂等的。
    migrate_legacy_data(&conn, &paths).unwrap();
    let _ = std::fs::remove_dir_all(&paths.data_dir);
}

#[test]
fn exports_stay_inside_directory_and_resolve_collisions() {
    let dir = std::env::temp_dir().join(format!("workbench-export-test-{}", uuid::Uuid::new_v4().simple()));
    let first = exports::save_to_dir(&dir, "../../我的:报告", "md", "# 标题\n", None).unwrap();
    assert_eq!(first.filename, "我的-报告.md");
    assert_eq!(first.format, "md");
    assert!(std::path::Path::new(&first.path).starts_with(&dir));

    let second = exports::save_to_dir(&dir, "../../我的:报告", "md", "second", None).unwrap();
    assert_eq!(second.filename, "我的-报告-2.md");
    assert_ne!(first.path, second.path);

    let binary = exports::save_to_dir(&dir, "sheet", "xlsx", "UEsDBAo=", Some("base64")).unwrap();
    assert_eq!(binary.filename, "sheet.xlsx");
    assert_eq!(std::fs::read(&binary.path).unwrap(), b"PK\x03\x04\n");
    assert_eq!(binary.bytes, 5);

    assert!(exports::save_to_dir(&dir, "bad", "exe", "data", None).is_err());
    assert!(exports::save_to_dir(&dir, "bad", "json", "not base64 !!", Some("base64")).is_err());
    let listed = exports::list_dir(&dir).unwrap();
    assert_eq!(listed.len(), 3);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn task_retry_complete_cancel_and_recovery_flow() {
    let conn = storage::memory_db();
    let created = tasks::create(&conn, Some("workbench.lab"), "模拟任务", Some(3), Some(json!({ "x": 1 }))).unwrap();
    assert_eq!(created.status, "queued");
    assert_eq!(created.max_attempts, 3);

    let claimed = tasks::claim(&conn, &created.id).unwrap();
    assert_eq!(claimed.status, "running");
    assert_eq!(claimed.attempts, 1);
    let progressed = tasks::progress(&conn, &created.id, 0.4, Some("第一步")).unwrap();
    assert!((progressed.progress - 0.4).abs() < 1e-9);

    let retry_wait = tasks::fail(&conn, &created.id, "首次失败", true).unwrap();
    assert_eq!(retry_wait.status, "retry_wait");
    assert_eq!(retry_wait.attempts, 1);
    assert!(retry_wait.next_retry_at.is_some());
    // 尚未到期时 claim 不会重复认领。
    let not_due = tasks::claim(&conn, &created.id).unwrap();
    assert_eq!(not_due.status, "retry_wait");
    assert_eq!(not_due.attempts, 1);

    conn.execute("UPDATE tasks SET next_retry_at = '2000-01-01T00:00:00.000Z' WHERE id = ?1", [&created.id])
        .unwrap();
    let claimed_again = tasks::claim(&conn, &created.id).unwrap();
    assert_eq!(claimed_again.status, "running");
    assert_eq!(claimed_again.attempts, 2);
    let done = tasks::complete(&conn, &created.id, Some(json!({ "ok": true }))).unwrap();
    assert_eq!(done.status, "completed");
    assert_eq!(done.progress, 1.0);
    assert_eq!(done.result, Some(json!({ "ok": true })));
    assert!(done.finished_at.is_some());

    // running 任务取消：先打标记，再由执行器 finish_cancel。
    let created2 = tasks::create(&conn, None, "取消测试", None, None).unwrap();
    tasks::claim(&conn, &created2.id).unwrap();
    let cancel_requested = tasks::cancel(&conn, &created2.id).unwrap();
    assert_eq!(cancel_requested.status, "running");
    assert!(cancel_requested.cancel_requested);
    let cancelled = tasks::finish_cancel(&conn, &created2.id).unwrap();
    assert_eq!(cancelled.status, "cancelled");
    let retried = tasks::retry(&conn, &created2.id).unwrap();
    assert_eq!(retried.status, "queued");
    assert_eq!(retried.attempts, 0);

    // 重试次数耗尽后进入 failed。
    let created3 = tasks::create(&conn, None, "耗尽测试", Some(2), None).unwrap();
    tasks::claim(&conn, &created3.id).unwrap();
    tasks::fail(&conn, &created3.id, "fail-1", true).unwrap();
    conn.execute("UPDATE tasks SET next_retry_at = '2000-01-01T00:00:00.000Z' WHERE id = ?1", [&created3.id])
        .unwrap();
    tasks::claim(&conn, &created3.id).unwrap();
    let failed = tasks::fail(&conn, &created3.id, "fail-2", true).unwrap();
    assert_eq!(failed.status, "failed");
    assert_eq!(failed.attempts, 2);

    let queued = tasks::create(&conn, None, "遗留任务", None, None).unwrap();
    // created2 已重试回到 queued，与 queued 同属上次会话遗留的未完成任务。
    assert_eq!(tasks::recover_stale(&conn, "restart").unwrap(), 2);
    assert_eq!(tasks::get_task(&conn, &queued.id).unwrap().status, "failed");
    assert_eq!(tasks::get_task(&conn, &created2.id).unwrap().status, "failed");

    let removed = tasks::clear_finished(&conn).unwrap();
    assert!(removed >= 3);
    assert!(tasks::get_task(&conn, &created.id).is_err());
}

#[test]
fn task_state_conflicts_are_rejected() {
    let conn = storage::memory_db();
    let created = tasks::create(&conn, None, "不可重复完成", None, None).unwrap();
    assert!(tasks::complete(&conn, &created.id, None).is_err());
    tasks::claim(&conn, &created.id).unwrap();
    tasks::complete(&conn, &created.id, None).unwrap();
    assert!(tasks::complete(&conn, &created.id, None).is_err());
    assert!(tasks::retry(&conn, &created.id).is_err());
    assert!(tasks::create(&conn, None, "   ", None, None).is_err());
}
