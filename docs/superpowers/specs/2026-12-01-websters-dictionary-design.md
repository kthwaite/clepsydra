# Webster's 1913 Dictionary & Word of the Day — Design

**Date:** 2026-12-01
**Status:** Scoped, awaiting implementation plan.

## Goal

Add two connected features powered by the public-domain *Webster's Revised Unabridged Dictionary (1913)* (distributed in StarDict format, e.g. `ahacop/websters-dict-1913-stardict`):

1. **Word of the Day** on the index page (Atrium on desktop, Today on mobile), surfacing Webster's florid, lyrical 1913 prose with deliberate variety across familiarity levels.
2. **Offline dictionary lookup** accessible via Cmd-K, a dedicated search-and-browse modal, and portable `dict:` links inside Folio pages with inline hover peeks.

## Rulings

| # | Topic | Ruling |
|---|---|---|
| R1 | Data distribution & storage | Download on demand into `<app_data_dir>/clepsydra/dictionary/` (one-click UI install or `clep dictionary install`), plus optional local StarDict path in `config.toml`. Indexed once into a local SQLite FTS5 database shared across vaults; never written into synced vaults. |
| R2 | Crate boundary | New workspace crate `crates/clep-dictionary` (matching `clep-feeds` and `clep-academic`), shared directly by `clep-api` and `clep` CLI. |
| R3 | Folio link syntax | Prefix `dict:word` / `dict:"multi word"` matching Clepsydra's existing `wiki:`/`arxiv:`/`youtube:` autoformat system; transforms into `[word](dict:word)` Markdown links. Hand-written `[custom label](dict:word)` also works. |
| R4 | Folio link interaction | Hover/focus shows a compact floating definition peek card (headword, pronunciation, part of speech, lead sense); clicking (`⌘`/`Ctrl`-click while editing, plain click in read-only/rendered mode) opens the full entry in the Dictionary modal. |
| R5 | Word of the Day sampling | Stratified Zipf-band mix (~60% evocative mid-tail, ~20% familiar poetic, ~20% rare literary gems) filtered and ranked by 1913 prose richness; deterministic per local calendar day with no repeats across cycles. |
| R6 | Cmd-K integration | Static `"Open Dictionary"` command plus `dict:` / `define ` prefix lookup inline inside Cmd-K, keeping normal vault search noise-free. |
| R7 | Index page placement | Full-width editorial `Section` band on Atrium between Recent/Agenda (and Feeds, when enabled) and the BCL/Sky row, plus a compact section on Mobile Today. |

---

## 1. Backend Crate (`crates/clep-dictionary`)

Depends only on `clep-config` plus standard workspace crates (`rusqlite`, `reqwest`, `serde`, `serde_json`, `sha2`, `chrono`, `parking_lot`, `thiserror`, `tracing`, `tar`, `zip`, `unicode-normalization`, plus `flate2` for gzip/dictzip).

### Module Boundaries

- **`stardict.rs`** — Generic StarDict reader.
  - Discovers `*.ifo`, `*.idx` (or `*.idx.gz`), optional `*.syn`, and `*.dict` / `*.dict.dz` within a directory or extracted archive.
  - Parses `.ifo` key-value metadata (`bookname`, `wordcount`, `idxfilesize`, `idxoffsetbits`, `sametypesequence`).
  - Reads both 32-bit (`idxoffsetbits=32`, default) and 64-bit (`idxoffsetbits=64`) big-endian index records `(null-terminated UTF-8 word, data_offset, data_size)`.
  - Decompresses `.dict.dz` sequentially using `flate2::read::MultiGzDecoder` (dictzip is RFC 1952 gzip with an extra header, so sequential decompression requires no native C library) and slices entry payloads by `(offset, size)`.
  - Handles `sametypesequence` payloads for `m` (plain text), `h` (HTML stripped/converted to structured text), and per-entry typed payloads when `sametypesequence` is omitted.
  - Reads optional `.syn` synonym tables (`null-terminated UTF-8 alias + u32 original_word_index`).

- **`parser.rs`** — Structured Webster's 1913 entry parser.
  - Strips `[1913 Webster]` footers and normalizes line endings.
  - Reflows 72-column hard line-wraps from `dict.org`/Gutenberg sources while preserving paragraph breaks and indented blocks.
  - StarDict `dict.org` builds sometimes emit multiple `.idx` records for the same headword (distinct parts of speech or homographs, e.g. *Light* n. / a. / v.). During import, records sharing the same `normalized` headword are merged into a single `entries` row whose `ParsedEntry` holds `homographs: Vec<ParsedHomograph>`, guaranteeing one canonical row per headword in browse, search, and WOTD without dropping any part of speech.
  - Each `ParsedHomograph` (serialized inside `parsed_json`) extracts:
    - `headword: String`, `pronunciation: Option<String>` (e.g. `A*pri"ci*ty`), `part_of_speech: Option<String>` (e.g. `n.`, `v. t.`, `a.`, `adv.`), `etymology: Option<String>` (from `Etym: [...]` blocks),
    - `senses: Vec<ParsedSense>` — each with `number: Option<String>`, `labels: Vec<String>` (e.g. `Poet.`, `Obs.`, `Bot.`), `definition: String`, `sub_senses: Vec<ParsedSubSense>`, and `quotes: Vec<ParsedQuote>` (`text`, `author`),
    - `synonyms: Vec<String>` (from `Syn. -- ...` blocks) and `synonym_note: Option<String>`,
    - `cross_references: Vec<String>` (headwords referenced by `See ...`, `Cf. ...`, `Same as ...`).
  - `ParsedEntry` also stores `lead_definition: String` (concise plain-text summary of the primary sense for hover peeks, Cmd-K subtitles, and list rows) and preserves cleaned `raw_text` as a fallback if an entry has irregular 1913 layout.

- **`wotd.rs`** — Eligibility filtering, richness scoring, Zipf banding, and daily scheduling (see §2).

- **`store.rs`** — SQLite store at `<app_data_dir>/clepsydra/dictionary/websters1913.db` (or `dictionary.db_path`).
  - Built atomically into a sibling temp file (`websters1913.db.tmp.<pid>`) inside a single transaction, verified, and renamed into place so an interrupted install never corrupts an existing database.
  - Schema:
    - `meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)` — `schema_version`, `bookname`, `wordcount`, `source`, `installed_at`, `wotd_seed`, `wotd_pool_size`.
    - `entries (id INTEGER PRIMARY KEY, headword TEXT NOT NULL, normalized TEXT NOT NULL UNIQUE, sort_key TEXT NOT NULL, part_of_speech TEXT, pronunciation TEXT, lead_definition TEXT NOT NULL, parsed_json TEXT NOT NULL, raw_text TEXT NOT NULL, word_len INTEGER NOT NULL, sense_count INTEGER NOT NULL, has_quote INTEGER NOT NULL, has_etymology INTEGER NOT NULL, is_stub INTEGER NOT NULL, richness_score REAL NOT NULL, zipf_band TEXT)`
      - Indexes on `sort_key`, `(zipf_band, id)` (`normalized` is indexed by `UNIQUE`).
    - `aliases (normalized TEXT NOT NULL, entry_id INTEGER NOT NULL REFERENCES entries(id), PRIMARY KEY (normalized, entry_id))` — populated from `.syn` files, diacritic/hyphen-folded forms, and multi-headword variants.
    - `entries_fts` — FTS5 external-content virtual table (`content='entries'`, `content_rowid='id'`, `tokenize='unicode61 remove_diacritics 2'`) indexing `headword`, `lead_definition`, and `raw_text`.
    - `wotd_pool (band TEXT NOT NULL, band_rank INTEGER NOT NULL, entry_id INTEGER NOT NULL REFERENCES entries(id), PRIMARY KEY (band, band_rank))`.

- **`lookup.rs`** — Query operations over `DictionaryStore`:
  - **Normalization**: Unicode NFC, lowercase, trimmed, folded hyphens/apostrophes/diacritics for alias matching.
  - **Exact lookup (`lookup(word)`)**:
    1. Exact `entries.normalized` match (`matched_via = "exact"`).
    2. `aliases.normalized` match (`matched_via = "alias"`).
    3. Lightweight English lemma fallback (`-ies` → `-y`, `-es`, `-s`, `-ied` → `-y`, `-ed`, `-ing`, `-ly`, doubling-consonant check) (`matched_via = "lemma"`).
    4. On miss, returns `None` plus up to 6 `suggestions` (prefix matches + longest common prefix fallback).
  - **Search (`search(query, mode, limit, offset)`)**:
    - `headword` mode: ranks exact match first, then `normalized` prefix matches ordered by `sort_key`, then substring/FTS headword matches.
    - `fulltext` mode: FTS5 BM25 search across `headword`, `lead_definition`, and `raw_text` with highlighted snippet extraction.
  - **Browse (`browse(letter, after_sort_key, limit)`)**: cursor-paginated alphabetical listing using `sort_key`, plus per-letter index counts (`A`–`Z`, `#`) cached in memory on store open.

- **`install.rs`** & **`runtime.rs`** — Lifecycle & install coordination:
  - `DictionaryRuntime` holds an `Arc<RwLock<Option<DictionaryStore>>>`, a live `InstallState` (`NotInstalled` | `Installing { phase, progress_pct }` | `Ready` | `Error { message }`), and a `tokio::sync::Mutex<()>` serializing concurrent installs.
  - Default install downloads the pinned `ahacop/websters-dict-1913-stardict` archive tarball, verifies SHA-256 (skipped when the user overrides `dictionary.source_url` or imports from a local path), extracts into a temp dir, runs the StarDict reader + parser + WOTD pool builder into a temp SQLite DB, swaps it atomically into place, and hot-swaps the open `DictionaryStore` in `DictionaryRuntime`.
  - On server startup, checks if `db_path` exists and matches `SCHEMA_VERSION`; if present, opens read-only immediately; if missing, starts cleanly in `NotInstalled` state (never blocks server startup). If `dictionary.source_path` is configured and `db_path` is missing, `clep dictionary install` or `POST /api/dictionary/install` imports from `source_path` without touching the network.

---

## 2. Word of the Day — Stratified Zipf-Band + Prose-Richness Sampling

### Frequency Baseline

Bundle a compact, MIT/CC0-licensed ~50,000-word English frequency rank list (`crates/clep-dictionary/data/freq_en.txt.gz`, ~130 KB via `include_bytes!`, decompressed once during import). Each lowercase word maps to its 1-based rank (`1` = most frequent).

### Eligibility Gate (computed at import)

An entry is excluded from `wotd_pool` if any of the following hold:
- Marked `is_stub`: body begins with or reduces to a cross-reference or pure inflection (`See ...`, `Alt. of ...`, `Var. of ...`, `Same as ...`, `Obs. form of ...`, `p. p. of ...`, `imp. & p. p. of ...`, `pl. of ...`, `p. pr. & vb. n. of ...`).
- Headword contains digits, is an abbreviation (contains `.` or is all-caps), is an affix (starts or ends with `-`), is `< 4` characters, or has `> 2` words.
- Proper-noun / gazetteer-only entry: detected via domain tags `(Geog.)`, `(Myth.)`, `(Biog.)`, `(Script.)` or opening phrases (`"A native of"`, `"An inhabitant of"`, `"One of a tribe"`, `"A town"`, `"A river"`) when all senses are proper-noun senses.
- Pure narrow-taxonomy/chemical jargon: all senses carry technical-only tags (`(Chem.)`, `(Zoöl.)`, `(Bot.)`, `(Anat.)`, `(Min.)`, `(Med.)`, `(Paleon.)`, `(Math.)`, `(Mech.)`) with no general/figurative sense and no literary quotation.
- Substantive definition prose (after stripping headword, etymology, and footer) is `< 120` characters.
- Headword matches a compact built-in denylist of 1913-era racial/ethnic slurs (excluded from unsolicited WOTD surfacing; still directly searchable if looked up).

### Prose Richness Score

Eligible entries are scored to surface Webster's 1913 at its lyrical best:
- Literary quotation(s) present: `+3.0` (capped; `+0.5` bonus for 2+ quotes)
- `Syn.` usage essay present: `+2.0`
- Etymology present: `+1.5`
- Substantive prose length: smooth bell bonus peaking in `160..=600` chars (`+2.0`), tapering down for very short (`<160`) or sprawling multi-page entries (`>2500`)
- Sense count: `+1.5` for `2..=6` senses, `+0.5` for `1` or `7..=12`, `0.0` for `>12` (prevents 40-sense common verbs from crowding Band A)
- Literary/evocative register tags (`(Poet.)`, `(Rhet.)`, `(Arch.)`, `(Mus.)`, `(Astron.)`, `(Naut.)`, `(Fig.)`): `+1.0`

### Stratified Zipf Bands (60% / 20% / 20%)

- **Band A (`familiar`, 20%):** frequency rank `400..=3,000` (skips top-400 glue/function words), taking the top richness-scored eligible entries (at least score ≥ 4.0) — familiar words elevated by rich 1913 definitions and literary quotes (*twilight*, *melancholy*, *solitude*, *tempest*).
- **Band B (`mid_tail`, 60%):** frequency rank `3,001..=45,000` — evocative, learnable literary vocabulary (*crepuscular*, *halcyon*, *mercurial*, *perspicacious*, *susurrus*, *vellum*), ordered/filtered to richness ≥ 3.0.
- **Band C (`rare_gem`, 20%):** frequency rank `> 45,000` or unranked, strictly gated on high richness (richness ≥ 5.0 and at least one literary quotation or etymology + ≥ 200 chars of non-technical prose) — striking curiosities (*apricity*, *vespertine*, *fuliginous*, *brumous*).

### Deterministic Repeat-Free Daily Schedule

- At import, each band's selected entry IDs are deterministically shuffled with a keyed PRNG (SplitMix64 seeded from `dictionary.wotd_seed` mixed with a per-band domain separator; stable default seed `0x1913_C1E9_57D4_A110` so devices agree on today's word) and written to `wotd_pool(band, band_rank, entry_id)`.
- A 10-day repeating cadence `[mid_tail, mid_tail, familiar, mid_tail, rare_gem, mid_tail, mid_tail, familiar, mid_tail, rare_gem]` yields an exact 60/20/20 distribution with never two `familiar` or two `rare_gem` days back-to-back.
- Given a calendar date `d` (client local `YYYY-MM-DD`), let `day_index = (d - 2026-01-01).num_days()` (using Euclidean division so dates before 2026 also wrap cleanly):
  - `band = CADENCE[day_index.rem_euclid(10)]`
  - `slot = band_occurrences_before(day_index, band).rem_euclid(pool_size(band))`
  - Look up `wotd_pool` at `(band, slot)` — O(1), deterministic, and repeat-free for years.
- `random_entry()` picks a band with 60/20/20 probability and draws a uniform random `band_rank` from that band's `wotd_pool`, preserving the exact same editorial quality for "Another word" clicks.

---

## 3. Configuration, HTTP API, CLI, and `dict:` Links

### Configuration (`crates/clep-config`)

Add `#[serde(default)] pub dictionary: DictionarySettings` to `Settings`:

```toml
[dictionary]
# Optional overrides (all default cleanly when omitted):
# db_path = "~/Library/Application Support/clepsydra/dictionary/websters1913.db"
# source_path = "/path/to/local/websters-1913-stardict"
# source_url = "https://github.com/ahacop/websters-dict-1913-stardict/archive/<commit>.tar.gz"
# wotd_seed = 1807001616266666256
```

### HTTP API (`crates/clep-api/src/api/dictionary.rs`, OpenAPI tag `"Dictionary"`)

All routes mount under `/api/dictionary` and carry `utoipa` annotations so `cargo run -q -p clep-api --example openapi > target/openapi.json && (cd ui && bun run openapi:file)` generates `ui/src/api/schema.d.ts`:

| Method & Path | Purpose | Status codes |
|---|---|---|
| `GET /api/dictionary/status` | Install state (`not_installed`, `installing`, `ready`, `error`), `needs_rebuild`, `word_count`, `bookname`, `wotd_pool_size`, `phase`, `progress_pct`, `error` | `200` |
| `POST /api/dictionary/install` | Start background download/import (`{ force?: bool }`); idempotent while installing | `202` / `200` |
| `GET /api/dictionary/wotd?date=YYYY-MM-DD` | Deterministic WOTD for local date (defaults to server UTC date); returns `{ date, band, entry }` | `200`, `400` (bad date), `503` (`not_installed`) |
| `GET /api/dictionary/random` | Random curated entry from the stratified WOTD pool; returns `{ band, entry }` | `200`, `503` (`not_installed`) |
| `GET /api/dictionary/entries/{word}` | Exact / alias / lemma-fallback lookup; returns `{ entry, matched_via, related }` | `200`, `404` (with `{ error, suggestions }`), `503` (`not_installed`) |
| `GET /api/dictionary/search?q=&mode=headword\|fulltext&limit=30&offset=0` | Ranked headword or FTS5 full-text search; returns `{ items, total, mode }` | `200`, `400`, `503` (`not_installed`) |
| `GET /api/dictionary/browse?letter=A&after=&limit=50` | Alphabetical cursor-paginated headword listing + letter counts `{ letters, items, next_cursor }` | `200`, `503` (`not_installed`) |

### CLI (`crates/clep`)

Add a `dictionary` subcommand group (`crates/clep/src/dictionary_command.rs`):
- `clep dictionary install [--path <dir-or-archive>] [--force]` — installs/rebuilds the SQLite store and prints word count & WOTD pool breakdown.
- `clep dictionary lookup <word>` — renders the structured 1913 entry in the terminal (respecting `NO_COLOR`).
- `clep dictionary wotd [--date YYYY-MM-DD]` — renders the day's Word of the Day.

### `dict:` Folio Links

- **Shared helper (`ui/src/lib/dictionaryLinks.ts`)**:
  - `isDictUrl(url: string): boolean` — matches `/^dict:(?!\/\/)(.+)$/i`.
  - `parseDictUrl(url: string): string | null` — percent-decodes target, replaces `_` with spaces (matching `wiki:`), trims and collapses whitespace, rejects control chars or empty strings.
  - `formatDictUrl(word: string): string` — normalizes whitespace and percent-encodes unsafe Markdown link characters (spaces, parentheses, `%`) so `[lapis lazuli](dict:lapis%20lazuli)` round-trips cleanly through CommonMark/mdast.
- **Slate autoformat (`ui/src/editor/plugins/autoformat/prefixedLinkTransform.ts`)**:
  - Extends candidate replacement alongside `wiki:`/`arxiv:`/`youtube:`: typing `dict:petrichor` + Space/Enter or `dict:"lapis lazuli"` inserts a Slate `link` node `{ type: "link", url: "dict:petrichor", children: [{ text: "petrichor" }] }`.
  - Hand-written Markdown `[soft rain scent](dict:petrichor)` deserializes directly as a `link` node with `url: "dict:petrichor"` and preserves its custom label.
- **Rendering & hover peek (`ui/src/components/dictionary/DictLink.tsx`)**:
  - Used in three places:
    1. `LinkElement.tsx` (Slate editor) — branches on `isDictUrl(props.element.url)` before `ActionLinkAnchor`.
    2. `MarkdownRenderer.tsx` — `transformMarkdownUrl` passes `dict:` URLs through untouched (preventing `react-markdown`'s `defaultUrlTransform` from stripping them) and the `a` component renders `<DictLink>` when `isDictUrl(href)`.
    3. `PreviewMarkdown.tsx` — `transformPreviewUrl` passes `dict:` through and `InteractivePreviewLink` renders `<DictLink>`.
  - **Hover / focus peek**: Uses `@floating-ui/react` (`useHover` with 220ms open / 80ms close delay + `safePolygon`, `useFocus`, `useDismiss`), lazily fetching `/api/dictionary/entries/{word}` via TanStack Query (`staleTime: Infinity` since the 1913 lexicon is immutable while installed). Displays Instrument Serif headword, pronunciation, part of speech, lead definition (clamped to ~4 lines), and an `"Open in Dictionary →"` button (plus compact `Edit` / `Copy` actions when inside the Slate editor so authors can still edit the link source inline).
  - **Click**: `⌘`/`Ctrl`-click in the Slate editor or plain click in read-only/rendered Markdown opens `DictionaryModal` directly on that word.
  - **Uninstalled fallback**: Peek card displays `"Webster's 1913 is not installed"` with an `"Install…"` button opening the modal.
- **Backend link hygiene (`crates/clep-vault/src/link.rs`)**:
  - Update `is_external(url)` to also ignore `dict:` (case-insensitively, e.g. `url.len() >= 5 && url[..5].eq_ignore_ascii_case("dict:")`).
  - Result: `dict:` links are never indexed as broken vault references in Repairs, never rewritten on page rename/move, and already degrade cleanly to plain text labels during HTML/Word page export.

---

## 4. UI Surfaces (Stone & Lamp)

All components use Stone & Lamp tokens (`ground`, `raise`, `sink`, `ink`, `ink-2`, `mute`, `faint`, `accent`, `accent-tint`, `hot`, `scrim`), Geist + Instrument Serif (regular/italic only, never bold), `Section`, `Tick`, `Button`, `IconButton`, `CodexModalShell`, and `FOCUS_RING_NATIVE`. No hairline borders, no uppercase labels, no `font-mono` outside code, no sub-12px font sizes.

### 1. Word of the Day — Index Page

- **Desktop Atrium (`ui/src/components/codex/Atrium.tsx` → `WordOfTheDayPanel.tsx`)**:
  - Full-width `Section` (`col-span-12`) rendered immediately after `Recent + Agenda` (and `FeedRiverPanel` when feeds are enabled) and directly above the `BCL + Sky` row.
  - Header: `Word of the Day` italic serif eyebrow, caption `Webster's 1913` (or `Random pick · Webster's 1913` while viewing an ad-hoc draw), actions: `"Today's word"` reset button (only visible after shuffling), `"Another word"` ghost button (`/api/dictionary/random`), and `"Dictionary →"` accent button.
  - Body (asymmetric 2-column grid on `lg:`, stacked below):
    - Left (`lg:col-span-5`): Clickable headword in Instrument Serif (`text-[clamp(36px,4vw,52px)] leading-[1.02] tracking-[-0.02em] text-ink hover:text-accent`), pronunciation & part of speech beneath in `text-[15px] italic text-mute`, and optional compact etymology line (`text-[13px] text-mute`).
    - Right (`lg:col-span-7`): Up to 2 numbered senses in Geist (`text-[15.5px] leading-[1.6] text-ink-2`), optional featured literary quotation in italic Instrument Serif (`text-[17px] leading-[1.45] text-ink`) with muted author attribution, and `"Read full entry →"` when additional senses exist.
  - Uninstalled / Installing / Error states: Compact tonal surface inside the `Section` with a brief explanation (`"Install Webster's 1913 (~11 MB) for daily words and offline lookup."`), primary `Install dictionary` button, live progress indicator while installing (`Downloading…` / `Indexing…`), or error message + `Retry`.
- **Mobile Today (`ui/src/components/mobile/MobileToday.tsx`)**:
  - Compact `<section>` placed between `Due today` and `Continue reading`, using `Eyebrow` (`label="Word of the Day"`, action `"Lookup →"` opening `DictionaryModal`).
  - Displays headword (`font-serif text-[26px] leading-[1.15] text-ink`), part of speech, and a 2–3 line lead sense excerpt; tapping opens `DictionaryModal` on that word. When uninstalled, displays a single-line `"Install Webster's 1913 →"` button.

### 2. Cmd-K Integration (`CommandPalette.tsx` + `commandRegistry.ts`)

- **Static command**: `{ id: "app.dictionary", title: "Open Dictionary", action: "open-dictionary" }` in `STATIC_COMMANDS`, opening `DictionaryModal` via `useUiStore`.
- **Inline prefix mode**: When the Cmd-K query matches `/^(?:dict:|define\s+)(.*)$/i`:
  - Skips normal vault page search and queries `/api/dictionary/search?q=<term>&mode=headword&limit=10` (150ms debounce).
  - If `<term>` is empty, displays a hint row `"Type a word to look up in Webster's 1913 (or press Enter to browse)"`.
  - Otherwise renders a `"Dictionary"` group (`kind: "dict"`): Instrument Serif headword (`text-[20px]`), part of speech in the right hint slot, and truncated `lead_definition` beneath. Pressing `Enter` opens `DictionaryModal` directly on that headword. While search results are still in flight (or if no headword matched), a fallback row `"Look up “<term>” in Dictionary"` remains selectable so pressing `Enter` immediately still opens the modal at `<term>`.
  - If the dictionary is not installed, renders a single `"Install Webster's 1913 dictionary…"` row opening the modal.

### 3. Dedicated Dictionary Search & Listing Modal (`ui/src/components/dictionary/DictionaryModal.tsx`)

- Controlled by `useUiStore`:
  - `dictionaryDialog: { word?: string; query?: string } | null`
  - `openDictionary(options?: { word?: string; query?: string })`
  - `closeDictionary()`
- Lazily mounted in `GlobalOverlays` (`ui/src/routes/__root.tsx`) inside `OverlayBoundary`, using `CodexModalShell` (`maxWidthClassName="max-w-[960px]"`, `widthClassName="w-[94%]"`, `panelClassName="flex h-[min(78dvh,720px)] flex-col rounded-[18px]"`).
- **Top bar**:
  - Search input (`Search 1913 Webster's…`, autofocused on open when no specific word is preselected)
  - Segmented toggle: `Headwords` | `Full text`
  - Quick buttons: `Today` (loads today's WOTD), `Random` (draws from stratified pool), `esc` / close button
- **Two-pane body (desktop) / single-pane list-or-entry view (mobile)**:
  - **Left pane (Search results or Alphabetical listing, `w-[280px] shrink-0 bg-ground`)**:
    - When search query is non-empty: ranked search results (headword, part of speech, and FTS snippet in full-text mode), navigable with `↑`/`↓`/`Enter`.
    - When search query is empty: compact A–Z letter selector bar (`A`–`Z`) plus scrollable cursor-paginated headword list from `/api/dictionary/browse` with a `"Load more"` trigger at the bottom.
  - **Right pane (Formatted 1913 Entry view, scrollable on `bg-raise`)**:
    - Optional back-history bar (`← Back to <prev word>`) when navigating cross-references inside the modal.
    - Headword in Instrument Serif (`text-[38px] leading-[1.05]`), pronunciation & part of speech, and `"Copy dict: link"` button (copies `[headword](dict:...)` with brief `"Copied"` confirmation).
    - Etymology block (`Etym.`) on a soft `bg-sink` inset card when present.
    - Numbered senses (`1.`, `2.`, …) with inline domain tags (`(Poet.)`), indented sub-senses (`a.`, `b.`), italic Instrument Serif literary quotations with author attribution, and `Syn.` usage note.
    - Cross-references (`See …`, `related`) and `synonyms` chips navigate in-place inside the modal, pushing onto the modal's back-history stack.
    - Not-found state: shows `"No entry for “…”"` plus clickable suggestion chips returned by `/api/dictionary/entries/{word}`.
    - Uninstalled state: centered install panel with one-click `Install Webster's 1913 (~11 MB)` button, live progress status, and offline CLI/config instructions (`clep dictionary install --path <dir>`).

---

## 5. Error Handling & Edge Cases

- **Uninstalled dictionary**: Never blocks startup, Atrium rendering, Folio editing, or normal Cmd-K search. Every dictionary surface transitions cleanly between `not_installed` → `installing` → `ready` (and `error` with Retry).
- **Concurrent installs**: Serialized via `tokio::sync::Mutex` in `DictionaryRuntime`; duplicate `POST /api/dictionary/install` requests join the in-flight status rather than starting parallel downloads.
- **Interrupted download / corrupt archive**: All download & SQLite build work happens in temp files; failures clean up temps and leave any existing `websters1913.db` untouched.
- **Schema evolution**: `meta.schema_version` mismatch on startup reports `state: "not_installed"` with `needs_rebuild: true` so the UI prompts to rebuild rather than panicking on incompatible columns.
- **Offline mode / PWA**: When the API is unreachable, Atrium WOTD hides or shows a quiet offline state without blocking the rest of the dashboard; `dict:` hover peeks report unavailable gracefully.

---

## 6. Testing & Verification

### Backend (`cargo test`, `cargo clippy`, `cargo fmt --check`)
- **`crates/clep-dictionary`**:
  - Synthetic StarDict fixtures testing `.ifo` parsing, 32-bit & 64-bit `.idx`, uncompressed `.dict` and gzipped `.dict.dz`, `.syn` aliases, and `sametypesequence` (`m`, `h`, omitted).
  - 1913 parser tests covering pronunciation, POS, `Etym:`, numbered senses, sub-senses, domain tags, literary quotes, `Syn.` notes, stub detection, and raw fallback.
  - WOTD tests verifying eligibility filtering (stubs, abbreviations, proper nouns, pure taxonomy jargon, short entries, slur denylist), richness scoring, 60/20/20 Zipf-band partitioning, deterministic cadence across 365+ consecutive dates with zero repeats, and `random_entry` distribution.
  - Lookup tests covering exact, alias, diacritic/hyphen normalization, lemma fallback (`-s`/`-es`/`-ed`/`-ing`/`-ly`), and miss suggestions.
  - `wiremock` integration test verifying archive download, SHA-256 verification failure rejection, atomic temp-DB swap, and local `--path` import.
- **`crates/clep-vault`**:
  - Unit tests verifying `[word](dict:word)` and `[label](dict:lapis%20lazuli)` (case-insensitive) are excluded by `extract_links` and untouched by the link rewriter.
- **`crates/clep-api`**:
  - Integration tests covering `/api/dictionary/{status,install,wotd,random,entries/{word},search,browse}` across `not_installed` (`503`), `ready` (`200`), lookup misses (`404` + suggestions), and invalid dates (`400`).

### Frontend (`bun run typecheck`, `bun run lint`, `bun run test`)
- `dictionaryLinks.test.ts` — URL recognition, encoding/decoding, underscore expansion, invalid input rejection.
- `prefixedLinkTransform.test.ts` — Slate autoformat for `dict:word` (Space/Enter) and `dict:"multi word"` (closing quote).
- `DictLink.test.tsx`, `MarkdownRenderer.test.tsx`, `LinkElement.test.tsx` — hover peek rendering, click opening `DictionaryModal`, uninstalled fallback, custom labels.
- `CommandPalette.test.tsx` — static `"Open Dictionary"` command and inline `dict:` / `define ` prefix search.
- `WordOfTheDayPanel.test.tsx`, `Atrium.test.tsx`, `MobileToday.test.tsx` — installed display, `"Another word"` + reset, uninstalled/installing/error states.
- `DictionaryModal.test.tsx` — headword & full-text search, A–Z browse pagination, cross-reference navigation + back history, copy `dict:` link, keyboard navigation.
- Existing design-system guards (`primitivesGuard.test.ts`, `deadCss.test.ts`) pass with zero new allowlist entries.
