use crate::parser::{fold_alias, make_sort_key, normalize_headword, parse_and_merge_records};
use crate::stardict::RawStarDictData;
use crate::wotd::{
    FrequencyTable, WotdBand, band_and_slot_for_date, build_wotd_pools, pick_random_band_and_slot,
    score_richness,
};
use crate::{DictionaryError, ParsedEntryBundle, ParsedHomograph};
use chrono::NaiveDate;
use parking_lot::Mutex;
use rusqlite::types::Value;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params, params_from_iter};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Current SQLite schema version for Webster's 1913 dictionary stores.
pub const SCHEMA_VERSION: u32 = 1;

const MAX_RELATED_HEADWORDS: usize = 12;
const MAX_LOOKUP_SUGGESTIONS: usize = 6;
const MAX_FALLBACK_CANDIDATES: usize = 24;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
static RANDOM_COUNTER: AtomicU64 = AtomicU64::new(1);

const ENTRY_SELECT_COLS: &str = "e.id, e.headword, e.normalized, e.sort_key, e.pronunciation, e.part_of_speech, e.lead_definition, e.parsed_json, e.raw_text";
const SUMMARY_SELECT_COLS: &str =
    "e.id, e.headword, e.normalized, e.sort_key, e.part_of_speech, e.lead_definition";

/// Full structured dictionary entry returned by exact/alias/lemma lookup and WOTD queries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictionaryEntry {
    pub id: i64,
    pub headword: String,
    pub normalized: String,
    pub sort_key: String,
    pub pronunciation: Option<String>,
    pub part_of_speech: Option<String>,
    pub lead_definition: String,
    pub homographs: Vec<ParsedHomograph>,
    pub raw_text: String,
}

/// Compact dictionary entry summary returned by search and alphabetical browse queries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictionaryEntrySummary {
    pub id: i64,
    pub headword: String,
    pub normalized: String,
    pub sort_key: String,
    pub part_of_speech: Option<String>,
    pub lead_definition: String,
    pub snippet: Option<String>,
}

/// Strategy by which a lookup query matched an entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchKind {
    Exact,
    Alias,
    Lemma,
}

/// Result of a dictionary entry lookup, including resolved related headwords.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LookupResult {
    pub entry: DictionaryEntry,
    pub matched_via: MatchKind,
    pub related: Vec<String>,
}

/// Search strategy for dictionary queries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchMode {
    #[default]
    Headword,
    Fulltext,
}

/// Ranked search results with total hit count.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchResult {
    pub items: Vec<DictionaryEntrySummary>,
    pub total: u64,
    pub mode: SearchMode,
}

/// Entry count for an alphabetical browse bucket (`A`–`Z` or `#`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LetterCount {
    pub letter: String,
    pub count: u64,
}

/// Cursor-paginated alphabetical browse response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrowseResult {
    pub letter: String,
    pub letters: Vec<LetterCount>,
    pub items: Vec<DictionaryEntrySummary>,
    pub next_cursor: Option<String>,
}

/// Deterministic Word of the Day payload for a calendar date.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WotdResult {
    pub date: String,
    pub band: WotdBand,
    pub entry: DictionaryEntry,
}

/// Random curated Word of the Day pool entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RandomWordResult {
    pub band: WotdBand,
    pub entry: DictionaryEntry,
}

/// Metadata stored in the SQLite `meta` table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoreMetadata {
    pub schema_version: u32,
    pub bookname: String,
    pub word_count: u64,
    pub source: String,
    pub installed_at: String,
    pub wotd_seed: u64,
    pub wotd_pool_size: u64,
}

/// Outcome of attempting to open an on-disk dictionary store.
///
/// Returned once on startup/install, so keeping `Ready(DictionaryStore)` unboxed avoids ergonomic
/// indirection for callers matching `OpenStoreOutcome::Ready(store)`.
#[derive(Debug)]
#[allow(clippy::large_enum_variant)]
pub enum OpenStoreOutcome {
    Ready(DictionaryStore),
    Missing,
    NeedsRebuild { found_version: Option<String> },
}

/// Read-only handle to the indexed Webster's 1913 SQLite FTS5 store.
#[derive(Debug)]
pub struct DictionaryStore {
    conn: Mutex<Connection>,
    metadata: StoreMetadata,
    pool_sizes: HashMap<WotdBand, usize>,
    letter_counts: Vec<LetterCount>,
}

struct TempFileGuard<'a> {
    path: &'a Path,
    armed: bool,
}

impl Drop for TempFileGuard<'_> {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(self.path);
        }
    }
}

/// Atomically builds the SQLite FTS5 store at `dest_path` via a sibling temporary file.
pub fn build_store_atomic(
    data: &RawStarDictData,
    dest_path: &Path,
    source_label: &str,
    wotd_seed: u64,
) -> Result<StoreMetadata, DictionaryError> {
    if let Some(parent) = dest_path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }

    let tmp_path = make_temp_db_path(dest_path)?;
    let mut guard = TempFileGuard {
        path: &tmp_path,
        armed: true,
    };

    let merged = parse_and_merge_records(&data.records);
    let mut bundles = Vec::with_capacity(merged.len());
    let mut record_groups = Vec::with_capacity(merged.len());
    for (bundle, indices) in merged {
        bundles.push(bundle);
        record_groups.push(indices);
    }

    let freq = FrequencyTable::bundled();
    let pools = build_wotd_pools(&bundles, &freq, wotd_seed);
    let mut band_by_bundle = vec![None; bundles.len()];
    for (&band, indices) in &pools {
        for &idx in indices {
            if let Some(slot) = band_by_bundle.get_mut(idx) {
                *slot = Some(band);
            }
        }
    }
    let wotd_pool_size: usize = pools.values().map(Vec::len).sum();
    let installed_at = chrono::Utc::now().to_rfc3339();
    let word_count = bundles.len() as u64;

    let metadata = StoreMetadata {
        schema_version: SCHEMA_VERSION,
        bookname: data.meta.bookname.clone(),
        word_count,
        source: source_label.to_string(),
        installed_at: installed_at.clone(),
        wotd_seed,
        wotd_pool_size: wotd_pool_size as u64,
    };

    write_store_sqlite(
        &tmp_path,
        &bundles,
        &record_groups,
        &data.synonyms,
        &pools,
        &band_by_bundle,
        &metadata,
    )?;

    verify_temp_store(&tmp_path, metadata.word_count)?;

    std::fs::rename(&tmp_path, dest_path)?;
    guard.armed = false;

    Ok(metadata)
}

fn verify_temp_store(tmp_path: &Path, expected_word_count: u64) -> Result<(), DictionaryError> {
    let store = match DictionaryStore::open(tmp_path)? {
        OpenStoreOutcome::Ready(store) => store,
        other => {
            return Err(DictionaryError::InvalidStarDict(format!(
                "temporary SQLite store failed open verification: {other:?}"
            )));
        }
    };

    if store.metadata().word_count != expected_word_count {
        return Err(DictionaryError::InvalidStarDict(format!(
            "temporary SQLite store word_count mismatch: expected {expected_word_count}, got {}",
            store.metadata().word_count
        )));
    }

    let quick_check: String = {
        let conn = store.conn.lock();
        conn.query_row("PRAGMA quick_check", [], |row| row.get(0))?
    };
    if !quick_check.eq_ignore_ascii_case("ok") {
        return Err(DictionaryError::InvalidStarDict(format!(
            "temporary SQLite store failed quick_check: {quick_check}"
        )));
    }

    drop(store);
    Ok(())
}

fn make_temp_db_path(dest_path: &Path) -> Result<PathBuf, DictionaryError> {
    let file_name = dest_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| {
            DictionaryError::Config(format!("invalid destination path: {}", dest_path.display()))
        })?;
    let pid = std::process::id();
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .wrapping_add(u128::from(seq));
    let tmp_name = format!("{file_name}.tmp.{pid}.{nanos}");
    Ok(match dest_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    })
}

fn write_store_sqlite(
    tmp_path: &Path,
    bundles: &[ParsedEntryBundle],
    record_groups: &[Vec<usize>],
    synonyms: &[(String, usize)],
    pools: &HashMap<WotdBand, Vec<usize>>,
    band_by_bundle: &[Option<WotdBand>],
    metadata: &StoreMetadata,
) -> Result<(), DictionaryError> {
    let mut conn = Connection::open(tmp_path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = OFF;
         PRAGMA synchronous = OFF;
         PRAGMA temp_store = MEMORY;",
    )?;

    let tx = conn.transaction()?;
    tx.execute_batch(
        "CREATE TABLE meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE entries (
            id INTEGER PRIMARY KEY,
            headword TEXT NOT NULL,
            normalized TEXT NOT NULL UNIQUE,
            sort_key TEXT NOT NULL,
            part_of_speech TEXT,
            pronunciation TEXT,
            lead_definition TEXT NOT NULL,
            parsed_json TEXT NOT NULL,
            raw_text TEXT NOT NULL,
            word_len INTEGER NOT NULL,
            sense_count INTEGER NOT NULL,
            has_quote INTEGER NOT NULL,
            has_etymology INTEGER NOT NULL,
            is_stub INTEGER NOT NULL,
            richness_score REAL NOT NULL,
            zipf_band TEXT
        );
        CREATE INDEX idx_entries_sort_key ON entries(sort_key);
        CREATE INDEX idx_entries_zipf_band_id ON entries(zipf_band, id);
        CREATE TABLE aliases (
            normalized TEXT NOT NULL,
            entry_id INTEGER NOT NULL REFERENCES entries(id),
            PRIMARY KEY (normalized, entry_id)
        );
        CREATE INDEX idx_aliases_entry_id ON aliases(entry_id);
        CREATE VIRTUAL TABLE entries_fts USING fts5(
            headword,
            lead_definition,
            raw_text,
            content='entries',
            content_rowid='id',
            tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TABLE wotd_pool (
            band TEXT NOT NULL,
            band_rank INTEGER NOT NULL,
            entry_id INTEGER NOT NULL REFERENCES entries(id),
            PRIMARY KEY (band, band_rank)
        );",
    )?;

    let mut bundle_entry_ids = Vec::with_capacity(bundles.len());
    let mut record_to_entry_id = HashMap::new();

    {
        let mut insert_entry = tx.prepare_cached(
            "INSERT INTO entries (
                headword, normalized, sort_key, part_of_speech, pronunciation,
                lead_definition, parsed_json, raw_text, word_len, sense_count,
                has_quote, has_etymology, is_stub, richness_score, zipf_band
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        )?;
        let mut insert_alias = tx.prepare_cached(
            "INSERT OR IGNORE INTO aliases (normalized, entry_id) VALUES (?1, ?2)",
        )?;

        for (idx, bundle) in bundles.iter().enumerate() {
            let parsed_json = serde_json::to_string(&bundle.homographs).map_err(|err| {
                DictionaryError::Config(format!("failed to serialize parsed_json: {err}"))
            })?;
            let word_len = bundle.headword.chars().count() as i64;
            let richness = score_richness(bundle);
            let zipf_band = band_by_bundle[idx].map(WotdBand::as_str);

            insert_entry.execute(params![
                bundle.headword,
                bundle.normalized,
                bundle.sort_key,
                bundle.part_of_speech,
                bundle.pronunciation,
                bundle.lead_definition,
                parsed_json,
                bundle.raw_text,
                word_len,
                bundle.sense_count as i64,
                i64::from(bundle.has_quote),
                i64::from(bundle.has_etymology),
                i64::from(bundle.is_stub),
                richness,
                zipf_band,
            ])?;
            let entry_id = tx.last_insert_rowid();
            bundle_entry_ids.push(entry_id);

            for &orig_idx in &record_groups[idx] {
                record_to_entry_id.insert(orig_idx, entry_id);
            }

            let folded = fold_alias(&bundle.headword);
            if !folded.is_empty() && folded != bundle.normalized {
                insert_alias.execute(params![folded, entry_id])?;
            }
            if let Some(compact) = compact_hyphen_apostrophe_alias(&bundle.headword)
                && compact != bundle.normalized
                && compact != folded
            {
                insert_alias.execute(params![compact, entry_id])?;
            }
        }

        for (syn_word, orig_idx) in synonyms {
            let Some(&entry_id) = record_to_entry_id.get(orig_idx) else {
                continue;
            };
            let syn_norm = normalize_headword(syn_word);
            if !syn_norm.is_empty() {
                insert_alias.execute(params![syn_norm, entry_id])?;
            }
            let syn_fold = fold_alias(syn_word);
            if !syn_fold.is_empty() && syn_fold != syn_norm {
                insert_alias.execute(params![syn_fold, entry_id])?;
            }
            if let Some(compact) = compact_hyphen_apostrophe_alias(syn_word)
                && compact != syn_norm
                && compact != syn_fold
            {
                insert_alias.execute(params![compact, entry_id])?;
            }
        }
    }

    {
        let mut insert_wotd = tx.prepare_cached(
            "INSERT INTO wotd_pool (band, band_rank, entry_id) VALUES (?1, ?2, ?3)",
        )?;
        for band in [WotdBand::Familiar, WotdBand::MidTail, WotdBand::RareGem] {
            if let Some(indices) = pools.get(&band) {
                for (rank, &bundle_idx) in indices.iter().enumerate() {
                    insert_wotd.execute(params![
                        band.as_str(),
                        rank as i64,
                        bundle_entry_ids[bundle_idx],
                    ])?;
                }
            }
        }
    }

    tx.execute("INSERT INTO entries_fts(entries_fts) VALUES('rebuild')", [])?;

    {
        let mut insert_meta = tx.prepare_cached("INSERT INTO meta (key, value) VALUES (?1, ?2)")?;
        let word_count_str = metadata.word_count.to_string();
        let schema_str = metadata.schema_version.to_string();
        let seed_str = metadata.wotd_seed.to_string();
        let pool_size_str = metadata.wotd_pool_size.to_string();
        for (key, value) in [
            ("schema_version", schema_str.as_str()),
            ("bookname", metadata.bookname.as_str()),
            ("wordcount", word_count_str.as_str()),
            ("source", metadata.source.as_str()),
            ("installed_at", metadata.installed_at.as_str()),
            ("wotd_seed", seed_str.as_str()),
            ("wotd_pool_size", pool_size_str.as_str()),
        ] {
            insert_meta.execute(params![key, value])?;
        }
    }

    tx.commit()?;
    conn.pragma_update(None, "journal_mode", "DELETE")?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    let quick_check: String = conn.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    if !quick_check.eq_ignore_ascii_case("ok") {
        return Err(DictionaryError::InvalidStarDict(format!(
            "temporary SQLite store failed quick_check before close: {quick_check}"
        )));
    }
    conn.close()
        .map_err(|(_, err)| DictionaryError::Sqlite(err))
}

impl DictionaryStore {
    /// Opens an existing dictionary store read-only and validates its schema version.
    pub fn open(path: &Path) -> Result<OpenStoreOutcome, DictionaryError> {
        if !path.exists() {
            return Ok(OpenStoreOutcome::Missing);
        }

        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;

        let version_res: Result<Option<String>, rusqlite::Error> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .optional();

        let found_version = match version_res {
            Ok(v) => v,
            Err(err) if is_missing_table_error(&err) => {
                return Ok(OpenStoreOutcome::NeedsRebuild {
                    found_version: None,
                });
            }
            Err(err) => return Err(DictionaryError::Sqlite(err)),
        };

        let expected = SCHEMA_VERSION.to_string();
        if found_version.as_deref() != Some(expected.as_str()) {
            return Ok(OpenStoreOutcome::NeedsRebuild { found_version });
        }

        let meta_map = match load_meta_map(&conn) {
            Ok(map) => map,
            Err(err) if is_missing_table_error(&err) => {
                return Ok(OpenStoreOutcome::NeedsRebuild { found_version });
            }
            Err(err) => return Err(DictionaryError::Sqlite(err)),
        };

        let pool_sizes = match load_pool_sizes(&conn) {
            Ok(sizes) => sizes,
            Err(err) if is_missing_table_error(&err) => {
                return Ok(OpenStoreOutcome::NeedsRebuild { found_version });
            }
            Err(err) => return Err(DictionaryError::Sqlite(err)),
        };

        let letter_counts = match load_letter_counts(&conn) {
            Ok(counts) => counts,
            Err(err) if is_missing_table_error(&err) => {
                return Ok(OpenStoreOutcome::NeedsRebuild { found_version });
            }
            Err(err) => return Err(DictionaryError::Sqlite(err)),
        };

        let word_count = match meta_map
            .get("wordcount")
            .and_then(|v| v.parse::<u64>().ok())
        {
            Some(count) => count,
            None => conn.query_row("SELECT COUNT(*) FROM entries", [], |row| {
                row.get::<_, i64>(0).map(|n| n.max(0) as u64)
            })?,
        };
        let wotd_seed = meta_map
            .get("wotd_seed")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(crate::DEFAULT_WOTD_SEED);
        let computed_pool_size: u64 = pool_sizes.values().map(|&n| n as u64).sum();
        let wotd_pool_size = meta_map
            .get("wotd_pool_size")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(computed_pool_size);

        let metadata = StoreMetadata {
            schema_version: SCHEMA_VERSION,
            bookname: meta_map.get("bookname").cloned().unwrap_or_default(),
            word_count,
            source: meta_map.get("source").cloned().unwrap_or_default(),
            installed_at: meta_map.get("installed_at").cloned().unwrap_or_default(),
            wotd_seed,
            wotd_pool_size,
        };

        Ok(OpenStoreOutcome::Ready(Self {
            conn: Mutex::new(conn),
            metadata,
            pool_sizes,
            letter_counts,
        }))
    }

    /// Returns cached store metadata loaded at open time.
    pub fn metadata(&self) -> &StoreMetadata {
        &self.metadata
    }

    /// Looks up a word via exact, alias, or lemma fallback; returns suggestions on miss.
    pub fn lookup(&self, word: &str) -> Result<Result<LookupResult, Vec<String>>, DictionaryError> {
        let norm = normalize_headword(word);
        if norm.is_empty() {
            return Ok(Err(Vec::new()));
        }
        let folded = fold_alias(word);
        let compact = compact_hyphen_apostrophe_alias(word);

        let conn = self.conn.lock();

        if let Some(entry) = fetch_entry_by_normalized(&conn, &norm)? {
            return finish_lookup(&conn, entry, MatchKind::Exact);
        }

        if let Some(entry) = fetch_entry_by_alias(&conn, &norm)? {
            return finish_lookup(&conn, entry, MatchKind::Alias);
        }
        if !folded.is_empty() && folded != norm {
            if let Some(entry) = fetch_entry_by_normalized(&conn, &folded)? {
                return finish_lookup(&conn, entry, MatchKind::Alias);
            }
            if let Some(entry) = fetch_entry_by_alias(&conn, &folded)? {
                return finish_lookup(&conn, entry, MatchKind::Alias);
            }
        }
        if let Some(ref c) = compact
            && c != &norm
            && c != &folded
        {
            if let Some(entry) = fetch_entry_by_normalized(&conn, c)? {
                return finish_lookup(&conn, entry, MatchKind::Alias);
            }
            if let Some(entry) = fetch_entry_by_alias(&conn, c)? {
                return finish_lookup(&conn, entry, MatchKind::Alias);
            }
        }

        let mut lemma_forms = lemma_candidates(&norm);
        if !folded.is_empty() && folded != norm {
            for cand in lemma_candidates(&folded) {
                if !lemma_forms.contains(&cand) {
                    lemma_forms.push(cand);
                }
            }
        }
        for cand in &lemma_forms {
            if let Some(entry) = fetch_entry_by_normalized(&conn, cand)? {
                return finish_lookup(&conn, entry, MatchKind::Lemma);
            }
        }
        for cand in &lemma_forms {
            if let Some(entry) = fetch_entry_by_alias(&conn, cand)? {
                return finish_lookup(&conn, entry, MatchKind::Lemma);
            }
        }

        let suggestions = suggest_headwords(&conn, &norm, &make_sort_key(word))?;
        Ok(Err(suggestions))
    }

    /// Searches entries in headword or FTS5 fulltext mode with offset pagination.
    pub fn search(
        &self,
        query: &str,
        mode: SearchMode,
        limit: usize,
        offset: usize,
    ) -> Result<SearchResult, DictionaryError> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(SearchResult {
                items: Vec::new(),
                total: 0,
                mode,
            });
        }

        let conn = self.conn.lock();
        match mode {
            SearchMode::Headword => search_headword(&conn, trimmed, limit, offset),
            SearchMode::Fulltext => search_fulltext(&conn, trimmed, limit, offset),
        }
    }

    /// Lists entries within an alphabetical bucket (`A`–`Z` or `#`) with cursor pagination.
    pub fn browse(
        &self,
        letter: &str,
        after_sort_key: Option<&str>,
        limit: usize,
    ) -> Result<BrowseResult, DictionaryError> {
        let canonical = canonical_browse_letter(letter);
        let letters = self.letter_counts.clone();
        if limit == 0 {
            return Ok(BrowseResult {
                letter: canonical,
                letters,
                items: Vec::new(),
                next_cursor: None,
            });
        }

        let conn = self.conn.lock();
        let (items, next_cursor) = browse_bucket(&conn, &canonical, after_sort_key, limit)?;

        Ok(BrowseResult {
            letter: canonical,
            letters,
            items,
            next_cursor,
        })
    }

    /// Returns the deterministic Word of the Day entry for `date`.
    pub fn wotd(&self, date: NaiveDate) -> Result<WotdResult, DictionaryError> {
        let conn = self.conn.lock();
        let (band, entry) = match band_and_slot_for_date(date, &self.pool_sizes) {
            Some((band, slot)) => {
                let entry = fetch_wotd_slot(&conn, band, slot)?.ok_or_else(|| {
                    DictionaryError::InvalidStarDict(format!(
                        "missing wotd_pool slot ({}, {slot})",
                        band.as_str()
                    ))
                })?;
                (band, entry)
            }
            None => {
                let epoch = NaiveDate::from_ymd_opt(2026, 1, 1).expect("valid epoch");
                let day_index = i128::from((date - epoch).num_days());
                let entry = fetch_fallback_entry_by_offset(&conn, day_index)?;
                (WotdBand::MidTail, entry)
            }
        };

        Ok(WotdResult {
            date: date.format("%Y-%m-%d").to_string(),
            band,
            entry,
        })
    }

    /// Returns a freshly sampled entry from the stratified WOTD pool.
    pub fn random_entry(&self) -> Result<RandomWordResult, DictionaryError> {
        let seed = next_random_seed();
        let conn = self.conn.lock();
        let (band, entry) = match pick_random_band_and_slot(seed, &self.pool_sizes) {
            Some((band, slot)) => {
                let entry = fetch_wotd_slot(&conn, band, slot)?.ok_or_else(|| {
                    DictionaryError::InvalidStarDict(format!(
                        "missing wotd_pool slot ({}, {slot})",
                        band.as_str()
                    ))
                })?;
                (band, entry)
            }
            None => {
                let entry = fetch_fallback_entry_by_offset(&conn, i128::from(seed))?;
                (WotdBand::MidTail, entry)
            }
        };

        Ok(RandomWordResult { band, entry })
    }
}

fn is_missing_table_error(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(_, Some(msg)) if msg.contains("no such table")
    )
}

fn load_meta_map(conn: &Connection) -> rusqlite::Result<HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT key, value FROM meta")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut map = HashMap::new();
    for row in rows {
        let (k, v) = row?;
        map.insert(k, v);
    }
    Ok(map)
}

fn load_pool_sizes(conn: &Connection) -> rusqlite::Result<HashMap<WotdBand, usize>> {
    let mut sizes = HashMap::from([
        (WotdBand::Familiar, 0),
        (WotdBand::MidTail, 0),
        (WotdBand::RareGem, 0),
    ]);
    let mut stmt = conn.prepare("SELECT band, COUNT(*) FROM wotd_pool GROUP BY band")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (band_str, count) = row?;
        if let Some(band) = WotdBand::from_str(&band_str) {
            sizes.insert(band, count.max(0) as usize);
        }
    }
    Ok(sizes)
}

fn load_letter_counts(conn: &Connection) -> rusqlite::Result<Vec<LetterCount>> {
    let mut counts: HashMap<String, u64> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT
            CASE
                WHEN substr(sort_key, 1, 1) BETWEEN 'a' AND 'z' THEN upper(substr(sort_key, 1, 1))
                ELSE '#'
            END AS bucket,
            COUNT(*)
        FROM entries
        GROUP BY bucket",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (bucket, count) = row?;
        counts.insert(bucket, count.max(0) as u64);
    }

    let mut out = Vec::with_capacity(27);
    for ch in 'A'..='Z' {
        let letter = ch.to_string();
        let count = counts.get(&letter).copied().unwrap_or(0);
        out.push(LetterCount { letter, count });
    }
    let non_alpha = counts.get("#").copied().unwrap_or(0);
    out.push(LetterCount {
        letter: "#".to_string(),
        count: non_alpha,
    });
    Ok(out)
}

fn entry_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DictionaryEntry> {
    let parsed_json: String = row.get(7)?;
    let homographs: Vec<ParsedHomograph> = serde_json::from_str(&parsed_json).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(DictionaryEntry {
        id: row.get(0)?,
        headword: row.get(1)?,
        normalized: row.get(2)?,
        sort_key: row.get(3)?,
        pronunciation: row.get(4)?,
        part_of_speech: row.get(5)?,
        lead_definition: row.get(6)?,
        homographs,
        raw_text: row.get(8)?,
    })
}

fn summary_from_row(
    row: &rusqlite::Row<'_>,
    with_snippet: bool,
) -> rusqlite::Result<DictionaryEntrySummary> {
    let snippet = if with_snippet { row.get(6)? } else { None };
    Ok(DictionaryEntrySummary {
        id: row.get(0)?,
        headword: row.get(1)?,
        normalized: row.get(2)?,
        sort_key: row.get(3)?,
        part_of_speech: row.get(4)?,
        lead_definition: row.get(5)?,
        snippet,
    })
}

fn fetch_entry_by_normalized(
    conn: &Connection,
    normalized: &str,
) -> Result<Option<DictionaryEntry>, DictionaryError> {
    let sql = format!("SELECT {ENTRY_SELECT_COLS} FROM entries e WHERE e.normalized = ?1 LIMIT 1");
    conn.query_row(&sql, [normalized], entry_from_row)
        .optional()
        .map_err(DictionaryError::from)
}

fn fetch_entry_by_alias(
    conn: &Connection,
    normalized: &str,
) -> Result<Option<DictionaryEntry>, DictionaryError> {
    let sql = format!(
        "SELECT {ENTRY_SELECT_COLS}
         FROM aliases a
         JOIN entries e ON e.id = a.entry_id
         WHERE a.normalized = ?1
         ORDER BY a.entry_id ASC
         LIMIT 1"
    );
    conn.query_row(&sql, [normalized], entry_from_row)
        .optional()
        .map_err(DictionaryError::from)
}

fn finish_lookup(
    conn: &Connection,
    entry: DictionaryEntry,
    matched_via: MatchKind,
) -> Result<Result<LookupResult, Vec<String>>, DictionaryError> {
    let related = resolve_related_headwords(conn, &entry)?;
    Ok(Ok(LookupResult {
        entry,
        matched_via,
        related,
    }))
}

fn resolve_related_headwords(
    conn: &Connection,
    entry: &DictionaryEntry,
) -> Result<Vec<String>, DictionaryError> {
    let mut related = Vec::new();
    let mut seen_ids = HashSet::from([entry.id]);

    let mut stmt_entry =
        conn.prepare_cached("SELECT id, headword FROM entries WHERE normalized = ?1 LIMIT 1")?;
    let mut stmt_alias = conn.prepare_cached(
        "SELECT e.id, e.headword
         FROM aliases a
         JOIN entries e ON e.id = a.entry_id
         WHERE a.normalized = ?1
         ORDER BY a.entry_id ASC
         LIMIT 1",
    )?;

    let mut resolve_form = |form: &str| -> Result<Option<(i64, String)>, DictionaryError> {
        if form.is_empty() {
            return Ok(None);
        }
        if let Some(hit) = stmt_entry
            .query_row([form], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .optional()?
        {
            return Ok(Some(hit));
        }
        stmt_alias
            .query_row([form], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .optional()
            .map_err(DictionaryError::from)
    };

    'outer: for homograph in &entry.homographs {
        for candidate in homograph
            .cross_references
            .iter()
            .chain(homograph.synonyms.iter())
        {
            let norm = normalize_headword(candidate);
            let mut hit = resolve_form(&norm)?;
            if hit.is_none() {
                let folded = fold_alias(candidate);
                if folded != norm {
                    hit = resolve_form(&folded)?;
                }
            }
            if let Some((target_id, headword)) = hit
                && seen_ids.insert(target_id)
            {
                related.push(headword);
                if related.len() >= MAX_RELATED_HEADWORDS {
                    break 'outer;
                }
            }
        }
    }

    Ok(related)
}

fn suggest_headwords(
    conn: &Connection,
    norm: &str,
    sort_key: &str,
) -> Result<Vec<String>, DictionaryError> {
    let mut suggestions = Vec::new();
    let mut seen = HashSet::new();

    collect_prefix_headwords(conn, "normalized", norm, MAX_LOOKUP_SUGGESTIONS, |hw, _| {
        if seen.insert(hw.clone()) {
            suggestions.push(hw);
        }
    })?;

    if suggestions.len() < MAX_LOOKUP_SUGGESTIONS && !sort_key.is_empty() && sort_key != norm {
        collect_prefix_headwords(
            conn,
            "sort_key",
            sort_key,
            MAX_LOOKUP_SUGGESTIONS,
            |hw, _| {
                if suggestions.len() < MAX_LOOKUP_SUGGESTIONS && seen.insert(hw.clone()) {
                    suggestions.push(hw);
                }
            },
        )?;
    }

    if suggestions.len() < MAX_LOOKUP_SUGGESTIONS {
        let mut fallback: Vec<(String, String, String)> = Vec::new();
        let norm_chars: Vec<char> = norm.chars().collect();
        let min_prefix = if norm_chars.len() <= 2 { 1 } else { 2 };

        for prefix_len in (min_prefix..norm_chars.len()).rev() {
            let prefix: String = norm_chars[..prefix_len].iter().collect();
            collect_prefix_headwords(
                conn,
                "normalized",
                &prefix,
                MAX_FALLBACK_CANDIDATES,
                |hw, cand_norm| {
                    if !seen.contains(&hw) {
                        fallback.push((hw, cand_norm.clone(), make_sort_key(&cand_norm)));
                    }
                },
            )?;
            if !fallback.is_empty() {
                break;
            }
        }

        if fallback.is_empty() && !sort_key.is_empty() {
            let sk_chars: Vec<char> = sort_key.chars().collect();
            let min_prefix = if sk_chars.len() <= 2 { 1 } else { 2 };
            for prefix_len in (min_prefix..sk_chars.len()).rev() {
                let prefix: String = sk_chars[..prefix_len].iter().collect();
                collect_prefix_headwords(
                    conn,
                    "sort_key",
                    &prefix,
                    MAX_FALLBACK_CANDIDATES,
                    |hw, cand_norm| {
                        if !seen.contains(&hw) {
                            fallback.push((hw, cand_norm.clone(), make_sort_key(&cand_norm)));
                        }
                    },
                )?;
                if !fallback.is_empty() {
                    break;
                }
            }
        }

        fallback.sort_by(|a, b| {
            let da = edit_distance(norm, &a.1);
            let db = edit_distance(norm, &b.1);
            da.cmp(&db).then_with(|| a.2.cmp(&b.2))
        });

        for (hw, _, _) in fallback {
            if suggestions.len() >= MAX_LOOKUP_SUGGESTIONS {
                break;
            }
            if seen.insert(hw.clone()) {
                suggestions.push(hw);
            }
        }
    }

    Ok(suggestions)
}

fn collect_prefix_headwords(
    conn: &Connection,
    column: &str,
    prefix: &str,
    limit: usize,
    mut on_row: impl FnMut(String, String),
) -> Result<(), DictionaryError> {
    let Some(upper) = prefix_upper_bound(prefix) else {
        return Ok(());
    };
    let sql = match column {
        "normalized" => {
            "SELECT headword, normalized FROM entries
             WHERE normalized >= ?1 AND normalized < ?2
             ORDER BY sort_key ASC, id ASC
             LIMIT ?3"
        }
        "sort_key" => {
            "SELECT headword, normalized FROM entries
             WHERE sort_key >= ?1 AND sort_key < ?2
             ORDER BY sort_key ASC, id ASC
             LIMIT ?3"
        }
        _ => return Ok(()),
    };
    let mut stmt = conn.prepare_cached(sql)?;
    let rows = stmt.query_map(params![prefix, upper, clamp_sqlite_i64(limit)], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (hw, norm) = row?;
        on_row(hw, norm);
    }
    Ok(())
}

fn clamp_sqlite_i64(value: usize) -> i64 {
    value.min(i64::MAX as usize) as i64
}

fn search_headword(
    conn: &Connection,
    query: &str,
    limit: usize,
    offset: usize,
) -> Result<SearchResult, DictionaryError> {
    let norm = normalize_headword(query);
    let sk = make_sort_key(query);
    let norm_upper = prefix_upper_bound(&norm);
    let sk_upper = prefix_upper_bound(&sk);
    let safe_limit = clamp_sqlite_i64(limit);
    let safe_offset = clamp_sqlite_i64(offset);

    let prefix_where = "
        e.normalized = ?1
        OR (?2 IS NOT NULL AND e.normalized >= ?1 AND e.normalized < ?2)
        OR (?3 != '' AND ?4 IS NOT NULL AND e.sort_key >= ?3 AND e.sort_key < ?4)
    ";
    let prefix_count_sql = format!("SELECT COUNT(*) FROM entries e WHERE {prefix_where}");
    let prefix_total: u64 = conn.query_row(
        &prefix_count_sql,
        params![norm, norm_upper, sk, sk_upper],
        |row| row.get::<_, i64>(0).map(|n| n.max(0) as u64),
    )?;

    let needed = (offset as u128).saturating_add(limit as u128);
    let needs_fallback =
        norm.chars().count() >= 3 && (prefix_total == 0 || u128::from(prefix_total) < needed);

    if !needs_fallback {
        if prefix_total == 0 || limit == 0 || (offset as u128) >= u128::from(prefix_total) {
            return Ok(SearchResult {
                items: Vec::new(),
                total: prefix_total,
                mode: SearchMode::Headword,
            });
        }

        let prefix_select_sql = format!(
            "SELECT {SUMMARY_SELECT_COLS}
             FROM entries e
             WHERE {prefix_where}
             ORDER BY
                 CASE
                     WHEN e.normalized = ?1 THEN 0
                     WHEN (?3 != '' AND e.sort_key = ?3) THEN 1
                     ELSE 2
                 END ASC,
                 e.sort_key ASC,
                 e.id ASC
             LIMIT ?5 OFFSET ?6"
        );
        let mut stmt = conn.prepare(&prefix_select_sql)?;
        let rows = stmt.query_map(
            params![norm, norm_upper, sk, sk_upper, safe_limit, safe_offset],
            |row| summary_from_row(row, false),
        )?;
        let items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        return Ok(SearchResult {
            items,
            total: prefix_total,
            mode: SearchMode::Headword,
        });
    }

    let fts_hw_query = fts_headword_query(query);
    let where_clause = "
        e.normalized = ?1
        OR (?2 IS NOT NULL AND e.normalized >= ?1 AND e.normalized < ?2)
        OR (?3 != '' AND ?4 IS NOT NULL AND e.sort_key >= ?3 AND e.sort_key < ?4)
        OR (?1 != '' AND instr(e.normalized, ?1) > 0)
        OR (?3 != '' AND instr(e.sort_key, ?3) > 0)
        OR (?5 != '' AND e.id IN (SELECT rowid FROM entries_fts WHERE entries_fts MATCH ?5))
    ";

    let count_sql = format!("SELECT COUNT(*) FROM entries e WHERE {where_clause}");
    let total: u64 = conn.query_row(
        &count_sql,
        params![norm, norm_upper, sk, sk_upper, fts_hw_query],
        |row| row.get::<_, i64>(0).map(|n| n.max(0) as u64),
    )?;

    if total == 0 || limit == 0 || (offset as u128) >= u128::from(total) {
        return Ok(SearchResult {
            items: Vec::new(),
            total,
            mode: SearchMode::Headword,
        });
    }

    let select_sql = format!(
        "SELECT {SUMMARY_SELECT_COLS}
         FROM entries e
         WHERE {where_clause}
         ORDER BY
             CASE
                 WHEN e.normalized = ?1 THEN 0
                 WHEN (?3 != '' AND e.sort_key = ?3) THEN 1
                 WHEN (?2 IS NOT NULL AND e.normalized >= ?1 AND e.normalized < ?2)
                   OR (?3 != '' AND ?4 IS NOT NULL AND e.sort_key >= ?3 AND e.sort_key < ?4) THEN 2
                 ELSE 3
             END ASC,
             e.sort_key ASC,
             e.id ASC
         LIMIT ?6 OFFSET ?7"
    );

    let mut stmt = conn.prepare(&select_sql)?;
    let rows = stmt.query_map(
        params![
            norm,
            norm_upper,
            sk,
            sk_upper,
            fts_hw_query,
            safe_limit,
            safe_offset
        ],
        |row| summary_from_row(row, false),
    )?;
    let items = rows.collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(SearchResult {
        items,
        total,
        mode: SearchMode::Headword,
    })
}

fn search_fulltext(
    conn: &Connection,
    query: &str,
    limit: usize,
    offset: usize,
) -> Result<SearchResult, DictionaryError> {
    let fts_query = fts_escape(query);
    if fts_query.is_empty() {
        return Ok(SearchResult {
            items: Vec::new(),
            total: 0,
            mode: SearchMode::Fulltext,
        });
    }

    let total: u64 = conn.query_row(
        "SELECT COUNT(*) FROM entries_fts WHERE entries_fts MATCH ?1",
        [&fts_query],
        |row| row.get::<_, i64>(0).map(|n| n.max(0) as u64),
    )?;

    if total == 0 || limit == 0 || (offset as u128) >= u128::from(total) {
        return Ok(SearchResult {
            items: Vec::new(),
            total,
            mode: SearchMode::Fulltext,
        });
    }

    let sql = format!(
        "SELECT
            {SUMMARY_SELECT_COLS},
            CASE
                WHEN instr(snippet(entries_fts, 2, '<mark>', '</mark>', '…', 24), '<mark>') > 0
                    THEN snippet(entries_fts, 2, '<mark>', '</mark>', '…', 24)
                WHEN instr(snippet(entries_fts, 1, '<mark>', '</mark>', '…', 24), '<mark>') > 0
                    THEN snippet(entries_fts, 1, '<mark>', '</mark>', '…', 24)
                ELSE snippet(entries_fts, -1, '<mark>', '</mark>', '…', 24)
            END AS snippet
         FROM entries_fts
         JOIN entries e ON e.id = entries_fts.rowid
         WHERE entries_fts MATCH ?1
         ORDER BY bm25(entries_fts, 10.0, 5.0, 1.0) ASC, e.id ASC
         LIMIT ?2 OFFSET ?3"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![fts_query, clamp_sqlite_i64(limit), clamp_sqlite_i64(offset)],
        |row| summary_from_row(row, true),
    )?;
    let items = rows.collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(SearchResult {
        items,
        total,
        mode: SearchMode::Fulltext,
    })
}

fn canonical_browse_letter(letter: &str) -> String {
    let trimmed = letter.trim();
    match trimmed.chars().next() {
        None => "A".to_string(),
        Some(ch) if ch.is_ascii_alphabetic() => ch.to_ascii_uppercase().to_string(),
        Some(_) => "#".to_string(),
    }
}

fn parse_browse_cursor(after: Option<&str>) -> Option<(String, Option<i64>)> {
    let raw = after?.trim();
    if raw.is_empty() {
        return None;
    }
    if let Some((sk_part, id_part)) = raw.rsplit_once('|')
        && !id_part.is_empty()
        && id_part.chars().all(|c| c.is_ascii_digit())
        && let Ok(id) = id_part.parse::<i64>()
    {
        return Some((make_sort_key(sk_part), Some(id)));
    }
    Some((make_sort_key(raw), None))
}

fn browse_bucket(
    conn: &Connection,
    canonical_letter: &str,
    after_sort_key: Option<&str>,
    limit: usize,
) -> Result<(Vec<DictionaryEntrySummary>, Option<String>), DictionaryError> {
    let mut clauses: Vec<String> = Vec::new();
    let mut bind_values: Vec<Value> = Vec::new();

    if canonical_letter == "#" {
        clauses.push("(e.sort_key < 'a' OR e.sort_key >= '{')".to_string());
    } else {
        let lower = canonical_letter.to_ascii_lowercase();
        let upper = char::from(lower.as_bytes()[0] + 1).to_string();
        let p1 = bind_values.len() + 1;
        bind_values.push(Value::Text(lower));
        let p2 = bind_values.len() + 1;
        bind_values.push(Value::Text(upper));
        clauses.push(format!("e.sort_key >= ?{p1} AND e.sort_key < ?{p2}"));
    }

    match parse_browse_cursor(after_sort_key) {
        Some((cursor_sk, Some(cursor_id))) => {
            let p_sk = bind_values.len() + 1;
            bind_values.push(Value::Text(cursor_sk));
            let p_id = bind_values.len() + 1;
            bind_values.push(Value::Integer(cursor_id));
            clauses.push(format!(
                "(e.sort_key > ?{p_sk} OR (e.sort_key = ?{p_sk} AND e.id > ?{p_id}))"
            ));
        }
        Some((cursor_sk, None)) => {
            let p_sk = bind_values.len() + 1;
            bind_values.push(Value::Text(cursor_sk));
            clauses.push(format!("e.sort_key > ?{p_sk}"));
        }
        None => {}
    }

    let p_limit = bind_values.len() + 1;
    let fetch_limit = (limit.min((i64::MAX - 1) as usize) + 1) as i64;
    bind_values.push(Value::Integer(fetch_limit));

    let sql = format!(
        "SELECT {SUMMARY_SELECT_COLS}
         FROM entries e
         WHERE {}
         ORDER BY e.sort_key ASC, e.id ASC
         LIMIT ?{p_limit}",
        clauses.join(" AND ")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt
        .query_map(params_from_iter(bind_values.iter()), |row| {
            summary_from_row(row, false)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let next_cursor = if rows.len() > limit {
        let next_item = rows.pop();
        let last_item = rows.last();
        match (last_item, next_item) {
            (Some(last), Some(next))
                if next.sort_key == last.sort_key || last.sort_key.is_empty() =>
            {
                Some(format!("{}|{}", last.sort_key, last.id))
            }
            (Some(last), _) => Some(last.sort_key.clone()),
            _ => None,
        }
    } else {
        None
    };

    Ok((rows, next_cursor))
}

fn fetch_wotd_slot(
    conn: &Connection,
    band: WotdBand,
    slot: usize,
) -> Result<Option<DictionaryEntry>, DictionaryError> {
    let sql = format!(
        "SELECT {ENTRY_SELECT_COLS}
         FROM wotd_pool p
         JOIN entries e ON e.id = p.entry_id
         WHERE p.band = ?1 AND p.band_rank = ?2
         LIMIT 1"
    );
    conn.query_row(&sql, params![band.as_str(), slot as i64], entry_from_row)
        .optional()
        .map_err(DictionaryError::from)
}

fn fetch_fallback_entry_by_offset(
    conn: &Connection,
    index: i128,
) -> Result<DictionaryEntry, DictionaryError> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM entries", [], |row| row.get(0))?;
    if count <= 0 {
        return Err(DictionaryError::InvalidStarDict(
            "dictionary store contains no entries".to_string(),
        ));
    }
    let offset = index.rem_euclid(i128::from(count)) as i64;
    let sql = format!(
        "SELECT {ENTRY_SELECT_COLS}
         FROM entries e
         ORDER BY e.id ASC
         LIMIT 1 OFFSET ?1"
    );
    conn.query_row(&sql, [offset], entry_from_row)
        .map_err(DictionaryError::from)
}

fn next_random_seed() -> u64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64;
    let seq = RANDOM_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut z = nanos ^ seq.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

fn compact_hyphen_apostrophe_alias(raw: &str) -> Option<String> {
    if !raw.contains(['-', '\'', '’']) {
        return None;
    }
    let stripped: String = raw
        .chars()
        .filter(|&c| !matches!(c, '-' | '\'' | '’'))
        .collect();
    let folded = fold_alias(&stripped);
    (!folded.is_empty()).then_some(folded)
}

fn prefix_upper_bound(prefix: &str) -> Option<String> {
    if prefix.is_empty() {
        return None;
    }
    let mut chars: Vec<char> = prefix.chars().collect();
    while let Some(last) = chars.pop() {
        if let Some(next) = char::from_u32(u32::from(last) + 1) {
            chars.push(next);
            return Some(chars.into_iter().collect());
        }
        if last == '\u{D7FF}' {
            chars.push('\u{E000}');
            return Some(chars.into_iter().collect());
        }
    }
    None
}

fn edit_distance(a: &str, b: &str) -> usize {
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();
    let m = a_chars.len();
    let n = b_chars.len();
    let mut prev: Vec<usize> = (0..=n).collect();
    let mut curr = vec![0usize; n + 1];

    for i in 1..=m {
        curr[0] = i;
        for j in 1..=n {
            let cost = usize::from(a_chars[i - 1] != b_chars[j - 1]);
            curr[j] = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[n]
}

/// Generates plausible English base-form lemma candidates of length >= 3 chars.
fn lemma_candidates(normalized: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |cand: String| {
        if cand.chars().count() >= 3 && cand != normalized && !out.contains(&cand) {
            out.push(cand);
        }
    };

    if let Some(stem) = normalized.strip_suffix("ies") {
        push(format!("{stem}y"));
    }
    if let Some(stem_es) = normalized.strip_suffix("es") {
        let prefer_es = stem_es.ends_with('s')
            || stem_es.ends_with('x')
            || stem_es.ends_with('z')
            || stem_es.ends_with("ch")
            || stem_es.ends_with("sh")
            || stem_es.ends_with('o');
        if prefer_es {
            push(stem_es.to_string());
            if let Some(stem_s) = normalized.strip_suffix('s') {
                push(stem_s.to_string());
            }
        } else {
            if let Some(stem_s) = normalized.strip_suffix('s') {
                push(stem_s.to_string());
            }
            push(stem_es.to_string());
        }
    } else if let Some(stem_s) = normalized.strip_suffix('s') {
        push(stem_s.to_string());
    }

    if let Some(stem) = normalized.strip_suffix("ied") {
        push(format!("{stem}y"));
    }
    if let Some(stem) = normalized.strip_suffix("ed") {
        push(stem.to_string());
        push(format!("{stem}e"));
        if let Some(dedoubled) = dedouble_trailing_consonant(stem) {
            push(dedoubled);
        }
    }
    if let Some(stem) = normalized.strip_suffix("ing") {
        push(stem.to_string());
        push(format!("{stem}e"));
        if let Some(dedoubled) = dedouble_trailing_consonant(stem) {
            push(dedoubled);
        }
    }
    if let Some(stem) = normalized.strip_suffix("ly") {
        push(stem.to_string());
        if let Some(base) = stem.strip_suffix('i') {
            push(format!("{base}y"));
        }
    }

    out
}

fn dedouble_trailing_consonant(stem: &str) -> Option<String> {
    let bytes = stem.as_bytes();
    if bytes.len() < 2 {
        return None;
    }
    let last = bytes[bytes.len() - 1];
    let prev = bytes[bytes.len() - 2];
    if last == prev
        && last.is_ascii_alphabetic()
        && !matches!(last, b'a' | b'e' | b'i' | b'o' | b'u')
    {
        Some(stem[..stem.len() - 1].to_string())
    } else {
        None
    }
}

/// Quotes tokens safely for SQLite FTS5 `MATCH` queries.
fn fts_escape(raw: &str) -> String {
    let mut quoted = Vec::new();
    for token in raw.split_whitespace() {
        if !token.chars().any(char::is_alphanumeric) {
            continue;
        }
        let escaped = token.replace('"', "\"\"");
        quoted.push(format!("\"{escaped}\""));
    }
    quoted.join(" ")
}

fn fts_headword_query(raw: &str) -> String {
    let escaped = fts_escape(raw);
    if escaped.is_empty() {
        return String::new();
    }
    escaped
        .split(' ')
        .filter(|t| !t.is_empty())
        .map(|t| format!("headword : {t}"))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DEFAULT_WOTD_SEED;
    use crate::stardict::{RawStarDictRecord, StarDictMeta};

    fn sample_stardict_data() -> RawStarDictData {
        let records = vec![
            RawStarDictRecord {
                headword: "Apricity".into(),
                text: "Apricity, n. Etym: [L. apricitas.] 1. The warmth of the sun in winter, a genial and cheering mildness of weather.\n2. (Poet.) Bright winter sunshine felt upon sheltered stone.\n\"Sweet apricity of December noons.\" --Cockeram.\nSyn. -- Sunshine, Calm.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Alabaster".into(),
                text: "Alabaster, n. Etym: [L. alabaster.] 1. A fine-textured translucent gypsum used for carving vessels and serene ornament.\n2. (Poet.) Pale luminous smoothness resembling carved stone.\n\"Smooth as monumental alabaster.\" --Shak.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Brood".into(),
                text: "Brood, v. i. Etym: [AS. brod.] 1. To sit over eggs to hatch them; to remain in quiet meditation.\n2. (Poet.) To hang silently over water or still fields in winter light.\n\"O'er the calm waters brooding gently.\" --Milton.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Calm".into(),
                text: "Calm, a. Etym: [F. calme.] 1. Still; quiet; undisturbed by wind or tumult.\n\"A calm and quiet sea.\" --Dryden.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Halcyon".into(),
                text: "Halcyon, n. Etym: [L., fr. Gr. kingfisher.] 1. (Poet.) A fabled bird supposed to breed in a nest floating on the sea at the winter solstice and charm the wind and waves. See {Calm}, {Halcyon}, and {Nonexistent}.\n\"And birds of calm sit brooding on the charmed wave.\" --Milton.\nSyn. -- Calm, Brood, MissingSyn.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Naïve".into(),
                text: "Naïve, a. Etym: [F.] 1. Having native or unaffected simplicity; ingenuous and artless.\n\"A naïve grace of expression.\" --Arnold.\n[1913 Webster]".into(),
                is_html: false,
            },
        ];

        RawStarDictData {
            meta: StarDictMeta {
                bookname: "Webster's Revised Unabridged Dictionary (1913)".into(),
                wordcount: records.len(),
                idxoffsetbits: 32,
                sametypesequence: Some("m".into()),
            },
            records,
            synonyms: vec![("winter sun".into(), 0)],
        }
    }

    #[test]
    fn builds_atomically_and_opens_store() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("nested").join("websters1913.db");
        assert!(matches!(
            DictionaryStore::open(&db_path).unwrap(),
            OpenStoreOutcome::Missing
        ));

        let data = sample_stardict_data();
        let built_meta =
            build_store_atomic(&data, &db_path, "test://fixture", DEFAULT_WOTD_SEED).unwrap();
        assert_eq!(built_meta.schema_version, SCHEMA_VERSION);
        assert_eq!(
            built_meta.bookname,
            "Webster's Revised Unabridged Dictionary (1913)"
        );
        assert_eq!(built_meta.word_count, 6);
        assert_eq!(built_meta.source, "test://fixture");
        assert_eq!(built_meta.wotd_seed, DEFAULT_WOTD_SEED);
        assert!(!built_meta.installed_at.is_empty());
        assert!(built_meta.wotd_pool_size > 0);

        let leftovers: Vec<_> = std::fs::read_dir(db_path.parent().unwrap())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "unexpected temp files left behind: {leftovers:?}"
        );

        let store = match DictionaryStore::open(&db_path).unwrap() {
            OpenStoreOutcome::Ready(store) => store,
            other => panic!("expected Ready store, got {other:?}"),
        };
        assert_eq!(store.metadata(), &built_meta);
    }

    #[test]
    fn lookup_exact_alias_lemma_and_miss_suggestions() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        build_store_atomic(&sample_stardict_data(), &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let exact = store.lookup("Apricity").unwrap().unwrap();
        assert_eq!(exact.matched_via, MatchKind::Exact);
        assert_eq!(exact.entry.headword, "Apricity");
        assert!(exact.related.contains(&"Calm".to_string()));

        let alias_syn = store.lookup("winter sun").unwrap().unwrap();
        assert_eq!(alias_syn.matched_via, MatchKind::Alias);
        assert_eq!(alias_syn.entry.headword, "Apricity");

        let alias_diacritic = store.lookup("naive").unwrap().unwrap();
        assert_eq!(alias_diacritic.matched_via, MatchKind::Alias);
        assert_eq!(alias_diacritic.entry.headword, "Naïve");

        let lemma_plural = store.lookup("halcyons").unwrap().unwrap();
        assert_eq!(lemma_plural.matched_via, MatchKind::Lemma);
        assert_eq!(lemma_plural.entry.headword, "Halcyon");
        assert_eq!(
            lemma_plural.related,
            vec!["Calm".to_string(), "Brood".to_string()],
            "related should deduplicate, resolve only existing entries, and exclude self"
        );

        let lemma_ing = store.lookup("brooding").unwrap().unwrap();
        assert_eq!(lemma_ing.matched_via, MatchKind::Lemma);
        assert_eq!(lemma_ing.entry.headword, "Brood");

        let miss = store.lookup("halcy").unwrap().unwrap_err();
        assert!(
            miss.contains(&"Halcyon".to_string()),
            "expected suggestions to contain Halcyon, got {miss:?}"
        );
    }

    #[test]
    fn search_headword_and_fulltext_modes() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        let mut data = sample_stardict_data();
        data.records.push(RawStarDictRecord {
            headword: "Halcy".into(),
            text: "Halcy, n. 1. Short synthetic prefix test word.\n[1913 Webster]".into(),
            is_html: false,
        });
        data.meta.wordcount = data.records.len();

        build_store_atomic(&data, &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let headword_res = store.search("halcy", SearchMode::Headword, 10, 0).unwrap();
        assert_eq!(headword_res.mode, SearchMode::Headword);
        assert_eq!(headword_res.total, 2);
        assert_eq!(headword_res.items[0].headword, "Halcy");
        assert_eq!(headword_res.items[1].headword, "Halcyon");
        assert!(headword_res.items[0].snippet.is_none());

        let fulltext_res = store
            .search("kingfisher", SearchMode::Fulltext, 10, 0)
            .unwrap();
        assert_eq!(fulltext_res.mode, SearchMode::Fulltext);
        assert_eq!(fulltext_res.total, 1);
        assert_eq!(fulltext_res.items[0].headword, "Halcyon");
        let snippet = fulltext_res.items[0].snippet.as_deref().unwrap_or("");
        assert!(!snippet.is_empty());
        assert!(snippet.to_ascii_lowercase().contains("kingfisher"));

        // Ensure FTS5 special tokens and punctuation never produce SQL syntax errors.
        let safe_res = store
            .search("AND OR NOT \" ( ) : * ^ -", SearchMode::Fulltext, 10, 0)
            .unwrap();
        assert_eq!(safe_res.total, 0);
        assert!(safe_res.items.is_empty());
    }

    #[test]
    fn browse_alphabetical_cursor_and_letter_counts() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        build_store_atomic(&sample_stardict_data(), &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let page1 = store.browse("A", None, 1).unwrap();
        assert_eq!(page1.letter, "A");
        assert_eq!(page1.items.len(), 1);
        assert_eq!(page1.items[0].headword, "Alabaster");
        assert!(page1.next_cursor.is_some());

        let count_for = |letter: &str| {
            page1
                .letters
                .iter()
                .find(|lc| lc.letter == letter)
                .map(|lc| lc.count)
                .unwrap()
        };
        assert_eq!(count_for("A"), 2);
        assert_eq!(count_for("B"), 1);
        assert_eq!(count_for("C"), 1);
        assert_eq!(count_for("H"), 1);
        assert_eq!(count_for("N"), 1);
        assert_eq!(count_for("Z"), 0);
        assert_eq!(count_for("#"), 0);

        let page2 = store.browse("A", page1.next_cursor.as_deref(), 1).unwrap();
        assert_eq!(page2.items.len(), 1);
        assert_eq!(page2.items[0].headword, "Apricity");
        assert!(page2.next_cursor.is_none());
    }

    #[test]
    fn wotd_is_deterministic_and_random_returns_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        build_store_atomic(&sample_stardict_data(), &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store_a) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };
        let OpenStoreOutcome::Ready(store_b) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let date = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        let w1 = store_a.wotd(date).unwrap();
        let w2 = store_b.wotd(date).unwrap();
        assert_eq!(w1, w2);
        assert_eq!(w1.date, "2026-12-01");
        assert!(!w1.entry.headword.is_empty());

        let r1 = store_a.random_entry().unwrap();
        let r2 = store_a.random_entry().unwrap();
        assert!(!r1.entry.headword.is_empty());
        assert!(!r2.entry.headword.is_empty());
    }

    #[test]
    fn schema_version_mismatch_returns_needs_rebuild() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        build_store_atomic(&sample_stardict_data(), &db_path, "test", DEFAULT_WOTD_SEED).unwrap();

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE meta SET value = '999' WHERE key = 'schema_version'",
                [],
            )
            .unwrap();
        }
        assert!(matches!(
            DictionaryStore::open(&db_path).unwrap(),
            OpenStoreOutcome::NeedsRebuild {
                found_version: Some(ref v)
            } if v == "999"
        ));

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute("DELETE FROM meta WHERE key = 'schema_version'", [])
                .unwrap();
        }
        assert!(matches!(
            DictionaryStore::open(&db_path).unwrap(),
            OpenStoreOutcome::NeedsRebuild {
                found_version: None
            }
        ));
    }

    #[test]
    fn lemma_candidates_covers_inflections_and_min_len() {
        assert!(lemma_candidates("apricities").contains(&"apricity".to_string()));
        assert!(lemma_candidates("boxes").contains(&"box".to_string()));
        assert!(lemma_candidates("halcyons").contains(&"halcyon".to_string()));
        assert!(lemma_candidates("carried").contains(&"carry".to_string()));
        assert!(lemma_candidates("stopped").contains(&"stop".to_string()));
        assert!(lemma_candidates("hoped").contains(&"hope".to_string()));
        assert!(lemma_candidates("brooding").contains(&"brood".to_string()));
        assert!(lemma_candidates("running").contains(&"run".to_string()));
        assert!(lemma_candidates("making").contains(&"make".to_string()));
        assert!(lemma_candidates("sweetly").contains(&"sweet".to_string()));
        assert!(
            lemma_candidates("is").is_empty(),
            "candidates shorter than 3 chars must be excluded"
        );
        assert!(
            !lemma_candidates("lies").contains(&"ly".to_string()),
            "2-char candidate 'ly' must be excluded"
        );
    }

    #[test]
    fn fts_escape_neutralizes_operators_and_punctuation() {
        assert_eq!(fts_escape("kingfisher"), "\"kingfisher\"");
        assert_eq!(fts_escape("winter sun"), "\"winter\" \"sun\"");
        assert_eq!(
            fts_escape("AND OR NOT NEAR \"quote\""),
            "\"AND\" \"OR\" \"NOT\" \"NEAR\" \"\"\"quote\"\"\""
        );
        assert_eq!(fts_escape("()+-*^:"), "");
        assert_eq!(fts_escape("   "), "");
    }

    #[test]
    fn related_deduplicates_excludes_self_and_caps_at_twelve() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        let mut records: Vec<RawStarDictRecord> = (1..=15)
            .map(|i| RawStarDictRecord {
                headword: format!("Target{i}"),
                text: format!("Target{i}, n. 1. Synthetic target number {i}.\n[1913 Webster]"),
                is_html: false,
            })
            .collect();
        let refs: String = (1..=15)
            .map(|i| format!("{{Target{i}}}"))
            .collect::<Vec<_>>()
            .join(", ");
        records.push(RawStarDictRecord {
            headword: "Hub".into(),
            text: format!(
                "Hub, n. 1. Central test word. See {{Hub}}, {refs}, and {{Target1}}.\nSyn. -- Target2, Target15, MissingTarget.\n[1913 Webster]"
            ),
            is_html: false,
        });
        let data = RawStarDictData {
            meta: StarDictMeta {
                bookname: "Test".into(),
                wordcount: records.len(),
                idxoffsetbits: 32,
                sametypesequence: Some("m".into()),
            },
            records,
            synonyms: Vec::new(),
        };

        build_store_atomic(&data, &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let found = store.lookup("Hub").unwrap().unwrap();
        assert_eq!(found.related.len(), 12);
        assert!(!found.related.contains(&"Hub".to_string()));
        assert!(!found.related.contains(&"MissingTarget".to_string()));
        let unique: std::collections::HashSet<&String> = found.related.iter().collect();
        assert_eq!(unique.len(), 12);
    }

    #[test]
    fn browse_handles_identical_sort_keys_and_hash_bucket() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        let records = vec![
            RawStarDictRecord {
                headword: "Naive".into(),
                text: "Naive, a. 1. Plain form.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Naïve".into(),
                text: "Naïve, a. 1. Diaeresis form.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "1913".into(),
                text: "1913, n. 1. Dictionary year.\n[1913 Webster]".into(),
                is_html: false,
            },
        ];
        let data = RawStarDictData {
            meta: StarDictMeta {
                bookname: "Test".into(),
                wordcount: records.len(),
                idxoffsetbits: 32,
                sametypesequence: Some("m".into()),
            },
            records,
            synonyms: Vec::new(),
        };

        build_store_atomic(&data, &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let n1 = store.browse("N", None, 1).unwrap();
        assert_eq!(n1.items.len(), 1);
        assert!(n1.next_cursor.is_some());
        let n2 = store.browse("N", n1.next_cursor.as_deref(), 1).unwrap();
        assert_eq!(n2.items.len(), 1);
        assert!(n2.next_cursor.is_none());
        assert_ne!(n1.items[0].headword, n2.items[0].headword);

        let hash_page = store.browse("#", None, 10).unwrap();
        assert_eq!(hash_page.letter, "#");
        assert_eq!(hash_page.items.len(), 1);
        assert_eq!(hash_page.items[0].headword, "1913");
    }

    #[test]
    fn hyphen_aliases_longest_common_prefix_and_diacritic_fts() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        let mut data = sample_stardict_data();
        data.records.push(RawStarDictRecord {
            headword: "To-day".into(),
            text: "To-day, n. 1. On this day; the present day.\n[1913 Webster]".into(),
            is_html: false,
        });
        data.records.push(RawStarDictRecord {
            headword: "Sun of Winter".into(),
            text: "Sun of Winter, n. 1. Low-angle afternoon radiance.\n[1913 Webster]".into(),
            is_html: false,
        });
        data.meta.wordcount = data.records.len();

        build_store_atomic(&data, &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let today = store.lookup("today").unwrap().unwrap();
        assert_eq!(today.matched_via, MatchKind::Alias);
        assert_eq!(today.entry.headword, "To-day");

        // Longest common prefix fallback when full query is not a prefix of any headword.
        let typo_miss = store.lookup("apricitx").unwrap().unwrap_err();
        assert!(typo_miss.contains(&"Apricity".to_string()));

        // Diacritic-insensitive FTS5 fulltext match (`remove_diacritics 2`).
        let naive_ft = store.search("naive", SearchMode::Fulltext, 10, 0).unwrap();
        assert_eq!(naive_ft.total, 1);
        assert_eq!(naive_ft.items[0].headword, "Naïve");

        // Multi-word headword search with offset pagination.
        let hw_multi = store
            .search("winter sun", SearchMode::Headword, 10, 0)
            .unwrap();
        assert_eq!(hw_multi.total, 1);
        assert_eq!(hw_multi.items[0].headword, "Sun of Winter");

        let paged = store.search("a", SearchMode::Headword, 1, 1).unwrap();
        assert_eq!(paged.items.len(), 1);
        assert!(paged.total > 1);
    }

    #[test]
    fn empty_db_without_meta_returns_needs_rebuild_and_atomic_rebuild_replaces() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        std::fs::write(&db_path, b"").unwrap();

        assert!(matches!(
            DictionaryStore::open(&db_path).unwrap(),
            OpenStoreOutcome::NeedsRebuild {
                found_version: None
            }
        ));

        let rebuilt_meta = build_store_atomic(
            &sample_stardict_data(),
            &db_path,
            "rebuilt",
            DEFAULT_WOTD_SEED,
        )
        .unwrap();
        assert_eq!(rebuilt_meta.word_count, 6);

        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready after atomic rebuild");
        };
        assert_eq!(store.metadata().source, "rebuilt");
    }

    #[test]
    fn browse_hash_bucket_with_empty_sort_key_advances_without_looping() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        let records = vec![
            RawStarDictRecord {
                headword: "---".into(),
                text: "---, n. 1. First punctuation-only entry.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "...".into(),
                text: "..., n. 1. Second punctuation-only entry.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "1913".into(),
                text: "1913, n. 1. Dictionary year.\n[1913 Webster]".into(),
                is_html: false,
            },
        ];
        let data = RawStarDictData {
            meta: StarDictMeta {
                bookname: "Test".into(),
                wordcount: records.len(),
                idxoffsetbits: 32,
                sametypesequence: Some("m".into()),
            },
            records,
            synonyms: Vec::new(),
        };

        build_store_atomic(&data, &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let p1 = store.browse("#", None, 1).unwrap();
        assert_eq!(p1.items.len(), 1);
        assert_eq!(p1.items[0].headword, "---");
        let c1 = p1.next_cursor.as_deref().expect("p1 cursor");
        assert!(!c1.is_empty());

        let p2 = store.browse("#", Some(c1), 1).unwrap();
        assert_eq!(p2.items.len(), 1);
        assert_eq!(p2.items[0].headword, "...");
        let c2 = p2.next_cursor.as_deref().expect("p2 cursor");
        assert!(!c2.is_empty());

        let p3 = store.browse("#", Some(c2), 1).unwrap();
        assert_eq!(p3.items.len(), 1);
        assert_eq!(p3.items[0].headword, "1913");
        assert!(p3.next_cursor.is_none());
    }

    #[test]
    fn verify_temp_store_checks_integrity_and_rejects_corrupt_or_mismatched_db() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("verified.db");
        let meta = build_store_atomic(&sample_stardict_data(), &db_path, "test", DEFAULT_WOTD_SEED)
            .unwrap();
        verify_temp_store(&db_path, meta.word_count).unwrap();

        let err_count = verify_temp_store(&db_path, meta.word_count + 1).unwrap_err();
        assert!(
            err_count.to_string().contains("word_count mismatch"),
            "unexpected error: {err_count}"
        );

        let empty_path = tmp.path().join("empty.db");
        std::fs::write(&empty_path, b"").unwrap();
        let err_empty = verify_temp_store(&empty_path, 0).unwrap_err();
        assert!(
            err_empty.to_string().contains("NeedsRebuild"),
            "unexpected error: {err_empty}"
        );

        let corrupt_path = tmp.path().join("corrupt.db");
        std::fs::write(&corrupt_path, b"not a sqlite file").unwrap();
        assert!(verify_temp_store(&corrupt_path, 0).is_err());
    }

    #[test]
    fn search_and_browse_clamp_huge_limit_and_offset() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        build_store_atomic(&sample_stardict_data(), &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        let huge_offset_hw = store
            .search("a", SearchMode::Headword, 10, usize::MAX)
            .unwrap();
        assert!(
            huge_offset_hw.items.is_empty(),
            "usize::MAX offset must return empty items instead of page 0, got {:?}",
            huge_offset_hw.items
        );

        let huge_offset_ft = store
            .search("kingfisher", SearchMode::Fulltext, 10, usize::MAX)
            .unwrap();
        assert!(
            huge_offset_ft.items.is_empty(),
            "usize::MAX fulltext offset must return empty items"
        );

        let huge_limit_hw = store
            .search("a", SearchMode::Headword, usize::MAX, 0)
            .unwrap();
        assert_eq!(huge_limit_hw.items.len(), 2);

        let huge_limit_browse = store.browse("A", None, usize::MAX).unwrap();
        assert_eq!(huge_limit_browse.items.len(), 2);
        assert!(huge_limit_browse.next_cursor.is_none());
    }

    #[test]
    fn search_headword_skips_substring_scan_for_short_or_satisfied_queries_and_ranks_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("websters1913.db");
        let mut data = sample_stardict_data();
        data.records.push(RawStarDictRecord {
            headword: "Halcy".into(),
            text: "Halcy, n. 1. Short synthetic prefix test word.\n[1913 Webster]".into(),
            is_html: false,
        });
        data.records.push(RawStarDictRecord {
            headword: "Exhale".into(),
            text: "Exhale, v. t. 1. To breathe out; to emit.\n[1913 Webster]".into(),
            is_html: false,
        });
        data.meta.wordcount = data.records.len();

        build_store_atomic(&data, &db_path, "test", DEFAULT_WOTD_SEED).unwrap();
        let OpenStoreOutcome::Ready(store) = DictionaryStore::open(&db_path).unwrap() else {
            panic!("expected Ready");
        };

        // Short (< 3 chars) query uses indexed prefix matches only (no full-table instr scan).
        let short = store.search("al", SearchMode::Headword, 10, 0).unwrap();
        let short_words: Vec<&str> = short.items.iter().map(|i| i.headword.as_str()).collect();
        assert_eq!(short_words, vec!["Alabaster"]);
        assert_eq!(short.total, 1);

        // >= 3 chars satisfied by prefix matches skips substring fallback.
        let satisfied = store.search("hal", SearchMode::Headword, 1, 0).unwrap();
        assert_eq!(satisfied.items.len(), 1);
        assert_eq!(satisfied.items[0].headword, "Halcy");
        assert_eq!(satisfied.total, 2);

        // >= 3 chars when prefix matches do not fill offset + limit falls back to substring
        // while preserving exact > prefix > substring ranking.
        let fallback = store.search("hal", SearchMode::Headword, 10, 0).unwrap();
        let fallback_words: Vec<&str> =
            fallback.items.iter().map(|i| i.headword.as_str()).collect();
        assert_eq!(fallback_words, vec!["Halcy", "Halcyon", "Exhale"]);
        assert_eq!(fallback.total, 3);

        let exact_first = store.search("halcy", SearchMode::Headword, 10, 0).unwrap();
        assert_eq!(exact_first.items[0].headword, "Halcy");
        assert_eq!(exact_first.items[1].headword, "Halcyon");
    }
}
