//! Read-only CSV planning and full-result export. Actual imports deliberately use
//! the revision-guarded definition and member endpoints after user approval.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use super::AppState;
use super::base_members::{BaseMemberCreateRequest, check_base_revision, prepare_member_candidate};
use super::bases::{BasePropertyEntry, CreateBaseRequest, ViewParams};
use super::error::ApiError;
use crate::vault::base::{
    BaseDefinition, BaseFile, Filter, Op, PropertyDefinition, PropertyType, SYSTEM_FIELDS,
    ViewDefinition, validate_definition,
};
use crate::vault::base_document;
use crate::vault::property_value::coerce_property_value;
use crate::vault::query::{QueryOutput, QueryRow, resolve_projection_field};

#[derive(Debug, Deserialize, ToSchema)]
pub struct BaseCsvMappingOverride {
    pub column: usize,
    pub field: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseCsvMapping {
    pub column: usize,
    pub header: String,
    pub field: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BaseCsvPreviewRequest {
    pub base_revision: String,
    pub csv: String,
    #[serde(default)]
    pub mappings: Vec<BaseCsvMappingOverride>,
    pub embed_filter: Option<Filter>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BaseImportPreviewRequest {
    pub name: String,
    pub slug: String,
    pub csv: String,
    #[serde(default)]
    pub mappings: Vec<BaseCsvMappingOverride>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseImportPreviewResponse {
    pub base: CreateBaseRequest,
    /// The draft has no revision yet. Create it first and use the returned
    /// revision, not the preview's empty revision, when creating members.
    pub preview: BaseCsvPreviewResponse,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseCsvDiagnostic {
    pub row: Option<usize>,
    pub column: Option<usize>,
    pub field: Option<String>,
    pub message: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseCsvPreviewRow {
    /// CSV record number, including the header record (first data record is 2).
    pub row: usize,
    pub title: String,
    pub fields: HashMap<String, Value>,
    pub diagnostics: Vec<BaseCsvDiagnostic>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BaseCsvPreviewResponse {
    pub base_revision: String,
    pub mappings: Vec<BaseCsvMapping>,
    pub declarations: Vec<BasePropertyEntry>,
    pub rows: Vec<BaseCsvPreviewRow>,
    pub diagnostics: Vec<BaseCsvDiagnostic>,
    pub valid: bool,
}

fn diagnostic(
    row: Option<usize>,
    column: Option<usize>,
    field: Option<&str>,
    message: impl Into<String>,
) -> BaseCsvDiagnostic {
    BaseCsvDiagnostic {
        row,
        column,
        field: field.map(str::to_owned),
        message: message.into(),
    }
}

fn bare_field(field: &str) -> &str {
    field
        .strip_prefix("prop.")
        .or_else(|| field.strip_prefix("sys."))
        .unwrap_or(field)
}

fn writable_system(field: &str) -> bool {
    matches!(field, "title" | "kind" | "project" | "tags" | "aliases")
}

fn forbidden_field(field: &str) -> bool {
    let bare = bare_field(field);
    matches!(
        bare,
        "body" | "conversation" | "encryption" | "type" | "readonly"
    ) || (field.starts_with("sys.") && !writable_system(bare))
        || if field.starts_with("prop.") {
            matches!(
                bare,
                "id" | "path"
                    | "title"
                    | "project"
                    | "tags"
                    | "aliases"
                    | "created_at"
                    | "updated_at"
            )
        } else {
            SYSTEM_FIELDS.contains(&bare) && !writable_system(bare)
        }
}

fn mapping_key(field: &str) -> String {
    let bare = bare_field(field);
    if writable_system(bare) && !field.starts_with("prop.") {
        bare.to_owned()
    } else {
        format!("prop.{bare}")
    }
}

fn automatic_field(header: &str, base: &BaseDefinition, view: &str) -> Option<String> {
    let header = header.trim().trim_start_matches('\u{feff}');
    if header.is_empty() {
        return None;
    }
    let label_matches = base
        .view(view)
        .into_iter()
        .flat_map(|view| view.labels.iter())
        .filter(|(_, label)| label.eq_ignore_ascii_case(header))
        .collect::<Vec<_>>();
    let field = if label_matches.len() == 1 {
        label_matches[0].0.clone()
    } else if SYSTEM_FIELDS
        .iter()
        .any(|field| field.eq_ignore_ascii_case(header))
    {
        header.to_ascii_lowercase()
    } else if let Some((key, _)) = base
        .effective_properties()
        .find(|(key, _)| key.eq_ignore_ascii_case(header))
    {
        if SYSTEM_FIELDS.contains(&key) {
            format!("prop.{key}")
        } else {
            key.to_owned()
        }
    } else {
        header
            .to_lowercase()
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || matches!(c, '_' | '-' | '.') {
                    c
                } else {
                    '_'
                }
            })
            .collect()
    };
    (!forbidden_field(&field)).then_some(field)
}

fn checkbox(value: &str) -> Option<bool> {
    match value.to_ascii_lowercase().as_str() {
        "true" | "yes" => Some(true),
        "false" | "no" => Some(false),
        _ => None,
    }
}

fn infer_definition(values: &[&str]) -> PropertyDefinition {
    let present = values
        .iter()
        .copied()
        .filter(|value| !value.trim().is_empty())
        .collect::<Vec<_>>();
    let all = |predicate: &dyn Fn(&str) -> bool| {
        !present.is_empty() && present.iter().all(|value| predicate(value))
    };
    let unique = present.iter().copied().collect::<HashSet<_>>();
    let property_type = if all(&|value| checkbox(value).is_some()) {
        PropertyType::Bool
    } else if all(&|value| value.parse::<f64>().is_ok_and(f64::is_finite)) {
        PropertyType::Number
    } else if all(&|value| chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()) {
        PropertyType::Date
    } else if all(&|value| {
        url::Url::parse(value).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
    }) {
        PropertyType::Url
    } else if all(&|value| value.contains('@') && !value.contains(char::is_whitespace)) {
        PropertyType::Text
    } else if present.iter().any(|value| value.contains(';')) {
        PropertyType::MultiSelect
    } else if unique.len() <= 20 && unique.len() < present.len() {
        PropertyType::Select
    } else {
        PropertyType::Text
    };
    let options = if matches!(
        property_type,
        PropertyType::Select | PropertyType::MultiSelect
    ) {
        let mut seen = HashSet::new();
        present
            .iter()
            .flat_map(|value| value.split(';'))
            .map(str::trim)
            .filter(|value| !value.is_empty() && seen.insert((*value).to_owned()))
            .map(Into::into)
            .collect()
    } else {
        Vec::new()
    };
    PropertyDefinition {
        property_type,
        options,
        max: None,
        many: None,
        description: None,
        default: None,
        format: None,
        currency: None,
        display: None,
        target: None,
    }
}

fn typed_cell(raw: &str, field: &str, base: &BaseDefinition) -> Result<Value, String> {
    let bare = bare_field(field);
    // A blank CSV cell explicitly clears the value, rather than silently taking
    // a default. Omitted/skipped columns remain absent and can take defaults.
    if raw.trim().is_empty() {
        return Ok(Value::Null);
    }
    let system = !field.starts_with("prop.") && writable_system(bare);
    if system {
        return Ok(if matches!(bare, "tags" | "aliases") {
            Value::Array(
                raw.split(';')
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(|value| Value::String(value.to_owned()))
                    .collect(),
            )
        } else {
            Value::String(raw.to_owned())
        });
    }
    let definition = base
        .property(bare)
        .ok_or_else(|| format!("no declared property `{bare}`"))?;
    let value = match definition.property_type {
        PropertyType::Bool => Value::Bool(
            checkbox(raw.trim())
                .ok_or_else(|| format!("{bare} must be a boolean (true/false or yes/no)"))?,
        ),
        PropertyType::Number | PropertyType::Rating => {
            let raw = raw.trim();
            let number = if let Ok(integer) = raw.parse::<i64>() {
                serde_json::Number::from(integer)
            } else {
                raw.parse::<f64>()
                    .ok()
                    .and_then(serde_json::Number::from_f64)
                    .ok_or_else(|| format!("{bare} must be a finite number"))?
            };
            Value::Number(number)
        }
        PropertyType::MultiSelect | PropertyType::Relation => Value::Array(
            raw.split(';')
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| Value::String(value.to_owned()))
                .collect(),
        ),
        _ => Value::String(raw.to_owned()),
    };
    coerce_property_value(bare, &value, definition).map_err(|error| error.to_string())?;
    Ok(value)
}

const IMPORT_VIEW: &str = "All";

fn new_import_base(name: String, slug: String, tag: String) -> BaseDefinition {
    BaseDefinition {
        slug,
        file: BaseFile {
            name,
            description: None,
            hide_member_properties: false,
            title_template: None,
            filter: Some(Filter::Cmp {
                field: "tags".into(),
                op: Op::Contains,
                value: Value::String(tag),
            }),
            preview: Vec::new(),
            properties: Vec::new(),
            templates: Vec::new(),
            views: vec![ViewDefinition {
                name: IMPORT_VIEW.into(),
                layout: Default::default(),
                labels: Default::default(),
                filter: None,
                sort: Vec::new(),
                group_by: None,
                aggregates: Vec::new(),
                color_rules: Vec::new(),
                metrics: Vec::new(),
                columns: Vec::new(),
            }],
        },
    }
}

fn is_title(field: Option<&str>) -> bool {
    matches!(field, Some("title" | "sys.title"))
}

fn configure_import_view(
    view: &mut ViewDefinition,
    mappings: &mut [BaseCsvMapping],
    overridden: &HashSet<usize>,
    had_title: bool,
) {
    // Respect an explicit decision to skip or repurpose a Title column. Only
    // guess when the sheet never identified its title in the first place.
    if !had_title
        && !mappings.iter().any(|m| is_title(m.field.as_deref()))
        && let Some(mapping) = mappings
            .iter_mut()
            .filter(|m| {
                !overridden.contains(&m.column)
                    && m.field.as_deref().is_some_and(|f| !writable_system(f))
            })
            .min_by_key(|m| !m.header.trim().eq_ignore_ascii_case("name"))
    {
        mapping.field = Some("title".into());
    }
    for mapping in mappings {
        if let Some(field) = &mapping.field {
            view.columns.push(field.clone());
            if !mapping.header.trim().is_empty() {
                view.labels
                    .insert(field.clone(), mapping.header.trim().to_owned());
            }
        }
    }
}

#[utoipa::path(
    post, path = "/api/vault/bases/import/preview",
    request_body = BaseImportPreviewRequest,
    responses((status = 200, body = BaseImportPreviewResponse), (status = 400, body = ApiError), (status = 409, body = ApiError)),
    tag = "Bases"
)]
pub async fn preview_new_import(
    State(state): State<Arc<AppState>>,
    Json(request): Json<BaseImportPreviewRequest>,
) -> Result<Json<BaseImportPreviewResponse>, ApiError> {
    let slug = request.slug;
    if slug.is_empty()
        || !slug
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(ApiError::bad_request(
            "Base slug must contain only letters, numbers, hyphens, or underscores",
        ));
    }
    base_document::check_available(state.vault.root(), &slug)
        .map_err(super::bases::document_error)?;
    let tag = format!("base-{slug}");
    let taken = state
        .index
        .with_index({
            let tag = tag.clone();
            move |index, _| {
                index.connection().query_row(
                    "SELECT EXISTS(SELECT 1 FROM tags WHERE tag = ?1)",
                    [&tag],
                    |row| row.get::<_, bool>(0),
                )
            }
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| ApiError::internal(e.to_string()))?;
    if taken {
        return Err(ApiError::conflict(format!(
            "Membership tag `{tag}` already belongs to vault pages. Choose a different Base slug."
        )));
    }

    let mut base = new_import_base(request.name, slug, tag);
    let preview = plan_import(
        &state,
        &mut base,
        IMPORT_VIEW,
        BaseCsvPreviewRequest {
            base_revision: String::new(),
            csv: request.csv,
            mappings: request.mappings,
            embed_filter: None,
        },
        true,
    )
    .await?;
    Ok(Json(BaseImportPreviewResponse {
        base: CreateBaseRequest {
            slug: base.slug,
            definition: base.file.into(),
        },
        preview,
    }))
}

#[utoipa::path(
    post, path = "/api/vault/bases/{slug}/views/{view}/import/preview",
    params(("slug" = String, Path), ("view" = String, Path)),
    request_body = BaseCsvPreviewRequest,
    responses((status = 200, body = BaseCsvPreviewResponse), (status = 400, body = ApiError), (status = 409, body = ApiError)),
    tag = "Bases"
)]
pub async fn preview_import(
    State(state): State<Arc<AppState>>,
    Path((slug, view)): Path<(String, String)>,
    Json(request): Json<BaseCsvPreviewRequest>,
) -> Result<Json<BaseCsvPreviewResponse>, ApiError> {
    let mut stored =
        base_document::load(state.vault.root(), &slug).map_err(super::bases::document_error)?;
    check_base_revision(&stored.revision, &request.base_revision)?;
    if stored.definition.view(&view).is_none() {
        return Err(ApiError::not_found(format!(
            "base `{slug}` has no view named `{view}`"
        )));
    }
    plan_import(&state, &mut stored.definition, &view, request, false)
        .await
        .map(Json)
}

struct CsvData {
    headers: csv::StringRecord,
    records: Vec<(usize, csv::StringRecord)>,
    diagnostics: Vec<BaseCsvDiagnostic>,
}

fn read_csv(csv: &str) -> Result<CsvData, ApiError> {
    const MAX_ROWS: usize = 10_000;
    const MAX_COLUMNS: usize = 256;
    const MAX_CELLS: usize = 100_000;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .from_reader(csv.as_bytes());
    let mut headers = csv::StringRecord::new();
    let mut diagnostics = Vec::new();
    let mut records = Vec::new();
    let mut cells = 0;
    for (index, record) in reader.records().enumerate() {
        if index >= MAX_ROWS {
            return Err(ApiError::bad_request(format!(
                "Import exceeds {MAX_ROWS} rows including the header"
            )));
        }
        match record {
            Ok(record) => {
                if record.len() > MAX_COLUMNS {
                    return Err(ApiError::bad_request(format!(
                        "Import exceeds {MAX_COLUMNS} columns"
                    )));
                }
                // A ragged record still costs one mapping operation per header.
                cells += record.len().max(headers.len());
                if cells > MAX_CELLS {
                    return Err(ApiError::bad_request(format!(
                        "Import exceeds {MAX_CELLS} cells"
                    )));
                }
                if !headers.is_empty() {
                    records.push((index + 1, record));
                } else if record.iter().any(|cell| !cell.trim().is_empty()) {
                    headers = record;
                }
            }
            Err(error) => diagnostics.push(diagnostic(
                Some(index + 1),
                None,
                None,
                format!("invalid CSV record: {error}"),
            )),
        }
    }
    if headers.is_empty() {
        diagnostics.push(diagnostic(None, None, None, "CSV requires a header row"));
    }
    if records.is_empty() {
        diagnostics.push(diagnostic(None, None, None, "CSV has no data rows"));
    }
    Ok(CsvData {
        headers,
        records,
        diagnostics,
    })
}

async fn plan_import(
    state: &Arc<AppState>,
    base: &mut BaseDefinition,
    view: &str,
    request: BaseCsvPreviewRequest,
    new_base: bool,
) -> Result<BaseCsvPreviewResponse, ApiError> {
    let CsvData {
        headers,
        records,
        mut diagnostics,
    } = read_csv(&request.csv)?;
    let mut mappings = headers
        .iter()
        .enumerate()
        .map(|(column, header)| BaseCsvMapping {
            column,
            header: header.to_owned(),
            field: automatic_field(header, base, view),
        })
        .collect::<Vec<_>>();
    let had_title = new_base && mappings.iter().any(|m| is_title(m.field.as_deref()));
    let mut overridden = HashSet::new();
    for mapping in request.mappings {
        if mapping.column >= mappings.len() || !overridden.insert(mapping.column) {
            diagnostics.push(diagnostic(
                None,
                Some(mapping.column),
                mapping.field.as_deref(),
                "mapping column is out of range or repeated",
            ));
            continue;
        }
        mappings[mapping.column].field = mapping.field.map(|field| field.trim().to_owned());
    }
    if new_base {
        configure_import_view(
            &mut base.file.views[0],
            &mut mappings,
            &overridden,
            had_title,
        );
    }
    let mut targets = HashSet::new();
    for mapping in &mappings {
        if let Some(field) = &mapping.field {
            if field.is_empty() || bare_field(field).is_empty() || forbidden_field(field) {
                diagnostics.push(diagnostic(
                    None,
                    Some(mapping.column),
                    Some(field),
                    "field is read-only, reserved, or empty",
                ));
            } else if !targets.insert(mapping_key(field)) {
                diagnostics.push(diagnostic(
                    None,
                    Some(mapping.column),
                    Some(field),
                    "multiple CSV columns map to the same field",
                ));
            }
        }
    }
    let mut declarations = Vec::new();
    for mapping in &mappings {
        let Some(field) = &mapping.field else {
            continue;
        };
        let bare = bare_field(field);
        if field.is_empty()
            || forbidden_field(field)
            || (!field.starts_with("prop.") && writable_system(bare))
            || base.property(bare).is_some()
        {
            continue;
        }
        let values = records
            .iter()
            .filter_map(|(_, row)| row.get(mapping.column))
            .collect::<Vec<_>>();
        let definition = infer_definition(&values);
        base.file
            .properties
            .push((bare.to_owned(), definition.clone()));
        declarations.push(BasePropertyEntry {
            key: bare.to_owned(),
            definition,
        });
    }
    let validation = validate_definition(&base.slug, base.file.clone());
    for issue in validation.diagnostics {
        if matches!(
            issue.severity,
            crate::vault::base::BaseDiagnosticSeverity::Error
        ) {
            diagnostics.push(diagnostic(None, None, issue.path.as_deref(), issue.message));
        }
    }
    // Only generated membership filters add a tag to explicit CSV edits.
    // Other Base filters keep their normal validation and cannot be bypassed.
    let membership_tag = match &base.file.filter {
        Some(Filter::Cmp {
            field,
            op: Op::Contains,
            value: Value::String(tag),
        }) if field == "tags" && tag.strip_prefix("base-") == Some(base.slug.as_str()) => Some(tag),
        _ => None,
    };
    let mut rows = Vec::with_capacity(records.len());
    for (row_number, record) in records {
        let mut row = BaseCsvPreviewRow {
            row: row_number,
            title: String::new(),
            fields: HashMap::new(),
            diagnostics: Vec::new(),
        };
        let mut title = None;
        if record.len() != headers.len() {
            row.diagnostics.push(diagnostic(
                Some(row_number),
                None,
                None,
                format!("expected {} columns, found {}", headers.len(), record.len()),
            ));
        }
        for mapping in &mappings {
            let Some(field) = &mapping.field else {
                continue;
            };
            if forbidden_field(field) || field.is_empty() {
                continue;
            }
            let Some(raw) = record.get(mapping.column) else {
                continue;
            };
            match typed_cell(raw, field, base) {
                Ok(value) if is_title(Some(field)) => {
                    title = Some(match value {
                        Value::String(title) => title,
                        _ => String::new(),
                    });
                }
                Ok(value) => {
                    row.fields.insert(field.clone(), value);
                }
                Err(message) => row.diagnostics.push(diagnostic(
                    Some(row_number),
                    Some(mapping.column),
                    Some(field),
                    message,
                )),
            }
        }
        if let Some(tag) = membership_tag {
            let field = if row.fields.contains_key("sys.tags") {
                "sys.tags"
            } else {
                "tags"
            };
            let tags = row.fields.entry(field.to_owned()).or_default();
            match tags {
                Value::Null => *tags = Value::Array(vec![Value::String(tag.clone())]),
                Value::Array(values) if !values.iter().any(|v| v.as_str() == Some(tag)) => {
                    values.push(Value::String(tag.clone()))
                }
                _ => {}
            }
        }
        let candidate = BaseMemberCreateRequest {
            base_revision: String::new(), // Revision is checked by the endpoint, not candidate validation.
            view: view.to_owned(),
            title,
            fields: std::mem::take(&mut row.fields),
            embed_filter: request.embed_filter.clone(),
            template: None,
            body: None,
        };
        match prepare_member_candidate(state, base, &candidate, None, "csv-preview").await {
            Ok((meta, _, _)) => row.title = meta.title.unwrap_or_default(),
            Err(error) => {
                row.title = candidate.title.unwrap_or_default();
                // Infrastructure errors are not mislabeled as bad user rows.
                if error.status >= 500 {
                    return Err(error);
                }
                if let Some(items) = error
                    .detail
                    .as_ref()
                    .and_then(|detail| detail.get("diagnostics"))
                    .and_then(Value::as_array)
                {
                    for item in items {
                        row.diagnostics.push(diagnostic(
                            Some(row_number),
                            None,
                            item.get("field").and_then(Value::as_str),
                            item.get("message")
                                .and_then(Value::as_str)
                                .unwrap_or(&error.error),
                        ));
                    }
                } else {
                    row.diagnostics
                        .push(diagnostic(Some(row_number), None, None, error.error));
                }
            }
        }
        row.fields = candidate.fields;
        rows.push(row);
    }
    let valid = diagnostics.is_empty() && rows.iter().all(|row| row.diagnostics.is_empty());
    Ok(BaseCsvPreviewResponse {
        base_revision: request.base_revision,
        mappings,
        declarations,
        rows,
        diagnostics,
        valid,
    })
}

fn csv_value(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(value) => value.clone(),
        Value::Array(values) => values.iter().map(csv_value).collect::<Vec<_>>().join(";"),
        _ => value.to_string(),
    }
}

fn export_cell(row: &QueryRow, column: &str) -> String {
    // Conversation ledgers are system-owned even when a caller explicitly uses
    // the property-qualified spelling. Never fetch page files as a fallback.
    if bare_field(column) == "conversation" {
        return String::new();
    }
    row.columns.get(column).map(csv_value).unwrap_or_default()
}

#[utoipa::path(
    get, path = "/api/vault/bases/{slug}/views/{view}/export.csv",
    params(
        ("slug" = String, Path), ("view" = String, Path),
        ("columns" = Option<String>, Query, description = "JSON visible field array"),
        ("filter" = Option<String>, Query, description = "JSON request filter"),
        ("sort" = Option<String>, Query), ("dir" = Option<String>, Query),
        ("sort_keys" = Option<String>, Query, description = "JSON sort key array"),
        ("q" = Option<String>, Query),
        ("search_columns" = Option<String>, Query, description = "JSON visible search field array")
    ),
    responses((status = 200, body = String, content_type = "text/csv"), (status = 400, body = ApiError)),
    tag = "Bases"
)]
pub async fn export_csv(
    State(state): State<Arc<AppState>>,
    Path((slug, view_name)): Path<(String, String)>,
    Query(mut params): Query<ViewParams>,
) -> Result<Response, ApiError> {
    let stored =
        base_document::load(state.vault.root(), &slug).map_err(super::bases::document_error)?;
    let view = stored.definition.view(&view_name).ok_or_else(|| {
        ApiError::not_found(format!("base `{slug}` has no view named `{view_name}`"))
    })?;
    let columns: Vec<String> = match params.columns.as_deref() {
        Some(raw) => serde_json::from_str(raw)
            .map_err(|_| ApiError::bad_request("columns must be a JSON string array"))?,
        None if view.columns.is_empty() => vec!["title".to_owned()],
        None => view.columns.clone(),
    };
    params.columns = Some(serde_json::to_string(&columns).expect("columns serialize"));
    if params.search_columns.is_none() {
        params.search_columns = params.columns.clone();
    }
    params.group_by = Some(String::new());
    let output = super::bases::evaluate_saved_view(&state, &slug, &view_name, params, true).await?;
    let QueryOutput::Flat { rows, .. } = output else {
        return Err(ApiError::internal("CSV export expected flat rows"));
    };
    let mut writer = csv::WriterBuilder::new().from_writer(Vec::new());
    let labels: HashMap<_, _> = view
        .labels
        .iter()
        .filter_map(|(field, label)| {
            resolve_projection_field(field)
                .ok()
                .map(|identity| (identity, label.as_str()))
        })
        .collect();
    writer
        .write_record(columns.iter().map(|column| {
            resolve_projection_field(column)
                .ok()
                .and_then(|identity| labels.get(&identity).copied())
                .unwrap_or(column.as_str())
        }))
        .map_err(|error| ApiError::internal(format!("CSV encoding failed: {error}")))?;
    for row in rows {
        writer
            .write_record(columns.iter().map(|column| export_cell(&row, column)))
            .map_err(|error| ApiError::internal(format!("CSV encoding failed: {error}")))?;
    }
    let bytes = writer
        .into_inner()
        .map_err(|error| ApiError::internal(format!("CSV encoding failed: {error}")))?;
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=base-export.csv",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}
