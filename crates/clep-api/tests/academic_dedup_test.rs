/// Tests for the dedup early-return paths of `import_doi` and `import_isbn_handler`.
///
/// Both handlers check whether a matching work already exists (by DOI or ISBN)
/// before attempting any network fetch.  When the work IS found, the handler
/// returns `200 OK` with `{ "status": "skipped" }` and never calls
/// `fetch_doi` / `fetch_isbn`.  These tests exercise that path entirely
/// in-process — no real network is used.
use std::sync::Arc;

use axum::Router;
use axum::http::StatusCode;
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

fn setup_server() -> (TestServer, TempDir) {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("vault");
    init_vault(&root).unwrap();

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

/// `import_doi` returns 200 "skipped" (without hitting the network) when a
/// work with the same DOI already exists in the vault.
#[tokio::test]
async fn import_doi_skips_when_work_already_exists() {
    let (server, _tmp) = setup_server();
    let doi = "10.1234/abcd";

    // 1. Create a work that carries the DOI in its external_ids.
    let create_res = server
        .post("/api/vault/academic/works")
        .json(&serde_json::json!({
            "work_type": "paper",
            "title": "A Study of Things",
            "external_ids": { "doi": doi }
        }))
        .await;
    create_res.assert_status(StatusCode::CREATED);
    let created: serde_json::Value = create_res.json();
    let existing_path = created["path"].as_str().expect("path in response");

    // 2. POST /import/doi with the same DOI — dedup should short-circuit.
    let import_res = server
        .post("/api/vault/academic/import/doi")
        .json(&serde_json::json!({ "doi": doi }))
        .await;

    // 3. Assert 200 OK and status == "skipped".
    import_res.assert_status(StatusCode::OK);
    let body: serde_json::Value = import_res.json();
    assert_eq!(
        body["status"].as_str(),
        Some("skipped"),
        "expected status=skipped, got: {body}"
    );
    // page_path should point back to the work we just created.
    assert_eq!(
        body["page_path"].as_str(),
        Some(existing_path),
        "page_path should be the existing work path, got: {body}"
    );
}

/// `import_isbn_handler` returns 200 "skipped" (without hitting the network)
/// when a work with the same ISBN already exists in the vault.
#[tokio::test]
async fn import_isbn_skips_when_work_already_exists() {
    let (server, _tmp) = setup_server();
    let isbn = "9780262011532";

    // 1. Create a work that carries the ISBN in its external_ids.
    let create_res = server
        .post("/api/vault/academic/works")
        .json(&serde_json::json!({
            "work_type": "book",
            "title": "Structure and Interpretation of Computer Programs",
            "external_ids": { "isbn": isbn }
        }))
        .await;
    create_res.assert_status(StatusCode::CREATED);
    let created: serde_json::Value = create_res.json();
    let existing_path = created["path"].as_str().expect("path in response");

    // 2. POST /import/isbn with the equivalent separated ISBN-10 — canonical
    // dedup should short-circuit before any Open Library request.
    let import_res = server
        .post("/api/vault/academic/import/isbn")
        .json(&serde_json::json!({ "isbn": "0-262-01153-0" }))
        .await;

    // 3. Assert 200 OK and status == "skipped".
    import_res.assert_status(StatusCode::OK);
    let body: serde_json::Value = import_res.json();
    assert_eq!(
        body["status"].as_str(),
        Some("skipped"),
        "expected status=skipped, got: {body}"
    );
    // page_path should point back to the work we just created.
    assert_eq!(
        body["page_path"].as_str(),
        Some(existing_path),
        "page_path should be the existing work path, got: {body}"
    );
}

#[tokio::test]
async fn import_isbn_rejects_invalid_input_before_lookup() {
    let (server, _tmp) = setup_server();

    let response = server
        .post("/api/vault/academic/import/isbn")
        .json(&serde_json::json!({ "isbn": "not-an-isbn" }))
        .await;

    response.assert_status(StatusCode::BAD_REQUEST);
    let body: serde_json::Value = response.json();
    assert_eq!(
        body["error"].as_str(),
        Some("ISBN must contain 10 or 13 characters")
    );
}
