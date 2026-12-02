//! HTTP API handlers and OpenAPI DTOs for the local Webster's 1913 dictionary.

use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::NaiveDate;
use clep_dictionary::{
    BrowseResult, DictionaryEntry, DictionaryEntrySummary, DictionaryError, DictionaryInstallState,
    DictionaryStatus, DictionaryStore, LetterCount, LookupResult, MatchKind, ParsedHomograph,
    ParsedQuote, ParsedSense, ParsedSubSense, RandomWordResult, SearchMode, SearchResult, WotdBand,
    WotdResult,
};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use super::{AppState, error::ApiError};

const DEFAULT_SEARCH_LIMIT: usize = 30;
const DEFAULT_BROWSE_LIMIT: usize = 50;
const MAX_QUERY_LIMIT: usize = 100;
const MAX_INSTALL_BODY_BYTES: usize = 32 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DictionaryInstallStateDto {
    NotInstalled,
    Installing,
    Ready,
    Error,
}

impl From<DictionaryInstallState> for DictionaryInstallStateDto {
    fn from(value: DictionaryInstallState) -> Self {
        match value {
            DictionaryInstallState::NotInstalled => Self::NotInstalled,
            DictionaryInstallState::Installing => Self::Installing,
            DictionaryInstallState::Ready => Self::Ready,
            DictionaryInstallState::Error => Self::Error,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct DictionaryStatusResponse {
    pub state: DictionaryInstallStateDto,
    pub needs_rebuild: bool,
    pub word_count: Option<u64>,
    pub bookname: Option<String>,
    pub wotd_pool_size: Option<u64>,
    pub phase: Option<String>,
    pub progress_pct: Option<u8>,
    pub error: Option<String>,
}

impl From<DictionaryStatus> for DictionaryStatusResponse {
    fn from(status: DictionaryStatus) -> Self {
        Self {
            state: status.state.into(),
            needs_rebuild: status.needs_rebuild,
            word_count: status.word_count,
            bookname: status.bookname,
            wotd_pool_size: status.wotd_pool_size,
            phase: status.phase,
            progress_pct: status.progress_pct,
            error: status.error,
        }
    }
}

#[derive(Debug, Default, Deserialize, ToSchema)]
pub struct InstallDictionaryRequest {
    #[serde(default)]
    pub force: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ParsedQuoteDto {
    pub text: String,
    pub author: Option<String>,
}

impl From<ParsedQuote> for ParsedQuoteDto {
    fn from(quote: ParsedQuote) -> Self {
        Self {
            text: quote.text,
            author: quote.author,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ParsedSubSenseDto {
    pub label: String,
    pub definition: String,
}

impl From<ParsedSubSense> for ParsedSubSenseDto {
    fn from(sub: ParsedSubSense) -> Self {
        Self {
            label: sub.label,
            definition: sub.definition,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ParsedSenseDto {
    pub number: Option<String>,
    pub labels: Vec<String>,
    pub definition: String,
    pub sub_senses: Vec<ParsedSubSenseDto>,
    pub quotes: Vec<ParsedQuoteDto>,
}

impl From<ParsedSense> for ParsedSenseDto {
    fn from(sense: ParsedSense) -> Self {
        Self {
            number: sense.number,
            labels: sense.labels,
            definition: sense.definition,
            sub_senses: sense.sub_senses.into_iter().map(Into::into).collect(),
            quotes: sense.quotes.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ParsedHomographDto {
    pub headword: String,
    pub pronunciation: Option<String>,
    pub part_of_speech: Option<String>,
    pub etymology: Option<String>,
    pub senses: Vec<ParsedSenseDto>,
    pub synonyms: Vec<String>,
    pub synonym_note: Option<String>,
    pub cross_references: Vec<String>,
}

impl From<ParsedHomograph> for ParsedHomographDto {
    fn from(homograph: ParsedHomograph) -> Self {
        Self {
            headword: homograph.headword,
            pronunciation: homograph.pronunciation,
            part_of_speech: homograph.part_of_speech,
            etymology: homograph.etymology,
            senses: homograph.senses.into_iter().map(Into::into).collect(),
            synonyms: homograph.synonyms,
            synonym_note: homograph.synonym_note,
            cross_references: homograph.cross_references,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct DictionaryEntryDto {
    pub id: i64,
    pub headword: String,
    pub normalized: String,
    pub sort_key: String,
    pub pronunciation: Option<String>,
    pub part_of_speech: Option<String>,
    pub lead_definition: String,
    pub homographs: Vec<ParsedHomographDto>,
    pub raw_text: String,
}

impl From<DictionaryEntry> for DictionaryEntryDto {
    fn from(entry: DictionaryEntry) -> Self {
        Self {
            id: entry.id,
            headword: entry.headword,
            normalized: entry.normalized,
            sort_key: entry.sort_key,
            pronunciation: entry.pronunciation,
            part_of_speech: entry.part_of_speech,
            lead_definition: entry.lead_definition,
            homographs: entry.homographs.into_iter().map(Into::into).collect(),
            raw_text: entry.raw_text,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct DictionaryEntrySummaryDto {
    pub id: i64,
    pub headword: String,
    pub normalized: String,
    pub sort_key: String,
    pub part_of_speech: Option<String>,
    pub lead_definition: String,
    pub snippet: Option<String>,
}

impl From<DictionaryEntrySummary> for DictionaryEntrySummaryDto {
    fn from(summary: DictionaryEntrySummary) -> Self {
        Self {
            id: summary.id,
            headword: summary.headword,
            normalized: summary.normalized,
            sort_key: summary.sort_key,
            part_of_speech: summary.part_of_speech,
            lead_definition: summary.lead_definition,
            snippet: summary.snippet,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MatchKindDto {
    Exact,
    Alias,
    Lemma,
}

impl From<MatchKind> for MatchKindDto {
    fn from(kind: MatchKind) -> Self {
        match kind {
            MatchKind::Exact => Self::Exact,
            MatchKind::Alias => Self::Alias,
            MatchKind::Lemma => Self::Lemma,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct LookupResponse {
    pub entry: DictionaryEntryDto,
    pub matched_via: MatchKindDto,
    pub related: Vec<String>,
}

impl From<LookupResult> for LookupResponse {
    fn from(result: LookupResult) -> Self {
        Self {
            entry: result.entry.into(),
            matched_via: result.matched_via.into(),
            related: result.related,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WotdBandDto {
    Familiar,
    MidTail,
    RareGem,
}

impl From<WotdBand> for WotdBandDto {
    fn from(band: WotdBand) -> Self {
        match band {
            WotdBand::Familiar => Self::Familiar,
            WotdBand::MidTail => Self::MidTail,
            WotdBand::RareGem => Self::RareGem,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct WotdResponse {
    pub date: String,
    pub band: WotdBandDto,
    pub entry: DictionaryEntryDto,
}

impl From<WotdResult> for WotdResponse {
    fn from(result: WotdResult) -> Self {
        Self {
            date: result.date,
            band: result.band.into(),
            entry: result.entry.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct RandomWordResponse {
    pub band: WotdBandDto,
    pub entry: DictionaryEntryDto,
}

impl From<RandomWordResult> for RandomWordResponse {
    fn from(result: RandomWordResult) -> Self {
        Self {
            band: result.band.into(),
            entry: result.entry.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SearchModeDto {
    #[default]
    Headword,
    Fulltext,
}

impl From<SearchModeDto> for SearchMode {
    fn from(mode: SearchModeDto) -> Self {
        match mode {
            SearchModeDto::Headword => Self::Headword,
            SearchModeDto::Fulltext => Self::Fulltext,
        }
    }
}

impl From<SearchMode> for SearchModeDto {
    fn from(mode: SearchMode) -> Self {
        match mode {
            SearchMode::Headword => Self::Headword,
            SearchMode::Fulltext => Self::Fulltext,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct SearchResponse {
    pub items: Vec<DictionaryEntrySummaryDto>,
    pub total: u64,
    pub mode: SearchModeDto,
}

impl From<SearchResult> for SearchResponse {
    fn from(result: SearchResult) -> Self {
        Self {
            items: result.items.into_iter().map(Into::into).collect(),
            total: result.total,
            mode: result.mode.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct LetterCountDto {
    pub letter: String,
    pub count: u64,
}

impl From<LetterCount> for LetterCountDto {
    fn from(count: LetterCount) -> Self {
        Self {
            letter: count.letter,
            count: count.count,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct BrowseResponse {
    pub letter: String,
    pub letters: Vec<LetterCountDto>,
    pub items: Vec<DictionaryEntrySummaryDto>,
    pub next_cursor: Option<String>,
}

impl From<BrowseResult> for BrowseResponse {
    fn from(result: BrowseResult) -> Self {
        Self {
            letter: result.letter,
            letters: result.letters.into_iter().map(Into::into).collect(),
            items: result.items.into_iter().map(Into::into).collect(),
            next_cursor: result.next_cursor,
        }
    }
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct WotdQuery {
    /// Optional calendar date formatted as `YYYY-MM-DD`; defaults to today in UTC.
    pub date: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SearchQuery {
    /// Query text (headword prefix/exact or FTS5 fulltext query).
    pub q: Option<String>,
    /// Search mode (`headword` or `fulltext`). Defaults to `headword`.
    pub mode: Option<SearchModeDto>,
    /// Maximum number of results (1..=100, defaults to 30).
    pub limit: Option<usize>,
    /// Offset pagination cursor (defaults to 0).
    pub offset: Option<usize>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct BrowseQuery {
    /// Bucket letter (`A`–`Z` or `#`). Defaults to `A`.
    pub letter: Option<String>,
    /// Cursor from previous response's `next_cursor`.
    pub after: Option<String>,
    /// Maximum number of items (1..=100, defaults to 50).
    pub limit: Option<usize>,
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/status", get(status))
        .route("/install", post(install))
        .route("/wotd", get(wotd))
        .route("/random", get(random))
        .route("/entries/{word}", get(get_entry))
        .route("/search", get(search))
        .route("/browse", get(browse))
        .layer(DefaultBodyLimit::max(MAX_INSTALL_BODY_BYTES))
}

fn dictionary_error(err: DictionaryError) -> ApiError {
    match err {
        DictionaryError::NotInstalled => ApiError::service_unavailable_with_detail(
            "dictionary is not installed",
            serde_json::json!({ "code": "not_installed" }),
        ),
        DictionaryError::InvalidDate(msg) => ApiError::bad_request(msg),
        DictionaryError::Config(_)
        | DictionaryError::InvalidStarDict(_)
        | DictionaryError::InvalidArchive(_)
        | DictionaryError::ChecksumMismatch { .. }
        | DictionaryError::Http(_)
        | DictionaryError::Sqlite(_)
        | DictionaryError::Io(_) => ApiError::internal(err.to_string()),
    }
}

fn parse_iso_date(raw: &str) -> Result<NaiveDate, ApiError> {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(idx, b)| idx == 4 || idx == 7 || b.is_ascii_digit())
        && let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
    {
        return Ok(date);
    }
    Err(ApiError::bad_request(format!(
        "invalid date format (expected YYYY-MM-DD): {raw}"
    )))
}

async fn run_store_query<T, F>(state: &AppState, op: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&DictionaryStore) -> Result<T, DictionaryError> + Send + 'static,
{
    let store = state.dictionary.store().map_err(dictionary_error)?;
    tokio::task::spawn_blocking(move || op(&store))
        .await
        .map_err(|err| ApiError::internal(format!("dictionary query task failed: {err}")))?
        .map_err(dictionary_error)
}

#[utoipa::path(
    get,
    path = "/status",
    context_path = "/api/dictionary",
    tag = "Dictionary",
    operation_id = "dictionary_status",
    responses(
        (status = 200, description = "Dictionary installation status and metadata", body = DictionaryStatusResponse),
    )
)]
pub async fn status(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let snapshot = state.dictionary.status();
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(DictionaryStatusResponse::from(snapshot)),
    )
}

#[utoipa::path(
    post,
    path = "/install",
    context_path = "/api/dictionary",
    tag = "Dictionary",
    operation_id = "dictionary_install",
    request_body = InstallDictionaryRequest,
    responses(
        (status = 200, description = "Dictionary is already installed and ready", body = DictionaryStatusResponse),
        (status = 202, description = "Dictionary installation started or already in progress", body = DictionaryStatusResponse),
        (status = 403, description = "Cross-site request rejected", body = ApiError),
        (status = 500, description = "Dictionary installation could not start", body = ApiError),
    )
)]
pub async fn install(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<InstallDictionaryRequest>,
) -> Result<impl IntoResponse, ApiError> {
    if headers
        .get("sec-fetch-site")
        .is_some_and(|value| value == "cross-site")
    {
        return Err(ApiError::forbidden(
            "cross-site dictionary install requests are not allowed",
        ));
    }

    let snapshot = state.dictionary.start_install(req.force.unwrap_or(false));
    let http_status = match snapshot.state {
        DictionaryInstallState::Installing => StatusCode::ACCEPTED,
        DictionaryInstallState::Ready | DictionaryInstallState::NotInstalled => StatusCode::OK,
        DictionaryInstallState::Error => {
            return Err(ApiError::internal(snapshot.error.unwrap_or_else(|| {
                "dictionary installation could not start".to_string()
            })));
        }
    };

    Ok((
        http_status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(DictionaryStatusResponse::from(snapshot)),
    ))
}

#[utoipa::path(
    get,
    path = "/wotd",
    context_path = "/api/dictionary",
    tag = "Dictionary",
    operation_id = "dictionary_wotd",
    params(WotdQuery),
    responses(
        (status = 200, description = "Deterministic Word of the Day for the requested or current date", body = WotdResponse),
        (status = 400, description = "Invalid date query parameter", body = ApiError),
        (status = 503, description = "Dictionary is not installed", body = ApiError),
    )
)]
pub async fn wotd(
    State(state): State<Arc<AppState>>,
    Query(query): Query<WotdQuery>,
) -> Result<Json<WotdResponse>, ApiError> {
    let date = match query.date.as_deref() {
        Some(raw) => parse_iso_date(raw)?,
        None => state.clock.now().date_naive(),
    };
    let result = run_store_query(&state, move |store| store.wotd(date)).await?;
    Ok(Json(result.into()))
}

#[utoipa::path(
    get,
    path = "/random",
    context_path = "/api/dictionary",
    tag = "Dictionary",
    operation_id = "dictionary_random",
    responses(
        (status = 200, description = "Random curated entry from the WOTD pool", body = RandomWordResponse),
        (status = 503, description = "Dictionary is not installed", body = ApiError),
    )
)]
pub async fn random(State(state): State<Arc<AppState>>) -> Result<impl IntoResponse, ApiError> {
    let result = run_store_query(&state, |store| store.random_entry()).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(RandomWordResponse::from(result)),
    ))
}

#[utoipa::path(
    get,
    path = "/entries/{word}",
    context_path = "/api/dictionary",
    tag = "Dictionary",
    operation_id = "dictionary_get_entry",
    params(
        ("word" = String, Path, description = "Headword, alias, or inflected word to look up")
    ),
    responses(
        (status = 200, description = "Resolved dictionary entry", body = LookupResponse),
        (status = 404, description = "No matching entry; detail carries suggestions", body = ApiError),
        (status = 503, description = "Dictionary is not installed", body = ApiError),
    )
)]
pub async fn get_entry(
    State(state): State<Arc<AppState>>,
    Path(word): Path<String>,
) -> Result<Json<LookupResponse>, ApiError> {
    let lookup_word = word.clone();
    match run_store_query(&state, move |store| store.lookup(&lookup_word)).await? {
        Ok(result) => Ok(Json(result.into())),
        Err(suggestions) => Err(ApiError::not_found_with_detail(
            format!("dictionary entry not found: {word}"),
            serde_json::json!({
                "code": "entry_not_found",
                "word": word,
                "suggestions": suggestions,
            }),
        )),
    }
}

#[utoipa::path(
    get,
    path = "/search",
    context_path = "/api/dictionary",
    tag = "Dictionary",
    operation_id = "dictionary_search",
    params(SearchQuery),
    responses(
        (status = 200, description = "Ranked dictionary search results", body = SearchResponse),
        (status = 503, description = "Dictionary is not installed", body = ApiError),
    )
)]
pub async fn search(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SearchQuery>,
) -> Result<Json<SearchResponse>, ApiError> {
    let q = query.q.unwrap_or_default();
    let mode: SearchMode = query.mode.unwrap_or_default().into();
    let limit = query
        .limit
        .unwrap_or(DEFAULT_SEARCH_LIMIT)
        .clamp(1, MAX_QUERY_LIMIT);
    let offset = query.offset.unwrap_or(0);
    let result =
        run_store_query(&state, move |store| store.search(&q, mode, limit, offset)).await?;
    Ok(Json(result.into()))
}

#[utoipa::path(
    get,
    path = "/browse",
    context_path = "/api/dictionary",
    tag = "Dictionary",
    operation_id = "dictionary_browse",
    params(BrowseQuery),
    responses(
        (status = 200, description = "Cursor-paginated alphabetical browse listing", body = BrowseResponse),
        (status = 503, description = "Dictionary is not installed", body = ApiError),
    )
)]
pub async fn browse(
    State(state): State<Arc<AppState>>,
    Query(query): Query<BrowseQuery>,
) -> Result<Json<BrowseResponse>, ApiError> {
    let letter = query.letter.unwrap_or_else(|| "A".to_string());
    let after = query.after;
    let limit = query
        .limit
        .unwrap_or(DEFAULT_BROWSE_LIMIT)
        .clamp(1, MAX_QUERY_LIMIT);
    let result = run_store_query(&state, move |store| {
        store.browse(&letter, after.as_deref(), limit)
    })
    .await?;
    Ok(Json(result.into()))
}

#[cfg(test)]
mod tests {
    use super::parse_iso_date;
    use chrono::NaiveDate;

    #[test]
    fn parse_iso_date_requires_ascii_digits_only() {
        assert_eq!(
            parse_iso_date("2026-12-01").unwrap(),
            NaiveDate::from_ymd_opt(2026, 12, 1).unwrap()
        );
        assert!(parse_iso_date("+202-01-01").is_err());
        assert!(parse_iso_date("2026-+1-01").is_err());
        assert!(parse_iso_date("not-a-date").is_err());
    }
}
