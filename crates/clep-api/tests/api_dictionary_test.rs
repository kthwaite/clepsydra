use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use axum_test::TestServer;
use clep_api::{build_app_state, build_router};
use clep_config::DictionarySettings;
use clep_dictionary::DictionaryRuntime;

fn write_stardict_fixture(dir: &std::path::Path) {
    std::fs::create_dir_all(dir).unwrap();
    let mut dict_bytes = Vec::new();
    let mut idx_bytes = Vec::new();
    for (word, def) in [
        (
            "Apricity",
            "Apricity, n. Etym: [L. apricitas.] 1. The warmth of the sun in winter, a genial and cheering mildness of weather.\n2. (Poet.) Bright winter sunshine felt upon sheltered stone.\n\"Sweet apricity of December noons.\" --Cockeram.\n[1913 Webster]",
        ),
        (
            "Halcyon",
            "Halcyon, n. Etym: [L., fr. Gr. kingfisher.] 1. (Poet.) A fabled bird supposed to breed in a nest floating on the sea at the winter solstice and charm the wind and waves.\n\"And birds of calm sit brooding on the charmed wave.\" --Milton.\n[1913 Webster]",
        ),
    ] {
        let offset = dict_bytes.len() as u32;
        dict_bytes.extend_from_slice(def.as_bytes());
        let size = (dict_bytes.len() as u32) - offset;
        idx_bytes.extend_from_slice(word.as_bytes());
        idx_bytes.push(0);
        idx_bytes.extend_from_slice(&offset.to_be_bytes());
        idx_bytes.extend_from_slice(&size.to_be_bytes());
    }
    std::fs::write(
        dir.join("web1913.ifo"),
        format!(
            "StarDict's dict ifo file\nversion=2.4.2\nwordcount=2\nidxfilesize={}\nbookname=Webster's 1913\nsametypesequence=m\n",
            idx_bytes.len()
        ),
    )
    .unwrap();
    std::fs::write(dir.join("web1913.idx"), &idx_bytes).unwrap();
    std::fs::write(dir.join("web1913.dict"), &dict_bytes).unwrap();
}

#[tokio::test]
async fn dictionary_endpoints_report_not_installed_and_503_before_install() {
    let tmp = tempfile::tempdir().unwrap();
    let state = build_app_state(tmp.path()).await.unwrap();
    let app = build_router(state, 1024 * 1024, Default::default(), true, None);
    let server = TestServer::new(app).unwrap();

    let status = server.get("/api/dictionary/status").await;
    status.assert_status_ok();
    status.assert_header("cache-control", "no-store");
    let body: serde_json::Value = status.json();
    assert_eq!(body["state"], "not_installed");

    for path in [
        "/api/dictionary/wotd?date=2026-12-01",
        "/api/dictionary/random",
        "/api/dictionary/entries/Halcyon",
        "/api/dictionary/search?q=halcyon",
        "/api/dictionary/browse?letter=A",
    ] {
        let resp = server.get(path).await;
        resp.assert_status(StatusCode::SERVICE_UNAVAILABLE);
        let err_json: serde_json::Value = resp.json();
        assert_eq!(err_json["detail"]["code"], "not_installed");
    }
}

#[tokio::test]
async fn dictionary_endpoints_serve_wotd_lookup_search_and_browse_when_installed() {
    let tmp = tempfile::tempdir().unwrap();
    let dict_src = tmp.path().join("stardict");
    write_stardict_fixture(&dict_src);

    let db_path = tmp.path().join("web1913.db");
    let settings = DictionarySettings {
        db_path: Some(db_path),
        source_path: Some(dict_src),
        source_url: None,
        wotd_seed: Some(7),
    };
    clep_dictionary::install::install_sync(&settings, None, |_, _| {}).unwrap();

    let mut state = build_app_state(tmp.path()).await.unwrap();
    Arc::get_mut(&mut state).unwrap().dictionary = Arc::new(DictionaryRuntime::open(&settings));
    let app = build_router(state, 1024 * 1024, Default::default(), true, None);
    let server = TestServer::new(app).unwrap();

    let status: serde_json::Value = server.get("/api/dictionary/status").await.json();
    assert_eq!(status["state"], "ready");
    assert_eq!(status["word_count"], 2);

    let wotd = server.get("/api/dictionary/wotd?date=2026-12-01").await;
    wotd.assert_status_ok();
    let wotd_json: serde_json::Value = wotd.json();
    assert_eq!(wotd_json["date"], "2026-12-01");
    assert!(wotd_json["entry"]["headword"].is_string());

    let default_wotd = server.get("/api/dictionary/wotd").await;
    default_wotd.assert_status_ok();

    let bad_date = server.get("/api/dictionary/wotd?date=not-a-date").await;
    bad_date.assert_status_bad_request();

    let signed_year = server.get("/api/dictionary/wotd?date=%2B202-01-01").await;
    signed_year.assert_status_bad_request();

    let random = server.get("/api/dictionary/random").await;
    random.assert_status_ok();
    random.assert_header("cache-control", "no-store");
    let random_json: serde_json::Value = random.json();
    assert!(random_json["entry"]["headword"].is_string());

    let entry = server.get("/api/dictionary/entries/Halcyon").await;
    entry.assert_status_ok();
    let entry_json: serde_json::Value = entry.json();
    assert_eq!(entry_json["matched_via"], "exact");
    assert_eq!(entry_json["entry"]["headword"], "Halcyon");

    let miss = server.get("/api/dictionary/entries/Halcy").await;
    miss.assert_status_not_found();
    let miss_json: serde_json::Value = miss.json();
    assert_eq!(miss_json["detail"]["code"], "entry_not_found");
    assert_eq!(miss_json["detail"]["word"], "Halcy");
    assert!(
        miss_json["detail"]["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "Halcyon")
    );

    let search = server
        .get("/api/dictionary/search?q=kingfisher&mode=fulltext")
        .await;
    search.assert_status_ok();
    let search_json: serde_json::Value = search.json();
    assert_eq!(search_json["items"][0]["headword"], "Halcyon");

    let browse = server.get("/api/dictionary/browse?letter=A&limit=10").await;
    browse.assert_status_ok();
    let browse_json: serde_json::Value = browse.json();
    assert_eq!(browse_json["items"][0]["headword"], "Apricity");
}

async fn wait_for_ready_status(server: &TestServer, context: &str) {
    for _ in 0..100 {
        let status: serde_json::Value = server.get("/api/dictionary/status").await.json();
        if status["state"] == "ready" {
            assert_eq!(status["word_count"], 2);
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("dictionary install did not settle to ready ({context})");
}

#[tokio::test]
async fn dictionary_install_endpoint_checks_cross_site_and_returns_202_then_200() {
    let tmp = tempfile::tempdir().unwrap();
    let dict_src = tmp.path().join("stardict");
    write_stardict_fixture(&dict_src);

    let db_path = tmp.path().join("web1913.db");
    let settings = DictionarySettings {
        db_path: Some(db_path),
        source_path: Some(dict_src),
        source_url: None,
        wotd_seed: Some(7),
    };

    let mut state = build_app_state(tmp.path()).await.unwrap();
    Arc::get_mut(&mut state).unwrap().dictionary = Arc::new(DictionaryRuntime::open(&settings));
    let app = build_router(state, 1024 * 1024, Default::default(), true, None);
    let server = TestServer::new(app).unwrap();

    server
        .post("/api/dictionary/install")
        .add_header("sec-fetch-site", "cross-site")
        .json(&serde_json::json!({}))
        .await
        .assert_status_forbidden();

    server
        .post("/api/dictionary/install")
        .content_type("application/x-www-form-urlencoded")
        .text("force=true")
        .await
        .assert_status(StatusCode::UNSUPPORTED_MEDIA_TYPE);

    let accepted = server
        .post("/api/dictionary/install")
        .json(&serde_json::json!({}))
        .await;
    accepted.assert_status(StatusCode::ACCEPTED);
    let accepted_json: serde_json::Value = accepted.json();
    assert_eq!(accepted_json["state"], "installing");

    wait_for_ready_status(&server, "initial install").await;

    let already_ready = server
        .post("/api/dictionary/install")
        .json(&serde_json::json!({}))
        .await;
    already_ready.assert_status_ok();
    let ready_json: serde_json::Value = already_ready.json();
    assert_eq!(ready_json["state"], "ready");

    let forced = server
        .post("/api/dictionary/install")
        .json(&serde_json::json!({ "force": true }))
        .await;
    forced.assert_status(StatusCode::ACCEPTED);

    wait_for_ready_status(&server, "forced install before tempdir drop").await;
}
