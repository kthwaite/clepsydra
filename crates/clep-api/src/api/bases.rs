//! Base registry and view-evaluation endpoints.
//!
//! The registry is loaded from `bases/*.base.toml` per request — the files
//! are few and small, and this keeps the API in lockstep with the on-disk
//! truth without cache-invalidation machinery. The view endpoint is sugar
//! over the query engine: one evaluator, two entry points (see
//! `api::query` for the generic endpoint).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::AppState;
use super::error::ApiError;
use super::query::redact_conversation_columns;
use crate::api::events::SyncNotification;
use crate::vault::base::{
    BaseDefinition, BaseDiagnostic, BaseDiagnosticSeverity, BaseFile, BaseRegistry, Filter,
    PreviewFieldDefinition, PropertyDefinition, SortDir, SortKey, ViewDefinition,
    validate_definition,
};
use crate::vault::base_document::ViewOrigin;
use crate::vault::base_document::{self, BaseDocumentError, StoredBase};
use crate::vault::base_embed::{
    EmbedOverrides, EmbedValidationDiagnostic, GroupOverride, composed_query_spec, group_override,
    validate_embed_overrides, validate_embed_window,
};
use crate::vault::base_member::{
    BaseMemberCapability, BaseMemberDiagnostic, BaseMemberScope, composed_member_capability,
    creation_capabilities,
};
use crate::vault::query::{GroupRowLimit, QueryContext, QueryOutput, QuerySpec, evaluate};

/// One entry in the registry listing.
#[derive(Debug, Serialize, ToSchema)]
pub struct BaseSummary {
    pub slug: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub views: Vec<String>,
    pub diagnostic_count: usize,
    pub match_count: Option<u32>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseListResponse {
    pub bases: Vec<BaseSummary>,
    /// Diagnostics for files that failed to parse entirely (their slug never
    /// reaches the `bases` list).
    pub diagnostics: Vec<BaseDiagnostic>,
}

/// One declared Base property in canonical file order.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BasePropertyEntry {
    pub key: String,
    pub definition: PropertyDefinition,
}

/// API representation of a Base file. Property order is explicit on the wire.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BaseFilePayload {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hide_member_properties: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<Filter>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preview: Vec<PreviewFieldDefinition>,
    #[serde(default)]
    pub properties: Vec<BasePropertyEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub views: Vec<ViewDefinition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub templates: Vec<clep_bases::base::RowTemplate>,
}

impl From<BaseFile> for BaseFilePayload {
    fn from(file: BaseFile) -> Self {
        Self {
            name: file.name,
            description: file.description,
            hide_member_properties: file.hide_member_properties,
            title_template: file.title_template,
            filter: file.filter,
            preview: file.preview,
            properties: file
                .properties
                .into_iter()
                .map(|(key, definition)| BasePropertyEntry { key, definition })
                .collect(),
            views: file.views,
            templates: file.templates,
        }
    }
}

impl From<BaseFilePayload> for BaseFile {
    fn from(payload: BaseFilePayload) -> Self {
        Self {
            name: payload.name,
            description: payload.description,
            hide_member_properties: payload.hide_member_properties,
            title_template: payload.title_template,
            filter: payload.filter,
            preview: payload.preview,
            properties: payload
                .properties
                .into_iter()
                .map(|entry| (entry.key, entry.definition))
                .collect(),
            views: payload.views,
            templates: payload.templates,
        }
    }
}

/// Parsed Base definition represented through the ordered API payload.
#[derive(Debug, Serialize, ToSchema)]
pub struct BaseDefinitionPayload {
    pub slug: String,
    #[serde(flatten)]
    pub file: BaseFilePayload,
}

impl From<BaseDefinition> for BaseDefinitionPayload {
    fn from(definition: BaseDefinition) -> Self {
        Self {
            slug: definition.slug,
            file: definition.file.into(),
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseDetailResponse {
    #[serde(flatten)]
    pub definition: BaseDefinitionPayload,
    pub diagnostics: Vec<BaseDiagnostic>,
    pub revision: String,
    pub member_creation: Vec<BaseMemberCapability>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct CreateBaseRequest {
    pub slug: String,
    pub definition: BaseFilePayload,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateBaseRequest {
    pub expected_revision: String,
    pub definition: BaseFilePayload,
    pub view_origins: Vec<ViewOrigin>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct DeleteBaseRequest {
    pub expected_revision: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseMutationResponse {
    #[serde(flatten)]
    pub definition: BaseDefinitionPayload,
    pub diagnostics: Vec<BaseDiagnostic>,
    pub revision: String,
}

impl From<StoredBase> for BaseMutationResponse {
    fn from(stored: StoredBase) -> Self {
        Self {
            definition: stored.definition.into(),
            diagnostics: stored.diagnostics,
            revision: stored.revision,
        }
    }
}

/// Ephemeral per-request view overrides.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ViewParams {
    pub limit: Option<u32>,
    pub offset: Option<u32>,
    /// Override the view's sort with a single field for this request.
    pub sort: Option<String>,
    /// JSON-encoded full sort override; takes precedence over sort/dir.
    pub sort_keys: Option<String>,
    /// Direction for the `sort` override: `asc` (default) or `desc`.
    pub dir: Option<String>,
    /// A JSON-encoded filter AND-ed after the base and view filters.
    pub filter: Option<String>,
    /// Ephemeral search across title and visible text-like fields.
    pub q: Option<String>,
    /// JSON-encoded visible search field list; absent uses view columns.
    pub search_columns: Option<String>,
    /// JSON-encoded projection override, used by full-view export.
    pub columns: Option<String>,
    /// Replace the view's `group_by` for this request; the empty string
    /// evaluates the view flat.
    pub group_by: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BasePreviewRequest {
    pub definition: BaseFilePayload,
    pub view: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BasePreviewResponse {
    pub diagnostics: Vec<BaseDiagnostic>,
    pub output: Option<QueryOutput>,
    pub evaluation_error: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BaseViewEvaluateRequest {
    pub filter: Option<Filter>,
    /// Ephemeral search across title and visible text-like fields.
    pub q: Option<String>,
    /// Visible search fields; absent uses the saved view's columns.
    pub search_columns: Option<Vec<String>>,
    #[schema(max_items = 8)]
    pub sort: Option<Vec<SortKey>>,
    #[schema(minimum = 1, maximum = 200)]
    pub limit: Option<u32>,
    /// Rows to skip before the window. Flat views only.
    #[schema(minimum = 0)]
    pub offset: Option<u32>,
    /// Replace the view's `group_by` for this request; the empty string
    /// evaluates the view flat. Absent keeps the saved grouping.
    pub group_by: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseViewEvaluateResponse {
    pub output: QueryOutput,
    pub revision: String,
    pub member_creation: BaseMemberCapability,
}

struct PreparedEmbeddedEvaluation {
    base: BaseDefinition,
    spec: QuerySpec,
    revision: String,
    member_creation: BaseMemberCapability,
}

fn prepare_embedded_evaluation<L>(
    root: &std::path::Path,
    slug: &str,
    view_name: &str,
    request: BaseViewEvaluateRequest,
    today: chrono::NaiveDate,
    load: L,
) -> Result<PreparedEmbeddedEvaluation, ApiError>
where
    L: FnOnce(&std::path::Path, &str) -> Result<StoredBase, BaseDocumentError>,
{
    let stored = load(root, slug).map_err(embedded_document_error)?;
    let view = stored.definition.view(view_name).cloned().ok_or_else(|| {
        ApiError::not_found(format!("base `{slug}` has no view named `{view_name}`"))
    })?;
    validate_embed_overrides(
        &stored.definition,
        EmbedOverrides {
            filter: request.filter.as_ref(),
            sort: request.sort.as_deref(),
            limit: request.limit,
            group_by: request.group_by.as_deref(),
        },
    )
    .map_err(invalid_embed_query)?;
    let group_by = group_override(request.group_by.as_deref());
    let offset = request.offset.unwrap_or(0);
    validate_embed_window(&view, group_by.as_ref(), offset).map_err(invalid_embed_query)?;

    let member_creation =
        composed_member_capability(&stored.definition, &view, request.filter.as_ref(), today);
    let mut spec = composed_query_spec(
        &stored.definition,
        &view,
        request.filter,
        request.sort,
        request.limit,
        group_by,
    );
    spec.offset = offset;
    spec.q = request.q;
    spec.search_columns = request.search_columns;
    validate_search_columns(spec.search_columns.as_deref())?;

    Ok(PreparedEmbeddedEvaluation {
        base: stored.definition,
        spec,
        revision: stored.revision,
        member_creation,
    })
}

async fn evaluate_embedded_view_with<L, E, F>(
    root: &std::path::Path,
    slug: &str,
    view_name: &str,
    request: BaseViewEvaluateRequest,
    today: chrono::NaiveDate,
    load: L,
    evaluate_prepared: E,
) -> Result<BaseViewEvaluateResponse, ApiError>
where
    L: FnOnce(&std::path::Path, &str) -> Result<StoredBase, BaseDocumentError> + Send,
    E: FnOnce(BaseDefinition, QuerySpec) -> F + Send,
    F: std::future::Future<Output = Result<QueryOutput, ApiError>> + Send,
{
    let PreparedEmbeddedEvaluation {
        base,
        spec,
        revision,
        member_creation,
    } = prepare_embedded_evaluation(root, slug, view_name, request, today, load)?;
    let mut output = evaluate_prepared(base, spec).await?;
    redact_conversation_columns(&mut output);
    Ok(BaseViewEvaluateResponse {
        output,
        revision,
        member_creation,
    })
}

/// For the `POST .../evaluate` embed endpoint, whose wire field is literally
/// named `embed_filter`.
pub(super) fn invalid_embed_query(diagnostics: Vec<EmbedValidationDiagnostic>) -> ApiError {
    ApiError::invalid_embed_query(
        diagnostics
            .into_iter()
            .map(public_embed_diagnostic)
            .collect(),
    )
}

/// For the `GET .../views/{view}` standalone endpoint, whose query parameter
/// is literally named `filter` — the same name `validate_embed_overrides`
/// already seeds `filter_path` with, so it must not be remapped.
pub(super) fn invalid_view_query(diagnostics: Vec<EmbedValidationDiagnostic>) -> ApiError {
    ApiError::invalid_embed_query(
        diagnostics
            .into_iter()
            .map(|diagnostic| public_diagnostic(diagnostic, None))
            .collect(),
    )
}

fn public_embed_diagnostic(diagnostic: EmbedValidationDiagnostic) -> BaseMemberDiagnostic {
    public_diagnostic(diagnostic, Some("embed_filter"))
}

/// Build the public diagnostic shape, optionally remapping a `filter…` path
/// prefix to `remapped_filter_prefix…` (the embed endpoint's own field name).
/// `None` leaves `filter_path` exactly as `validate_embed_overrides` produced
/// it, which is already correct for a caller whose own parameter is `filter`.
fn public_diagnostic(
    diagnostic: EmbedValidationDiagnostic,
    remapped_filter_prefix: Option<&str>,
) -> BaseMemberDiagnostic {
    let filter_path = diagnostic
        .filter_path
        .map(|path| match remapped_filter_prefix {
            Some(replacement) => path
                .strip_prefix("filter")
                .map_or(path.clone(), |suffix| format!("{replacement}{suffix}")),
            None => path,
        });
    BaseMemberDiagnostic {
        scope: BaseMemberScope::Embed,
        field: diagnostic.field,
        filter_path,
        message: diagnostic.message,
    }
}

fn embedded_document_error(error: BaseDocumentError) -> ApiError {
    match error {
        BaseDocumentError::InvalidSlug(_) => ApiError::bad_request("invalid base reference"),
        BaseDocumentError::NotFound(slug) => {
            ApiError::not_found(format!("no base with slug `{slug}`"))
        }
        error @ (BaseDocumentError::UnsupportedDocument(_)
        | BaseDocumentError::InvalidDefinition(_)) => {
            tracing::warn!(error = ?error, error_display = %error, "Base definition unavailable");
            ApiError::conflict("base definition is unavailable")
        }
        error @ (BaseDocumentError::Io(_)
        | BaseDocumentError::PublishedButNotDurable(_)
        | BaseDocumentError::AlreadyExists(_)
        | BaseDocumentError::Conflict { .. }) => internal_evaluation_error(error),
    }
}

fn internal_evaluation_error(error: impl std::fmt::Debug + std::fmt::Display) -> ApiError {
    tracing::error!(error = ?error, error_display = %error, "Base view evaluation failed");
    ApiError::internal("base evaluation failed")
}

#[allow(clippy::too_many_arguments)]
fn query_spec(
    base: &BaseDefinition,
    view: Option<&ViewDefinition>,
    limit: Option<u32>,
    offset: u32,
    sort_override: Option<&str>,
    sort_dir: Option<&str>,
    filter: Option<Filter>,
    group_by: Option<GroupOverride>,
) -> QuerySpec {
    let sort = sort_override.map(|field| {
        vec![SortKey {
            field: field.to_owned(),
            dir: match sort_dir {
                Some("desc") => SortDir::Desc,
                _ => SortDir::Asc,
            },
        }]
    });

    match view {
        Some(view) => {
            let mut spec = composed_query_spec(base, view, filter, sort, limit, group_by);
            spec.offset = offset;
            spec.group_row_limit = GroupRowLimit::Default;
            spec
        }
        None => {
            let filter = match (base.file.filter.clone(), filter) {
                (Some(base_filter), Some(filter)) => Some(Filter::All(vec![base_filter, filter])),
                (Some(filter), None) | (None, Some(filter)) => Some(filter),
                (None, None) => None,
            };
            QuerySpec {
                filter,
                sort: sort.unwrap_or_default(),
                group_by: match group_by {
                    Some(GroupOverride::Flat) => None,
                    Some(GroupOverride::By(field)) => Some(field),
                    None => None,
                },
                limit,
                offset,
                group_row_limit: GroupRowLimit::Default,
                ..Default::default()
            }
        }
    }
}

/// List every base with its views and diagnostic count.
#[utoipa::path(
    get,
    path = "",
    context_path = "/api/vault/bases",
    tag = "Bases",
    responses((status = 200, body = BaseListResponse))
)]
pub async fn list_bases(State(state): State<Arc<AppState>>) -> Json<BaseListResponse> {
    let registry = BaseRegistry::load(state.vault.root());
    let count_bases = registry.bases.clone();
    let base_count = count_bases.len();
    let today = state.clock.now().date_naive();
    let match_counts = state
        .index
        .with_index(move |index, _vault| {
            count_bases
                .iter()
                .map(|base| {
                    let spec = query_spec(base, None, Some(0), 0, None, None, None, None);
                    match evaluate(
                        index.connection(),
                        &spec,
                        &QueryContext::for_base(base).with_today(today),
                    ) {
                        Ok(QueryOutput::Flat { total, .. }) => u32::try_from(total).ok(),
                        Ok(QueryOutput::Grouped { .. }) | Err(_) => None,
                    }
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_else(|_| vec![None; base_count]);
    let bases = registry
        .bases
        .iter()
        .zip(match_counts)
        .map(|(base, match_count)| BaseSummary {
            slug: base.slug.clone(),
            name: base.file.name.clone(),
            description: base.file.description.clone(),
            views: base.file.views.iter().map(|v| v.name.clone()).collect(),
            diagnostic_count: registry
                .diagnostics
                .iter()
                .filter(|d| d.slug == base.slug)
                .count(),
            match_count,
        })
        .collect();
    let orphan_diagnostics = registry
        .diagnostics
        .iter()
        .filter(|d| registry.get(&d.slug).is_none())
        .cloned()
        .collect();
    Json(BaseListResponse {
        bases,
        diagnostics: orphan_diagnostics,
    })
}

/// Full parsed definition plus diagnostics for one base.
#[utoipa::path(
    get,
    path = "/{slug}",
    context_path = "/api/vault/bases",
    tag = "Bases",
    responses(
        (status = 200, body = BaseDetailResponse),
        (status = 400, body = ApiError),
        (status = 404, body = ApiError),
        (status = 409, body = ApiError),
        (status = 500, body = ApiError)
    )
)]
pub async fn get_base(
    State(state): State<Arc<AppState>>,
    Path(slug): Path<String>,
) -> Result<Json<BaseDetailResponse>, ApiError> {
    let stored = base_document::load(state.vault.root(), &slug).map_err(document_error)?;
    let member_creation = creation_capabilities(&stored.definition, state.clock.now().date_naive());
    Ok(Json(BaseDetailResponse {
        definition: stored.definition.into(),
        diagnostics: stored.diagnostics,
        revision: stored.revision,
        member_creation,
    }))
}

#[utoipa::path(
    post,
    path = "",
    context_path = "/api/vault/bases",
    tag = "Bases",
    request_body = CreateBaseRequest,
    responses(
        (status = 200, body = BaseMutationResponse),
        (status = 400, body = ApiError),
        (status = 409, body = ApiError),
        (status = 500, body = ApiError)
    )
)]
pub async fn create_base(
    State(state): State<Arc<AppState>>,
    Json(request): Json<CreateBaseRequest>,
) -> Result<Json<BaseMutationResponse>, ApiError> {
    let definition = request.definition.into();
    let stored = base_document::create(state.vault.root(), &request.slug, &definition)
        .map_err(document_error)?;
    let _ = state.change_tx.send(SyncNotification::BaseRegistryChanged);
    Ok(Json(stored.into()))
}

#[utoipa::path(
    put,
    path = "/{slug}",
    context_path = "/api/vault/bases",
    tag = "Bases",
    params(("slug" = String, Path, description = "Base slug (filename stem)")),
    request_body = UpdateBaseRequest,
    responses(
        (status = 200, body = BaseMutationResponse),
        (status = 400, body = ApiError),
        (status = 404, body = ApiError),
        (status = 409, body = ApiError),
        (status = 500, body = ApiError)
    )
)]
pub async fn update_base(
    State(state): State<Arc<AppState>>,
    Path(slug): Path<String>,
    Json(request): Json<UpdateBaseRequest>,
) -> Result<Json<BaseMutationResponse>, ApiError> {
    let definition = request.definition.into();
    let stored = base_document::update(
        state.vault.root(),
        &slug,
        &request.expected_revision,
        &definition,
        &request.view_origins,
    )
    .map_err(document_error)?;
    let _ = state.change_tx.send(SyncNotification::BaseRegistryChanged);
    Ok(Json(stored.into()))
}

#[utoipa::path(
    delete,
    path = "/{slug}",
    context_path = "/api/vault/bases",
    tag = "Bases",
    params(("slug" = String, Path, description = "Base slug (filename stem)")),
    request_body = DeleteBaseRequest,
    responses(
        (status = 200, description = "Base definition deleted"),
        (status = 400, body = ApiError),
        (status = 404, body = ApiError),
        (status = 409, body = ApiError),
        (status = 500, body = ApiError)
    )
)]
pub async fn delete_base(
    State(state): State<Arc<AppState>>,
    Path(slug): Path<String>,
    Json(request): Json<DeleteBaseRequest>,
) -> Result<StatusCode, ApiError> {
    base_document::delete(state.vault.root(), &slug, &request.expected_revision)
        .map_err(document_error)?;
    let _ = state.change_tx.send(SyncNotification::BaseRegistryChanged);
    Ok(StatusCode::OK)
}

pub(super) fn document_error(error: BaseDocumentError) -> ApiError {
    match error {
        BaseDocumentError::InvalidSlug(message) => ApiError::bad_request(message),
        BaseDocumentError::NotFound(message) => ApiError::not_found(message),
        error @ BaseDocumentError::AlreadyExists(_) => ApiError::conflict(error.to_string()),
        BaseDocumentError::Conflict { current_revision } => ApiError::conflict_with_detail(
            "base definition changed since expected_revision",
            serde_json::json!({ "revision": current_revision }),
        ),
        BaseDocumentError::InvalidDefinition(diagnostics) => ApiError::bad_request_with_detail(
            "base definition is invalid",
            serde_json::json!({ "diagnostics": diagnostics }),
        ),
        BaseDocumentError::UnsupportedDocument(message) => ApiError::conflict(message),
        BaseDocumentError::PublishedButNotDurable(error) => ApiError::internal(format!(
            "base definition was published but not durably synchronized: {error}"
        )),
        BaseDocumentError::Io(error) => ApiError::internal(error.to_string()),
    }
}

/// Evaluate an unsaved definition without mutating vault files or the index.
#[utoipa::path(
    post,
    path = "/preview",
    context_path = "/api/vault/bases",
    tag = "Bases",
    request_body = BasePreviewRequest,
    responses((status = 200, body = BasePreviewResponse))
)]
pub async fn preview_base(
    State(state): State<Arc<AppState>>,
    Json(request): Json<BasePreviewRequest>,
) -> Json<BasePreviewResponse> {
    let validation = validate_definition("__preview__", request.definition.into());
    let diagnostics = validation.diagnostics;
    if diagnostics
        .iter()
        .any(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
    {
        return Json(BasePreviewResponse {
            diagnostics,
            output: None,
            evaluation_error: None,
        });
    }

    let base = validation.definition;
    let selected_view = match request.view {
        Some(view_name) => match base.view(&view_name).cloned() {
            Some(view) => Some(view),
            None => {
                return Json(BasePreviewResponse {
                    diagnostics,
                    output: None,
                    evaluation_error: Some(format!("base preview has no view named `{view_name}`")),
                });
            }
        },
        None => None,
    };
    let limit = Some(request.limit.unwrap_or(100).min(100));
    let spec = query_spec(
        &base,
        selected_view.as_ref(),
        limit,
        request.offset.unwrap_or(0),
        None,
        None,
        None,
        None,
    );
    let today = state.clock.now().date_naive();
    let evaluation = state
        .index
        .with_index(move |index, _vault| {
            evaluate(
                index.connection(),
                &spec,
                &QueryContext::for_base(&base).with_today(today),
            )
        })
        .await;
    let (output, evaluation_error) = match evaluation {
        Ok(Ok(mut output)) => {
            redact_conversation_columns(&mut output);
            (Some(output), None)
        }
        Ok(Err(error)) => (None, Some(format!("query error: {error}"))),
        Err(error) => (None, Some(format!("index error: {error}"))),
    };

    Json(BasePreviewResponse {
        diagnostics,
        output,
        evaluation_error,
    })
}

/// Evaluate a saved view, honoring its filter, sort, grouping, and
/// aggregates, with per-request pagination and sort overrides.
#[utoipa::path(
    get,
    path = "/{slug}/views/{view}",
    context_path = "/api/vault/bases",
    tag = "Bases",
    params(
        ("slug" = String, Path, description = "Base slug"),
        ("view" = String, Path, description = "View name"),
        ("limit" = Option<u32>, Query, description = "Flat row limit"),
        ("offset" = Option<u32>, Query, description = "Flat row offset"),
        ("sort" = Option<String>, Query, description = "Sort-field override"),
        ("dir" = Option<String>, Query, description = "asc | desc for the sort override"),
        ("filter" = Option<String>, Query, description = "JSON-encoded filter AND-ed after the base and view filters"),
        ("q" = Option<String>, Query, description = "Ephemeral substring search"),
        ("search_columns" = Option<String>, Query, description = "JSON-encoded visible search columns; title always participates and body is excluded"),
        ("columns" = Option<String>, Query, description = "JSON-encoded projection override"),
        ("sort_keys" = Option<String>, Query, description = "JSON-encoded full sort override; takes precedence over sort/dir"),
        ("group_by" = Option<String>, Query, description = "Group-by override; empty string evaluates the view flat")
    ),
    responses(
        (status = 200, body = QueryOutput),
        (status = 400, body = ApiError),
        (status = 404, description = "Unknown base or view")
    )
)]
pub async fn evaluate_view(
    State(state): State<Arc<AppState>>,
    Path((slug, view_name)): Path<(String, String)>,
    Query(params): Query<ViewParams>,
) -> Result<Json<QueryOutput>, ApiError> {
    Ok(Json(
        evaluate_saved_view(&state, &slug, &view_name, params, false).await?,
    ))
}

fn validate_search_columns(columns: Option<&[String]>) -> Result<(), ApiError> {
    for field in columns.unwrap_or_default() {
        crate::vault::query::resolve_projection_field(field)
            .map_err(|error| ApiError::bad_request(format!("invalid search column: {error}")))?;
    }
    Ok(())
}

fn decode_query_json<T: serde::de::DeserializeOwned>(
    raw: Option<&str>,
    field: &str,
) -> Result<Option<T>, ApiError> {
    raw.map(|raw| {
        serde_json::from_str(raw).map_err(|_| {
            invalid_view_query(vec![EmbedValidationDiagnostic {
                field: Some(field.to_owned()),
                filter_path: None,
                message: format!("{field} is not valid JSON"),
            }])
        })
    })
    .transpose()
}

pub(super) async fn evaluate_saved_view(
    state: &Arc<AppState>,
    slug: &str,
    view_name: &str,
    params: ViewParams,
    full: bool,
) -> Result<QueryOutput, ApiError> {
    let registry = BaseRegistry::load(state.vault.root());
    let base = registry
        .get(slug)
        .cloned()
        .ok_or_else(|| ApiError::not_found(format!("no base with slug `{slug}`")))?;
    let view = base.view(view_name).cloned().ok_or_else(|| {
        ApiError::not_found(format!("base `{slug}` has no view named `{view_name}`"))
    })?;

    let filter = decode_query_json::<Filter>(params.filter.as_deref(), "filter")?;
    let sort = decode_query_json::<Vec<SortKey>>(params.sort_keys.as_deref(), "sort_keys")?;
    let search_columns =
        decode_query_json::<Vec<String>>(params.search_columns.as_deref(), "search_columns")?;
    let columns = decode_query_json::<Vec<String>>(params.columns.as_deref(), "columns")?;
    validate_search_columns(search_columns.as_deref())?;
    validate_search_columns(columns.as_deref())?;
    validate_embed_overrides(
        &base,
        EmbedOverrides {
            filter: filter.as_ref(),
            sort: sort.as_deref(),
            limit: None,
            group_by: params.group_by.as_deref(),
        },
    )
    .map_err(invalid_view_query)?;
    let group_by = group_override(params.group_by.as_deref());
    // Grouped output has no single row sequence to offset into, so GET refuses
    // the pairing the evaluate endpoint already refuses.
    validate_embed_window(&view, group_by.as_ref(), params.offset.unwrap_or(0))
        .map_err(invalid_view_query)?;

    let mut spec = query_spec(
        &base,
        Some(&view),
        params.limit,
        params.offset.unwrap_or(0),
        params.sort.as_deref(),
        params.dir.as_deref(),
        filter,
        group_by,
    );
    spec.q = params.q;
    spec.search_columns = search_columns;
    if let Some(columns) = columns {
        spec.columns = columns;
    }
    if let Some(sort) = sort {
        spec.sort = sort;
    }
    if full {
        spec.limit = None;
        spec.offset = 0;
        spec.group_row_limit = GroupRowLimit::Unlimited;
    }

    let today = state.clock.now().date_naive();
    let mut output = state
        .index
        .with_index(move |index, _vault| {
            let ctx = QueryContext::for_base(&base).with_today(today);
            evaluate(index.connection(), &spec, &ctx)
        })
        .await
        .map_err(|e| ApiError::internal(format!("index error: {e}")))?
        .map_err(|e| ApiError::bad_request(format!("query error: {e}")))?;
    redact_conversation_columns(&mut output);
    Ok(output)
}

/// Evaluate a saved view with request-owned embed overrides.
#[utoipa::path(
    post,
    path = "/{slug}/views/{view}/evaluate",
    context_path = "/api/vault/bases",
    tag = "Bases",
    params(
        ("slug" = String, Path, description = "Base slug"),
        ("view" = String, Path, description = "Saved view name")
    ),
    request_body = BaseViewEvaluateRequest,
    responses(
        (status = 200, body = BaseViewEvaluateResponse),
        (status = 400, body = ApiError),
        (status = 404, body = ApiError),
        (status = 409, body = ApiError),
        (status = 500, body = ApiError)
    )
)]
pub async fn evaluate_embedded_view(
    State(state): State<Arc<AppState>>,
    Path((slug, view_name)): Path<(String, String)>,
    payload: Result<Bytes, BytesRejection>,
) -> Result<Json<BaseViewEvaluateResponse>, ApiError> {
    let bytes = payload.map_err(|_| ApiError::invalid_embed_query(Vec::new()))?;
    let request =
        serde_json::from_slice(&bytes).map_err(|_| ApiError::invalid_embed_query(Vec::new()))?;
    let index = state.index.clone();
    let today = state.clock.now().date_naive();
    let response = evaluate_embedded_view_with(
        state.vault.root(),
        &slug,
        &view_name,
        request,
        today,
        base_document::load,
        move |base, spec| async move {
            index
                .with_index(move |index, _vault| {
                    evaluate(
                        index.connection(),
                        &spec,
                        &QueryContext::for_base(&base).with_today(today),
                    )
                })
                .await
                .map_err(internal_evaluation_error)?
                .map_err(internal_evaluation_error)
        },
    )
    .await?;

    Ok(Json(response))
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/", get(list_bases).post(create_base))
        .route("/preview", post(preview_base))
        .route(
            "/import/preview",
            post(super::base_csv::preview_new_import).layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route(
            "/{slug}",
            get(get_base).put(update_base).delete(delete_base),
        )
        .route("/{slug}/views/{view}", get(evaluate_view))
        .route(
            "/{slug}/views/{view}/export.csv",
            get(super::base_csv::export_csv),
        )
        .route(
            "/{slug}/views/{view}/import/preview",
            post(super::base_csv::preview_import).layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route(
            "/{slug}/views/{view}/evaluate",
            post(evaluate_embedded_view).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route(
            "/{slug}/members",
            post(super::base_members::create_base_member),
        )
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::{BaseViewEvaluateRequest, document_error, evaluate_embedded_view_with};
    use crate::vault::base::{BaseDefinition, BaseFile, Filter, Op, ViewDefinition};
    use crate::vault::base_document::{BaseDocumentError, StoredBase};
    use crate::vault::query::{QueryOutput, QueryRow};

    #[test]
    fn published_but_not_durable_maps_to_distinct_internal_error() {
        let error = document_error(BaseDocumentError::PublishedButNotDurable(io::Error::other(
            "directory sync failed",
        )));

        assert_eq!(error.status, 500);
        assert_eq!(
            error.error,
            "base definition was published but not durably synchronized: directory sync failed"
        );
        assert_eq!(error.detail, None);
        assert_eq!(error.hint, None);
    }

    #[tokio::test]
    async fn evaluate_embedded_full_response_uses_one_injected_snapshot() {
        let ambient = tempfile::tempdir().unwrap();
        fs::create_dir_all(ambient.path().join("bases")).unwrap();
        fs::write(
            ambient.path().join("bases/embedded.base.toml"),
            "name = \"Ambient disk Base\"\n[[views]]\nname = \"Ambient View\"\nlayout = \"table\"\n",
        )
        .unwrap();
        let load_calls = Arc::new(AtomicUsize::new(0));
        let evaluation_calls = Arc::new(AtomicUsize::new(0));
        let snapshot = StoredBase {
            definition: BaseDefinition {
                slug: "injected".to_string(),
                file: BaseFile {
                    name: "Injected Snapshot".to_string(),
                    description: None,
                    hide_member_properties: false,
                    title_template: None,
                    filter: None,
                    properties: Vec::new(),
                    preview: Vec::new(),
                    templates: Vec::new(),
                    views: vec![ViewDefinition {
                        name: "Configured View".to_string(),
                        labels: Default::default(),
                        layout: "table".to_string(),
                        filter: None,
                        sort: Vec::new(),
                        group_by: None,
                        aggregates: Vec::new(),
                        color_rules: Vec::new(),
                        metrics: Vec::new(),
                        columns: vec!["title".to_string()],
                    }],
                },
            },
            diagnostics: Vec::new(),
            revision: "injected-revision".to_string(),
        };
        let request = BaseViewEvaluateRequest {
            q: None,
            search_columns: None,
            filter: Some(Filter::Cmp {
                field: "title".to_string(),
                op: Op::Eq,
                value: serde_json::json!("Injected Snapshot"),
            }),
            sort: None,
            limit: Some(1),
            offset: None,
            group_by: None,
        };
        let counted_loads = Arc::clone(&load_calls);
        let counted_evaluations = Arc::clone(&evaluation_calls);

        let response = evaluate_embedded_view_with(
            ambient.path(),
            "embedded",
            "CONFIGURED VIEW",
            request,
            chrono::Utc::now().date_naive(),
            move |_, _| {
                counted_loads.fetch_add(1, Ordering::SeqCst);
                Ok(snapshot)
            },
            move |base, spec| async move {
                counted_evaluations.fetch_add(1, Ordering::SeqCst);
                assert_eq!(base.slug, "injected");
                assert_eq!(base.file.name, "Injected Snapshot");
                assert_eq!(spec.columns, vec!["title"]);
                assert_eq!(spec.limit, Some(1));
                Ok(QueryOutput::Flat {
                    rows: vec![QueryRow {
                        id: base.slug.clone(),
                        path: format!("{}.md", base.slug),
                        title: Some(base.file.name.clone()),
                        kind: "NOTE".to_string(),
                        project: None,
                        color: None,
                        columns: serde_json::Map::new(),
                    }],
                    total: 1,
                    unfiltered_total: None,
                    aggregates: Vec::new(),
                    metrics: Vec::new(),
                })
            },
        )
        .await
        .unwrap();
        let serialized = serde_json::to_value(response).unwrap();

        assert_eq!(load_calls.load(Ordering::SeqCst), 1);
        assert_eq!(evaluation_calls.load(Ordering::SeqCst), 1);
        assert_eq!(serialized["output"]["rows"][0]["id"], "injected");
        assert_eq!(
            serialized["output"]["rows"][0]["title"],
            "Injected Snapshot"
        );
        assert_eq!(serialized["revision"], "injected-revision");
        assert_eq!(serialized["member_creation"]["view"], "Configured View");
        assert_eq!(serialized["member_creation"]["fields"][0]["field"], "title");
        assert_eq!(serialized["member_creation"]["fields"][0]["embed"], true);
    }
}
