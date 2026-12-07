//! A bookmark stores a reference and the author's notes. No archive store or HTTP client is involved.
use std::sync::Arc;

use axum::{Json, extract::State, response::Response};
use serde::Deserialize;
use url::Url;
use utoipa::ToSchema;

use super::{AppState, error::ApiError, pages::publish_page};
use crate::vault::{
    block_id::generate_short_id, kind::Kind, mutation_coordinator::CreatePageCommand,
    new_note::build_projected_note_path, page::PageMeta,
};

pub(super) const EMPTY_BLOCK: &str = "```bookmark\n```\n";

#[derive(Deserialize, ToSchema)]
pub struct CreateBookmarkRequest {
    /// An absolute HTTP(S) URL. Its query and fragment are retained verbatim.
    pub url: String,
    pub title: Option<String>,
    pub annotation: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[utoipa::path(post, path = "/bookmarks", context_path = "/api/vault", tag = "Pages", operation_id = "create_bookmark",
    request_body = CreateBookmarkRequest,
    responses((status = 201, description = "Bookmark Folio created", body = super::pages::PageDetailResponse),
              (status = 400, description = "Invalid bookmark URL", body = ApiError),
              (status = 409, description = "Page path collision", body = ApiError),
              (status = 500, description = "Could not publish bookmark", body = ApiError)))]
pub async fn create(
    State(state): State<Arc<AppState>>,
    Json(request): Json<CreateBookmarkRequest>,
) -> Result<Response, ApiError> {
    let source = &request.url;
    // The WHATWG parser repairs missing authorities, whitespace and backslashes.
    // Require an explicit web origin and an unambiguous, single-line fence value.
    let invalid = || {
        ApiError::bad_request(
            "bookmark URL must be an absolute HTTP(S) URL without credentials, whitespace or control characters",
        )
    };
    let (scheme, rest) = source.split_once("://").ok_or_else(invalid)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || authority.is_empty()
        || authority.contains('@')
        || source
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '\\' | '\u{feff}'))
    {
        return Err(invalid());
    }
    let parsed = Url::parse(source).map_err(|_| invalid())?;
    let host = parsed.host_str().ok_or_else(invalid)?;
    let title = request
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(host);
    let now = state.clock.now();
    let path = build_projected_note_path(title, now, Kind::Bookmark, None, &generate_short_id())
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let mut meta = PageMeta::new();
    meta.kind = Some(Kind::Bookmark);
    meta.title = Some(title.into());
    meta.tags = request.tags;
    meta.created_at = Some(now);
    meta.updated_at = Some(now);
    let mut body = format!("```bookmark\n{source}\n```\n");
    if let Some(notes) = request.annotation.filter(|s| !s.trim().is_empty()) {
        body.push('\n');
        body.push_str(&notes);
    }
    publish_page(&state, CreatePageCommand { path, meta, body }).await
}
