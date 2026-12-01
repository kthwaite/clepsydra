# Webster's 1913 Dictionary & Word of the Day Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an offline Webster's Revised Unabridged Dictionary (1913) subsystem powering a curated Word of the Day on the index page (Atrium + Mobile Today), Cmd-K lookup, a dedicated search-and-browse modal, and portable `dict:` links with hover peeks inside Folio pages.

**Architecture:** Introduce a focused `crates/clep-dictionary` workspace crate that reads StarDict packages (`.ifo`, `.idx`, `.syn`, `.dict`/`.dict.dz`), parses Webster's 1913 prose into structured homographs/senses/quotes, scores and partitions entries into a 60/20/20 stratified Zipf-band Word-of-the-Day pool, and indexes everything atomically into a local SQLite FTS5 store under `<app_data_dir>/clepsydra/dictionary/`. Expose it through `/api/dictionary/*` in `clep-api` (with `utoipa` OpenAPI generation) and `clep dictionary` in `clep`, exclude `dict:` links from vault link extraction in `clep-vault`, and build Stone & Lamp frontend surfaces (`DictLink`, `DictionaryModal`, `CommandPalette` integration, and `WordOfTheDayPanel`).

**Tech Stack:** Rust 2024, `rusqlite` (bundled + FTS5), `flate2`, `tar`, `zip`, `reqwest`, `sha2`, `axum` 0.8, `utoipa`, React 19, TanStack Query, Zustand, Slate.js, `@floating-ui/react`, `react-aria-components`, Tailwind CSS v4 (Stone & Lamp tokens), Vitest + Testing Library, Biome.

**Spec:** `docs/superpowers/specs/2026-12-01-websters-dictionary-design.md`

## Global Constraints

- **Vault cleanliness:** Dictionary data and SQLite index live strictly in `<app_data_dir>/clepsydra/dictionary/websters1913.db` (overrideable via `[dictionary].db_path`); never write dictionary artifacts into synced vaults.
- **Test isolation:** `build_app_state` / `build_app_state_with_settings` MUST initialize `AppState.dictionary` to `DictionaryRuntime::uninstalled()` (no filesystem/network access); only `build_server_state` opens `&settings.dictionary`.
- **Uninstalled resilience:** Missing dictionary never blocks startup, Atrium rendering, Folio editing, or normal Cmd-K search.
- **OpenAPI contract:** After modifying any backend route or DTO, regenerate `ui/src/api/schema.d.ts` via `cargo run -q -p clep-api --example openapi > target/openapi.json && (cd ui && bun run openapi:file)`.
- **Stone & Lamp UI guards:** Every file under `ui/src/` must pass `primitivesGuard.test.ts` and `deadCss.test.ts`: no `uppercase`, no positive `tracking-*`, no `font-mono` outside code, no bare `border` / `border-rule` / `border-[…]`, no `text-[9..11px]`, no Vessel/shadcn colour names, Instrument Serif regular + italic only (never bold), `FOCUS_RING_NATIVE` on interactive controls.
- **Git safety:** Stage specific files only (`git add <files>`); never use `git add -A` or `git commit -a`.

---

## File Structure

### Backend (Create)
- `crates/clep-dictionary/Cargo.toml` — workspace crate manifest
- `crates/clep-dictionary/src/lib.rs` — public exports and shared DTO types (`DictionaryEntry`, `ParsedHomograph`, `ParsedSense`, `WotdBand`, `DictionaryStatus`, etc.)
- `crates/clep-dictionary/src/error.rs` — `DictionaryError` enum
- `crates/clep-dictionary/src/stardict.rs` — `.ifo` / 32+64-bit `.idx` / `.syn` / `.dict`+`.dict.dz` reader + directory/archive discovery
- `crates/clep-dictionary/src/parser.rs` — Webster's 1913 text reflow, homograph merge, etymology/senses/quotes/cross-ref parser, headword normalization
- `crates/clep-dictionary/src/wotd.rs` — bundled frequency rank loader, eligibility/slur/jargon filter, prose richness scoring, 60/20/20 Zipf banding, deterministic daily cadence & weighted random pick
- `crates/clep-dictionary/data/freq_en.txt.gz` — MIT-licensed ~50k English word frequency rank list (derived from Wolf Garbe's SymSpell `frequency_dictionary_en_82_765.txt`)
- `crates/clep-dictionary/data/README.md` — attribution and MIT license notice for `freq_en.txt.gz`
- `crates/clep-dictionary/src/store.rs` — atomic SQLite + FTS5 builder, schema version check, `DictionaryStore` open/read queries (`lookup`, `search`, `browse`, `wotd`, `random_entry`)
- `crates/clep-dictionary/src/install.rs` — pinned archive downloader with SHA-256 verification and local path/archive importer
- `crates/clep-dictionary/src/runtime.rs` — `DictionaryRuntime` holding live `Option<DictionaryStore>`, `InstallState`, and serialized background install
- `crates/clep-api/src/api/dictionary.rs` — `/api/dictionary/*` Axum handlers + `utoipa` schemas/paths
- `crates/clep-api/tests/api_dictionary_test.rs` — API integration tests
- `crates/clep/src/dictionary_command.rs` — `clep dictionary install|lookup|wotd` CLI implementation

### Backend (Modify)
- `Cargo.toml` — add `clep-dictionary` and `flate2` to `[workspace.dependencies]`
- `crates/clep-config/src/lib.rs` — add `DictionarySettings` and `default_dictionary_db_path()`
- `crates/clep-vault/src/link.rs` — exclude `dict:` (case-insensitive) in `is_external()`
- `crates/clep-api/Cargo.toml`, `crates/clep-api/src/api/mod.rs`, `crates/clep-api/src/api/openapi.rs`, `crates/clep-api/src/lib.rs` — wire `AppState.dictionary`, mount `/api/dictionary`, register OpenAPI tag/paths
- `crates/clep/Cargo.toml`, `crates/clep/src/main.rs` — wire `Dictionary` CLI subcommand

### Frontend (Create)
- `ui/src/api/dictionary.ts` — typed TanStack Query hooks & imperative fetchers over `/api/dictionary/*`
- `ui/src/lib/dictionaryLinks.ts` + `ui/src/lib/dictionaryLinks.test.ts` — `isDictUrl`, `parseDictUrl`, `formatDictUrl`, `expandDictPrefixedLink`
- `ui/src/components/dictionary/DictLink.tsx` + `DictLink.test.tsx` — Folio link + floating-ui hover peek card
- `ui/src/components/dictionary/DictionaryEntryView.tsx` + `DictionaryEntryView.test.tsx` — formatted 1913 entry renderer with clickable cross-refs and copy-link action
- `ui/src/components/dictionary/DictionaryModal.tsx` + `DictionaryModal.test.tsx` — dedicated search + A–Z browse modal
- `ui/src/components/dictionary/WordOfTheDayPanel.tsx` + `WordOfTheDayPanel.test.tsx` — desktop Atrium band + `MobileWordOfTheDay` compact card

### Frontend (Modify)
- `ui/src/api/schema.d.ts` — regenerated from OpenAPI
- `ui/src/api/keys.ts` — add `queryKeys.dictionary`
- `ui/src/store/ui.ts` — add `dictionaryDialog`, `openDictionary`, `closeDictionary`
- `ui/src/editor/plugins/autoformat/prefixedLinkTransform.ts` + `ui/src/editor/plugins/autoformat/__tests__/prefixedLinkTransform.test.ts` — autoformat `dict:word` and `dict:"multi word"`
- `ui/src/editor/elements/LinkElement.tsx`, `ui/src/components/MarkdownRenderer.tsx`, `ui/src/components/codex/PreviewMarkdown.tsx` — pass `dict:` URLs through and render `DictLink`
- `ui/src/routes/__root.tsx` — lazily mount `DictionaryModal` in `GlobalOverlays`
- `ui/src/components/codex/commandRegistry.ts` + `ui/src/components/codex/CommandPalette.tsx` + `ui/src/components/codex/__tests__/CommandPalette.test.tsx` — `"Open Dictionary"` static command + `dict:`/`define ` prefix mode
- `ui/src/components/codex/Atrium.tsx` + `Atrium.test.tsx`, `ui/src/components/mobile/MobileToday.tsx` + `MobileToday.test.tsx` — mount Word of the Day

---

### Task 1: Config Settings & Vault `dict:` Link Hygiene

**Files:**
- Modify: `crates/clep-config/src/lib.rs`
- Modify: `crates/clep-vault/src/link.rs`
- Test: `crates/clep-config/src/lib.rs` (unit tests), `crates/clep-vault/src/link.rs` (unit tests)

**Interfaces:**
- Consumes: existing `Settings` and `expand_tilde` in `clep-config`; existing `extract_links` in `clep-vault`.
- Produces:
  - `clep_config::DictionarySettings { db_path: Option<PathBuf>, source_path: Option<PathBuf>, source_url: Option<String>, wotd_seed: Option<u64> }`
  - `clep_config::DictionarySettings::resolved_db_path(&self) -> Result<PathBuf, String>`
  - `clep_config::default_dictionary_db_path() -> Option<PathBuf>`
  - `clep_vault::link::extract_links` ignores `[label](dict:...)` and `[label](DICT:...)` links.

- [ ] **Step 1: Write failing tests in `crates/clep-config/src/lib.rs` and `crates/clep-vault/src/link.rs`**

Add to `crates/clep-config/src/lib.rs` `#[cfg(test)] mod tests`:

```rust
#[test]
fn dictionary_settings_default_and_parse_toml() {
    let parsed: DictionarySettings = toml::from_str(
        r#"
        db_path = "~/custom/web1913.db"
        source_path = "/tmp/stardict"
        source_url = "https://example.test/web1913.tar.gz"
        wotd_seed = 42
        "#,
    )
    .unwrap();
    assert_eq!(parsed.source_path, Some(PathBuf::from("/tmp/stardict")));
    assert_eq!(
        parsed.source_url.as_deref(),
        Some("https://example.test/web1913.tar.gz")
    );
    assert_eq!(parsed.wotd_seed, Some(42));
    let resolved = parsed.resolved_db_path().unwrap();
    assert!(resolved.ends_with("custom/web1913.db"));
    assert!(!resolved.to_string_lossy().starts_with('~'));
}

#[test]
fn dictionary_settings_default_db_path_uses_app_data_dir() {
    let default = DictionarySettings::default();
    let resolved = default.resolved_db_path().unwrap();
    assert!(resolved.ends_with("clepsydra/dictionary/websters1913.db"));
}
```

Add to `crates/clep-vault/src/link.rs` `#[cfg(test)] mod tests` (create module if absent):

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_links_ignores_dict_scheme_case_insensitively() {
        let body = "See [petrichor](dict:petrichor), [stone](DICT:lapis%20lazuli), and [real note](notes/other.md).";
        let links = extract_links(body);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target_raw, "notes/other.md");
        assert_eq!(links[0].kind, LinkKind::Markdown);
    }
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cargo test -p clep-config dictionary_settings && cargo test -p clep-vault extract_links_ignores_dict_scheme`
Expected: FAIL (`DictionarySettings` not found; `links.len()` is `3` instead of `1`).

- [ ] **Step 3: Implement `DictionarySettings` and update `is_external`**

In `crates/clep-config/src/lib.rs`, add `#[serde(default)] pub dictionary: DictionarySettings` to `Settings`, export `DictionarySettings` and `default_dictionary_db_path`, and implement:

```rust
/// Default on-disk path for the local Webster's 1913 SQLite database:
/// `<app_data_dir>/clepsydra/dictionary/websters1913.db`.
pub fn default_dictionary_db_path() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join("clepsydra/dictionary/websters1913.db"))
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct DictionarySettings {
    /// Override path for the local SQLite dictionary index.
    pub db_path: Option<PathBuf>,
    /// Optional local StarDict directory or archive (.tar.gz / .zip) for offline install.
    pub source_path: Option<PathBuf>,
    /// Optional archive URL override for downloading StarDict files.
    pub source_url: Option<String>,
    /// Optional deterministic seed override for Word-of-the-Day band shuffling.
    pub wotd_seed: Option<u64>,
}

impl DictionarySettings {
    /// Resolve the SQLite index path, expanding any leading `~`.
    pub fn resolved_db_path(&self) -> Result<PathBuf, String> {
        if let Some(raw) = &self.db_path {
            let s = raw.to_string_lossy();
            Ok(expand_tilde(&s).unwrap_or_else(|| raw.clone()))
        } else {
            default_dictionary_db_path()
                .ok_or_else(|| "could not determine application data directory".to_string())
        }
    }

    /// Resolve `source_path`, expanding any leading `~`.
    pub fn resolved_source_path(&self) -> Option<PathBuf> {
        self.source_path.as_ref().map(|raw| {
            let s = raw.to_string_lossy();
            expand_tilde(&s).unwrap_or_else(|| raw.clone())
        })
    }
}
```

In `crates/clep-vault/src/link.rs`, update `is_external`:

```rust
/// Returns `true` if `url` points outside the vault (http, https, mailto,
/// fragment-only anchors, or local `dict:` dictionary links).
fn is_external(url: &str) -> bool {
    url.starts_with("http://")
        || url.starts_with("https://")
        || url.starts_with("mailto:")
        || url.starts_with('#')
        || (url.len() >= 5 && url[..5].eq_ignore_ascii_case("dict:"))
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `cargo test -p clep-config && cargo test -p clep-vault`
Expected: PASS across both crates.

- [ ] **Step 5: Commit**

```bash
git add crates/clep-config/src/lib.rs crates/clep-vault/src/link.rs
git commit -m "feat(config,vault): add DictionarySettings and exclude dict: links from vault index"
```

---

### Task 2: `clep-dictionary` Crate Scaffold & StarDict Reader

**Files:**
- Modify: `Cargo.toml`
- Create: `crates/clep-dictionary/Cargo.toml`
- Create: `crates/clep-dictionary/src/lib.rs`
- Create: `crates/clep-dictionary/src/error.rs`
- Create: `crates/clep-dictionary/src/stardict.rs`

**Interfaces:**
- Consumes: `clep-config`, `flate2`, `tar`, `zip`, `serde`, `thiserror`.
- Produces:
  - `DictionaryError` (`Io`, `InvalidStarDict`, `InvalidArchive`, `ChecksumMismatch`, `Http`, `Sqlite`, `NotInstalled`, `InvalidDate`, `Config`)
  - `StarDictMeta { bookname: String, wordcount: usize, idxoffsetbits: u8, sametypesequence: Option<String> }`
  - `RawStarDictRecord { headword: String, text: String, is_html: bool }`
  - `RawStarDictData { meta: StarDictMeta, records: Vec<RawStarDictRecord>, synonyms: Vec<(String, usize)> }`
  - `stardict::read_stardict_dir(dir: &Path) -> Result<RawStarDictData, DictionaryError>`
  - `stardict::read_stardict_source(path: &Path) -> Result<RawStarDictData, DictionaryError>` (supports directory, `.tar.gz`/`.tgz`, or `.zip`).

- [ ] **Step 1: Add workspace dependencies & create crate manifest**

In `Cargo.toml`, add under `[workspace.dependencies]`:

```toml
clep-dictionary = { path = "crates/clep-dictionary" }
flate2 = "1.1"
```

Create `crates/clep-dictionary/Cargo.toml`:

```toml
[package]
name = "clep-dictionary"
version.workspace = true
edition.workspace = true
publish = false

[dependencies]
chrono = { workspace = true }
clep-config = { workspace = true }
flate2 = { workspace = true }
parking_lot = { workspace = true }
regex = { workspace = true }
reqwest = { workspace = true }
rusqlite = { workspace = true }
serde = { workspace = true }
serde_json = { workspace = true }
sha2 = { workspace = true }
tar = { workspace = true }
tempfile = { workspace = true }
thiserror = { workspace = true }
tokio = { workspace = true }
tracing = { workspace = true }
unicode-normalization = { workspace = true }
zip = { workspace = true }

[dev-dependencies]
wiremock = { workspace = true }
```

Create `crates/clep-dictionary/src/error.rs`:

```rust
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DictionaryError {
    #[error("dictionary is not installed")]
    NotInstalled,
    #[error("invalid date '{0}': expected YYYY-MM-DD")]
    InvalidDate(String),
    #[error("configuration error: {0}")]
    Config(String),
    #[error("invalid StarDict package: {0}")]
    InvalidStarDict(String),
    #[error("invalid dictionary archive: {0}")]
    InvalidArchive(String),
    #[error("archive SHA-256 mismatch: expected {expected}, got {actual}")]
    ChecksumMismatch { expected: String, actual: String },
    #[error("download failed: {0}")]
    Http(String),
    #[error("database error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}
```

- [ ] **Step 2: Write failing unit tests in `crates/clep-dictionary/src/stardict.rs` (plus stub `lib.rs`)**

Create `crates/clep-dictionary/src/lib.rs`:

```rust
pub mod error;
pub mod stardict;

pub use error::DictionaryError;
```

Create `crates/clep-dictionary/src/stardict.rs` starting with the types, stubbed `read_stardict_dir` / `read_stardict_source`, and tests covering:
1. 32-bit `.idx` + `.dict.dz` (gzip compressed) + `.syn` + `sametypesequence=m`
2. 64-bit `.idx` (`idxoffsetbits=64`) + uncompressed `.dict` + `sametypesequence=h`
3. Omitted `sametypesequence` with typed payloads (`m` + NUL-terminated)
4. `.tar.gz` archive containing a nested subdirectory with `.ifo`/`.idx`/`.dict.dz`

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Write;

    fn build_fixture(dir: &Path, offset_bits: u8, compress_dict: bool, same_type: Option<&str>) {
        let mut dict_bytes = Vec::new();
        let mut idx_bytes = Vec::new();

        let entries = [
            ("Apricity", "The warmth of the sun in winter.\n[1913 Webster]"),
            ("Halcyon", "Calm; quiet; peaceful.\n[1913 Webster]"),
        ];

        for (word, def) in entries {
            let offset = dict_bytes.len();
            if same_type.is_some() {
                dict_bytes.extend_from_slice(def.as_bytes());
            } else {
                dict_bytes.push(b'm');
                dict_bytes.extend_from_slice(def.as_bytes());
                dict_bytes.push(0);
            }
            let size = dict_bytes.len() - offset;
            idx_bytes.extend_from_slice(word.as_bytes());
            idx_bytes.push(0);
            if offset_bits == 64 {
                idx_bytes.extend_from_slice(&(offset as u64).to_be_bytes());
            } else {
                idx_bytes.extend_from_slice(&(offset as u32).to_be_bytes());
            }
            idx_bytes.extend_from_slice(&(size as u32).to_be_bytes());
        }

        let mut ifo = format!(
            "StarDict's dict ifo file\nversion=2.4.2\nwordcount={}\nidxfilesize={}\nbookname=Webster's 1913 Test\n",
            entries.len(),
            idx_bytes.len()
        );
        if offset_bits == 64 {
            ifo.push_str("idxoffsetbits=64\n");
        }
        if let Some(st) = same_type {
            ifo.push_str(&format!("sametypesequence={st}\n"));
        }

        std::fs::write(dir.join("web1913.ifo"), ifo).unwrap();
        std::fs::write(dir.join("web1913.idx"), &idx_bytes).unwrap();

        if compress_dict {
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&dict_bytes).unwrap();
            std::fs::write(dir.join("web1913.dict.dz"), enc.finish().unwrap()).unwrap();
        } else {
            std::fs::write(dir.join("web1913.dict"), &dict_bytes).unwrap();
        }

        let mut syn_bytes = Vec::new();
        syn_bytes.extend_from_slice(b"winter sun\0");
        syn_bytes.extend_from_slice(&0u32.to_be_bytes());
        std::fs::write(dir.join("web1913.syn"), syn_bytes).unwrap();
    }

    #[test]
    fn reads_32bit_dict_dz_and_syn() {
        let tmp = tempfile::tempdir().unwrap();
        build_fixture(tmp.path(), 32, true, Some("m"));
        let data = read_stardict_dir(tmp.path()).unwrap();
        assert_eq!(data.meta.bookname, "Webster's 1913 Test");
        assert_eq!(data.records.len(), 2);
        assert_eq!(data.records[0].headword, "Apricity");
        assert!(data.records[0].text.contains("warmth of the sun"));
        assert!(!data.records[0].is_html);
        assert_eq!(data.synonyms, vec![("winter sun".to_string(), 0)]);
    }

    #[test]
    fn reads_64bit_uncompressed_html_and_typed_records() {
        let tmp = tempfile::tempdir().unwrap();
        build_fixture(tmp.path(), 64, false, Some("h"));
        let data = read_stardict_dir(tmp.path()).unwrap();
        assert_eq!(data.records.len(), 2);
        assert!(data.records[1].is_html);

        let tmp_typed = tempfile::tempdir().unwrap();
        build_fixture(tmp_typed.path(), 32, false, None);
        let typed = read_stardict_dir(tmp_typed.path()).unwrap();
        assert_eq!(typed.records.len(), 2);
        assert!(typed.records[0].text.contains("warmth of the sun"));
    }

    #[test]
    fn reads_nested_tar_gz_archive() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        std::fs::create_dir_all(&src).unwrap();
        build_fixture(&src, 32, true, Some("m"));

        let archive_path = tmp.path().join("web1913.tar.gz");
        let file = std::fs::File::create(&archive_path).unwrap();
        let enc = GzEncoder::new(file, Compression::default());
        let mut tar = tar::Builder::new(enc);
        tar.append_dir_all("repo-main/dict", &src).unwrap();
        tar.into_inner().unwrap().finish().unwrap();

        let data = read_stardict_source(&archive_path).unwrap();
        assert_eq!(data.records.len(), 2);
        assert_eq!(data.records[1].headword, "Halcyon");
    }
}
```

- [ ] **Step 3: Run test to verify failure**

Run: `cargo test -p clep-dictionary`
Expected: FAIL (`unimplemented!()`).

- [ ] **Step 4: Implement `stardict.rs`**

Implement full StarDict reading in `crates/clep-dictionary/src/stardict.rs`:
- `find_file_with_ext(root, exts)` walks recursively (using `std::fs::read_dir`, depth-bounded to 6) to locate `*.ifo`, sibling `*.idx` / `*.idx.gz`, `*.dict.dz` / `*.dict`, and optional `*.syn`.
- `parse_ifo(text)` parses `key=value` lines after the header line, defaults `idxoffsetbits` to `32`.
- `parse_idx(bytes, offset_bits)` decodes NUL-terminated UTF-8 headwords + big-endian `u32`/`u64` offset + `u32` size with bounds checking.
- `decompress_if_gz(path)` uses `flate2::read::MultiGzDecoder` for `.dz`/`.gz` files.
- `decode_payload(slice, sametypesequence)` supports `Some("m")`, `Some("h")`, multi-char `sametypesequence` (NUL-separated fields except last), and `None` (per-field type byte + NUL-terminated text or 4-byte length for uppercase binary types).
- `parse_syn(bytes)` decodes NUL-terminated UTF-8 alias + big-endian `u32` word index.
- `read_stardict_source(path)` handles directories directly, extracts `.tar.gz`/`.tgz` via `tar::Archive` + `MultiGzDecoder` into a `tempfile::TempDir` (rejecting path traversal entries containing `..` or absolute paths), and extracts `.zip` via `zip::ZipArchive` using `enclosed_name()`.

- [ ] **Step 5: Run tests to verify pass**

Run: `cargo test -p clep-dictionary`
Expected: PASS (all 3 StarDict reader tests green).

- [ ] **Step 6: Commit**

```bash
git add Cargo.toml crates/clep-dictionary
git commit -m "feat(dictionary): scaffold clep-dictionary crate with StarDict reader"
```

---

### Task 3: Webster's 1913 Structured Entry Parser

**Files:**
- Create: `crates/clep-dictionary/src/parser.rs`
- Modify: `crates/clep-dictionary/src/lib.rs`

**Interfaces:**
- Consumes: `RawStarDictRecord` from Task 2.
- Produces:
  - `ParsedQuote { pub text: String, pub author: Option<String> }`
  - `ParsedSubSense { pub label: String, pub definition: String }`
  - `ParsedSense { pub number: Option<String>, pub labels: Vec<String>, pub definition: String, pub sub_senses: Vec<ParsedSubSense>, pub quotes: Vec<ParsedQuote> }`
  - `ParsedHomograph { pub headword: String, pub pronunciation: Option<String>, pub part_of_speech: Option<String>, pub etymology: Option<String>, pub senses: Vec<ParsedSense>, pub synonyms: Vec<String>, pub synonym_note: Option<String>, pub cross_references: Vec<String> }`
  - `ParsedEntryBundle { pub headword: String, pub normalized: String, pub sort_key: String, pub pronunciation: Option<String>, pub part_of_speech: Option<String>, pub lead_definition: String, pub homographs: Vec<ParsedHomograph>, pub raw_text: String, pub sense_count: usize, pub has_quote: bool, pub has_etymology: bool, pub is_stub: bool, pub substantive_prose_len: usize, pub all_proper_noun: bool, pub only_narrow_technical: bool, pub has_evocative_tag: bool, pub has_syn_note: bool, pub quote_count: usize }`
  - `parser::normalize_headword(raw: &str) -> String`
  - `parser::fold_alias(raw: &str) -> String`
  - `parser::make_sort_key(raw: &str) -> String`
  - `parser::parse_and_merge_records(records: &[RawStarDictRecord]) -> Vec<(ParsedEntryBundle, Vec<usize>)>` (returns merged bundles alongside original StarDict indices so `.syn` aliases map accurately to merged entries).

- [ ] **Step 1: Write failing unit tests in `crates/clep-dictionary/src/parser.rs`**

Add module declaration `pub mod parser;` in `crates/clep-dictionary/src/lib.rs`, create `crates/clep-dictionary/src/parser.rs` with types and tests:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::stardict::RawStarDictRecord;

    #[test]
    fn parses_rich_websters_1913_entry() {
        let raw = RawStarDictRecord {
            headword: "Halcyon".into(),
            text: "\
Halcyon
   Hal\"cy*on, n. Etym: [L., fr. Gr. 'alkyw`n, the kingfisher.]

   1. (Zoöl.) A kingfisher.

   2. (Poet.) A fabled bird, identified with the kingfisher,
      which was supposed to breed in a nest floating on the sea
      at the winter solstice, and to charm the wind and waves
      so that the sea was specially calm during the period.
      \"And birds of calm sit brooding on the charmed wave.\" --Milton.

   Syn. -- Calm; peaceful; tranquil; undisturbed.
   [1913 Webster]"
                .into(),
            is_html: false,
        };

        let merged = parse_and_merge_records(&[raw]);
        assert_eq!(merged.len(), 1);
        let (entry, _) = &merged[0];
        assert_eq!(entry.headword, "Halcyon");
        assert_eq!(entry.normalized, "halcyon");
        assert_eq!(entry.homographs.len(), 1);
        let h = &entry.homographs[0];
        assert_eq!(h.pronunciation.as_deref(), Some("Hal\"cy*on"));
        assert_eq!(h.part_of_speech.as_deref(), Some("n."));
        assert!(h.etymology.as_deref().unwrap().contains("kingfisher"));
        assert_eq!(h.senses.len(), 2);
        assert_eq!(h.senses[0].labels, vec!["Zoöl."]);
        assert_eq!(h.senses[1].labels, vec!["Poet."]);
        assert_eq!(h.senses[1].quotes.len(), 1);
        assert_eq!(h.senses[1].quotes[0].author.as_deref(), Some("Milton"));
        assert!(h.synonyms.contains(&"Calm".to_string()));
        assert!(!entry.raw_text.contains("[1913 Webster]"));
        assert!(!entry.is_stub);
        assert!(entry.has_quote);
        assert!(entry.has_etymology);
        assert!(!entry.only_narrow_technical);
        assert!(entry.has_evocative_tag);
    }

    #[test]
    fn merges_multiple_homographs_for_same_headword() {
        let recs = vec![
            RawStarDictRecord {
                headword: "Light".into(),
                text: "Light, n.\n   1. The agent or force by the action of which objects are rendered visible.\n   [1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Light".into(),
                text: "Light, a.\n   1. Having little weight; not heavy.\n   [1913 Webster]".into(),
                is_html: false,
            },
        ];
        let merged = parse_and_merge_records(&recs);
        assert_eq!(merged.len(), 1);
        let (entry, indices) = &merged[0];
        assert_eq!(indices, &vec![0, 1]);
        assert_eq!(entry.homographs.len(), 2);
        assert_eq!(entry.homographs[0].part_of_speech.as_deref(), Some("n."));
        assert_eq!(entry.homographs[1].part_of_speech.as_deref(), Some("a."));
    }

    #[test]
    fn detects_stub_cross_references_and_inflections() {
        let stub1 = RawStarDictRecord {
            headword: "Adown".into(),
            text: "Adown, prep. See Down.\n[1913 Webster]".into(),
            is_html: false,
        };
        let stub2 = RawStarDictRecord {
            headword: "Walked".into(),
            text: "Walked, imp. & p. p. of Walk.\n[1913 Webster]".into(),
            is_html: false,
        };
        let merged = parse_and_merge_records(&[stub1, stub2]);
        assert!(merged[0].0.is_stub);
        assert_eq!(merged[0].0.homographs[0].cross_references, vec!["Down"]);
        assert!(merged[1].0.is_stub);
    }

    #[test]
    fn normalizes_unicode_and_diacritics() {
        assert_eq!(normalize_headword("  Café  "), "café");
        assert_eq!(fold_alias("Café-au-lait"), "cafe au lait");
        assert_eq!(make_sort_key("Élan"), "elan");
    }
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cargo test -p clep-dictionary parser`
Expected: FAIL (`unimplemented!()`).

- [ ] **Step 3: Implement `parser.rs`**

Implement clean, deterministic 1913 parsing:
- `normalize_headword`: Unicode NFC, trimmed, collapsed internal whitespace, lowercased.
- `fold_alias`: Unicode NFD stripping combining marks (`\u{0300}..=\u{036F}`), lowercased, replacing hyphens/apostrophes/punctuation with spaces and collapsing whitespace.
- `make_sort_key`: ASCII-folded lowercase alphanumeric + spaces for consistent A–Z cursor ordering.
- If `record.is_html`, strip HTML tags (`<br>`, `<p>`, `<div>` → newline, decode `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, `&nbsp;`).
- Strip trailing `[1913 Webster]` and `[1913 Webster; ...]` markers.
- Extract header line(s): optional pronunciation token (matches Webster respelling containing `"`, `*`, `` ` ``, or `'` before `, <pos>`), POS regex (`n.`, `v. t.`, `v. i.`, `a.`, `adv.`, `prep.`, `conj.`, `interj.`, `pron.`, `p. p.`, `p. pr. & vb. n.`, `imp. & p. p.`, `pl.`), and `Etym: [...]` (balanced brackets, reflowing wrapped lines).
- Split body into numbered senses (`1.`, `2.`, …), sub-senses (`(a)` / `a.`, `b.`), `Syn. -- ...` block (splitting semicolon/comma synonym lists and preserving essay prose as `synonym_note`), and inline/indented quotations (`"..." --Author.` or `--Author.`).
- Extract domain tags `(Zoöl.)`, `(Poet.)`, `(Chem.)`, etc. at the start of senses.
- Extract cross-references from `See <Word>`, `Cf. <Word>`, `Same as <Word>`, `Alt. of <Word>`, `Var. of <Word>`.
- Detect `is_stub`: no substantive prose beyond cross-ref/inflection pattern (`See `, `Alt. of `, `Var. of `, `Same as `, `Obs. form of `, `p. p. of `, `imp. & p. p. of `, `pl. of `, `p. pr. & vb. n. of `).
- Merge records with the same `normalize_headword` in stable order (`IndexMap` or `HashMap<String, usize>` + `Vec`), keeping the first non-stub headword casing and combining `homographs` and `raw_text` (joined by `\n\n`).
- Compute `lead_definition`: first non-empty sense definition (stripped of quotes, truncated cleanly at word boundary around 220 chars), or first non-empty reflowed line of `raw_text` as fallback.

- [ ] **Step 4: Run tests to verify pass**

Run: `cargo test -p clep-dictionary parser`
Expected: PASS (all parser tests green).

- [ ] **Step 5: Commit**

```bash
git add crates/clep-dictionary/src/lib.rs crates/clep-dictionary/src/parser.rs
git commit -m "feat(dictionary): add structured Webster's 1913 entry parser and homograph merger"
```

---

### Task 4: Word of the Day — Frequency List, Eligibility, Richness & Stratified Schedule

**Files:**
- Create: `crates/clep-dictionary/data/freq_en.txt.gz`
- Create: `crates/clep-dictionary/data/README.md`
- Create: `crates/clep-dictionary/src/wotd.rs`
- Modify: `crates/clep-dictionary/src/lib.rs`

**Interfaces:**
- Consumes: `ParsedEntryBundle` from Task 3.
- Produces:
  - `WotdBand` (`Familiar`, `MidTail`, `RareGem` with `as_str()` / `from_str()`)
  - `DEFAULT_WOTD_SEED: u64 = 0x1913_C1E9_57D4_A110`
  - `WotdCandidate { pub entry_index: usize, pub band: WotdBand, pub richness_score: f64 }`
  - `FrequencyTable::bundled() -> FrequencyTable` and `FrequencyTable::rank(&self, normalized_word: &str) -> Option<u32>`
  - `wotd::score_richness(entry: &ParsedEntryBundle) -> f64`
  - `wotd::is_eligible(entry: &ParsedEntryBundle) -> bool`
  - `wotd::classify_band(entry: &ParsedEntryBundle, freq: &FrequencyTable) -> Option<(WotdBand, f64)>`
  - `wotd::build_wotd_pools(entries: &[ParsedEntryBundle], freq: &FrequencyTable, seed: u64) -> HashMap<WotdBand, Vec<usize>>`
  - `wotd::band_and_slot_for_date(date: chrono::NaiveDate, pool_sizes: &HashMap<WotdBand, usize>) -> Option<(WotdBand, usize)>`
  - `wotd::pick_random_band_and_slot(rng_seed: u64, pool_sizes: &HashMap<WotdBand, usize>) -> Option<(WotdBand, usize)>`

- [ ] **Step 1: Obtain and commit MIT-licensed ~50k frequency wordlist (`freq_en.txt.gz`) + attribution**

Download Wolf Garbe's MIT-licensed `frequency_dictionary_en_82_765.txt` from `https://raw.githubusercontent.com/wolfgarbe/SymSpell/master/SymSpell/frequency_dictionary_en_82_765.txt`, take the first 50,000 lowercase single-word entries (column 1 only, one word per line in descending frequency order), and gzip-compress to `crates/clep-dictionary/data/freq_en.txt.gz` (~130 KB).

Create `crates/clep-dictionary/data/README.md` recording the source URL, generation command (`cut -d' ' -f1 | head -n 50000 | gzip -n -9`), and full MIT license notice for Wolf Garbe's SymSpell frequency dictionary.

- [ ] **Step 2: Write failing tests in `crates/clep-dictionary/src/wotd.rs`**

Add `pub mod wotd;` in `crates/clep-dictionary/src/lib.rs` and write unit tests in `crates/clep-dictionary/src/wotd.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::parse_and_merge_records;
    use crate::stardict::RawStarDictRecord;

    fn make_entry(headword: &str, body: &str) -> ParsedEntryBundle {
        let rec = RawStarDictRecord {
            headword: headword.into(),
            text: body.into(),
            is_html: false,
        };
        parse_and_merge_records(&[rec]).pop().unwrap().0
    }

    #[test]
    fn bundled_frequency_table_loads_and_ranks_expected_bands() {
        let freq = FrequencyTable::bundled();
        assert!(freq.len() >= 45_000);
        // Top glue words have rank < 400
        assert!(freq.rank("the").unwrap() < 50);
        // Familiar poetic words fall around rank 400..=3000 or mid-tail
        assert!(freq.rank("shadow").unwrap() >= 400);
        assert!(freq.rank("shadow").unwrap() <= 10_000);
        // Rare 1913 gems are > 45_000 or absent
        assert!(freq.rank("apricity").map_or(true, |r| r > 45_000));
    }

    #[test]
    fn eligibility_filters_stubs_jargon_proper_nouns_short_and_denylist() {
        let stub = make_entry("Adown", "Adown, prep. See Down.\n[1913 Webster]");
        assert!(!is_eligible(&stub));

        let short = make_entry("Cat", "Cat, n. 1. A domesticated feline quadruped with soft fur and sharp retractile claws, much kept in houses to catch mice and rats.\n[1913 Webster]");
        assert!(!is_eligible(&short));

        let chem = make_entry(
            "Methylamine",
            "Methylamine, n. 1. (Chem.) A colorless gaseous compound analogous to ammonia, obtained by the distillation of certain organic bases and salts.\n[1913 Webster]",
        );
        assert!(!is_eligible(&chem));

        let geog = make_entry(
            "Venetian",
            "Venetian, n. 1. (Geog.) A native of Venice, the celebrated maritime city built upon islands in a lagoon of the Adriatic Sea.\n[1913 Webster]",
        );
        assert!(!is_eligible(&geog));

        let rich = make_entry(
            "Apricity",
            "Apricity, n. Etym: [L. apricitas.] 1. The warmth of the sun in winter, a genial and cheering mildness of weather.\n2. (Poet.) Bright winter sunshine felt upon sheltered stone.\n\"Sweet apricity of December noons.\" --Cockeram.\n[1913 Webster]",
        );
        assert!(is_eligible(&rich));
    }

    #[test]
    fn cadence_produces_exact_60_20_20_ratio_with_zero_repeats_over_year() {
        let mut sizes = HashMap::new();
        sizes.insert(WotdBand::Familiar, 400);
        sizes.insert(WotdBand::MidTail, 1200);
        sizes.insert(WotdBand::RareGem, 400);

        let start = chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let mut counts: HashMap<WotdBand, usize> = HashMap::new();
        let mut seen = std::collections::HashSet::new();
        let mut prev_band = None;

        for offset in 0..360 {
            let date = start + chrono::Duration::days(offset);
            let (band, slot) = band_and_slot_for_date(date, &sizes).unwrap();
            if matches!(band, WotdBand::Familiar | WotdBand::RareGem) {
                assert_ne!(prev_band, Some(band), "never two rare or familiar days back-to-back");
            }
            prev_band = Some(band);
            *counts.entry(band).or_default() += 1;
            assert!(seen.insert((band, slot)), "duplicate on day {offset}");
        }

        assert_eq!(counts[&WotdBand::MidTail], 216); // 60%
        assert_eq!(counts[&WotdBand::Familiar], 72); // 20%
        assert_eq!(counts[&WotdBand::RareGem], 72);  // 20%
    }
}
```

- [ ] **Step 3: Run tests to verify failure**

Run: `cargo test -p clep-dictionary wotd`
Expected: FAIL (`unimplemented!()`).

- [ ] **Step 4: Implement `wotd.rs`**

Implement:
- `FrequencyTable::bundled()` using `include_bytes!("../data/freq_en.txt.gz")` + `flate2::read::GzDecoder` parsed into `HashMap<String, u32>`.
- Built-in denylist of ~35 severe 1913-era racial/ethnic slurs (stored cleanly as a `const` slice of lowercase stems/exact words checked against `entry.normalized`).
- `is_eligible`: checks `!is_stub`, `headword.chars().count() >= 4`, no digits, no `.` or leading/trailing `-`, not all-ASCII-uppercase, `<= 2` whitespace-separated words, `!all_proper_noun`, `!only_narrow_technical`, `substantive_prose_len >= 120`, and not in slur denylist.
- `score_richness`:
  - `has_quote`: `+3.0` (`+0.5` if `quote_count >= 2`)
  - `has_syn_note`: `+2.0`
  - `has_etymology`: `+1.5`
  - `substantive_prose_len`: `160..=600` → `+2.0`, `120..160` or `601..=1400` → `+1.2`, `1401..=2500` → `+0.6`, else `+0.0`
  - `sense_count`: `2..=6` → `+1.5`, `1` or `7..=12` → `+0.5`, else `0.0`
  - `has_evocative_tag`: `+1.0`
- `classify_band`:
  - `rank in 1..400` → `None` (skip top-400 glue words)
  - `rank in 400..=3_000` and `score >= 4.0` → `Some((WotdBand::Familiar, score))`
  - `rank in 3_001..=45_000` and `score >= 3.0` → `Some((WotdBand::MidTail, score))`
  - `rank > 45_000` or `None`, `score >= 5.0`, and `(has_quote || (has_etymology && substantive_prose_len >= 200))` → `Some((WotdBand::RareGem, score))`
- `build_wotd_pools`: groups matching indices by band, sorts each band deterministically by `(entry_index)` first (for reproducibility), then Fisher-Yates shuffles with SplitMix64 keyed by `seed ^ band_salt`.
- `CADENCE`: `[MidTail, MidTail, Familiar, MidTail, RareGem, MidTail, MidTail, Familiar, MidTail, RareGem]`.
- `band_and_slot_for_date`: computes `day_index = (date - 2026-01-01).num_days()`, `cycle = day_index.div_euclid(10)`, `rem = day_index.rem_euclid(10) as usize`, selects `band = CADENCE[rem]` (falling back to any non-empty band if a tiny test fixture lacks one), counts occurrences of `band` across `cycle` full cycles + `CADENCE[..rem]`, and takes `.rem_euclid(pool_size)`.

- [ ] **Step 5: Run tests to verify pass**

Run: `cargo test -p clep-dictionary`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/clep-dictionary/data crates/clep-dictionary/src/lib.rs crates/clep-dictionary/src/wotd.rs
git commit -m "feat(dictionary): implement stratified Zipf-band and prose-richness WOTD sampling"
```

---

### Task 5: SQLite FTS5 Store, Lookup, Search, Browse & WOTD Queries

**Files:**
- Create: `crates/clep-dictionary/src/store.rs`
- Modify: `crates/clep-dictionary/src/lib.rs`

**Interfaces:**
- Consumes: `RawStarDictData` (Task 2), `parse_and_merge_records` (Task 3), `FrequencyTable` + `build_wotd_pools` + `band_and_slot_for_date` + `pick_random_band_and_slot` (Task 4).
- Produces:
  - `SCHEMA_VERSION: u32 = 1`
  - `DictionaryEntry`, `DictionaryEntrySummary`, `MatchKind`, `LookupResult`, `SearchMode`, `SearchResult`, `LetterCount`, `BrowseResult`, `WotdResult`, `RandomWordResult`, `StoreMetadata`
  - `store::build_store_atomic(data: &RawStarDictData, dest_path: &Path, source_label: &str, wotd_seed: u64) -> Result<StoreMetadata, DictionaryError>`
  - `DictionaryStore::open(path: &Path) -> Result<OpenStoreOutcome, DictionaryError>` where `OpenStoreOutcome` is `Ready(DictionaryStore) | Missing | NeedsRebuild { found_version: Option<String> }`
  - `DictionaryStore::metadata(&self) -> &StoreMetadata`
  - `DictionaryStore::lookup(&self, word: &str) -> Result<Result<LookupResult, Vec<String>>, DictionaryError>` (returns `Ok(Ok(found))` or `Ok(Err(suggestions))`)
  - `DictionaryStore::search(&self, query: &str, mode: SearchMode, limit: usize, offset: usize) -> Result<SearchResult, DictionaryError>`
  - `DictionaryStore::browse(&self, letter: &str, after_sort_key: Option<&str>, limit: usize) -> Result<BrowseResult, DictionaryError>`
  - `DictionaryStore::wotd(&self, date: chrono::NaiveDate) -> Result<WotdResult, DictionaryError>`
  - `DictionaryStore::random_entry(&self) -> Result<RandomWordResult, DictionaryError>`

- [ ] **Step 1: Write failing tests in `crates/clep-dictionary/src/store.rs`**

Add `pub mod store;` and re-export DTO types in `crates/clep-dictionary/src/lib.rs`. Write unit tests in `crates/clep-dictionary/src/store.rs`:
- `builds_atomically_and_opens_store`: builds from a 6-record synthetic `RawStarDictData`, checks `meta`, `OpenStoreOutcome::Ready`, and verifies no leftover `.tmp` files exist.
- `lookup_exact_alias_lemma_and_miss_suggestions`:
  - `"Apricity"` → `MatchKind::Exact`
  - `"winter sun"` (from `.syn`) → `MatchKind::Alias`
  - `"halcyons"` / `"brooding"` → `MatchKind::Lemma`
  - `"halcy"` (missing) → `Err(suggestions)` containing `"Halcyon"`
- `search_headword_and_fulltext_modes`:
  - `headword` mode ranks exact match before prefix matches
  - `fulltext` mode matches prose inside definitions (e.g. `"kingfisher"`) and returns non-empty snippet
- `browse_alphabetical_cursor_and_letter_counts`:
  - `browse("A", None, 1)` returns first `"A"` entry + `next_cursor`, second call returns remaining entry + `next_cursor = None`, and `letters` reports accurate counts
- `wotd_is_deterministic_and_random_returns_entry`
- `schema_version_mismatch_returns_needs_rebuild`

- [ ] **Step 2: Run tests to verify failure**

Run: `cargo test -p clep-dictionary store`
Expected: FAIL (`unimplemented!()`).

- [ ] **Step 3: Implement `store.rs`**

Implement:
- `build_store_atomic`: creates parent dir, creates temp file `<dest>.tmp.<pid>.<nanos>`, enables `PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;` during bulk build inside a single transaction, creates `meta`, `entries` (`normalized TEXT NOT NULL UNIQUE`), `aliases`, `entries_fts` (`USING fts5(headword, lead_definition, raw_text, content='entries', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`), and `wotd_pool`, inserts all merged entries, aliases (from `.syn` + `fold_alias(headword)` when different from `normalized`), FTS rebuild (`INSERT INTO entries_fts(entries_fts) VALUES('rebuild')`), and `wotd_pool`, switches to `PRAGMA journal_mode = DELETE`, closes connection, and atomically `std::fs::rename(&tmp, dest_path)` (cleaning up `tmp` on any error).
- `DictionaryStore::open`: opens read-only (`OpenFlags::SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX`), wraps connection in `parking_lot::Mutex<Connection>`, checks `meta.schema_version == SCHEMA_VERSION.to_string()` (returning `NeedsRebuild` if mismatched), caches `StoreMetadata`, `pool_sizes: HashMap<WotdBand, usize>`, and `letter_counts: Vec<LetterCount>`.
- `lemma_candidates(normalized: &str) -> Vec<String>`: strips `-ies`→`-y`, `-es`, `-s`, `-ied`→`-y`, `-ed` (+ dedoubled consonant & `+e`), `-ing` (+ dedoubled consonant & `+e`), `-ly` (only returning candidates `>= 3` chars).
- `fts_escape(raw: &str) -> String`: safely quotes tokens for FTS5 `MATCH` so punctuation/operators never cause SQLite FTS syntax errors.

- [ ] **Step 4: Run tests to verify pass**

Run: `cargo test -p clep-dictionary`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/clep-dictionary/src/lib.rs crates/clep-dictionary/src/store.rs
git commit -m "feat(dictionary): add atomic SQLite FTS5 store with lookup, search, browse, and WOTD"
```

---

### Task 6: Downloader, Local Path Importer & Live `DictionaryRuntime`

**Files:**
- Create: `crates/clep-dictionary/src/install.rs`
- Create: `crates/clep-dictionary/src/runtime.rs`
- Modify: `crates/clep-dictionary/src/lib.rs`

**Interfaces:**
- Consumes: `DictionarySettings` (Task 1), `read_stardict_source` (Task 2), `build_store_atomic` + `DictionaryStore` (Task 5).
- Produces:
  - `DEFAULT_STARDICT_ARCHIVE_URL: &str` & `DEFAULT_STARDICT_SHA256: &str` (pinned to the verified `ahacop/websters-dict-1913-stardict` commit tarball; verified at task execution time via live check or local fallback)
  - `DictionaryInstallState` (`NotInstalled`, `Installing`, `Ready`, `Error`)
  - `DictionaryStatus { pub state: DictionaryInstallState, pub needs_rebuild: bool, pub word_count: Option<u64>, pub bookname: Option<String>, pub wotd_pool_size: Option<u64>, pub phase: Option<String>, pub progress_pct: Option<u8>, pub error: Option<String> }`
  - `DictionaryRuntime::uninstalled() -> Self`
  - `DictionaryRuntime::open(settings: &DictionarySettings) -> Self`
  - `DictionaryRuntime::status(&self) -> DictionaryStatus`
  - `DictionaryRuntime::store(&self) -> Result<Arc<DictionaryStore>, DictionaryError>`
  - `DictionaryRuntime::start_install(self: &Arc<Self>, force: bool) -> DictionaryStatus`
  - `install::install_sync(settings: &DictionarySettings, path_override: Option<&Path>, on_progress: impl Fn(&str, u8) + Send + Sync) -> Result<StoreMetadata, DictionaryError>`

- [ ] **Step 1: Verify pinned upstream commit & SHA-256 of `ahacop/websters-dict-1913-stardict`**

Run a one-off check (outside sandbox if needed) against GitHub API `https://api.github.com/repos/ahacop/websters-dict-1913-stardict/commits?per_page=1` to obtain the immutable commit SHA and compute the SHA-256 of `https://github.com/ahacop/websters-dict-1913-stardict/archive/<sha>.tar.gz`. Record both constants verbatim in `install.rs` (note: SHA-256 check applies automatically when `source_url` is unset and matches the pinned default; custom `source_url` or local `source_path` skips the built-in hash).

- [ ] **Step 2: Write failing tests in `crates/clep-dictionary/src/runtime.rs`**

Add `pub mod install; pub mod runtime;` in `crates/clep-dictionary/src/lib.rs`. Write `wiremock` integration tests in `crates/clep-dictionary/src/runtime.rs`:
1. `downloads_from_mock_server_and_hot_swaps_runtime`: serves a synthetic `.tar.gz` StarDict archive from `wiremock::MockServer`, calls `runtime.start_install(false)`, polls `status()` until `Ready`, and queries `runtime.store()?.lookup("Apricity")`.
2. `checksum_mismatch_preserves_existing_store`: verifies `verify_sha256` rejects tampered bytes with `DictionaryError::ChecksumMismatch` and leaves an already-installed DB intact.
3. `installs_offline_from_local_source_path`: installs directly from a local directory via `DictionarySettings.source_path` with zero network calls.
4. `uninstalled_runtime_reports_not_installed_without_touching_disk`.

- [ ] **Step 3: Run tests to verify failure**

Run: `cargo test -p clep-dictionary runtime`
Expected: FAIL (`unimplemented!()`).

- [ ] **Step 4: Implement `install.rs` and `runtime.rs`**

- `install.rs`:
  - Streams download via `reqwest::Client` into a temp file in the destination parent directory, computing `Sha256` incrementally and reporting byte progress (`phase = "downloading"`, `progress_pct` 0..=60).
  - Verifies expected SHA-256 when provided; deletes temp archive on mismatch.
  - Reports `phase = "indexing"` (`progress_pct = 70`), parses StarDict + builds SQLite atomically via `build_store_atomic`, reports `progress_pct = 100`.
- `runtime.rs`:
  - `DictionaryRuntime::uninstalled()` creates an isolated runtime with `settings: None`, `store: None`, `state: NotInstalled`.
  - `DictionaryRuntime::open(settings)` resolves `db_path`, calls `DictionaryStore::open`, sets `Ready` / `NotInstalled` / `NotInstalled + needs_rebuild: true`.
  - `start_install(force)`: checks current state under a short lock; if already `Installing`, returns current status immediately; if already `Ready && !force`, returns current status; otherwise sets `Installing { phase: "starting", progress_pct: 0 }`, spawns a `tokio::spawn` task that acquires `install_lock`, runs `install_from_settings` inside `tokio::task::spawn_blocking` (for CPU-heavy StarDict/SQLite indexing), opens the newly built `DictionaryStore`, swaps it into `RwLock<Option<Arc<DictionaryStore>>>`, and marks `Ready` (or `Error { message }` on failure).

- [ ] **Step 5: Run tests to verify pass**

Run: `cargo test -p clep-dictionary`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/clep-dictionary/src/lib.rs crates/clep-dictionary/src/install.rs crates/clep-dictionary/src/runtime.rs
git commit -m "feat(dictionary): add archive installer with SHA-256 check and live DictionaryRuntime"
```

---

### Task 7: HTTP API (`/api/dictionary/*`), OpenAPI Schema & CLI (`clep dictionary`)

**Files:**
- Modify: `crates/clep-api/Cargo.toml`
- Create: `crates/clep-api/src/api/dictionary.rs`
- Modify: `crates/clep-api/src/api/mod.rs`
- Modify: `crates/clep-api/src/api/openapi.rs`
- Modify: `crates/clep-api/src/lib.rs`
- Create: `crates/clep-api/tests/api_dictionary_test.rs`
- Modify: `crates/clep/Cargo.toml`
- Create: `crates/clep/src/dictionary_command.rs`
- Modify: `crates/clep/src/main.rs`
- Regenerate: `ui/src/api/schema.d.ts`

**Interfaces:**
- Consumes: `clep_dictionary::{DictionaryRuntime, DictionaryStatus, DictionaryEntry, DictionaryEntrySummary, LookupResult, SearchMode, SearchResult, BrowseResult, WotdResult, RandomWordResult, WotdBand, MatchKind}` from Tasks 2–6.
- Produces:
  - HTTP routes under `/api/dictionary`:
    - `GET /api/dictionary/status` → `DictionaryStatusResponse`
    - `POST /api/dictionary/install` (`{ force?: bool }`) → `202` / `200` `DictionaryStatusResponse`
    - `GET /api/dictionary/wotd?date=YYYY-MM-DD` → `WotdResponse` (`503` when uninstalled, `400` on invalid date)
    - `GET /api/dictionary/random` → `RandomWordResponse` (`503` when uninstalled)
    - `GET /api/dictionary/entries/{word}` → `LookupResponse` (`404` with `ApiError.detail = { code: "entry_not_found", word, suggestions }`, `503` when uninstalled)
    - `GET /api/dictionary/search?q=&mode=headword|fulltext&limit=30&offset=0` → `SearchResponse`
    - `GET /api/dictionary/browse?letter=A&after=&limit=50` → `BrowseResponse`
  - CLI: `clep dictionary install [--path <dir-or-archive>] [--force]`, `clep dictionary lookup <word>`, `clep dictionary wotd [--date YYYY-MM-DD]`.
  - Typed OpenAPI definitions in `ui/src/api/schema.d.ts`.

- [ ] **Step 1: Add `clep-dictionary` dependency to `crates/clep-api/Cargo.toml` and `crates/clep/Cargo.toml`**

Add `clep-dictionary = { workspace = true }` to `[dependencies]` in both `crates/clep-api/Cargo.toml` and `crates/clep/Cargo.toml`.

- [ ] **Step 2: Write failing API integration tests in `crates/clep-api/tests/api_dictionary_test.rs`**

```rust
use std::sync::Arc;

use axum_test::TestServer;
use clep_api::{build_app_state, build_router};
use clep_config::DictionarySettings;
use clep_dictionary::DictionaryRuntime;

#[tokio::test]
async fn dictionary_endpoints_report_not_installed_and_503_before_install() {
    let tmp = tempfile::tempdir().unwrap();
    let state = build_app_state(tmp.path()).await.unwrap();
    let app = build_router(state, 1024 * 1024, Default::default(), true, None);
    let server = TestServer::new(app).unwrap();

    let status = server.get("/api/dictionary/status").await;
    status.assert_status_ok();
    let body: serde_json::Value = status.json();
    assert_eq!(body["state"], "not_installed");

    let wotd = server.get("/api/dictionary/wotd?date=2026-12-01").await;
    wotd.assert_status(axum::http::StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn dictionary_endpoints_serve_wotd_lookup_search_and_browse_when_installed() {
    let tmp = tempfile::tempdir().unwrap();
    let dict_src = tmp.path().join("stardict");
    std::fs::create_dir_all(&dict_src).unwrap();
    // Write minimal StarDict fixture (Apricity + Halcyon)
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
        dict_src.join("web1913.ifo"),
        format!(
            "StarDict's dict ifo file\nversion=2.4.2\nwordcount=2\nidxfilesize={}\nbookname=Webster's 1913\nsametypesequence=m\n",
            idx_bytes.len()
        ),
    )
    .unwrap();
    std::fs::write(dict_src.join("web1913.idx"), &idx_bytes).unwrap();
    std::fs::write(dict_src.join("web1913.dict"), &dict_bytes).unwrap();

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

    let bad_date = server.get("/api/dictionary/wotd?date=not-a-date").await;
    bad_date.assert_status_bad_request();

    let entry = server.get("/api/dictionary/entries/Halcyon").await;
    entry.assert_status_ok();
    let entry_json: serde_json::Value = entry.json();
    assert_eq!(entry_json["matched_via"], "exact");
    assert_eq!(entry_json["entry"]["headword"], "Halcyon");

    let miss = server.get("/api/dictionary/entries/Halcy").await;
    miss.assert_status_not_found();
    let miss_json: serde_json::Value = miss.json();
    assert_eq!(miss_json["detail"]["code"], "entry_not_found");
    assert!(miss_json["detail"]["suggestions"].as_array().unwrap().iter().any(|v| v == "Halcyon"));

    let search = server.get("/api/dictionary/search?q=kingfisher&mode=fulltext").await;
    search.assert_status_ok();
    let search_json: serde_json::Value = search.json();
    assert_eq!(search_json["items"][0]["headword"], "Halcyon");

    let browse = server.get("/api/dictionary/browse?letter=A&limit=10").await;
    browse.assert_status_ok();
    let browse_json: serde_json::Value = browse.json();
    assert_eq!(browse_json["items"][0]["headword"], "Apricity");
}
```

- [ ] **Step 3: Run test to verify failure**

Run: `cargo test -p clep-api --test api_dictionary_test`
Expected: FAIL (`dictionary` field/routes do not exist).

- [ ] **Step 4: Implement `crates/clep-api/src/api/dictionary.rs`, wire `AppState`/`build_router`/`openapi.rs`, and add `clep dictionary` CLI**

- In `crates/clep-api/src/api/error.rs`, add helper `ApiError::service_unavailable(msg, detail)` (status `503`) and `ApiError::not_found_with_detail(msg, detail)` (status `404`).
- In `crates/clep-api/src/api/dictionary.rs`:
  - Define `utoipa::ToSchema` DTO structs (`DictionaryStatusResponse`, `InstallDictionaryRequest`, `ParsedQuoteDto`, `ParsedSubSenseDto`, `ParsedSenseDto`, `ParsedHomographDto`, `DictionaryEntryDto`, `DictionaryEntrySummaryDto`, `LookupResponse`, `WotdResponse`, `RandomWordResponse`, `SearchResponse`, `LetterCountDto`, `BrowseResponse`) with `From<clep_dictionary::...>` conversions (keeps `clep-dictionary` free of `utoipa`!).
  - Implement all 7 handlers with `#[utoipa::path(..., context_path = "/api/dictionary", tag = "Dictionary", ...)]`:
    - `status` (`GET /status`, `Cache-Control: no-store`)
    - `install` (`POST /install`, checks `sec-fetch-site != "cross-site"`, calls `state.dictionary.start_install(req.force.unwrap_or(false))`, returns `202 Accepted` when `Installing`, `200 OK` when already `Ready`)
    - `wotd` (`GET /wotd`, parses optional `date` via `NaiveDate::parse_from_str(..., "%Y-%m-%d")` or defaults to `state.clock.now().date_naive()`, runs SQLite lookup via `tokio::task::spawn_blocking`)
    - `random` (`GET /random`)
    - `get_entry` (`GET /entries/{word}`)
    - `search` (`GET /search`, clamps `limit` to `1..=100`, defaults `mode = "headword"`)
    - `browse` (`GET /browse`, defaults `letter = "A"`, clamps `limit` to `1..=100`)
- In `crates/clep-api/src/api/mod.rs`: add `pub mod dictionary;` and `pub dictionary: Arc<clep_dictionary::DictionaryRuntime>` to `AppState`.
- In `crates/clep-api/src/lib.rs`:
  - Mount `.nest("/api/dictionary", api::dictionary::router())` in `build_router` right next to `/api/features`.
  - Initialize `dictionary: Arc::new(clep_dictionary::DictionaryRuntime::uninstalled())` in `build_app_state_with_settings`.
  - Set `state.dictionary = Arc::new(clep_dictionary::DictionaryRuntime::open(&settings.dictionary))` in `build_server_state`.
- In `crates/clep-api/src/api/openapi.rs`: register `"Dictionary"` tag, all 7 handler paths, and all dictionary DTO schemas.
- Create `crates/clep/src/dictionary_command.rs` and wire `Dictionary { #[command(subcommand)] command: DictionaryCommands }` (`Install { path, force }`, `Lookup { word }`, `Wotd { date }`) in `crates/clep/src/main.rs` (respecting `NO_COLOR`).
- Add a unit test assertion in `crates/clep-api/src/page_export/html.rs` confirming `[winter sun](dict:apricity)` degrades cleanly to plain text `"winter sun"` with no `dict:` `href` on export.

- [ ] **Step 5: Regenerate OpenAPI schema and run Rust tests**

Run:
```bash
cargo test -p clep-api --test api_dictionary_test
cargo test -p clep
cargo run -q -p clep-api --example openapi > target/openapi.json && (cd ui && bun run openapi:file)
```
Expected: All Rust tests PASS and `ui/src/api/schema.d.ts` contains `/api/dictionary/*` paths and types.

- [ ] **Step 6: Commit**

```bash
git add crates/clep-api/Cargo.toml crates/clep-api/src/api/dictionary.rs crates/clep-api/src/api/error.rs crates/clep-api/src/api/mod.rs crates/clep-api/src/api/openapi.rs crates/clep-api/src/lib.rs crates/clep-api/tests/api_dictionary_test.rs crates/clep/Cargo.toml crates/clep/src/dictionary_command.rs crates/clep/src/main.rs ui/src/api/schema.d.ts
git commit -m "feat(api,cli): expose Webster's 1913 dictionary endpoints, OpenAPI schema, and CLI"
```

---

### Task 8: Frontend API Hooks, UI Store, `dict:` Link Helpers & Slate Autoformat

**Files:**
- Modify: `ui/src/api/keys.ts`
- Create: `ui/src/api/dictionary.ts`
- Modify: `ui/src/store/ui.ts`
- Create: `ui/src/lib/dictionaryLinks.ts`
- Create: `ui/src/lib/dictionaryLinks.test.ts`
- Modify: `ui/src/editor/plugins/autoformat/prefixedLinkTransform.ts`
- Modify: `ui/src/editor/plugins/autoformat/__tests__/prefixedLinkTransform.test.ts`

**Interfaces:**
- Consumes: generated OpenAPI types in `ui/src/api/schema.d.ts` (Task 7).
- Produces:
  - `queryKeys.dictionary` (`status`, `wotd(date)`, `entry(word)`, `search(q, mode, limit, offset)`, `browse(letter, after, limit)`)
  - `ui/src/api/dictionary.ts`: `DictionaryStatus`, `DictionaryEntry`, `DictionaryEntrySummary`, `LookupResponse`, `LookupNotFoundError`, `WotdResponse`, `RandomWordResponse`, `SearchResponse`, `BrowseResponse`, `useDictionaryStatus()`, `useInstallDictionary()`, `useWordOfTheDay(date, enabled)`, `useDictionaryEntry(word, enabled)`, `useDictionarySearch(q, mode, limit, enabled)`, `useDictionaryBrowse(letter, after, limit, enabled)`, `fetchRandomWord()`
  - `useUiStore`: `dictionaryDialog: { word?: string; query?: string } | null`, `openDictionary(options?: { word?: string; query?: string })`, `closeDictionary()`
  - `ui/src/lib/dictionaryLinks.ts`: `isDictUrl(url)`, `parseDictUrl(url)`, `formatDictUrl(word)`, `expandDictPrefixedLink(prefix, rawValue)`
  - `prefixedLinkTransform.ts`: autoformats `dict:word` (Space/Enter) and `dict:"multi word"` (closing `"`) into Slate `link` nodes `{ type: "link", url: "dict:...", children: [{ text: label }] }`.

- [ ] **Step 1: Write failing tests in `ui/src/lib/dictionaryLinks.test.ts` and `ui/src/editor/plugins/autoformat/__tests__/prefixedLinkTransform.test.ts`**

Create `ui/src/lib/dictionaryLinks.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  expandDictPrefixedLink,
  formatDictUrl,
  isDictUrl,
  parseDictUrl,
} from "./dictionaryLinks";

describe("dictionaryLinks", () => {
  it("recognizes dict: URLs case-insensitively and rejects dict://", () => {
    expect(isDictUrl("dict:petrichor")).toBe(true);
    expect(isDictUrl("DICT:lapis%20lazuli")).toBe(true);
    expect(isDictUrl("dict://petrichor")).toBe(false);
    expect(isDictUrl("https://example.com")).toBe(false);
    expect(isDictUrl("dict:")).toBe(false);
  });

  it("parses percent-encoded and underscore-separated words", () => {
    expect(parseDictUrl("dict:petrichor")).toBe("petrichor");
    expect(parseDictUrl("dict:lapis%20lazuli")).toBe("lapis lazuli");
    expect(parseDictUrl("dict:will_o'_the_wisp")).toBe("will o' the wisp");
    expect(parseDictUrl("dict:  halcyon  ")).toBe("halcyon");
    expect(parseDictUrl("dict:%E0%A4%A")).toBeNull();
    expect(parseDictUrl("dict:   ")).toBeNull();
  });

  it("formats portable dict: URLs with spaces and parens encoded", () => {
    expect(formatDictUrl("petrichor")).toBe("dict:petrichor");
    expect(formatDictUrl("lapis lazuli")).toBe("dict:lapis%20lazuli");
    expect(formatDictUrl("a (b)")).toBe("dict:a%20%28b%29");
  });

  it("expands typed dict: prefixed links", () => {
    expect(expandDictPrefixedLink("dict", "petrichor")).toEqual({
      url: "dict:petrichor",
      label: "petrichor",
    });
    expect(expandDictPrefixedLink("Dict", "lapis_lazuli")).toEqual({
      url: "dict:lapis%20lazuli",
      label: "lapis lazuli",
    });
    expect(expandDictPrefixedLink("wiki", "Hypertext")).toBeNull();
  });
});
```

Add test cases in `ui/src/editor/plugins/autoformat/__tests__/prefixedLinkTransform.test.ts` verifying:
- typing `dict:petrichor` + Space replaces with `{ type: "link", url: "dict:petrichor", children: [{ text: "petrichor" }] }` followed by `" "`
- typing `dict:"lapis lazuli"` + closing `"` replaces with `{ type: "link", url: "dict:lapis%20lazuli", children: [{ text: "lapis lazuli" }] }`
- typing `dict:halcyon` + Enter replaces with `{ type: "link", url: "dict:halcyon", children: [{ text: "halcyon" }] }` and breaks line

- [ ] **Step 2: Run tests to verify failure**

Run: `cd ui && bun run test src/lib/dictionaryLinks.test.ts src/editor/plugins/autoformat/__tests__/prefixedLinkTransform.test.ts`
Expected: FAIL (missing `dictionaryLinks.ts`; `dict:` transform returns `false`).

- [ ] **Step 3: Implement `dictionaryLinks.ts`, update `prefixedLinkTransform.ts`, `keys.ts`, `dictionary.ts`, and `ui.ts`**

- Implement `ui/src/lib/dictionaryLinks.ts` with `isDictUrl`, `parseDictUrl`, `formatDictUrl`, `expandDictPrefixedLink`.
- Update `replaceCandidate` in `ui/src/editor/plugins/autoformat/prefixedLinkTransform.ts`:
  ```ts
  const expanded =
    expandPrefixedLink(candidate.prefix, candidate.value) ??
    expandDictPrefixedLink(candidate.prefix, candidate.value);
  if (!expanded) return false;
  ```
- Update `ui/src/api/keys.ts` with `dictionary` query keys (`status`, `wotd`, `entry`, `search`, `browse`, `all`).
- Implement `ui/src/api/dictionary.ts` using `fetchClient` + TanStack Query:
  - `useDictionaryStatus()`: polls every `600ms` while `data?.state === "installing"`, stops automatically on `ready`/`not_installed`/`error`; invalidates `queryKeys.dictionary.all` when transitioning from `installing` to `ready`.
  - `useInstallDictionary()`: mutation calling `POST /api/dictionary/install` and invalidating `queryKeys.dictionary.status`.
  - `useWordOfTheDay(date, enabled)`: `GET /api/dictionary/wotd?date=...` (`staleTime: 60 * 60 * 1000`, `retry: false` on `503`).
  - `useDictionaryEntry(word, enabled)`: `GET /api/dictionary/entries/{word}` (`staleTime: Infinity`, throws structured `LookupNotFoundError` carrying `suggestions` on `404` or `DictionaryNotInstalledError` on `503`).
  - `useDictionarySearch(q, mode, limit, enabled)` and `useDictionaryBrowse(letter, after, limit, enabled)`.
  - `fetchRandomWord()`: imperative `GET /api/dictionary/random`.
- Update `ui/src/store/ui.ts` adding `dictionaryDialog: DictionaryDialogRequest | null`, `openDictionary: (request?: DictionaryDialogRequest) => void`, `closeDictionary: () => void`.

- [ ] **Step 4: Run tests & typecheck to verify pass**

Run: `cd ui && bun run test src/lib/dictionaryLinks.test.ts src/editor/plugins/autoformat/__tests__/prefixedLinkTransform.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/api/keys.ts ui/src/api/dictionary.ts ui/src/store/ui.ts ui/src/lib/dictionaryLinks.ts ui/src/lib/dictionaryLinks.test.ts ui/src/editor/plugins/autoformat/prefixedLinkTransform.ts ui/src/editor/plugins/autoformat/__tests__/prefixedLinkTransform.test.ts
git commit -m "feat(ui): add dictionary API hooks, UI store state, dict: helpers, and Slate autoformat"
```

---

### Task 9: Folio `dict:` Link Rendering & Hover Peek

**Files:**
- Create: `ui/src/components/dictionary/DictLink.tsx`
- Create: `ui/src/components/dictionary/DictLink.test.tsx`
- Modify: `ui/src/editor/elements/LinkElement.tsx`
- Modify: `ui/src/components/MarkdownRenderer.tsx`
- Modify: `ui/src/components/codex/PreviewMarkdown.tsx`
- Modify: `ui/src/components/MarkdownRenderer.test.tsx`

**Interfaces:**
- Consumes: `isDictUrl`, `parseDictUrl` (Task 8), `useDictionaryEntry` (Task 8), `useUiStore.openDictionary` (Task 8), `@floating-ui/react`.
- Produces:
  - `<DictLink word={string} url={string} editable?: boolean onEditSource?: () => void slateAttributes?: RenderElementProps["attributes"]>{children}</DictLink>`
  - `LinkElement`, `MarkdownRenderer`, and `PreviewMarkdown` all render `dict:` links as `<DictLink>`.

- [ ] **Step 1: Write failing tests in `ui/src/components/dictionary/DictLink.test.tsx` and `ui/src/components/MarkdownRenderer.test.tsx`**

Create `ui/src/components/dictionary/DictLink.test.tsx` testing:
1. Hovering a `<DictLink word="halcyon" url="dict:halcyon">halcyon</DictLink>` reveals the floating peek card with Instrument Serif headword, part of speech, lead definition, and `"Open in Dictionary"` button.
2. Clicking in read-only mode calls `openDictionary({ word: "halcyon" })`.
3. In `editable` mode (Slate editor), plain click does NOT hijack caret placement, whereas `⌘`/`Ctrl`-click calls `openDictionary({ word: "halcyon" })`, and the hover card includes `"Open in Dictionary"`, `"Edit"`, and `"Copy"` actions.
4. When the dictionary is not installed (`503`), hover card shows `"Webster's 1913 is not installed"` with an `"Install dictionary"` button calling `openDictionary({ word: "halcyon" })`.

Add a test in `ui/src/components/MarkdownRenderer.test.tsx`:
- Rendering `See [winter sun](dict:apricity).` renders a `dict:` link with text `"winter sun"` (not stripped by `defaultUrlTransform`), and clicking it calls `openDictionary({ word: "apricity" })`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd ui && bun run test src/components/dictionary/DictLink.test.tsx src/components/MarkdownRenderer.test.tsx`
Expected: FAIL (`DictLink` missing; `MarkdownRenderer` strips `dict:` href).

- [ ] **Step 3: Implement `DictLink.tsx` and wire into `LinkElement.tsx`, `MarkdownRenderer.tsx`, `PreviewMarkdown.tsx`**

- `DictLink.tsx`:
  - Renders `<a className={cn("cl-link cl-link-underline", FOCUS_RING_NATIVE)} data-link-resource="dictionary" ...>{children}</a>` (distinct subtle dotted/dictionary underline or `cl-link-underline`, Stone & Lamp compliant).
  - Floating peek card via `@floating-ui/react` (`useHover` 220ms open / 80ms close + `safePolygon`, `useFocus`, `useDismiss`, `FloatingPortal`, `FloatingFocusManager` with `initialFocus={-1}` and `modal={false}`), surface `rounded-xl bg-raise p-3.5 text-ink shadow-lg w-[320px] max-w-[calc(100vw-24px)]`.
  - Queries `useDictionaryEntry(word, open)` lazily only when hovered/focused.
  - Displays: headword (`font-serif text-[22px] leading-tight text-ink`), optional pronunciation + POS (`text-[13px] italic text-mute`), `lead_definition` (`mt-1.5 line-clamp-4 text-[13.5px] leading-[1.55] text-ink-2`), footer with `"Open in Dictionary →"` button (and `Edit` / `Copy` ghost buttons when `editable`).
  - Handles `not_found` (displays `"No entry for “…”"` + first suggestion if any) and `not_installed` (`"Webster's 1913 is not installed"` + `"Install…"` button opening modal).
- `LinkElement.tsx`: in `LinkAnchor`, check `const dictWord = parseDictUrl(props.element.url); if (dictWord) return <DictLink word={dictWord} url={props.element.url} editable slateAttributes={props.attributes} onEditSource={() => controller.begin(ReactEditor.findPath(editor, props.element), "end", "after")}>{props.children}</DictLink>;`.
- `MarkdownRenderer.tsx`:
  - In `transformMarkdownUrl`: pass `isDictUrl(url)` through untouched (right beside `BLOCK_REFERENCE_SCHEME`).
  - In `a` component: `const dictWord = href ? parseDictUrl(href) : null; if (dictWord && href) return <DictLink word={dictWord} url={href}>{children}</DictLink>;`.
- `PreviewMarkdown.tsx`:
  - In `transformPreviewUrl`: pass `isDictUrl(url)` through untouched.
  - In `InteractivePreviewLink`: render `<DictLink>` for `dict:` links.

- [ ] **Step 4: Run tests & guards to verify pass**

Run: `cd ui && bun run test src/components/dictionary/DictLink.test.tsx src/components/MarkdownRenderer.test.tsx src/__tests__/primitivesGuard.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/dictionary/DictLink.tsx ui/src/components/dictionary/DictLink.test.tsx ui/src/editor/elements/LinkElement.tsx ui/src/components/MarkdownRenderer.tsx ui/src/components/MarkdownRenderer.test.tsx ui/src/components/codex/PreviewMarkdown.tsx
git commit -m "feat(ui): render Folio dict: links with floating hover peek and modal open"
```

---

### Task 10: Dedicated Dictionary Search & Browse Modal

**Files:**
- Create: `ui/src/components/dictionary/DictionaryEntryView.tsx`
- Create: `ui/src/components/dictionary/DictionaryEntryView.test.tsx`
- Create: `ui/src/components/dictionary/DictionaryModal.tsx`
- Create: `ui/src/components/dictionary/DictionaryModal.test.tsx`
- Modify: `ui/src/routes/__root.tsx`

**Interfaces:**
- Consumes: `ui/src/api/dictionary.ts` (Task 8), `useUiStore.{dictionaryDialog, openDictionary, closeDictionary}` (Task 8), `formatDictUrl` (Task 8), `CodexModalShell`, `Button`, `Tick`, `FOCUS_RING_NATIVE`.
- Produces:
  - `<DictionaryEntryView entry={DictionaryEntry} matchedVia?={MatchKind} related?={string[]} onSelectWord={(word: string) => void} />`
  - `<DictionaryModal />` lazily mounted in `GlobalOverlays` (`ui/src/routes/__root.tsx`).

- [ ] **Step 1: Write failing tests in `DictionaryEntryView.test.tsx` and `DictionaryModal.test.tsx`**

`DictionaryEntryView.test.tsx`:
1. Renders headword, pronunciation, part of speech, etymology, numbered senses with domain labels, sub-senses, italic literary quote with author attribution, and `Syn.` notes.
2. Clicking a cross-reference or synonym chip invokes `onSelectWord(target)`.
3. Clicking `"Copy dict: link"` writes `[Halcyon](dict:halcyon)` to clipboard and briefly shows `"Copied"`.
4. Renders cleaned `raw_text` cleanly when `homographs` has empty senses.

`DictionaryModal.test.tsx`:
1. When `status.state === "not_installed"`, renders install panel with `"Install Webster's 1913"` button triggering `install()` and displays offline CLI hint `clep dictionary install --path`.
2. When `status.state === "ready"`:
   - Opening with `dictionaryDialog = { word: "Halcyon" }` immediately displays the Halcyon entry on the right pane.
   - Typing in search switches left pane from A–Z browse to ranked search results; toggling `Full text` switches mode to `"fulltext"`.
   - With empty search, clicking letter `"H"` in the A–Z bar calls `useDictionaryBrowse("H", ...)` and renders the alphabetical list + `"Load more"` when `next_cursor` is present.
   - Clicking a cross-reference navigates in-place and shows a `"← Back"` button that pops the history stack back to the previous word.
   - Clicking `"Today"` loads today's WOTD and `"Random"` fetches a random entry.
   - When an entry is not found (`404` with `suggestions`), renders clickable suggestion chips.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd ui && bun run test src/components/dictionary/DictionaryEntryView.test.tsx src/components/dictionary/DictionaryModal.test.tsx`
Expected: FAIL (files not found).

- [ ] **Step 3: Implement `DictionaryEntryView.tsx`, `DictionaryModal.tsx`, and mount in `__root.tsx`**

- `DictionaryEntryView.tsx`: Stone & Lamp editorial typography:
  - Headword in Instrument Serif (`text-[38px] leading-[1.05] tracking-[-0.02em] text-ink`), optional `matchedVia !== "exact"` muted note (`Matched via alias` / `lemma`).
  - `"Copy dict: link"` quiet secondary pill button (`formatDictUrl(entry.headword)` → `[${entry.headword}](${formatDictUrl(entry.headword)})`).
  - Per-homograph blocks separated cleanly by generous vertical spacing (`space-y-6`): POS + pronunciation header, `Etym.` inset block on `bg-sink rounded-xl px-4 py-3 text-[13.5px] text-ink-2`, numbered senses (`flex gap-3` with serif numeral in `text-faint`), domain tags (`italic text-mute`), indented sub-senses, literary quotes (`blockquote` in `font-serif italic text-[17px] leading-[1.45] text-ink` + muted `— Author`), `Syn.` essay + clickable synonym/cross-reference pill buttons (`bg-sink hover:bg-accent-tint hover:text-accent rounded-full px-3 py-1 text-[13px]`).
- `DictionaryModal.tsx`:
  - Uses `CodexModalShell` (`ariaLabel="Webster's 1913 Dictionary"`, `maxWidthClassName="max-w-[960px]"`, `widthClassName="w-[94%]"`, `panelClassName="flex h-[min(78dvh,720px)] flex-col rounded-[18px]"`).
  - Top bar: Search input, `Headwords` / `Full text` segmented toggle (`aria-pressed`), `Today` & `Random` ghost buttons, `Close` / `esc` button.
  - Desktop 2-pane (`grid md:grid-cols-[290px_minmax(0,1fr)] min-h-0 flex-1`):
    - Left pane (`bg-ground flex min-h-0 flex-col`): A–Z 26-letter compact grid when query is empty + scrollable list (`↑`/`↓`/`Enter` keyboard navigation from search input) + `"Load more"` pagination button when `next_cursor` is non-null.
    - Right pane (`bg-raise overflow-y-auto px-7 py-6`): optional `"← Back to <prev>"` history button + `<DictionaryEntryView>` (or loading / not-found suggestions / empty prompt).
  - Mobile (`< md`): displays list pane until a word is selected, then switches to detail pane with `"← Back to list"` header.
- `ui/src/routes/__root.tsx`: lazily import `DictionaryModal` and mount inside `<OverlayBoundary onDismiss={closeDictionary} label="Dictionary">` when `dictionaryDialog !== null`.

- [ ] **Step 4: Run tests & guards to verify pass**

Run: `cd ui && bun run test src/components/dictionary/ src/__tests__/primitivesGuard.test.ts src/__tests__/deadCss.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/dictionary/DictionaryEntryView.tsx ui/src/components/dictionary/DictionaryEntryView.test.tsx ui/src/components/dictionary/DictionaryModal.tsx ui/src/components/dictionary/DictionaryModal.test.tsx ui/src/routes/__root.tsx
git commit -m "feat(ui): add dedicated Webster's 1913 Dictionary search and A-Z browse modal"
```

---

### Task 11: Cmd-K Command Palette Integration

**Files:**
- Modify: `ui/src/components/codex/commandRegistry.ts`
- Modify: `ui/src/components/codex/CommandPalette.tsx`
- Modify: `ui/src/components/codex/__tests__/CommandPalette.test.tsx`

**Interfaces:**
- Consumes: `useDictionaryStatus`, `useDictionarySearch` (Task 8), `useUiStore.openDictionary` (Task 8).
- Produces:
  - Static command `{ id: "app.dictionary", title: "Open Dictionary", action: "open-dictionary" }` in `STATIC_COMMANDS`.
  - Prefix lookup trigger `/^(?:dict:|define\s+)(.*)$/i` in `CommandPalette` showing `"Dictionary"` result group (`kind: "dict"`) and opening `DictionaryModal` at the chosen word.

- [ ] **Step 1: Write failing tests in `ui/src/components/codex/__tests__/CommandPalette.test.tsx`**

Mock `#/api/dictionary` in `CommandPalette.test.tsx` and add tests:
1. Typing `"dictionary"` surfaces `"Open Dictionary"` under Commands; selecting it calls `openDictionary()` and closes the palette.
2. Typing `"dict:halcyon"` or `"define halcyon"` does NOT call vault `useSearch`, queries `useDictionarySearch("halcyon", "headword", 10, true)`, renders the `"Dictionary"` group with Instrument Serif headword + POS hint + lead definition, and pressing `Enter` calls `openDictionary({ word: "Halcyon" })` and closes the palette.
3. Typing `"dict:apricity"` while search is still fetching (or returns 0 results) keeps a selectable `"Look up “apricity” in Dictionary"` row so immediate `Enter` calls `openDictionary({ word: "apricity" })`.
4. Typing `"dict:halcyon"` when `status.state === "not_installed"` renders `"Install Webster's 1913 dictionary…"` which opens `DictionaryModal`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd ui && bun run test src/components/codex/__tests__/CommandPalette.test.tsx`
Expected: FAIL (`open-dictionary` command and `dict:` prefix mode not yet implemented).

- [ ] **Step 3: Implement Cmd-K dictionary command and prefix lookup mode**

- In `ui/src/components/codex/commandRegistry.ts`:
  - Add `"open-dictionary"` to `StaticCommandAction`.
  - Add `{ id: "app.dictionary", title: "Open Dictionary", action: "open-dictionary" }` right next to `"app.sky"`.
- In `ui/src/components/codex/CommandPalette.tsx`:
  - Extend `Command["kind"]` to `"cmd" | "note" | "tag" | "dict"` with `GROUP_LABEL.dict = "Dictionary"`.
  - Handle `"open-dictionary"` calling `openDictionary()`.
  - Parse `const dictMatch = /^(?:dict:|define\s+)(.*)$/i.exec(q.trimStart())`; when matched:
    - Suppress vault `useSearch` (pass `""`).
    - Read `useDictionaryStatus()` and debounced `useDictionarySearch(dictTerm, "headword", 10, open && isDictMode && dictTerm.length > 0 && dictReady)`.
    - Render either install row (when not ready), empty-term browse hint (when `dictTerm === ""`), or matched headword rows (serif `text-[20px]` title, `part_of_speech` right hint, `lead_definition` sub-line) plus immediate fallback row `"Look up “${dictTerm}” in Dictionary"` whenever no exact match is already at index 0.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd ui && bun run test src/components/codex/__tests__/CommandPalette.test.tsx src/components/codex/commandRegistry.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/codex/commandRegistry.ts ui/src/components/codex/CommandPalette.tsx ui/src/components/codex/__tests__/CommandPalette.test.tsx
git commit -m "feat(ui): integrate Webster's 1913 dictionary and dict:/define prefix into Cmd-K"
```

---

### Task 12: Index Page Word of the Day (Atrium & Mobile Today) + Full Verification Gate

**Files:**
- Create: `ui/src/components/dictionary/WordOfTheDayPanel.tsx`
- Create: `ui/src/components/dictionary/WordOfTheDayPanel.test.tsx`
- Modify: `ui/src/components/codex/Atrium.tsx`
- Modify: `ui/src/components/codex/Atrium.test.tsx`
- Modify: `ui/src/components/mobile/MobileToday.tsx`
- Modify: `ui/src/components/mobile/MobileToday.test.tsx`

**Interfaces:**
- Consumes: `useDictionaryStatus`, `useInstallDictionary`, `useWordOfTheDay`, `fetchRandomWord` (Task 8), `useUiStore.openDictionary` (Task 8), `localDateKey` (`#/lib/time`), `Section`, `Button`, `Eyebrow`, `EyebrowAction`.
- Produces:
  - `<WordOfTheDayPanel date={string} className?={string} />` (Atrium full-width band between Recent/Agenda/Feeds and BCL+Sky)
  - `<MobileWordOfTheDay date={string} />` (Mobile Today compact section between Due today and Continue reading)

- [ ] **Step 1: Write failing tests in `WordOfTheDayPanel.test.tsx`, `Atrium.test.tsx`, and `MobileToday.test.tsx`**

`WordOfTheDayPanel.test.tsx`:
1. When installed & WOTD loaded: renders `Word of the Day` eyebrow, headword in Instrument Serif, pronunciation, POS, etymology, up to 2 lead senses, featured literary quotation with author attribution, and `"Read full entry →"` when `>2` senses exist.
2. Clicking the headword or `"Dictionary →"` opens `DictionaryModal` at the displayed word (or browse view).
3. Clicking `"Another word"` calls `fetchRandomWord()`, swaps displayed entry to the random word, updates caption to `Random pick · Webster's 1913`, and shows `"Today's word"` reset button that restores today's WOTD.
4. When `status.state === "not_installed"`, shows `"Install Webster's 1913"` button triggering `install()`; when `"installing"`, shows live phase text (`Downloading…` / `Indexing…`); when `"error"`, shows error message + `Retry`.
5. `MobileWordOfTheDay` renders compact eyebrow, headword, POS, lead sense excerpt, and opens `DictionaryModal` on tap.

Update `Atrium.test.tsx` & `MobileToday.test.tsx` mocks (adding `#/api/dictionary` mock and `openDictionary` on `useUiStore` mock) and add one assertion in each confirming Word of the Day renders in the expected slot.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd ui && bun run test src/components/dictionary/WordOfTheDayPanel.test.tsx src/components/codex/Atrium.test.tsx src/components/mobile/MobileToday.test.tsx`
Expected: FAIL (`WordOfTheDayPanel` missing).

- [ ] **Step 3: Implement `WordOfTheDayPanel.tsx` and wire into `Atrium.tsx` and `MobileToday.tsx`**

- Implement `WordOfTheDayPanel` and `MobileWordOfTheDay` in `ui/src/components/dictionary/WordOfTheDayPanel.tsx` strictly adhering to Stone & Lamp tokens (no hairline borders, no uppercase, no `font-mono`, no sub-12px font sizes, Instrument Serif regular + italic only, `FOCUS_RING_NATIVE` on every button).
- In `ui/src/components/codex/Atrium.tsx`: pass `localDateKey(now)` into `<WordOfTheDayPanel date={localDateKey(now)} className="col-span-12" />` placed right after `{features.feeds ? <FeedRiverPanel /> : null}` and right before `{/* BCL (col-7) + SKY (col-5) */}`. (Preserve all existing `WeekProgress` code untouched!)
- In `ui/src/components/mobile/MobileToday.tsx`: render `<MobileWordOfTheDay date={today} />` right after the `Due today` section and before `Continue reading`.

- [ ] **Step 4: Run targeted tests**

Run: `cd ui && bun run test src/components/dictionary/WordOfTheDayPanel.test.tsx src/components/codex/Atrium.test.tsx src/components/mobile/MobileToday.test.tsx`
Expected: PASS.

- [ ] **Step 5: Run full repository verification gates**

Run:
```bash
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd ui && bun run typecheck && bun run lint && bun run test
```
Expected: ALL gates pass cleanly (including `primitivesGuard.test.ts` and `deadCss.test.ts`).

- [ ] **Step 6: Commit**

```bash
git add ui/src/components/dictionary/WordOfTheDayPanel.tsx ui/src/components/dictionary/WordOfTheDayPanel.test.tsx ui/src/components/codex/Atrium.tsx ui/src/components/codex/Atrium.test.tsx ui/src/components/mobile/MobileToday.tsx ui/src/components/mobile/MobileToday.test.tsx
git commit -m "feat(ui): add Webster's 1913 Word of the Day to Atrium and Mobile Today"
```
