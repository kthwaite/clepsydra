mod support;

use axum::http::StatusCode;
use serde_json::{Value, json};
use support::ApiFixture;
use wiremock::MockServer;

#[tokio::test]
async fn bookmark_is_an_editable_reference_even_when_archiving_is_disabled() {
    let target = MockServer::start().await;
    let url = format!("{}/reading?q=two%20clocks#diagram", target.uri());
    let f = ApiFixture::builder()
        .configure(|root| {
            std::fs::write(
                root.join(".clepsydra/config.toml"),
                "[archive]\nenabled = false\n",
            )
            .unwrap();
        })
        .build();
    let saved = f.server.post("/api/vault/bookmarks").json(&json!({"url":url, "title":"Two clocks", "annotation":"Compare **both** dials.", "tags":["reading"]})).await;
    saved.assert_status(StatusCode::CREATED);
    let page: Value = saved.json();
    let path = page["path"].as_str().unwrap();
    assert!(path.starts_with("bookmarks/"));
    assert_eq!(page["kind"], "BOOKMARK");
    assert_eq!(page["readonly"], false);
    assert_eq!(page["meta"]["title"], "Two clocks");
    assert_eq!(page["meta"]["tags"], json!(["reading"]));
    let link = format!("```bookmark\n{url}\n```\n\n");
    assert_eq!(
        page["body"].as_str().unwrap().trim_end(),
        format!("{link}Compare **both** dials.")
    );
    let route = format!("/api/vault/pages/{path}");
    f.server.put(&route).json(&json!({"expected_revision":page["revision"],"body":format!("{link}Check the escapement.")})).await.assert_status_ok();
    let reopened: Value = f.server.get(&route).await.json();
    assert!(
        reopened["body"]
            .as_str()
            .unwrap()
            .contains("Check the escapement.")
    );
    let archived: Value = f.server.get("/api/vault/pages?kind=ARCHIVE").await.json();
    assert_eq!(archived["total"], 0);
    assert!(target.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn refuses_non_web_targets_credentials_and_injected_lines_without_creating_a_page() {
    let f = ApiFixture::builder().build();
    for url in [
        "",
        "about:blank",
        "/relative",
        "javascript:alert(1)",
        "file:///tmp/source",
        "https:/broken",
        "https:/broken?source=https://actual.example",
        "https://example.org/\u{feff}text",
        "https://name:secret@example.org/",
        "https://example.org/\n```",
        "http://exa mple.org/",
    ] {
        f.server
            .post("/api/vault/bookmarks")
            .json(&json!({"url":url}))
            .await
            .assert_status_bad_request();
    }
    let listed: Value = f.server.get("/api/vault/pages?kind=BOOKMARK").await.json();
    assert_eq!(listed["total"], 0);
}

#[tokio::test]
async fn blank_bookmark_folios_start_with_an_editable_source_block_but_keep_authored_bodies() {
    let f = ApiFixture::builder().build();
    for (name, body, expected) in [
        ("new", "", "```bookmark\n```"),
        ("written", "Keep this paragraph.", "Keep this paragraph."),
    ] {
        let response = f
            .server
            .post(&format!("/api/vault/pages/bookmarks/{name}.md"))
            .json(&json!({"kind":"BOOKMARK", "title":name,"body":body}))
            .await;
        response.assert_status(StatusCode::CREATED);
        assert_eq!(
            response.json::<Value>()["body"]
                .as_str()
                .unwrap()
                .trim_end(),
            expected
        );
    }
}
