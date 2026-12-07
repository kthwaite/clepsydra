use std::sync::Arc;

use axum::{Router, http::StatusCode};
use axum_test::TestServer;
use tokio::sync::broadcast;

use clep_api::api::{AppState, api_router};
use clep_api::vault::Vault;
use clep_api::vault::academic_hook::AcademicMoveHook;
use clep_api::vault::cas::ContentStore;
use clep_api::vault::hooks::PostMoveHook;
use clep_api::vault::index::VaultIndex;
use clep_api::vault::index_handle::IndexHandle;
use clep_api::vault::init::init_vault;
use tempfile::TempDir;

fn production_hooks() -> Arc<Vec<Box<dyn PostMoveHook>>> {
    Arc::new(vec![Box::new(AcademicMoveHook)])
}

fn setup_server_with_seed(seed: impl FnOnce(&std::path::Path)) -> (TestServer, TempDir) {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("vault");
    init_vault(&root).unwrap();
    seed(&root);

    let vault = Vault::open(&root).unwrap();
    let rubbish = clep_api::vault::rubbish::RubbishStore::for_vault(vault.root());
    let archive_resource_concurrency = clep_api::api::archive::archive_resource_concurrency(
        vault.config().archive.max_blob_size_mb,
    );
    let db_path = vault.root().join(".clepsydra/cache.db");
    let mut index = VaultIndex::open(&db_path).unwrap();
    index.build(&vault).unwrap();
    index.resolve_links().unwrap();

    let cas_path = tmp.path().join("cas");
    let cas = ContentStore::open(&cas_path).unwrap();
    let cas = Arc::new(parking_lot::Mutex::new(cas));
    let purge_hooks: Arc<Vec<Box<dyn clep_api::vault::hooks::RubbishPurgeHook>>> =
        Arc::new(vec![Box::new(
            clep_api::vault::archive_hook::ArchiveDeleteHook {
                cas: Arc::clone(&cas),
            },
        )]);

    let index_handle = IndexHandle::spawn(index, vault.clone());

    let (change_tx, _) = broadcast::channel(64);
    let state = Arc::new(AppState {
        external_previews: Default::default(),
        dictionary: Arc::new(clep_dictionary::DictionaryRuntime::uninstalled()),
        started_at: std::time::Instant::now(),
        features: clep_api::FeatureFlags::default(),
        clock: Arc::new(clep_api::api::SystemClock),
        vault,
        rubbish,
        index: index_handle,
        cas,
        warnings: parking_lot::Mutex::new(Vec::new()),
        change_tx,
        hooks: production_hooks(),
        delete_hooks: Arc::new(vec![]),
        purge_hooks,
        mutation_coordinator: clep_api::vault::mutation_coordinator::MutationCoordinator::new(),
        sync: None,
        watcher_paused: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        feed_runtime: Some(std::sync::Arc::new(
            clep_api::feeds::runtime::FeedRuntime::open(&root, &clep_api::FeedsSettings::default())
                .unwrap(),
        )),
        archive_ingest_lock: tokio::sync::Mutex::new(()),
        archive_view_semaphore: Arc::new(tokio::sync::Semaphore::new(1)),
        archive_resource_semaphore: Arc::new(tokio::sync::Semaphore::new(
            archive_resource_concurrency,
        )),
        bcl: None,
        location: parking_lot::RwLock::new(None),
    });

    let app: Router = Router::new()
        .nest("/api/vault", api_router())
        .with_state(state);

    let server = TestServer::new(app).unwrap();
    (server, tmp)
}

fn setup_server() -> (TestServer, TempDir) {
    setup_server_with_seed(|_| {})
}

#[tokio::test]
async fn inline_code_is_not_todo_metadata_even_when_it_contains_linked_values() {
    let (server, _tmp) = setup_server();
    let markdown = "- [ ] Example `[assignee:: [[Ada Lovelace]]] [priority:: A]` [estimate:: 2h]\n- [-] Cancelled `[assignee:: [[Grace Hopper]]]` [priority:: B]\n- [ ] Split [assignee:: `Ada`]\n";
    server
        .post("/api/vault/pages/code-properties.md")
        .json(&serde_json::json!({ "title": "Code properties", "body": markdown }))
        .await
        .assert_status(StatusCode::CREATED);
    let response = server.get("/api/vault/tasks?page=code-properties.md").await;
    response.assert_status_ok();
    let data: serde_json::Value = response.json();
    let tasks = data["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 3);
    for task in tasks {
        assert!(task["properties"].get("assignee").is_none(), "{task}");
    }
    let example = tasks
        .iter()
        .find(|task| task["content"].as_str().unwrap().starts_with("Example"))
        .unwrap();
    assert_eq!(
        example["content"],
        "Example `[assignee:: [[Ada Lovelace]]] [priority:: A]`"
    );
    assert!(example["properties"].get("priority").is_none());
    assert_eq!(example["properties"]["estimate"], "2h");
    let cancelled = tasks
        .iter()
        .find(|task| task["status"] == "cancelled")
        .unwrap();
    assert_eq!(cancelled["properties"]["priority"], "B");
    assert_eq!(
        cancelled["content"],
        "Cancelled `[assignee:: [[Grace Hopper]]]`"
    );
    let page: serde_json::Value = server
        .get("/api/vault/pages/code-properties.md")
        .await
        .json();
    assert_eq!(page["body"], markdown);
}

#[tokio::test]
async fn linked_todo_assignee_roundtrips_with_nested_metadata_and_completion() {
    let (server, _tmp) = setup_server();
    let markdown = "- [ ] Send **report** to [[Client]] [assignee:: [[Ada Lovelace]]] [priority:: A]\n  - [ ] Child [assignee:: [[Grace Hopper|Grace]]] [estimate:: 2h]\n";
    server
        .post("/api/vault/pages/delegation.md")
        .json(&serde_json::json!({ "title": "Delegation", "body": markdown }))
        .await
        .assert_status(StatusCode::CREATED);
    let response = server.get("/api/vault/tasks?page=delegation.md").await;
    response.assert_status_ok();
    let tasks: serde_json::Value = response.json();
    let parent = &tasks["tasks"][0];
    assert_eq!(parent["properties"]["assignee"], "[[Ada Lovelace]]");
    assert_eq!(parent["properties"]["priority"], "A");
    assert_eq!(parent["content"], "Send report to [[Client]]");
    assert_eq!(
        tasks["tasks"][1]["properties"]["assignee"],
        "[[Grace Hopper|Grace]]"
    );
    assert_eq!(tasks["tasks"][1]["properties"]["estimate"], "2h");
    for status in ["done", "cancelled", "todo"] {
        server
            .put("/api/vault/tasks/status")
            .json(&serde_json::json!({
                "page_path": "delegation.md",
                "span_start": parent["span_start"],
                "status": status
            }))
            .await
            .assert_status_ok();
        let updated: serde_json::Value = server
            .get("/api/vault/tasks?page=delegation.md")
            .await
            .json();
        assert_eq!(
            updated["tasks"][0]["properties"]["assignee"],
            "[[Ada Lovelace]]"
        );
        assert_eq!(updated["tasks"][0]["status"], status);
    }
    let page: serde_json::Value = server.get("/api/vault/pages/delegation.md").await.json();
    assert_eq!(page["body"], markdown);
    server
        .put("/api/vault/pages/delegation.md")
        .json(&serde_json::json!({
            "body": markdown.replace(" [assignee:: [[Ada Lovelace]]]", ""),
            "expected_revision": page["revision"]
        }))
        .await
        .assert_status_ok();
    let cleared: serde_json::Value = server
        .get("/api/vault/tasks?page=delegation.md")
        .await
        .json();
    assert!(cleared["tasks"][0]["properties"].get("assignee").is_none());
    assert_eq!(cleared["tasks"][0]["properties"]["priority"], "A");
    assert_eq!(
        cleared["tasks"][1]["properties"]["assignee"],
        "[[Grace Hopper|Grace]]"
    );
}

#[tokio::test]
async fn startup_rederives_linked_todo_properties_from_the_legacy_cache() {
    let (server, _tmp) = setup_server_with_seed(|root| {
        std::fs::write(
            root.join("delegation.md"),
            "---\nid: 01951234-0000-7000-8000-bbb000000098\ntitle: Delegation\n---\n- [ ] Send report [assignee:: [[Ada Lovelace]]]\n",
        ).unwrap();
        let vault = Vault::open(root).unwrap();
        let mut legacy = VaultIndex::open(&root.join(".clepsydra/cache.db")).unwrap();
        legacy.build(&vault).unwrap();
        // A cache from before linked property parsing, with unchanged page bytes.
        legacy
            .connection()
            .execute_batch(
                "DELETE FROM derivation_meta WHERE key = 'block_derivation_version';
             UPDATE block_properties SET value = '[[Ada Lovelace' WHERE key = 'assignee';
             UPDATE blocks SET content = 'Send report ]]';",
            )
            .unwrap();
    });
    let response = server.get("/api/vault/tasks?page=delegation.md").await;
    response.assert_status_ok();
    let tasks: serde_json::Value = response.json();
    assert_eq!(tasks["tasks"][0]["content"], "Send report");
    assert_eq!(
        tasks["tasks"][0]["properties"]["assignee"],
        "[[Ada Lovelace]]"
    );
}

#[tokio::test]
async fn moving_a_person_repairs_todo_assignment_through_ordinary_body_links() {
    let (server, _tmp) = setup_server();
    let created = server
        .post("/api/vault/pages/people/ada.md")
        .json(&serde_json::json!({
            "title": "Ada Lovelace",
            "kind": "PERSON",
            "aliases": ["Enchantress of Numbers"]
        }))
        .await;
    created.assert_status(StatusCode::CREATED);
    let person: serde_json::Value = created.json();
    let path = person["path"].as_str().unwrap();
    let path_stem = path.strip_suffix(".md").unwrap();
    let stem = path_stem.rsplit('/').next().unwrap();
    let body = format!(
        "- [ ] Send **report** [assignee:: [[{path}|Ada]]] [estimate:: 2h]\n\
         - [ ] Review estimate [assignee:: [[{path_stem}|Reviewer]]]\n\n\
         [[{stem}|Filename]] [[Ada Lovelace]] [[Enchantress of Numbers]]\n\n\
         [Person](../{path})\n\
         [Unrelated nested page]({path})\n\
         [Unrelated extensionless page]({path_stem})\n\
         [Unrelated stem URL]({stem})\n\n\
         `[[{path}|Literal]]` `[Literal](../{path})`\n\n\
         ```markdown\n[[{path}]]\n[Literal](../{path})\n```\n"
    );
    server
        .post("/api/vault/pages/notes/delegation.md")
        .json(&serde_json::json!({ "title": "Delegation", "body": body }))
        .await
        .assert_status(StatusCode::CREATED);
    server
        .post(&format!("/api/vault/pages-move/{path}"))
        .json(&serde_json::json!({ "destination": "people/moved-ada.md" }))
        .await
        .assert_status_ok();
    let tasks: serde_json::Value = server
        .get("/api/vault/tasks?page=notes%2Fdelegation.md")
        .await
        .json();
    let assigned = tasks["tasks"][0]["properties"]["assignee"]
        .as_str()
        .unwrap();
    assert_eq!(assigned, "[[people/moved-ada.md|Ada]]");
    assert_eq!(
        tasks["tasks"][1]["properties"]["assignee"],
        "[[people/moved-ada|Reviewer]]"
    );
    assert_eq!(tasks["tasks"][0]["properties"]["estimate"], "2h");
    let links: serde_json::Value = server
        .get("/api/vault/index/backlinks/people/moved-ada.md")
        .await
        .json();
    assert!(
        links
            .as_array()
            .unwrap()
            .iter()
            .any(|link| link["source_path"] == "notes/delegation.md")
    );
    let page: serde_json::Value = server
        .get("/api/vault/pages/notes/delegation.md")
        .await
        .json();
    let expected = body
        .replacen(
            &format!("[assignee:: [[{path}|Ada]]]"),
            "[assignee:: [[people/moved-ada.md|Ada]]]",
            1,
        )
        .replacen(
            &format!("[assignee:: [[{path_stem}|Reviewer]]]"),
            "[assignee:: [[people/moved-ada|Reviewer]]]",
            1,
        )
        .replacen(&format!("[[{stem}|Filename]]"), "[[moved-ada|Filename]]", 1)
        .replacen(
            &format!("[Person](../{path})"),
            "[Person](../people/moved-ada.md)",
            1,
        );
    assert_eq!(page["body"], expected);
    let moved: serde_json::Value = server
        .get("/api/vault/pages/people/moved-ada.md")
        .await
        .json();
    let renamed = server
        .put("/api/vault/pages/people/moved-ada.md")
        .json(&serde_json::json!({
            "title": "Augusta Ada King",
            "expected_revision": moved["revision"]
        }))
        .await;
    renamed.assert_status_ok();
    let renamed: serde_json::Value = renamed.json();
    let renamed_path = renamed["path"].as_str().unwrap();
    let backlinks: serde_json::Value = server
        .get(&format!("/api/vault/index/backlinks/{renamed_path}"))
        .await
        .json();
    assert!(
        backlinks
            .as_array()
            .unwrap()
            .iter()
            .any(|link| link["source_path"] == "notes/delegation.md")
    );
    let refreshed: serde_json::Value = server
        .get("/api/vault/tasks?page=notes%2Fdelegation.md")
        .await
        .json();
    assert_eq!(refreshed["tasks"][0]["properties"]["assignee"], assigned);
    assert_eq!(
        refreshed["tasks"][1]["properties"]["assignee"],
        "[[people/moved-ada|Reviewer]]"
    );
    let outlinks: Vec<serde_json::Value> = server
        .get("/api/vault/index/outlinks/notes/delegation.md")
        .await
        .json();
    for target in ["people/moved-ada.md", "people/moved-ada"] {
        let link = outlinks
            .iter()
            .find(|link| link["target_raw"] == target)
            .unwrap_or_else(|| panic!("missing assignment link: {target}"));
        assert_eq!(link["target_path"], renamed_path);
        assert!(!link["target_id"].is_null(), "{link}");
    }
}

#[tokio::test]
async fn task_history_returns_fourteen_daily_seal_counts_for_the_requested_project() {
    let today = chrono::Utc::now().date_naive();
    let yesterday = today - chrono::Duration::days(1);
    let outside_window = today - chrono::Duration::days(14);
    let (server, _tmp) = setup_server_with_seed(|root| {
        std::fs::create_dir_all(root.join("tasks/alpha")).unwrap();
        std::fs::create_dir_all(root.join("tasks/beta")).unwrap();

        for (path, id, project, status, updated_at) in [
            (
                "tasks/alpha/today.md",
                "01951234-0000-7000-8000-bbb000000001",
                "alpha",
                "SEALED",
                today,
            ),
            (
                "tasks/alpha/yesterday.md",
                "01951234-0000-7000-8000-bbb000000002",
                "alpha",
                "SEALED",
                yesterday,
            ),
            (
                "tasks/alpha/old.md",
                "01951234-0000-7000-8000-bbb000000003",
                "alpha",
                "SEALED",
                outside_window,
            ),
            (
                "tasks/alpha/open.md",
                "01951234-0000-7000-8000-bbb000000004",
                "alpha",
                "FIELD",
                today,
            ),
            (
                "tasks/beta/sealed.md",
                "01951234-0000-7000-8000-bbb000000005",
                "beta",
                "SEALED",
                today,
            ),
        ] {
            let content = format!(
                "---\nid: {id}\ntitle: Telemetry task\ntype: TASK\nproject: {project}\nstatus: {status}\npriority: P2\ncreated_at: {updated_at}T09:00:00Z\nupdated_at: {updated_at}T12:00:00Z\n---\n"
            );
            std::fs::write(root.join(path), content).unwrap();
        }
    });

    let response = server
        .get("/api/vault/tasks/history?days=14&project=alpha")
        .await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    let days = body["days"].as_array().expect("history days");

    assert_eq!(
        days.len(),
        14,
        "history must include every day in the window"
    );
    assert_eq!(days[12]["date"], yesterday.format("%Y-%m-%d").to_string());
    assert_eq!(days[12]["count"], 1);
    assert_eq!(days[13]["date"], today.format("%Y-%m-%d").to_string());
    assert_eq!(days[13]["count"], 1);
    assert_eq!(
        days.iter()
            .map(|day| day["count"].as_u64().unwrap())
            .sum::<u64>(),
        2,
        "old, open, and other-project tasks must not affect the series"
    );
}

#[tokio::test]
async fn completion_history_counts_child_work_not_epic_completion() {
    let today = chrono::Utc::now().date_naive();
    let (server, _tmp) = setup_server_with_seed(|root| {
        std::fs::create_dir_all(root.join("tasks")).unwrap();
        for (code, suffix, task_type, parent) in [
            ("TSK-epic", "001", "EPIC", ""),
            (
                "TSK-child",
                "002",
                "TASK",
                "parent_epic = \"[[TSK-epic]]\"\n",
            ),
        ] {
            std::fs::write(
                root.join(format!("tasks/{code}.md")),
                format!(
                    "+++\nid = \"01951234-0000-7000-8000-ccc000000{suffix}\"\ntype = \"TASK\"\ntitle = \"{code}\"\ntask_type = \"{task_type}\"\nstatus = \"SEALED\"\n{parent}created_at = {today}T08:00:00Z\nupdated_at = {today}T12:00:00Z\n+++\n"
                ),
            ).unwrap();
        }
    });
    let response = server.get("/api/vault/tasks/history?days=1").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["days"][0]["count"], 1);
}

#[tokio::test]
async fn completion_history_uses_event_time_task_type_after_conversion() {
    let today = chrono::Utc::now().date_naive();
    let (server, _tmp) = setup_server_with_seed(|root| {
        std::fs::create_dir_all(root.join("tasks")).unwrap();
        for (code, suffix, current_type, sealed_type) in [
            ("TSK-former-task", "003", "EPIC", "TASK"),
            ("TSK-former-epic", "004", "TASK", "EPIC"),
        ] {
            std::fs::write(
                root.join(format!("tasks/{code}.md")),
                format!(
                    "+++\nid = \"01951234-0000-7000-8000-ccc000000{suffix}\"\ntype = \"TASK\"\ntitle = \"{code}\"\ntask_type = \"{current_type}\"\nstatus = \"SEALED\"\ncreated_at = {today}T08:00:00Z\nupdated_at = {today}T14:00:00Z\ntask_history = [{{ at = \"{today}T08:00:00Z\", status = \"FIELD\", task_type = \"{sealed_type}\" }}, {{ at = \"{today}T12:00:00Z\", status = \"SEALED\", task_type = \"{sealed_type}\" }}, {{ at = \"{today}T14:00:00Z\", status = \"SEALED\", task_type = \"{current_type}\" }}]\n+++\n"
                ),
            ).unwrap();
        }
    });
    let response = server.get("/api/vault/tasks/history?days=1").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["days"][0]["count"], 1);
}

#[tokio::test]
async fn board_mutations_preserve_executable_completion_history_through_type_changes() {
    let (server, _tmp) = setup_server();
    for task_type in ["EPIC", "TASK"] {
        let response = server
            .post("/api/vault/board/tasks")
            .json(&serde_json::json!({
                "title": format!("History {task_type}"), "task_type": task_type
            }))
            .await;
        response.assert_status(axum::http::StatusCode::CREATED);
        let task: serde_json::Value = response.json();
        let url = format!("/api/vault/board/tasks/{}", task["id"].as_str().unwrap());
        server
            .patch(&url)
            .json(&serde_json::json!({"status": "SEALED"}))
            .await
            .assert_status_ok();
        let next_type = if task_type == "EPIC" { "TASK" } else { "EPIC" };
        server
            .patch(&url)
            .json(&serde_json::json!({"task_type": next_type}))
            .await
            .assert_status_ok();
    }
    let response = server.get("/api/vault/tasks/history?days=1").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(
        body["days"][0]["count"], 1,
        "Task completion survives conversion; Epic completion never becomes executable work"
    );
}

#[tokio::test]
async fn task_history_survives_later_edits_and_reopening() {
    let today = chrono::Utc::now().date_naive();
    let sealed_on = today - chrono::Duration::days(1);
    let task_id = "01951234-0000-7000-8000-bbb000000099";
    let (server, _tmp) = setup_server_with_seed(|root| {
        std::fs::create_dir_all(root.join("tasks/alpha")).unwrap();
        std::fs::write(
            root.join("tasks/alpha/sealed.md"),
            format!(
                "---\nid: {task_id}\ntitle: Sealed yesterday\ntype: TASK\nproject: alpha\nstatus: SEALED\npriority: P2\ncreated_at: {}T09:00:00Z\nupdated_at: {sealed_on}T12:00:00Z\n---\n",
                sealed_on - chrono::Duration::days(1)
            ),
        )
        .unwrap();
    });

    server
        .patch(&format!("/api/vault/board/tasks/{task_id}"))
        .json(&serde_json::json!({ "title": "Edited after sealing" }))
        .await
        .assert_status_ok();
    server
        .patch(&format!("/api/vault/board/tasks/{task_id}"))
        .json(&serde_json::json!({ "status": "FIELD" }))
        .await
        .assert_status_ok();

    let response = server
        .get("/api/vault/tasks/history?days=14&project=alpha")
        .await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    let counts: std::collections::HashMap<_, _> = body["days"]
        .as_array()
        .unwrap()
        .iter()
        .map(|day| {
            (
                day["date"].as_str().unwrap().to_string(),
                day["count"].as_u64().unwrap(),
            )
        })
        .collect();

    assert_eq!(counts[&sealed_on.format("%Y-%m-%d").to_string()], 1);
    assert_eq!(counts[&today.format("%Y-%m-%d").to_string()], 0);
}

#[tokio::test]
async fn task_history_unfiled_scope_includes_unknown_and_missing_projects() {
    let today = chrono::Utc::now().date_naive();
    let (server, _tmp) = setup_server_with_seed(|root| {
        std::fs::create_dir_all(root.join("projects")).unwrap();
        std::fs::create_dir_all(root.join("tasks")).unwrap();
        std::fs::write(
            root.join("projects/alpha.md"),
            "---\nid: 01951234-0000-7000-8000-aaa000000099\ntitle: Alpha\ntype: PROJECT\nproject: alpha\nboard: true\n---\n",
        )
        .unwrap();
        for (name, id, project) in [
            (
                "known",
                "01951234-0000-7000-8000-bbb000000091",
                Some("alpha"),
            ),
            (
                "unknown",
                "01951234-0000-7000-8000-bbb000000092",
                Some("orphan"),
            ),
            ("missing", "01951234-0000-7000-8000-bbb000000093", None),
        ] {
            let project_line = project
                .map(|value| format!("project: {value}\n"))
                .unwrap_or_default();
            std::fs::write(
                root.join(format!("tasks/{name}.md")),
                format!(
                    "---\nid: {id}\ntitle: {name}\ntype: TASK\n{project_line}status: SEALED\npriority: P2\ncreated_at: {today}T09:00:00Z\nupdated_at: {today}T09:00:00Z\n---\n"
                ),
            )
            .unwrap();
        }
    });

    let response = server
        .get("/api/vault/tasks/history?days=14&unfiled=true")
        .await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["days"][13]["count"], 2);
}

#[tokio::test]
async fn generic_page_edit_persists_a_manually_observed_seal_time() {
    let today = chrono::Utc::now().date_naive();
    let created_on = today - chrono::Duration::days(2);
    let sealed_on = today - chrono::Duration::days(1);
    let (server, tmp) = setup_server_with_seed(|root| {
        std::fs::create_dir_all(root.join("tasks/alpha")).unwrap();
        std::fs::write(
            root.join("tasks/alpha/manual.md"),
            format!(
                "---\nid: 01951234-0000-7000-8000-bbb000000094\ntitle: Manual task\ntype: TASK\nproject: alpha\nstatus: FIELD\npriority: P2\ncreated_at: {created_on}T09:00:00Z\nupdated_at: {created_on}T09:00:00Z\n---\n"
            ),
        )
        .unwrap();
    });
    let path = tmp.path().join("vault/tasks/alpha/manual.md");
    let manually_sealed = std::fs::read_to_string(&path)
        .unwrap()
        .replace("status: FIELD", "status: SEALED")
        .replace(
            &format!("updated_at: {created_on}T09:00:00Z"),
            &format!("updated_at: {sealed_on}T12:00:00Z"),
        );
    std::fs::write(&path, manually_sealed).unwrap();

    let current = server.get("/api/vault/pages/tasks/alpha/manual.md").await;
    current.assert_status_ok();
    let current: serde_json::Value = current.json();
    let property_edit = server
        .patch("/api/vault/pages/by-id/01951234-0000-7000-8000-bbb000000094/properties")
        .json(&serde_json::json!({
            "set": { "note": "Edited after manual seal" },
            "expected_revision": current["revision"]
        }))
        .await;
    property_edit.assert_status_ok();
    let property_edit: serde_json::Value = property_edit.json();
    server
        .put("/api/vault/pages/tasks/alpha/manual.md")
        .json(&serde_json::json!({
            "title": "Edited after manual seal",
            "expected_revision": property_edit["revision"]
        }))
        .await
        .assert_status_ok();

    let response = server
        .get("/api/vault/tasks/history?days=14&project=alpha")
        .await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    let counts: std::collections::HashMap<_, _> = body["days"]
        .as_array()
        .unwrap()
        .iter()
        .map(|day| {
            (
                day["date"].as_str().unwrap().to_string(),
                day["count"].as_u64().unwrap(),
            )
        })
        .collect();
    assert_eq!(counts[&sealed_on.format("%Y-%m-%d").to_string()], 1);
    assert_eq!(counts[&today.format("%Y-%m-%d").to_string()], 0);

    let persisted = std::fs::read_to_string(path).unwrap();
    assert!(persisted.contains("task_history"));
    assert!(persisted.contains(&format!("{sealed_on}T12:00:00+00:00")));
}

#[tokio::test]
async fn property_edit_heals_task_history_when_legacy_timestamps_are_missing() {
    let task_id = "01951234-0000-7000-8000-bbb000000095";
    let (server, tmp) = setup_server_with_seed(|root| {
        std::fs::create_dir_all(root.join("tasks")).unwrap();
        std::fs::write(
            root.join("tasks/no-time.md"),
            format!(
                "---\nid: {task_id}\ntitle: No timestamps\ntype: TASK\nstatus: FIELD\npriority: P2\n---\n"
            ),
        )
        .unwrap();
    });
    let current: serde_json::Value = server.get("/api/vault/pages/tasks/no-time.md").await.json();

    server
        .patch(&format!("/api/vault/pages/by-id/{task_id}/properties"))
        .json(&serde_json::json!({
            "set": { "note": "still mutable" },
            "expected_revision": current["revision"]
        }))
        .await
        .assert_status_ok();

    let persisted = std::fs::read_to_string(tmp.path().join("vault/tasks/no-time.md")).unwrap();
    assert!(persisted.contains("note = \"still mutable\""));
    assert!(persisted.contains("task_history"));
}

#[tokio::test]
async fn list_tasks_returns_tasks_from_indexed_pages() {
    let (server, _tmp) = setup_server();

    // Create a page with task items
    server
        .post("/api/vault/pages/tasks.md")
        .json(&serde_json::json!({
            "title": "Tasks",
            "body": "- [ ] Buy milk [due:: 2026-03-01] [priority:: A]\n- [x] Done task\n- Regular item\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    // Query all tasks
    let res = server.get("/api/vault/tasks").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    // Should find 2 tasks (the two checkbox items), not the regular item
    assert_eq!(tasks.len(), 2, "expected 2 tasks, got: {tasks:?}");
    assert_eq!(body["total"], 2);
}

#[tokio::test]
async fn filter_tasks_by_status() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/filtered.md")
        .json(&serde_json::json!({
            "title": "Filtered Tasks",
            "body": "- [ ] Incomplete task\n- [x] Completed task\n- [ ] Another todo\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    // Filter by status=todo
    let res = server.get("/api/vault/tasks?status=todo").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2, "expected 2 todo tasks, got: {tasks:?}");
    for task in tasks {
        assert_eq!(task["status"], "todo");
    }

    // Filter by status=done
    let res = server.get("/api/vault/tasks?status=done").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1, "expected 1 done task, got: {tasks:?}");
    assert_eq!(tasks[0]["status"], "done");
}

#[tokio::test]
async fn filter_tasks_by_due_date() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/due-dates.md")
        .json(&serde_json::json!({
            "title": "Due Dates",
            "body": "- [ ] Early task [due:: 2026-01-15]\n- [ ] Late task [due:: 2026-06-01]\n- [ ] No due date\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    // Due before 2026-03-01
    let res = server.get("/api/vault/tasks?due_before=2026-03-01").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(
        tasks.len(),
        1,
        "expected 1 task due before March, got: {tasks:?}"
    );
    assert!(tasks[0]["content"].as_str().unwrap().contains("Early task"));
}

#[tokio::test]
async fn filter_tasks_has_no_date() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/no-date.md")
        .json(&serde_json::json!({
            "title": "No Date",
            "body": "- [ ] Dated task [due:: 2026-03-01]\n- [ ] Undated task\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server.get("/api/vault/tasks?has_no_date=true").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1, "expected 1 undated task, got: {tasks:?}");
    assert!(
        tasks[0]["content"]
            .as_str()
            .unwrap()
            .contains("Undated task")
    );
}

#[tokio::test]
async fn filter_tasks_by_page_prefix() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/journals/2026-02-17.md")
        .json(&serde_json::json!({
            "title": "Journal",
            "body": "- [ ] Journal task\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    server
        .post("/api/vault/pages/projects/alpha.md")
        .json(&serde_json::json!({
            "title": "Alpha",
            "body": "- [ ] Project task\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    // Filter to journals/ prefix only
    let res = server.get("/api/vault/tasks?page=journals/").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1, "expected 1 journal task, got: {tasks:?}");
    assert!(
        tasks[0]["page_path"]
            .as_str()
            .unwrap()
            .starts_with("journals/")
    );
}

#[tokio::test]
async fn filter_tasks_by_priority() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/priority.md")
        .json(&serde_json::json!({
            "title": "Priority",
            "body": "- [ ] High priority [priority:: A]\n- [ ] Low priority [priority:: C]\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server.get("/api/vault/tasks?priority=A").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1, "expected 1 priority-A task, got: {tasks:?}");
    assert!(
        tasks[0]["content"]
            .as_str()
            .unwrap()
            .contains("High priority")
    );
}

#[tokio::test]
async fn sort_tasks_for_atrium_agenda() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/z-agenda-ties.md")
        .json(&serde_json::json!({
            "title": "Z Agenda Ties",
            "body": "- [ ] Same-date B in z [due:: 2026-09-01] [priority:: B]\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    server
        .post("/api/vault/pages/a-agenda-ties.md")
        .json(&serde_json::json!({
            "title": "A Agenda Ties",
            "body": "\
        - [ ] Same-date B first in a [due:: 2026-09-01] [priority:: B]\n\
        - [ ] Same-date B second in a [due:: 2026-09-01] [priority:: B]\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    server
        .post("/api/vault/pages/atrium-agenda.md")
        .json(&serde_json::json!({
            "title": "Atrium Agenda",
            "body": "\
        - [ ] Same-date C [due:: 2026-09-01] [priority:: C]\n\
        - [ ] Overdue A later [due:: 2025-01-02] [priority:: A]\n\
        - [x] Completed earliest [due:: 2024-01-01] [priority:: A]\n\
        - [ ] Undated C [priority:: C]\n\
        - [ ] Overdue B earlier [due:: 2025-01-01] [priority:: B]\n\
        - [ ] Undated A [priority:: A]\n\
        - [ ] Same-date unknown [due:: 2026-09-01] [priority:: Z]\n\
        - [ ] Same-date A [due:: 2026-09-01] [priority:: A]\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server
        .get("/api/vault/tasks?status=todo&sort=agenda&limit=8")
        .await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    let ordered_tasks: Vec<(&str, &str)> = tasks
        .iter()
        .map(|task| {
            (
                task["page_path"].as_str().unwrap(),
                task["content"].as_str().unwrap(),
            )
        })
        .collect();

    assert_eq!(
        ordered_tasks,
        vec![
            ("atrium-agenda.md", "Overdue B earlier"),
            ("atrium-agenda.md", "Overdue A later"),
            ("atrium-agenda.md", "Same-date A"),
            ("a-agenda-ties.md", "Same-date B first in a"),
            ("a-agenda-ties.md", "Same-date B second in a"),
            ("z-agenda-ties.md", "Same-date B in z"),
            ("atrium-agenda.md", "Same-date C"),
            ("atrium-agenda.md", "Same-date unknown"),
        ]
    );
    assert_eq!(tasks.len(), 8);
    assert_eq!(body["total"], 10);
    assert!(
        tasks
            .iter()
            .all(|task| task["content"] != "Completed earliest"),
        "completed tasks must be excluded from the Atrium agenda"
    );

    let undated_res = server
        .get("/api/vault/tasks?status=todo&sort=agenda&offset=8&limit=8")
        .await;
    undated_res.assert_status_ok();
    let undated_body: serde_json::Value = undated_res.json();
    let undated_contents: Vec<&str> = undated_body["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|task| task["content"].as_str().unwrap())
        .collect();
    assert_eq!(undated_contents, vec!["Undated A", "Undated C"]);
    assert_eq!(undated_body["total"], 10);
}

#[tokio::test]
async fn tasks_include_properties() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/props.md")
        .json(&serde_json::json!({
            "title": "Props",
            "body": "- [ ] Task with props [due:: 2026-04-01] [priority:: B]\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server.get("/api/vault/tasks").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    let props = &tasks[0]["properties"];
    assert_eq!(props["due"], "2026-04-01");
    assert_eq!(props["priority"], "B");
    assert_eq!(props["status"], "todo");
}

#[tokio::test]
async fn update_task_status_rewrites_markdown() {
    let (server, _tmp) = setup_server();

    // Create page with a task
    server
        .post("/api/vault/pages/update-test.md")
        .json(&serde_json::json!({
            "title": "Update Test",
            "body": "- [ ] Incomplete task\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    // Get the task to find its span_start
    let res = server.get("/api/vault/tasks?page=update-test.md").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    let span_start = tasks[0]["span_start"].as_i64().unwrap();

    // Update status to done
    let res = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "update-test.md",
            "span_start": span_start,
            "status": "done"
        }))
        .await;
    res.assert_status_ok();
    let updated: serde_json::Value = res.json();
    assert_eq!(updated["status"], "done");

    // Verify the page markdown was rewritten
    let page_res = server.get("/api/vault/pages/update-test.md").await;
    page_res.assert_status_ok();
    let page_body: serde_json::Value = page_res.json();
    let body_text = page_body["body"].as_str().unwrap();
    assert!(
        body_text.contains("[x]"),
        "expected [x] in body after marking done, got: {body_text}"
    );
    assert!(
        !body_text.contains("[ ]"),
        "expected no [ ] in body after marking done, got: {body_text}"
    );
}

#[tokio::test]
async fn update_task_status_done_to_todo() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/toggle.md")
        .json(&serde_json::json!({
            "title": "Toggle",
            "body": "- [x] Completed task\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server.get("/api/vault/tasks?page=toggle.md").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    let span_start = tasks[0]["span_start"].as_i64().unwrap();
    assert_eq!(tasks[0]["status"], "done");

    // Update status back to todo
    let res = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "toggle.md",
            "span_start": span_start,
            "status": "todo"
        }))
        .await;
    res.assert_status_ok();
    let updated: serde_json::Value = res.json();
    assert_eq!(updated["status"], "todo");

    // Verify the markdown
    let page_res = server.get("/api/vault/pages/toggle.md").await;
    page_res.assert_status_ok();
    let page_body: serde_json::Value = page_res.json();
    let body_text = page_body["body"].as_str().unwrap();
    assert!(
        body_text.contains("[ ]"),
        "expected [ ] in body after marking todo, got: {body_text}"
    );
}

#[tokio::test]
async fn update_task_status_to_cancelled() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/cancel.md")
        .json(&serde_json::json!({
            "title": "Cancel",
            "body": "- [ ] Task to cancel\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server.get("/api/vault/tasks?page=cancel.md").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    let span_start = tasks[0]["span_start"].as_i64().unwrap();

    let res = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "cancel.md",
            "span_start": span_start,
            "status": "cancelled"
        }))
        .await;
    res.assert_status_ok();
    let updated: serde_json::Value = res.json();
    assert_eq!(updated["status"], "cancelled");

    // Verify the markdown
    let page_res = server.get("/api/vault/pages/cancel.md").await;
    page_res.assert_status_ok();
    let page_body: serde_json::Value = page_res.json();
    let body_text = page_body["body"].as_str().unwrap();
    assert!(
        body_text.contains("[-]"),
        "expected [-] in body after cancelling, got: {body_text}"
    );
}

#[tokio::test]
async fn update_task_invalid_status_returns_400() {
    let (server, _tmp) = setup_server();

    let res = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "whatever.md",
            "span_start": 0,
            "status": "invalid"
        }))
        .await;
    res.assert_status(axum::http::StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn update_task_nonexistent_page_returns_404() {
    let (server, _tmp) = setup_server();

    let res = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "nonexistent.md",
            "span_start": 0,
            "status": "done"
        }))
        .await;
    res.assert_status(axum::http::StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn list_tasks_pagination() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/many-tasks.md")
        .json(&serde_json::json!({
            "title": "Many Tasks",
            "body": "- [ ] Task 1\n- [ ] Task 2\n- [ ] Task 3\n- [ ] Task 4\n- [ ] Task 5\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    // Get first 2
    let res = server.get("/api/vault/tasks?limit=2&offset=0").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2);
    assert_eq!(body["total"], 5);

    // Get next 2
    let res = server.get("/api/vault/tasks?limit=2&offset=2").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2);
    assert_eq!(body["total"], 5);

    // Get last 1
    let res = server.get("/api/vault/tasks?limit=2&offset=4").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(body["total"], 5);
}

#[tokio::test]
async fn filter_tasks_comma_separated_status() {
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/multi-status.md")
        .json(&serde_json::json!({
            "title": "Multi Status",
            "body": "- [ ] Todo task\n- [x] Done task\n- [-] Cancelled task\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    // Filter by todo,cancelled
    let res = server.get("/api/vault/tasks?status=todo,cancelled").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2, "expected todo + cancelled, got: {tasks:?}");
    let statuses: Vec<&str> = tasks
        .iter()
        .map(|t| t["status"].as_str().unwrap())
        .collect();
    assert!(statuses.contains(&"todo"));
    assert!(statuses.contains(&"cancelled"));
}

#[tokio::test]
async fn concurrent_status_updates_on_one_page_preserve_both_tasks() {
    let (server, _tmp) = setup_server();
    server
        .post("/api/vault/pages/concurrent-status.md")
        .json(&serde_json::json!({
            "title": "Concurrent",
            "body": "- [ ] First\n- [ ] Second\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let tasks: serde_json::Value = server
        .get("/api/vault/tasks?page=concurrent-status.md")
        .await
        .json();
    let spans: Vec<i64> = tasks["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|task| task["span_start"].as_i64().unwrap())
        .collect();

    let first = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "concurrent-status.md",
            "span_start": spans[0],
            "status": "done"
        }));
    let second = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "concurrent-status.md",
            "span_start": spans[1],
            "status": "cancelled"
        }));
    let (first, second) = tokio::join!(first, second);
    assert!(
        first.status_code().is_success() || first.status_code() == axum::http::StatusCode::CONFLICT
    );
    assert!(
        second.status_code().is_success()
            || second.status_code() == axum::http::StatusCode::CONFLICT
    );

    let page: serde_json::Value = server
        .get("/api/vault/pages/concurrent-status.md")
        .await
        .json();
    let body = page["body"].as_str().unwrap();
    if first.status_code().is_success() {
        assert!(body.contains("- [x] First"), "{body}");
    }
    if second.status_code().is_success() {
        assert!(body.contains("- [-] Second"), "{body}");
    }
}

#[tokio::test]
async fn update_task_status_handles_multibyte_task_text() {
    // Regression: the checkbox search region was sliced at `span_start + 20`
    // bytes. "- [ ] " plus twelve ASCII characters puts a four-byte character
    // across that offset, so the slice landed mid-character and panicked.
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/multibyte-task.md")
        .json(&serde_json::json!({
            "title": "Multibyte Task",
            "body": "- [ ] abcdefghijkl\u{1F570} wind the clepsydra\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server.get("/api/vault/tasks?page=multibyte-task.md").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let tasks = body["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    let span_start = tasks[0]["span_start"].as_i64().unwrap();

    let res = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "multibyte-task.md",
            "span_start": span_start,
            "status": "done"
        }))
        .await;
    res.assert_status_ok();

    let page_res = server.get("/api/vault/pages/multibyte-task.md").await;
    page_res.assert_status_ok();
    let page_body: serde_json::Value = page_res.json();
    let body_text = page_body["body"].as_str().unwrap();
    assert!(
        body_text.contains("[x]"),
        "expected [x] in body after marking done, got: {body_text}"
    );
    assert!(
        body_text.contains('\u{1F570}'),
        "task text should be preserved, got: {body_text}"
    );
}

#[tokio::test]
async fn update_task_status_rejects_span_inside_a_character() {
    // A `span_start` that is in range but not on a character boundary must be
    // rejected, not slice the body mid-character.
    let (server, _tmp) = setup_server();

    server
        .post("/api/vault/pages/boundary-task.md")
        .json(&serde_json::json!({
            "title": "Boundary Task",
            "body": "- [ ] abcdefghijkl\u{1F570} wind the clepsydra\n"
        }))
        .await
        .assert_status(axum::http::StatusCode::CREATED);

    let res = server.get("/api/vault/tasks?page=boundary-task.md").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    let span_start = body["tasks"][0]["span_start"].as_i64().unwrap();

    // +19 lands on a continuation byte of the four-byte character at +18.
    let res = server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "boundary-task.md",
            "span_start": span_start + 19,
            "status": "done"
        }))
        .await;
    res.assert_status(axum::http::StatusCode::BAD_REQUEST);
}

/// A Todo nested under another line carries that line's text, so a row torn
/// out of its page by the agenda's own ordering still says what it sits under.
/// The parent is the nearest preceding block at a shallower depth — the rule
/// `vault::block::assign_parents_and_order` uses — whether or not that block is
/// itself a Todo.
#[tokio::test]
async fn task_rows_name_the_line_they_are_nested_under() {
    let (server, _tmp) = setup_server_with_seed(|root| {
        std::fs::write(
            root.join("plan.md"),
            "---\nid: 01951234-0000-7000-8000-ccc000000001\ntitle: Plan\n---\n\n\
             - Ship the release\n  - [ ] Cut the tag\n    - [ ] Sign the tarball\n\
             - [ ] Standalone chore\n",
        )
        .unwrap();
    });

    let response = server.get("/api/vault/tasks?status=todo").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    let tasks = body["tasks"].as_array().expect("task rows");

    let row = |content: &str| {
        tasks
            .iter()
            .find(|t| t["content"].as_str() == Some(content))
            .unwrap_or_else(|| panic!("expected a row for {content}"))
            .clone()
    };

    // A plain bullet is a legitimate parent: most nesting hangs off one.
    assert_eq!(
        row("Cut the tag")["parent_content"].as_str(),
        Some("Ship the release"),
    );
    // Todo under Todo.
    assert_eq!(
        row("Sign the tarball")["parent_content"].as_str(),
        Some("Cut the tag"),
    );
    // A top-level Todo has nothing above it, and says so with null.
    assert!(
        row("Standalone chore")["parent_content"].is_null(),
        "a top-level Todo has no parent line"
    );
}

const TOGGLE_FRONT: &str = "+++\nid = \"01951234-0000-7000-8000-ccc000000002\"\ntitle = \"Toggle\"\ncreated_at = 2026-01-01T00:00:00Z\nupdated_at = 2026-01-01T00:00:00Z\n+++\n";

fn setup_toggle_page(body: &'static str) -> (TestServer, TempDir) {
    setup_server_with_seed(move |root| {
        std::fs::write(root.join("toggle.md"), format!("{TOGGLE_FRONT}{body}")).unwrap();
    })
}

async fn toggle_status(server: &TestServer, span_start: usize, status: &str) -> StatusCode {
    server
        .put("/api/vault/tasks/status")
        .json(&serde_json::json!({
            "page_path": "toggle.md",
            "span_start": span_start,
            "status": status,
        }))
        .await
        .status_code()
}

fn toggle_page_body(tmp: &TempDir) -> String {
    let content = std::fs::read_to_string(tmp.path().join("vault/toggle.md")).unwrap();
    content
        .strip_prefix(TOGGLE_FRONT)
        .unwrap_or_else(|| panic!("frontmatter changed: {content:?}"))
        .to_string()
}

#[tokio::test]
async fn update_task_status_checks_the_callers_snapshot_before_writing() {
    let body = "- [ ] Buy hops [due:: 2026-12-01]\n";
    let (server, tmp) = setup_toggle_page(body);
    for (expected_content, expected_status, outcome) in [
        (Some("Bottle the stout"), None, StatusCode::CONFLICT),
        (None, Some("cancelled"), StatusCode::CONFLICT),
        (Some("Buy hops"), Some("todo"), StatusCode::OK),
    ] {
        server
            .put("/api/vault/tasks/status")
            .json(&serde_json::json!({
                "page_path": "toggle.md", "span_start": 0, "status": "done",
                "expected_content": expected_content, "expected_status": expected_status
            }))
            .await
            .assert_status(outcome);
        if outcome == StatusCode::CONFLICT {
            assert_eq!(toggle_page_body(&tmp), body);
        }
    }
    assert_eq!(
        toggle_page_body(&tmp),
        "- [x] Buy hops [due:: 2026-12-01]\n"
    );
}

/// Regression: the handler searched a 20-byte window from the item start for
/// `[ ]`, then `[x]`, `[X]`, `[-]`, so a short done or cancelled task lost the
/// edit to any other marker in that window.
#[tokio::test]
async fn update_task_status_edits_only_the_addressed_task_marker() {
    for (body, span_start, status, expected) in [
        // The next sibling's `[ ]` used to win.
        (
            "- [x] milk\n- [ ] eggs\n",
            0,
            "cancelled",
            "- [-] milk\n- [ ] eggs\n",
        ),
        (
            "- [x] milk\n- [ ] eggs\n",
            0,
            "todo",
            "- [ ] milk\n- [ ] eggs\n",
        ),
        (
            "- [X] milk\n- [x] eggs\n",
            0,
            "todo",
            "- [ ] milk\n- [x] eggs\n",
        ),
        // A nested child's marker.
        (
            "- [x] a\n  - [ ] child\n",
            0,
            "cancelled",
            "- [-] a\n  - [ ] child\n",
        ),
        // Marker-like text inside the task, code span included.
        ("- [-] a `[x]`\n", 0, "todo", "- [ ] a `[x]`\n"),
        ("- [x] see [ ] box\n", 0, "cancelled", "- [-] see [ ] box\n"),
        // Other list markers, wide gaps, blockquotes, CRLF.
        (
            "1. [x] a\n2. [ ] b\n",
            0,
            "cancelled",
            "1. [-] a\n2. [ ] b\n",
        ),
        ("* [x] a\n+ [ ] b\n", 0, "todo", "* [ ] a\n+ [ ] b\n"),
        ("-   [x] a\n- [ ] b\n", 0, "todo", "-   [ ] a\n- [ ] b\n"),
        (
            "> - [-] q\n> - [ ] r\n",
            2,
            "done",
            "> - [x] q\n> - [ ] r\n",
        ),
        (
            "- [x] a\r\n- [ ] b\r\n",
            0,
            "todo",
            "- [ ] a\r\n- [ ] b\r\n",
        ),
        // The second task, addressed at its own offset.
        ("- [ ] a\n- [x] b\n", 8, "cancelled", "- [ ] a\n- [-] b\n"),
    ] {
        let (server, tmp) = setup_toggle_page(body);
        let code = toggle_status(&server, span_start, status).await;
        assert_eq!(code, StatusCode::OK, "body: {body:?}");
        assert_eq!(toggle_page_body(&tmp), expected, "body: {body:?}");
    }
}

/// Regression: an offset that is not the start of a task rewrote a checkbox
/// found within 20 bytes and then answered 404. A refused request must not
/// write.
#[tokio::test]
async fn update_task_status_refuses_an_offset_that_is_not_a_task_without_writing() {
    for (body, span_start) in [
        // A paragraph before a task.
        ("intro\n\n- [ ] task\n", 0),
        // A plain list item before a task.
        ("- plain\n- [ ] task\n", 0),
        // Task-like text inside a fenced code block: the fence, then the line.
        ("```\n- [ ] in code\n```\n", 0),
        ("```\n- [ ] in code\n```\n", 4),
        // The middle of a task line, and the task's own marker.
        ("- [ ] task\n- [ ] next\n", 1),
        ("- [ ] task\n- [ ] next\n", 2),
        // The text of a loose task (where a paragraph starts), not the item.
        ("- [x] a\n\n- [ ] b\n", 6),
        // The end of the body.
        ("- [ ] task\n", 11),
    ] {
        let (server, tmp) = setup_toggle_page(body);
        let code = toggle_status(&server, span_start, "done").await;
        assert_eq!(
            code,
            StatusCode::CONFLICT,
            "body: {body:?} span_start: {span_start}"
        );
        assert_eq!(
            toggle_page_body(&tmp),
            body,
            "body: {body:?} span_start: {span_start}"
        );
    }
}
