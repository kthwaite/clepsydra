//! The MCP tool surface over the vault API.
//!
//! Read tools (M1): search, page reads, listing, tree, link graph, tags,
//! and Rubbish Bin inspection.
//! Write tools (M2): create, update, surgical edit, append, journal capture,
//! and the archive/restore/purge lifecycle.
//! Organise tools (M3): assign, move, folders, and mutation preview.
//! Every tool proxies the running HTTP server via [`ApiClient`] and returns
//! the API's JSON as text content; failures come back as tool errors carrying
//! the actionable messages built in `clep_client::client`.

use std::sync::Arc;

use rmcp::handler::server::wrapper::Parameters;
use rmcp::{ServerHandler, tool, tool_handler, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::properties::{
    GetPropertiesParams, PatchPropertiesParams, get_properties, patch_properties,
};
use super::reading::{
    AgendaParams, ArchiveUrlParams, BaseQueryParams, FeedEntriesParams, ImportBody,
    ImportWorkParams, MarkReadParams, base_evaluate_path, calendar_bounds, check_mark_read,
    feed_entries_query, import_route, local_today, mark_entry_read_request,
};
use super::tasking::{
    BoardKind, INCLUDE_RETIRED, TaskRef, board_query, classify_ref, deserialize_tri_state,
    filter_board_project, find_board_id, insert_tri_state, page_meta_id, resolve_project_patch,
};
use clep_api::vault::kind::Kind;
use clep_client::client::{ApiClient, encode_vault_path};

/// The `/pages/{path}` endpoint URL for a vault-relative path.
fn pages_url(path: &str) -> String {
    format!("/api/vault/pages/{}", encode_vault_path(path))
}

/// Parse an opaque rubbish lifecycle UUID before it can influence routing.
/// The canonical UUID rendering is always one safe path segment.
fn rubbish_item_url(item_id: &str) -> Result<String, String> {
    let item_id = uuid::Uuid::parse_str(item_id)
        .map_err(|error| format!("API error 400: invalid rubbish item ID {item_id:?}: {error}"))?;
    Ok(format!("/api/vault/rubbish/{item_id}"))
}

/// The Task Board read endpoint.
const BOARD_URL: &str = "/api/vault/board";

/// Resolve where a new page lands, enforcing the metadata-projected layout
/// (ADR-0001) so a freshly created page is never in a folder the reconcile
/// sweep would immediately move it out of:
///
/// - declared project => `<kind-folder>/<project>` exactly; no `folder`
///   override is accepted
/// - declared kind (no project) => the kind's canonical folder, or a `folder`
///   beneath it
/// - neither => `folder` free-form, defaulting to `notes`
fn resolve_create_folder(
    declared: Option<Kind>,
    project: Option<&str>,
    folder: Option<&str>,
) -> Result<String, String> {
    let folder = folder
        .map(|f| f.trim().trim_matches('/').to_string())
        .filter(|f| !f.is_empty());
    let base = declared.unwrap_or(Kind::Note).canonical_folder();

    if let Some(project) = project {
        let projected = format!("{base}/{project}");
        return match folder {
            None => Ok(projected),
            Some(f) if f == projected => Ok(projected),
            Some(f) => Err(format!(
                "'folder' \"{f}\" cannot be combined with project \"{project}\" — a declared \
                 project files the page under {projected}/ (the vault relocates it there); \
                 omit 'folder'"
            )),
        };
    }

    if let Some(declared) = declared {
        let canonical = declared.canonical_folder();
        return match folder {
            None => Ok(canonical.to_string()),
            Some(f) if f == canonical || f.starts_with(&format!("{canonical}/")) => Ok(f),
            Some(f) => Err(format!(
                "'folder' \"{f}\" conflicts with kind {kind}: declared {kind} pages live under \
                 {canonical}/ (the vault relocates them there) — use a subfolder like \
                 \"{canonical}/...\" or omit 'folder'",
                kind = declared.as_str(),
            )),
        };
    }

    Ok(folder.unwrap_or_else(|| base.to_string()))
}

/// Maximum page-body size (in bytes) returned inline before truncation.
const MAX_BODY_BYTES: usize = 50_000;

/// Default number of results for listing tools, kept small to protect the
/// calling agent's context window.
const DEFAULT_LIST_LIMIT: u32 = 50;

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SearchParams {
    /// Structured vault search query. Bare terms prefix-match titles and bodies; quoted text is
    /// a phrase. Use exact `kind:`, `tag:`, and `project:` fields, and `attendees:` for how many
    /// people a MEETING names (`attendees:1`, `attendees:>1`, `attendees:>=3`, `attendees:0`).
    /// Whitespace AND, `|` OR, `-` NOT, and parentheses compose expressions. Invalid syntax
    /// returns an error.
    pub query: String,
    /// Maximum number of results (default 20).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct GetPageParams {
    /// Vault-relative page path, e.g. `notes/20260803.example.a1b2.md`.
    /// Exactly one of `path` or `id` must be provided.
    pub path: Option<String>,
    /// Page UUID from frontmatter (the `id` field returned by other tools).
    pub id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ListPagesParams {
    /// Maximum number of pages to return (default 50).
    pub limit: Option<u32>,
    /// Offset into the path-ordered page list, for pagination.
    pub offset: Option<u32>,
    /// Only pages of this resolved kind (NOTE, PROJECT, JOURNAL, TODO, QUOTE,
    /// BOOK, CAPTURE, CODE, PERSON, TASK, CYCLE, RECIPE, MEETING,
    /// AI_CONVERSATION, AI_JOURNAL).
    pub kind: Option<String>,
    /// Only pages carrying this exact tag.
    pub tag: Option<String>,
    /// Only pages declaring this exact project.
    pub project: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct TreeParams {
    /// Folder to list, vault-relative (e.g. `notes`). Omit for the full
    /// folder tree from the vault root.
    pub path: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum LinkDirection {
    /// Pages that link TO the given page.
    Backlinks,
    /// Pages the given page links to (including unresolved link text).
    Outlinks,
    /// Pages ranked as most similar by shared links and tags.
    Similar,
}

impl LinkDirection {
    fn endpoint(&self) -> &'static str {
        match self {
            LinkDirection::Backlinks => "backlinks",
            LinkDirection::Outlinks => "outlinks",
            LinkDirection::Similar => "similar",
        }
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LinksParams {
    /// Vault-relative page path.
    pub path: String,
    /// Which relationship to query: backlinks, outlinks, or similar.
    pub direction: LinkDirection,
}

/// The kind vocabulary, spelled out for tool schemas and error messages.
const KIND_TOKENS: &str = "NOTE, PROJECT, JOURNAL, TODO, QUOTE, BOOK, CAPTURE, CODE, PERSON, TASK, CYCLE, RECIPE, MEETING, AI_CONVERSATION, AI_JOURNAL";

const MCP_INSTRUCTIONS: &str = "Work with a clepsydra vault (a markdown personal knowledge base) \
through its running server. Orient with vault_tree and vault_tags, locate pages with vault_search \
or vault_list_pages, read them with vault_get_page, and explore relationships with vault_links. \
Before creating a page, search for an existing page and extend it instead of duplicating it. \
Every standalone page authored by an LLM must include the `ai-generated` tag. Do not add that tag \
merely for an edit, a journal capture, or a conversation capture. Declare the page's real kind \
and project; use vault_assign to refile existing pages rather than inventing folders. Substantial \
project documentation must wikilink its project or hub page. Use vault_journal_capture (the \
user's own journal, only on the user's explicit request), vault_ai_journal_capture \
(agent-initiated notes and work logs), and vault_capture_conversation for those dedicated \
intents instead of vault_create_page. Make \
targeted edits with vault_edit_page or vault_append_page. Archive active pages with \
vault_archive_page; their normal links remain unresolved while binned, and restore is \
original-path-only. The vault relocates pages filed by kind/project itself; \
vault_preview_mutation dry-runs moves. Orient on the Task Board with vault_board; it lists Task \
TSK codes, Cycle S codes, Projects through the legacy operations response field, and the persisted \
status values agents must send. Task and Cycle codes are server-minted petnames — \
`TSK-<adjective>-<noun>-<tail>` for Tasks, `S-<adjective>-<noun>-<tail>` for Cycles (e.g. \
`TSK-brave-finch-7q3zd`); agents never choose them. Input is matched case-insensitively, and any \
unique prefix (e.g. `TSK-brave-finch`) addresses the page; an ambiguous prefix is rejected with the \
candidates listed. Create Tasks with vault_task_create rather than vault_create_page \
so they receive a code; the `ai-generated` tag policy applies to LLM-authored tasks. Move Tasks \
through Inbox (`INTAKE`) → Ready (`TRIAGE`) → In Progress (`FIELD`) → Review (`REVIEW`) → Done \
(`SEALED`) with vault_task_update, addressing them by code, path, or id. \
Epics are TASK pages with task_type EPIC: create one with vault_task_create, then create or attach \
non-Epic children using parent_epic (code, unique prefix, or [[CODE]]). Hierarchy is one level. \
Assign Cycles and estimates to children, not Epics; Project remains independent. Use blocked_by \
only for prerequisites, never containment. Finish children individually and complete the Epic explicitly. \
Close Cycles with vault_cycle_update, passing carry_to to move their unfinished Tasks. Page paths are vault-relative; \
folders. An occupied-path restore conflict means the original path is occupied and the item \
remains binned; resolve that path before retrying. A rubbish item drift conflict means the item \
remains binned; re-list with vault_list_rubbish and inspect it with vault_get_rubbish_item. On \
a page revision conflict, re-read the page with vault_get_page and re-apply the change. \
Read custom frontmatter with vault_get_properties, then use vault_patch_properties with explicit \
typed values and expected_revision set to the returned revision. Custom keys need no Base declaration. On conflict, \
re-read and reconsider the patch; never retry blindly. Use clear to remove keys, not null. \
Keep title, tags, aliases, kind/project, and Task/Cycle workflows on their dedicated tools. \
List Bases with vault_bases and evaluate one view with vault_base_query. Read the dated agenda (and, with a \
from/to range, the calendar) with vault_agenda. Read feed entries with vault_feed_entries and mark entries read with vault_feed_mark_read. Import works with vault_import_work (DOI, ISBN or BibTeX). Archive a web page by URL with vault_archive_url (server-side fetch, lower fidelity than the browser extension).";

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreatePageParams {
    /// Page title. Required; also drives the generated filename slug.
    pub title: String,
    /// Kind token (NOTE, PROJECT, JOURNAL, TODO, QUOTE, BOOK, CAPTURE, CODE,
    /// PERSON, TASK, CYCLE, RECIPE, MEETING, AI_CONVERSATION, AI_JOURNAL).
    /// Defaults to NOTE. A 1:1 is a MEETING tagged `1:1`.
    /// Declared in frontmatter and used to pick the canonical folder.
    pub kind: Option<String>,
    /// Folder override, vault-relative. With a declared kind it must be the
    /// kind's canonical folder or a subfolder beneath it (e.g. `notes/drafts`
    /// for NOTE); it cannot be combined with 'project'. Defaults to the
    /// kind's canonical folder (notes, quotes, journals, ...), or
    /// `<kind-folder>/<project>` when a project is declared.
    pub folder: Option<String>,
    /// Initial markdown body.
    pub body: Option<String>,
    /// Frontmatter tags. Every standalone page authored by an LLM must include
    /// `ai-generated`; check vault_tags first to reuse existing vocabulary.
    pub tags: Option<Vec<String>>,
    /// Alternative names the page can be wikilinked by.
    pub aliases: Option<Vec<String>>,
    /// Project to assign the page to. Must be a slug some PROJECT page
    /// declares; a page of kind PROJECT may declare any well-formed slug (that
    /// is what creates a project). Anything else is refused with 400.
    pub project: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct UpdatePageParams {
    /// Vault-relative page path.
    pub path: String,
    /// New title. Omitted fields keep their current value.
    pub title: Option<String>,
    /// Replacement tag list (replaces ALL existing tags).
    pub tags: Option<Vec<String>>,
    /// Replacement alias list (replaces ALL existing aliases).
    pub aliases: Option<Vec<String>>,
    /// Replacement markdown body (replaces the WHOLE body — prefer
    /// vault_edit_page or vault_append_page for targeted changes).
    pub body: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct EditPageParams {
    /// Vault-relative page path.
    pub path: String,
    /// Exact text to find in the page body, whitespace included.
    pub old_string: String,
    /// Replacement text.
    pub new_string: String,
    /// Replace every occurrence instead of requiring a unique match.
    pub replace_all: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct AppendPageParams {
    /// Vault-relative page path.
    pub path: String,
    /// Markdown to append.
    pub content: String,
    /// Append at the end of this heading's section instead of the end of the
    /// page (matched against ATX heading text, case-insensitive).
    pub heading: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct JournalCaptureParams {
    /// Markdown to append to today's journal page (created if absent).
    pub content: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct AiJournalCaptureParams {
    /// Markdown to append to today's AI journal page (created if absent).
    pub content: String,
    /// Optional short label naming the writing agent (e.g. `claude-code`),
    /// rendered as an entry prefix. Single line, 1-64 characters.
    pub author: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct AssignParams {
    /// Page paths to assign. One path returns the updated page; several paths
    /// use the bulk endpoint and report per-path successes and failures.
    pub paths: Vec<String>,
    /// Kind token to declare in frontmatter (NOTE, PROJECT, JOURNAL, TODO,
    /// QUOTE, BOOK, CAPTURE, CODE, PERSON, TASK, CYCLE, RECIPE, MEETING,
    /// AI_CONVERSATION, AI_JOURNAL).
    pub kind: Option<String>,
    /// Project to declare in frontmatter. Must be a slug some PROJECT page
    /// declares; a page whose effective kind is PROJECT may declare any
    /// well-formed slug (that is what creates a project). Anything else is
    /// refused with 400, and a bulk call then moves nothing.
    pub project: Option<String>,
    /// Clear the project instead (takes precedence over 'project').
    pub clear_project: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct MovePageParams {
    /// Current vault-relative page path.
    pub path: String,
    /// Full destination path including the filename
    /// (e.g. `archive/20260803.old-note.a1b2c3d4.md`).
    pub destination: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum FolderAction {
    /// Create the folder (and any missing parents).
    Create,
    /// Delete the folder; non-empty folders need `recursive: true`.
    Delete,
    /// Move/rename the folder to `destination`, rewriting inbound links.
    Move,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct FolderParams {
    /// What to do: create, delete, or move.
    pub action: FolderAction,
    /// Vault-relative folder path.
    pub path: String,
    /// Destination folder path (required for 'move').
    pub destination: Option<String>,
    /// For 'delete': also delete contained pages and subfolders.
    pub recursive: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ArchivePageParams {
    /// Vault-relative path of the active page to archive.
    pub path: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RubbishItemParams {
    /// Opaque rubbish lifecycle UUID returned by archive or list.
    pub item_id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PreviewOperation {
    /// Preview moving a page to 'destination'.
    MovePage,
    /// Preview moving a folder to 'destination'.
    MoveFolder,
}

impl PreviewOperation {
    fn as_str(&self) -> &'static str {
        match self {
            PreviewOperation::MovePage => "move_page",
            PreviewOperation::MoveFolder => "move_folder",
        }
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct PreviewMutationParams {
    /// Move operation to preview.
    pub operation: PreviewOperation,
    /// Source page or folder path.
    pub source: String,
    /// Destination page or folder path.
    pub destination: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ConversationRoleParam {
    User,
    Assistant,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
pub struct CaptureConversationTurnParams {
    /// Visible participant role. System/developer/tool turns are not accepted.
    pub role: ConversationRoleParam,
    /// Exact visible turn content as Markdown; do not summarize.
    pub content: String,
    pub source_turn_id: Option<String>,
    pub timestamp: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
pub struct CaptureConversationParams {
    pub title: String,
    pub provider: Option<String>,
    pub host_conversation_id: Option<String>,
    pub turns: Vec<CaptureConversationTurnParams>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct BoardParams {
    /// Only Tasks and the legacy `operations` response field (Projects) declaring
    /// exactly this Project. Columns and Cycles always come back in full.
    pub project: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct TaskCreateParams {
    /// Task title.
    pub title: String,
    /// Project slug; the task files under tasks/<project>/.
    pub project: Option<String>,
    /// Task Board status: Inbox (INTAKE), Ready (TRIAGE), In Progress (FIELD),
    /// Review (REVIEW), or Done (SEALED). Defaults to INTAKE.
    pub status: Option<String>,
    /// Priority: P0 Critical, P1 High, P2 Medium, or P3 Low. Defaults to P2.
    pub priority: Option<String>,
    /// Cycle code the Task belongs to; must match an existing Cycle (e.g.
    /// "S-brave-finch-7q3zd", or any unique prefix of it). "BACKLOG" means
    /// Backlog, same as omitting the field.
    pub cycle: Option<String>,
    /// Assignee name.
    pub assignee: Option<String>,
    /// Effort estimate (free-form, e.g. "3d").
    pub estimate: Option<String>,
    /// Task type: EPIC, FEATURE, FIX, TASK, STORY, or SPIKE (case-insensitive,
    /// stored uppercase). EPIC is a TASK planning container without Cycle or estimate.
    pub task_type: Option<String>,
    /// Parent Epic's stable Task code, unique prefix, or [[CODE]].
    /// One level only: a non-Epic child points to an EPIC Task. Persisted as
    /// a single wikilink; does not inherit or change Project or create a Blocker.
    pub parent_epic: Option<String>,
    /// Due date (YYYY-MM-DD).
    pub due: Option<String>,
    /// Related Page (`link` wire field; URL or wikilink target).
    pub link: Option<String>,
    /// Frontmatter tags. Include `ai-generated` for LLM-authored tasks.
    pub tags: Option<Vec<String>>,
    /// Description; the `body` wire field becomes the opening prose of the
    /// Task page, above any Checklist Items.
    pub body: Option<String>,
    /// Checklist Items; each becomes a `- [ ]` Todo in the Task page body.
    pub checklist: Option<Vec<String>>,
    /// Blockers: the Tasks this Task waits on, as TSK codes or unique
    /// prefixes. Stored as `[[CODE]]` wikilinks. Absent = none.
    pub blocked_by: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct TaskUpdateParams {
    /// Task reference: TSK code (e.g. "TSK-brave-finch-7q3zd"), any unique
    /// prefix of one (e.g. "TSK-brave-finch"), vault path, or page UUID.
    pub task: String,
    /// New title. Absent = keep.
    pub title: Option<String>,
    /// New project slug (refiles the task under tasks/<project>/). Absent =
    /// keep. Mutually exclusive with clear_project.
    pub project: Option<String>,
    /// Clear the project instead of setting one.
    pub clear_project: Option<bool>,
    /// Task Board status: Inbox (INTAKE), Ready (TRIAGE), In Progress (FIELD),
    /// Review (REVIEW), or Done (SEALED). Absent = keep.
    pub status: Option<String>,
    /// Priority: P0 Critical, P1 High, P2 Medium, or P3 Low. Absent = keep.
    pub priority: Option<String>,
    /// Replacement tag list (replaces ALL existing tags). Absent = keep.
    pub tags: Option<Vec<String>>,
    /// Tri-state: absent = keep, null or "" = clear (task returns to the
    /// backlog; "BACKLOG" also clears), a cycle code = assign to that cycle.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub cycle: Option<Option<String>>,
    /// Tri-state: absent = keep, null or "" = clear, value = set.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub assignee: Option<Option<String>>,
    /// Tri-state: absent = keep, null or "" = clear, value = set.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub estimate: Option<Option<String>>,
    /// Task type: EPIC, FEATURE, FIX, TASK, STORY, or SPIKE (case-insensitive).
    /// Absent = keep, null or "" = untyped. Conversion to EPIC requires clearing
    /// parent_epic, cycle, and estimate in the same patch if set. An Epic with
    /// children cannot change to a non-Epic type.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub task_type: Option<Option<String>>,
    /// Parent Epic's Task code, unique prefix, or [[CODE]]. Absent = keep;
    /// null or blank = detach. Only non-Epics can have a parent; no nesting.
    /// Does not change Project or Blockers; parent completion remains explicit.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub parent_epic: Option<Option<String>>,
    /// Due date (YYYY-MM-DD). Tri-state: absent = keep, null or "" = clear,
    /// value = set.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub due: Option<Option<String>>,
    /// Blocker reason; a non-empty `hold` wire value means Blocked. Tri-state:
    /// absent = keep, null or "" = clear, value = set.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub hold: Option<Option<String>>,
    /// Related Page (`link` wire field). Tri-state: absent = keep, null or ""
    /// = clear, value = set.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<String>")]
    pub link: Option<Option<String>>,
    /// Blockers: replaces the whole list of Tasks this Task waits on (TSK
    /// codes or unique prefixes). Absent = keep, null or [] = clear, a list =
    /// set. Unknown codes, the Task itself, and cycles are refused.
    #[serde(default, deserialize_with = "deserialize_tri_state")]
    #[schemars(with = "Option<Vec<String>>")]
    pub blocked_by: Option<Option<Vec<String>>>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CycleCreateParams {
    /// Human-readable label — stored as the cycle page title.
    pub label: String,
    /// Start date (YYYY-MM-DD).
    pub start: String,
    /// End date (YYYY-MM-DD).
    pub end: String,
    /// Explicit cycle code (e.g. "S-brave-finch-7q3zd"); must match the
    /// format S-<adjective>-<noun>-<tail> (rejected otherwise) and conflicts
    /// if it already exists. Absent = the server mints one
    /// (S-<adjective>-<noun>-<tail>).
    pub code: Option<String>,
    /// Cycle goal.
    pub goal: Option<String>,
    /// Initial state: Planned (PLANNED, default) or Active (ACTIVE). CLOSED is
    /// rejected at creation time — close a Cycle later with vault_cycle_update.
    pub state: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CycleUpdateParams {
    /// Cycle reference: S code (e.g. "S-brave-finch-7q3zd"), any unique
    /// prefix of one (e.g. "S-brave-finch"), vault path, or page UUID.
    pub cycle: String,
    /// Lifecycle state: Planned (PLANNED), Active (ACTIVE), or Closed (CLOSED).
    /// Absent = keep.
    pub state: Option<String>,
    /// New Cycle goal. Absent = keep.
    pub goal: Option<String>,
    /// New start date (YYYY-MM-DD). Absent = keep.
    pub start: Option<String>,
    /// New end date (YYYY-MM-DD). Absent = keep.
    pub end: Option<String>,
    /// Carryover target for the Cycle's unfinished Tasks when closing; only
    /// valid with state CLOSED. "BACKLOG" moves them to Backlog, a Cycle code
    /// or unique prefix (e.g. "S-calm-heron-2xm9p") reassigns them. Absent =
    /// leave Tasks in the closed Cycle.
    pub carry_to: Option<String>,
}

/// If `value` carries an oversized `body` string, truncate it in place (on a
/// char boundary) and record the truncation so the agent knows the read is
/// partial.
pub(crate) fn truncate_body(value: &mut Value, max_bytes: usize) {
    let Some(object) = value.as_object_mut() else {
        return;
    };
    let Some(body) = object.get("body").and_then(Value::as_str) else {
        return;
    };
    if body.len() <= max_bytes {
        return;
    }

    let mut cut = max_bytes;
    while cut > 0 && !body.is_char_boundary(cut) {
        cut -= 1;
    }
    let total = body.len();
    let truncated = body[..cut].to_string();
    object.insert("body".to_string(), Value::String(truncated));
    object.insert("body_truncated".to_string(), Value::Bool(true));
    object.insert(
        "body_truncation_note".to_string(),
        Value::String(format!(
            "body truncated to {cut} of {total} bytes for context safety"
        )),
    );
}

/// Render a tool result payload. Pretty-printed so page bodies and link lists
/// stay legible in transcripts.
fn render(value: &Value) -> Result<String, String> {
    serde_json::to_string_pretty(value).map_err(|e| format!("failed to render response: {e}"))
}

/// Client timeout for `vault_archive_url`. The route's own budgets add up past
/// the client's 30 s default: a 20 s fetch, up to 30 s waiting for an
/// extraction permit, a 5 s depth check, then extraction and ingest.
const ARCHIVE_URL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

/// MCP server over one clepsydra vault, addressed through the HTTP API.
#[derive(Clone)]
pub struct VaultMcpServer {
    client: Arc<ApiClient>,
    telemetry: Arc<crate::telemetry::Telemetry>,
}

#[tool_router]
impl VaultMcpServer {
    pub fn new(client: Arc<ApiClient>) -> Self {
        Self {
            telemetry: Arc::new(crate::telemetry::Telemetry::new(Arc::clone(&client))),
            client,
        }
    }

    #[tool(
        name = "vault_search",
        description = "Structured vault search. Bare terms prefix-match titles and bodies; quoted text is a phrase. Exact kind:, tag:, and project: fields, plus attendees: with a count (attendees:1, attendees:>1, attendees:>=3), compose with whitespace AND, `|` OR, `-` NOT, and parentheses. A 1:1 is a MEETING tagged 1:1 (tag:1:1). Invalid syntax returns an error. Results include path, title, and a snippet; metadata-only branches have an empty snippet. Search before creating pages to avoid duplicates or when locating an unknown path.",
        annotations(read_only_hint = true, idempotent_hint = true)
    )]
    pub async fn vault_search(
        &self,
        Parameters(params): Parameters<SearchParams>,
    ) -> Result<String, String> {
        let mut query = vec![("q", params.query)];
        if let Some(limit) = params.limit {
            query.push(("limit", limit.to_string()));
        }
        let value = self
            .client
            .get_json("/api/vault/index/search", &query)
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_get_page",
        description = "Read one page: frontmatter metadata (id, title, tags, aliases), resolved kind, project, and full markdown body. Address it by vault-relative path or by page id (UUID). Oversized bodies are truncated and flagged with body_truncated.",
        annotations(read_only_hint = true, idempotent_hint = true)
    )]
    pub async fn vault_get_page(
        &self,
        Parameters(params): Parameters<GetPageParams>,
    ) -> Result<String, String> {
        let path = match (params.path, params.id) {
            (Some(path), None) => format!("/api/vault/pages/{}", encode_vault_path(&path)),
            (None, Some(id)) => format!("/api/vault/pages/by-id/{}", encode_vault_path(&id)),
            _ => {
                return Err(
                    "provide exactly one of 'path' or 'id' to identify the page".to_string()
                );
            }
        };
        let mut value = self
            .client
            .get_json(&path, &[])
            .await
            .map_err(|e| e.to_string())?;
        truncate_body(&mut value, MAX_BODY_BYTES);
        render(&value)
    }

    #[tool(
        name = "vault_get_properties",
        description = "Read all frontmatter values, including undeclared custom keys, alongside matching Base definitions and conflicts. Provide exactly one page path or UUID. Returns id, path, revision, values (full page metadata), matching_bases, properties (Base declarations), encrypted, and preview. A concurrent page change returns a conflict, never a mixed snapshot.",
        annotations(read_only_hint = true, idempotent_hint = true)
    )]
    pub async fn vault_get_properties(
        &self,
        Parameters(params): Parameters<GetPropertiesParams>,
    ) -> Result<String, String> {
        render(&get_properties(&self.client, params).await?)
    }

    #[tool(
        name = "vault_patch_properties",
        description = "Set or clear arbitrary custom frontmatter keys; no Base declaration is required. Provide exactly one page path or UUID and an explicit expected_revision from a read. Each set value is tagged with type and value; date/datetime become native TOML, array/object contain untagged nested values without null. Clear removes keys; set and clear cannot overlap. Preserves untouched TOML and body. Legacy YAML heals to TOML and may lose comments. System fields and Task/Cycle workflows belong to dedicated tools. Returns id, path, revision and properties (custom values). Conflicts require re-reading and reconsidering; never retry blindly.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false
        )
    )]
    pub async fn vault_patch_properties(
        &self,
        Parameters(params): Parameters<PatchPropertiesParams>,
    ) -> Result<String, String> {
        render(&patch_properties(&self.client, params).await?)
    }

    #[tool(
        name = "vault_list_pages",
        description = "List pages (path-ordered) with id, path, title, canonical name, kind, project, and tags, optionally filtered by kind, tag, and/or project. Paginated via limit/offset; the response's total field reports the full filtered count.",
        annotations(read_only_hint = true, idempotent_hint = true)
    )]
    pub async fn vault_list_pages(
        &self,
        Parameters(params): Parameters<ListPagesParams>,
    ) -> Result<String, String> {
        if let Some(token) = &params.kind
            && Kind::from_token(token).is_none()
        {
            return Err(format!(
                "unknown kind \"{token}\" — valid kinds: {KIND_TOKENS}"
            ));
        }
        let mut query = vec![
            (
                "limit",
                params.limit.unwrap_or(DEFAULT_LIST_LIMIT).to_string(),
            ),
            ("offset", params.offset.unwrap_or(0).to_string()),
        ];
        if let Some(kind) = params.kind {
            query.push(("kind", kind));
        }
        if let Some(tag) = params.tag {
            query.push(("tag", tag));
        }
        if let Some(project) = params.project {
            query.push(("project", project));
        }
        let value = self
            .client
            .get_json("/api/vault/pages", &query)
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_tree",
        description = "Orient in the vault's folder structure. Without a path: the full folder tree. With a folder path: that folder's subfolders and pages.",
        annotations(read_only_hint = true, idempotent_hint = true)
    )]
    pub async fn vault_tree(
        &self,
        Parameters(params): Parameters<TreeParams>,
    ) -> Result<String, String> {
        let path = match params.path {
            Some(folder) => format!("/api/vault/folders/{}", encode_vault_path(&folder)),
            None => "/api/vault/folders/tree".to_string(),
        };
        let value = self
            .client
            .get_json(&path, &[])
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_links",
        description = "Explore the link graph around a page: backlinks (pages linking to it), outlinks (pages it links to, including unresolved targets), or similar (related pages).",
        annotations(read_only_hint = true, idempotent_hint = true)
    )]
    pub async fn vault_links(
        &self,
        Parameters(params): Parameters<LinksParams>,
    ) -> Result<String, String> {
        let path = format!(
            "/api/vault/index/{}/{}",
            params.direction.endpoint(),
            encode_vault_path(&params.path)
        );
        let value = self
            .client
            .get_json(&path, &[])
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_tags",
        description = "List every effective tag in the vault with its distinct page count and computed_count provenance, most-used first. Consult this before tagging so new pages reuse the existing editable vocabulary.",
        annotations(read_only_hint = true, idempotent_hint = true)
    )]
    pub async fn vault_tags(&self) -> Result<String, String> {
        let value = self
            .client
            .get_json("/api/vault/index/tags", &[])
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_create_page",
        description = "Create a new page in one atomic call; kind/project are declared as part of the create itself. Every standalone page authored by an LLM must include the `ai-generated` tag. The canonical filename (yyyymmdd.slug.shortid.md) is derived from the title — never construct paths by hand. A declared kind files under its canonical folder ('folder' may only choose a subfolder beneath it); a declared project files under <kind-folder>/<project> and takes no 'folder' override. Search first (vault_search) and extend an existing page instead of creating a duplicate. Returns the created page, including the path for follow-up calls.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_create_page(
        &self,
        Parameters(params): Parameters<CreatePageParams>,
    ) -> Result<String, String> {
        let title = params.title.trim();
        if title.is_empty() {
            return Err("title must not be empty".to_string());
        }
        let declared =
            match &params.kind {
                Some(token) => Some(Kind::from_token(token).ok_or_else(|| {
                    format!("unknown kind \"{token}\" — valid kinds: {KIND_TOKENS}")
                })?),
                None => None,
            };
        let folder = resolve_create_folder(
            declared,
            params.project.as_deref(),
            params.folder.as_deref(),
        )?;

        let filename = clep_api::vault::page_filename::page_filename(
            chrono::Utc::now(),
            title,
            &clep_api::vault::block_id::generate_short_id(),
        );
        let path = format!("{folder}/{filename}");

        // Kind/project ride the create request itself, so the page never
        // exists half-assigned and a failed create leaves nothing behind.
        let create_body = serde_json::json!({
            "title": title,
            "tags": params.tags,
            "aliases": params.aliases,
            "body": params.body,
            "kind": declared.map(Kind::as_str),
            "project": params.project,
        });
        let mut value = self
            .client
            .post_json(&pages_url(&path), &create_body)
            .await
            .map_err(|e| e.to_string())?;
        truncate_body(&mut value, MAX_BODY_BYTES);
        render(&value)
    }

    #[tool(
        name = "vault_update_page",
        description = "Replace whole fields of a page: title, tags, aliases, and/or body. Omitted fields keep their current values; provided lists replace the existing lists entirely. For targeted body changes prefer vault_edit_page or vault_append_page.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_update_page(
        &self,
        Parameters(params): Parameters<UpdatePageParams>,
    ) -> Result<String, String> {
        if params.title.is_none()
            && params.tags.is_none()
            && params.aliases.is_none()
            && params.body.is_none()
        {
            return Err(
                "nothing to update — provide at least one of title, tags, aliases, or body"
                    .to_string(),
            );
        }
        let current = self.fetch_page(&params.path).await?;
        let revision = Self::page_field(&current, &params.path, "revision")?;
        let update_body = serde_json::json!({
            "expected_revision": revision,
            "title": params.title,
            "tags": params.tags,
            "aliases": params.aliases,
            "body": params.body,
        });
        let mut value = self
            .client
            .put_json(&pages_url(&params.path), &update_body)
            .await
            .map_err(|e| e.to_string())?;
        truncate_body(&mut value, MAX_BODY_BYTES);
        render(&value)
    }

    #[tool(
        name = "vault_edit_page",
        description = "Make a targeted edit to a page body by exact string replacement. old_string must match the current body exactly and uniquely (or pass replace_all). The preferred tool for editing page content.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_edit_page(
        &self,
        Parameters(params): Parameters<EditPageParams>,
    ) -> Result<String, String> {
        let current = self.fetch_page(&params.path).await?;
        let body = Self::page_field(&current, &params.path, "body")?;
        let revision = Self::page_field(&current, &params.path, "revision")?;
        let (new_body, replacements) = super::edit::apply_edit(
            &body,
            &params.old_string,
            &params.new_string,
            params.replace_all.unwrap_or(false),
        )?;
        // The revision this edit was computed against travels with the write,
        // so a concurrent change surfaces as a 409 instead of being silently
        // overwritten.
        self.client
            .put_json(
                &pages_url(&params.path),
                &serde_json::json!({ "body": new_body, "expected_revision": revision }),
            )
            .await
            .map_err(|e| e.to_string())?;
        render(&serde_json::json!({
            "path": params.path,
            "replacements": replacements,
        }))
    }

    #[tool(
        name = "vault_append_page",
        description = "Append markdown to a page — at the end, or at the end of a named heading's section. Safe for concurrent use: retries once if the page changes mid-write.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_append_page(
        &self,
        Parameters(params): Parameters<AppendPageParams>,
    ) -> Result<String, String> {
        // The append derives cleanly from a fresh read, so one retry on a
        // concurrent-write conflict is safe; edits never retry because their
        // match context may have changed.
        let mut attempts = 0;
        loop {
            attempts += 1;
            let current = self.fetch_page(&params.path).await?;
            let body = Self::page_field(&current, &params.path, "body")?;
            let revision = Self::page_field(&current, &params.path, "revision")?;
            let new_body =
                super::edit::append_to_body(&body, &params.content, params.heading.as_deref())?;
            match self
                .client
                .put_json(
                    &pages_url(&params.path),
                    &serde_json::json!({ "body": new_body, "expected_revision": revision }),
                )
                .await
            {
                Ok(_) => {
                    return render(&serde_json::json!({
                        "path": params.path,
                        "appended": true,
                        "heading": params.heading,
                    }));
                }
                Err(e) if e.is_conflict() && attempts < 2 => continue,
                Err(e) => return Err(e.to_string()),
            }
        }
    }

    #[tool(
        name = "vault_journal_capture",
        description = "Quick-capture markdown into today's journal page (journals/<yyyymmdd>.<YYYY-MM-DD>.<shortid>.md), creating it if needed. This is the user's own journal: use it only when the user explicitly asks for a journal capture. Agent-initiated notes, work logs, and observations belong in vault_ai_journal_capture instead. Do not add `ai-generated` merely because an LLM performed the journal capture.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_journal_capture(
        &self,
        Parameters(params): Parameters<JournalCaptureParams>,
    ) -> Result<String, String> {
        let mut value = self
            .client
            .post_json(
                "/api/vault/journal/today/capture",
                &serde_json::json!({ "content": params.content }),
            )
            .await
            .map_err(|e| e.to_string())?;
        truncate_body(&mut value, MAX_BODY_BYTES);

        render(&value)
    }

    #[tool(
        name = "vault_ai_journal_capture",
        description = "Append an agent-initiated note to today's AI journal (ai-journals/<yyyymmdd>.<YYYY-MM-DD>.<shortid>.md), creating it if needed. The default destination for assistant observations, work logs, session notes, and asides — it never writes to the user's own journal. Pass `author` (e.g. `claude-code`) to attribute the entry. Do not add `ai-generated` for an AI journal capture.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_ai_journal_capture(
        &self,
        Parameters(params): Parameters<AiJournalCaptureParams>,
    ) -> Result<String, String> {
        let mut value = self
            .client
            .post_json(
                "/api/vault/ai-journal/today/capture",
                &serde_json::json!({ "content": params.content, "author": params.author }),
            )
            .await
            .map_err(|e| e.to_string())?;
        truncate_body(&mut value, MAX_BODY_BYTES);

        render(&value)
    }

    #[tool(
        name = "vault_capture_conversation",
        description = "Capture the complete visible user/assistant conversation as an AI_CONVERSATION Folio. Send ordered turns verbatim, not a summary. Do not add `ai-generated` merely because an LLM performed the conversation capture. Clepsydra creates once and appends only when provider + host_conversation_id identify an exact existing capture; truncated or divergent context conflicts rather than guessing. Hidden system/developer prompts and tool traces are not accepted.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_capture_conversation(
        &self,
        Parameters(params): Parameters<CaptureConversationParams>,
    ) -> Result<String, String> {
        let value = self
            .client
            .post_json(
                "/api/vault/conversations/capture",
                &serde_json::to_value(params).map_err(|e| e.to_string())?,
            )
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_assign",
        description = "File pages by declaring their real kind and/or project in frontmatter — the vault then relocates each file to its canonical folder automatically. Use vault_assign to refile existing pages into projects rather than inventing folders. THE preferred way to organise pages (use vault_move_page only for destinations assignment can't express). Accepts one path or many; bulk assignment commits every path together and returns one error without changing any page if any path cannot be assigned.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_assign(
        &self,
        Parameters(params): Parameters<AssignParams>,
    ) -> Result<String, String> {
        if params.paths.is_empty() {
            return Err("provide at least one page path in 'paths'".to_string());
        }
        let clear_project = params.clear_project.unwrap_or(false);
        if params.kind.is_none() && params.project.is_none() && !clear_project {
            return Err(
                "nothing to assign — provide 'kind', 'project', and/or clear_project: true"
                    .to_string(),
            );
        }
        // Validate the kind token locally for a message that lists the
        // vocabulary; the server would reject it with less context.
        let kind = match &params.kind {
            Some(token) => Some(
                Kind::from_token(token)
                    .ok_or_else(|| {
                        format!("unknown kind \"{token}\" — valid kinds: {KIND_TOKENS}")
                    })?
                    .as_str(),
            ),
            None => None,
        };
        let assign_body = serde_json::json!({
            "kind": kind,
            "project": params.project,
            "clear_project": clear_project,
        });

        if let [path] = params.paths.as_slice() {
            let mut value = self
                .client
                .post_json(
                    &format!("/api/vault/pages-assign/{}", encode_vault_path(path)),
                    &assign_body,
                )
                .await
                .map_err(|e| e.to_string())?;
            truncate_body(&mut value, MAX_BODY_BYTES);
            render(&value)
        } else {
            let mut bulk_body = assign_body;
            bulk_body["paths"] = serde_json::json!(params.paths);
            let value = self
                .client
                .post_json("/api/vault/pages-assign-bulk", &bulk_body)
                .await
                .map_err(|e| e.to_string())?;
            render(&value)
        }
    }

    #[tool(
        name = "vault_move_page",
        description = "Move/rename a page to an explicit destination path (including filename). Inbound wikilinks keep resolving. Prefer vault_assign for kind/project filing — it computes the destination for you. Preview link impact first with vault_preview_mutation.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_move_page(
        &self,
        Parameters(params): Parameters<MovePageParams>,
    ) -> Result<String, String> {
        let mut value = self
            .client
            .post_json(
                &format!("/api/vault/pages-move/{}", encode_vault_path(&params.path)),
                &serde_json::json!({ "destination": params.destination }),
            )
            .await
            .map_err(|e| e.to_string())?;
        truncate_body(&mut value, MAX_BODY_BYTES);
        render(&value)
    }

    #[tool(
        name = "vault_folder",
        description = "Create, delete, or move a folder. Deleting a non-empty folder requires recursive: true and deletes its pages — preview with vault_tree first. Moving a folder relocates its pages and rewrites inbound links.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false
        )
    )]
    pub async fn vault_folder(
        &self,
        Parameters(params): Parameters<FolderParams>,
    ) -> Result<String, String> {
        let encoded = encode_vault_path(&params.path);
        match params.action {
            FolderAction::Create => {
                let value = self
                    .client
                    .post_json(
                        &format!("/api/vault/folders/{encoded}"),
                        &serde_json::json!({}),
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                render(&value)
            }
            FolderAction::Delete => {
                let recursive = params.recursive.unwrap_or(false);
                self.client
                    .delete_json(
                        &format!("/api/vault/folders/{encoded}"),
                        &[("recursive", recursive.to_string())],
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                render(&serde_json::json!({
                    "deleted": params.path,
                    "recursive": recursive,
                }))
            }
            FolderAction::Move => {
                let destination = params.destination.as_deref().ok_or(
                    "folder move needs a 'destination' — the new vault-relative folder path",
                )?;
                self.client
                    .post_json(
                        &format!("/api/vault/folders-move/{encoded}"),
                        &serde_json::json!({ "destination": destination }),
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                render(&serde_json::json!({
                    "moved": params.path,
                    "destination": destination,
                }))
            }
        }
    }

    #[tool(
        name = "vault_archive_page",
        description = "Archive an active page to the Rubbish Bin by vault-relative path. Normal wikilinks to the page are left unchanged and become unresolved while it is binned; restore remains available.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_archive_page(
        &self,
        Parameters(params): Parameters<ArchivePageParams>,
    ) -> Result<String, String> {
        let value = self
            .client
            .delete_json(&pages_url(&params.path), &[])
            .await
            .map_err(|error| error.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_list_rubbish",
        description = "List binned pages newest first, including truthful diagnostic rows for invalid items. Normal links to binned pages remain unresolved until those pages are restored.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_list_rubbish(&self) -> Result<String, String> {
        let value = self
            .client
            .get_json("/api/vault/rubbish", &[])
            .await
            .map_err(|error| error.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_get_rubbish_item",
        description = "Read one binned item by its opaque item UUID: lifecycle metadata plus a bounded read-only page preview. The item's original-path links remain unresolved while it is binned.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_get_rubbish_item(
        &self,
        Parameters(params): Parameters<RubbishItemParams>,
    ) -> Result<String, String> {
        let url = rubbish_item_url(&params.item_id)?;
        let value = self
            .client
            .get_json(&url, &[])
            .await
            .map_err(|error| error.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_restore_page",
        description = "Restore one binned page by item UUID to its original path only. If that path is occupied, the restore conflicts and the rubbish item is retained.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_restore_page(
        &self,
        Parameters(params): Parameters<RubbishItemParams>,
    ) -> Result<String, String> {
        let url = format!("{}/restore", rubbish_item_url(&params.item_id)?);
        let value = self
            .client
            .post_json(&url, &serde_json::json!({}))
            .await
            .map_err(|error| error.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_purge_page",
        description = "Permanently purge one binned page by item UUID, including its captured-archive references. This cannot be restored.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false
        )
    )]
    pub async fn vault_purge_page(
        &self,
        Parameters(params): Parameters<RubbishItemParams>,
    ) -> Result<String, String> {
        let url = rubbish_item_url(&params.item_id)?;
        let value = self
            .client
            .delete_json(&url, &[])
            .await
            .map_err(|error| error.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_empty_rubbish",
        description = "Permanently purge every valid item in the current Rubbish Bin snapshot. Purged pages cannot be restored; the result preserves ordered per-item successes and failures, and failed items remain binned.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false
        )
    )]
    pub async fn vault_empty_rubbish(&self) -> Result<String, String> {
        let value = self
            .client
            .delete_json("/api/vault/rubbish", &[])
            .await
            .map_err(|error| error.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_preview_mutation",
        description = "Dry-run a page or folder move: returns the mutation plan — file operations and wikilink rewrites — without changing anything.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_preview_mutation(
        &self,
        Parameters(params): Parameters<PreviewMutationParams>,
    ) -> Result<String, String> {
        let destination = params
            .destination
            .ok_or_else(|| "this operation needs a 'destination'".to_string())?;
        let value = self
            .client
            .post_json(
                "/api/vault/index/preview-mutation",
                &serde_json::json!({
                    "operation": params.operation.as_str(),
                    "source": params.source,
                    "destination": destination,
                }),
            )
            .await
            .map_err(|error| error.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_board",
        description = "Orient on the Task Board: Inbox (INTAKE) → Ready (TRIAGE) → In Progress (FIELD) → Review (REVIEW) → Done (SEALED). Returns Tasks with TSK codes, Cycles with S codes, and Projects in the legacy operations field. Server-minted codes accept unique prefixes for updates. Legacy columns[].label/sub are INTAKE/unfiled, TRIAGE/staged, IN-FIELD/active, REVIEW/qa / seal, SEALED/closed; derive display labels from status IDs. tasks[].checks is [done,total] Checklist Item counts. tasks[].link and operations[].dossier are Related Pages. tasks[].blocked_by lists prerequisite codes, tasks[].blocks the inverse, tasks[].blocked reflects hold or unfinished Blockers. Epics are TASK pages with task_type EPIC. Every Task includes parent_epic (normalized code or null), child_tasks (derived codes), and child_progress ([SEALED children,total children]); progress is computed before project filtering. Hierarchy is not blocking; parent completion is explicit. Choose non-Epic Tasks for execution, Cycle scheduling, estimates and workload counts. Optional project filters Tasks and operations only; columns and Cycles remain complete. Retired Project Tasks are hidden unless project names that Project.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_board(
        &self,
        Parameters(params): Parameters<BoardParams>,
    ) -> Result<String, String> {
        let mut value = self
            .client
            .get_json(BOARD_URL, &board_query(params.project.as_deref()))
            .await
            .map_err(|e| e.to_string())?;
        if let Some(project) = &params.project {
            filter_board_project(&mut value, project);
        }
        render(&value)
    }

    #[tool(
        name = "vault_bases",
        description = "List Bases (saved `.base` queries over vault pages) with their slugs and views. Use a slug and view name with vault_base_query.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_bases(&self) -> Result<String, String> {
        let value = self
            .client
            .get_json("/api/vault/bases", &[])
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_base_query",
        description = "Evaluate one view of a Base with its saved filter, sort and grouping. Returns `output` (rows or groups), `revision` and `member_creation`. Read-only.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_base_query(
        &self,
        Parameters(params): Parameters<BaseQueryParams>,
    ) -> Result<String, String> {
        let path = base_evaluate_path(&params.slug, &params.view)?;
        let value = self
            .client
            .post_json(&path, &serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_agenda",
        description = "Read the dated agenda (overdue, today and upcoming Tasks and todos) classified against `today` (local `YYYY-MM-DD`, default local today). With both `from` and `to` (local dates, inclusive) the result also carries `calendar`: dated pages in that window.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_agenda(
        &self,
        Parameters(params): Parameters<AgendaParams>,
    ) -> Result<String, String> {
        // Validate the range before any network call.
        let bounds = match (&params.from, &params.to) {
            (Some(from), Some(to)) => Some(calendar_bounds(from, to)?),
            _ => None,
        };
        let today = params.today.clone().unwrap_or_else(local_today);
        let agenda = self
            .client
            .get_json("/api/vault/agenda", &[("today", today)])
            .await
            .map_err(|e| e.to_string())?;
        let mut result = serde_json::json!({ "agenda": agenda });
        if let Some((from, to)) = bounds {
            result["calendar"] = self
                .client
                .get_json("/api/vault/index/calendar", &[("from", from), ("to", to)])
                .await
                .map_err(|e| e.to_string())?;
        }
        render(&result)
    }

    #[tool(
        name = "vault_feed_entries",
        description = "List RSS/Atom feed entries, newest first. Optional `feed` ids narrow to those feeds, `unread: true` keeps only unread entries, `limit` caps the count.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_feed_entries(
        &self,
        Parameters(params): Parameters<FeedEntriesParams>,
    ) -> Result<String, String> {
        let value = self
            .client
            .get_json("/api/vault/feeds/entries", &feed_entries_query(&params))
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_import_work",
        description = "Import an academic work as a Work page from exactly one of `doi`, `isbn` or `bibtex` (one or more entries). Existing works (matched by DOI, ISBN or cite key) are reported as skipped, never duplicated. Returns per-work results.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_import_work(
        &self,
        Parameters(params): Parameters<ImportWorkParams>,
    ) -> Result<String, String> {
        let (route, body) = import_route(&params)?;
        let value = match &body {
            ImportBody::Text(text) => self.client.post_text(route, text).await,
            ImportBody::Json(json) => self.client.post_json(route, json).await,
        }
        .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_feed_mark_read",
        description = "Mark feed entries read. `ids` are entry ids (the `id` of entries from vault_feed_entries). Returns `{marked, failed}`: the count marked and, per entry that could not be marked, `{id, error}`.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_feed_mark_read(
        &self,
        Parameters(params): Parameters<MarkReadParams>,
    ) -> Result<String, String> {
        check_mark_read(&params)?;
        let mut marked = 0u64;
        let mut failed = Vec::new();
        for id in &params.ids {
            let (path, body) = mark_entry_read_request(*id);
            match self.client.patch_json(&path, &body).await {
                Ok(_) => marked += 1,
                Err(error) => {
                    failed.push(serde_json::json!({ "id": id, "error": error.to_string() }))
                }
            }
        }
        let value = serde_json::json!({ "marked": marked, "failed": failed });
        render(&value)
    }

    #[tool(
        name = "vault_archive_url",
        description = "Archive a web page by URL using a server-side fetch (no browser). Lower fidelity than the browser extension's SingleFile capture; the page is tagged `server-fetch`. Requires archiving to be enabled on the server. `tags` are extra tags. Returns the archived page; an already-archived URL returns the existing page.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_archive_url(
        &self,
        Parameters(params): Parameters<ArchiveUrlParams>,
    ) -> Result<String, String> {
        let body = serde_json::json!({
            "url": params.url,
            "tags": params.tags.unwrap_or_default(),
        });
        let value = self
            .client
            .post_json_timeout("/api/vault/archive/url", &body, ARCHIVE_URL_TIMEOUT)
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_task_create",
        description = "Create a Task on the Task Board — preferred over vault_create_page because the server mints its TSK code and files it under tasks/<project>/. Status defaults to Inbox (INTAKE), priority to P2. task_type is optional: EPIC, FEATURE, FIX, TASK, STORY, SPIKE. An Epic is kind TASK with task_type EPIC, not a separate kind; it cannot have Cycle, estimate, or parent. Create executable children using their normal task_type and parent_epic (Epic code, unique prefix, or [[CODE]]). Hierarchy is one level; attachment changes neither Project nor Blockers. Children have independent Cycles and estimates. Complete the Epic explicitly, never automatically on child completion. A Cycle must match an existing code or unique prefix (BACKLOG means Backlog). body is the Description, link the Related Page, and checklist becomes Todos. blocked_by lists genuine prerequisite Tasks, not containment. Include ai-generated in tags for LLM-authored Tasks. project must name an existing Project (a PROJECT page declaring that slug); unknown slugs are refused.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_task_create(
        &self,
        Parameters(params): Parameters<TaskCreateParams>,
    ) -> Result<String, String> {
        let title = params.title.trim();
        if title.is_empty() {
            return Err("title must not be empty".to_string());
        }
        let create_body = serde_json::json!({
            "title": title,
            "project": params.project,
            "status": params.status,
            "priority": params.priority,
            "cycle": params.cycle,
            "assignee": params.assignee,
            "estimate": params.estimate,
            "task_type": params.task_type,
            "parent_epic": params.parent_epic,
            "due": params.due,
            "link": params.link,
            "tags": params.tags,
            "body": params.body,
            "checklist": params.checklist,
            "blocked_by": params.blocked_by,
        });
        let value = self
            .client
            .post_json(&format!("{BOARD_URL}/tasks"), &create_body)
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_task_update",
        description = "Update a Task by TSK code or unique prefix, vault path, or UUID. Plain title/project/status/priority/tags update when present; clear_project: true clears Project. cycle, assignee, estimate, task_type, parent_epic, due, hold, link are tri-state: absent = keep, null or blank = clear, value = set; BACKLOG clears Cycle. task_type: EPIC, FEATURE, FIX, TASK, STORY, SPIKE. parent_epic accepts an Epic Task code, unique prefix, or [[CODE]]; one level only, with non-Epic children, and no Project inheritance or containment-as-blocker. Conversion to EPIC requires clearing any parent_epic, cycle and estimate in the same patch. An Epic with children cannot become a non-Epic. Epic completion is explicit, independent of child status. blocked_by replaces genuine prerequisites: absent = keep, null or [] = clear; unknown/self/cyclic dependencies are refused. Blocked means hold is non-empty or a Blocker is not SEALED. link is Related Page. Statuses: Inbox (INTAKE), Ready (TRIAGE), In Progress (FIELD), Review (REVIEW), Done (SEALED). project must name an existing Project; unknown slugs are refused.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_task_update(
        &self,
        Parameters(params): Parameters<TaskUpdateParams>,
    ) -> Result<String, String> {
        let project = resolve_project_patch(params.project, params.clear_project.unwrap_or(false))?;

        let mut patch_body = serde_json::Map::new();
        if let Some(title) = params.title {
            patch_body.insert("title".to_string(), Value::String(title));
        }
        if let Some(project) = project {
            patch_body.insert("project".to_string(), Value::String(project));
        }
        if let Some(status) = params.status {
            patch_body.insert("status".to_string(), Value::String(status));
        }
        if let Some(priority) = params.priority {
            patch_body.insert("priority".to_string(), Value::String(priority));
        }
        if let Some(tags) = params.tags {
            patch_body.insert("tags".to_string(), serde_json::json!(tags));
        }
        insert_tri_state(&mut patch_body, "cycle", params.cycle);
        insert_tri_state(&mut patch_body, "assignee", params.assignee);
        insert_tri_state(&mut patch_body, "estimate", params.estimate);
        insert_tri_state(&mut patch_body, "task_type", params.task_type);
        insert_tri_state(&mut patch_body, "parent_epic", params.parent_epic);
        insert_tri_state(&mut patch_body, "due", params.due);
        insert_tri_state(&mut patch_body, "hold", params.hold);
        insert_tri_state(&mut patch_body, "link", params.link);
        match params.blocked_by {
            None => {}
            Some(None) => {
                patch_body.insert("blocked_by".to_string(), Value::Null);
            }
            Some(Some(codes)) => {
                patch_body.insert("blocked_by".to_string(), serde_json::json!(codes));
            }
        }
        if patch_body.is_empty() {
            return Err("nothing to update — provide at least one field to change".to_string());
        }

        let id = self
            .resolve_board_ref(&params.task, BoardKind::Task)
            .await?;
        crate::telemetry::resolved_target(&id);
        let value = self
            .client
            .patch_json(
                &format!("{BOARD_URL}/tasks/{id}"),
                &Value::Object(patch_body),
            )
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_cycle_create",
        description = "Create a Cycle for the Task Board (a CYCLE page under cycles/). Omit `code` to have the server mint an S-<adjective>-<noun>-<tail> code; an explicit code must match that same format (rejected otherwise) and conflicts if it already exists. State defaults to Planned (`PLANNED`); Active (`ACTIVE`) is also allowed. Closed (`CLOSED`) is rejected at creation — close a finished Cycle with vault_cycle_update.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false
        )
    )]
    pub async fn vault_cycle_create(
        &self,
        Parameters(params): Parameters<CycleCreateParams>,
    ) -> Result<String, String> {
        let label = params.label.trim();
        if label.is_empty() {
            return Err("label must not be empty".to_string());
        }
        let create_body = serde_json::json!({
            "code": params.code,
            "label": label,
            "start": params.start,
            "end": params.end,
            "goal": params.goal,
            "state": params.state,
        });
        let value = self
            .client
            .post_json(&format!("{BOARD_URL}/cycles"), &create_body)
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    #[tool(
        name = "vault_cycle_update",
        description = "Update a Cycle on the Task Board, addressed by S code (or any unique prefix of one, matched case-insensitively), vault path, or page UUID. Fields update when present: state Planned (`PLANNED`), Active (`ACTIVE`), or Closed (`CLOSED`), plus goal, start, and end. To close with carryover, set state `CLOSED` and pass `carry_to` to move unfinished Tasks: `BACKLOG` moves them to Backlog, while a Cycle code reassigns them. `carry_to` is valid only with `CLOSED`; without it, Tasks remain in the closed Cycle.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true
        )
    )]
    pub async fn vault_cycle_update(
        &self,
        Parameters(params): Parameters<CycleUpdateParams>,
    ) -> Result<String, String> {
        let mut patch_body = serde_json::Map::new();
        if let Some(state) = params.state {
            patch_body.insert("state".to_string(), Value::String(state));
        }
        if let Some(goal) = params.goal {
            patch_body.insert("goal".to_string(), Value::String(goal));
        }
        if let Some(start) = params.start {
            patch_body.insert("start".to_string(), Value::String(start));
        }
        if let Some(end) = params.end {
            patch_body.insert("end".to_string(), Value::String(end));
        }
        if let Some(carry_to) = params.carry_to {
            patch_body.insert("carry_to".to_string(), Value::String(carry_to));
        }
        if patch_body.is_empty() {
            return Err("nothing to update — provide at least one field to change".to_string());
        }

        let id = self
            .resolve_board_ref(&params.cycle, BoardKind::Cycle)
            .await?;
        crate::telemetry::resolved_target(&id);
        let value = self
            .client
            .patch_json(
                &format!("{BOARD_URL}/cycles/{id}"),
                &Value::Object(patch_body),
            )
            .await
            .map_err(|e| e.to_string())?;
        render(&value)
    }

    /// Resolve a free-form task/cycle reference to its page UUID: a UUID
    /// passes through, a vault path reads the page's `meta.id`, and a code
    /// looks itself up on the board.
    async fn resolve_board_ref(&self, input: &str, kind: BoardKind) -> Result<String, String> {
        match classify_ref(input) {
            TaskRef::Id(id) => Ok(id.to_string()),
            TaskRef::Path(path) => {
                let page = self.fetch_page(&path).await?;
                page_meta_id(&page, &path)
            }
            TaskRef::Code(code) => {
                // Codes of retired Projects' Tasks must still resolve.
                let board = self
                    .client
                    .get_json(
                        BOARD_URL,
                        &[(INCLUDE_RETIRED.0, INCLUDE_RETIRED.1.to_string())],
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                find_board_id(&board, kind, &code)
            }
        }
    }

    /// Fetch the current full page response for a read-modify-write tool.
    async fn fetch_page(&self, path: &str) -> Result<Value, String> {
        self.client
            .get_json(&pages_url(path), &[])
            .await
            .map_err(|e| e.to_string())
    }

    /// Extract a required string field from a page response.
    fn page_field(value: &Value, path: &str, field: &str) -> Result<String, String> {
        value
            .get(field)
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| format!("page response for {path} carried no {field} field"))
    }
}

#[tool_handler]
impl ServerHandler for VaultMcpServer {
    async fn initialize(
        &self,
        request: rmcp::model::InitializeRequestParams,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<rmcp::model::InitializeResult, rmcp::ErrorData> {
        context.peer.set_peer_info(request.clone());
        let result = self.negotiate_initialize(&request);
        self.telemetry
            .register(Some(&request.client_info), Self::tool_router().list_all())
            .await;
        result
    }

    async fn discover(
        &self,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<rmcp::model::DiscoverResult, rmcp::ErrorData> {
        self.telemetry
            .register(
                context.client_info().as_ref(),
                Self::tool_router().list_all(),
            )
            .await;
        Ok(rmcp::model::DiscoverResult::from_server_info(
            self.supported_protocol_versions().into_owned(),
            self.get_info(),
        ))
    }

    async fn call_tool(
        &self,
        request: rmcp::model::CallToolRequestParams,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<rmcp::model::CallToolResponse, rmcp::ErrorData> {
        let mut observation = self
            .telemetry
            .start(&request, context.client_info().as_ref());
        let cancellation = context.ct.clone();
        let tool_context =
            rmcp::handler::server::tool::ToolCallContext::new(self, request, context);
        let result = observation
            .observe(
                cancellation.cancelled(),
                Self::tool_router().call(tool_context),
            )
            .await;
        observation.finish(&result).await;
        result
    }

    fn get_info(&self) -> rmcp::model::ServerConfig {
        let mut info = rmcp::model::ServerConfig::new(
            rmcp::model::ServerCapabilities::builder()
                .enable_tools()
                .build(),
        );
        info.server_info =
            rmcp::model::Implementation::new("clepsydra-vault", env!("CARGO_PKG_VERSION"));
        info.instructions = Some(MCP_INSTRUCTIONS.to_string());
        info
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::net::SocketAddr;

    use serde_json::json;

    use super::*;

    #[test]
    fn server_instructions_define_llm_page_authoring_policy() {
        let client = ApiClient::new("http://127.0.0.1:1".to_string(), None).unwrap();
        let instructions = VaultMcpServer::new(Arc::new(client))
            .get_info()
            .instructions
            .expect("server instructions");
        let normalized = instructions
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();

        for (policy, required_clause) in [
            (
                "search before create",
                "before creating a page, search for an existing page and extend it instead of duplicating it",
            ),
            (
                "standalone LLM-authored page provenance",
                "every standalone page authored by an llm must include the `ai-generated` tag",
            ),
            (
                "provenance exclusions",
                "do not add that tag merely for an edit, a journal capture, or a conversation capture",
            ),
            (
                "real kind and project",
                "declare the page's real kind and project",
            ),
            (
                "project assignment",
                "use vault_assign to refile existing pages rather than inventing folders",
            ),
            (
                "project documentation wikilinking",
                "substantial project documentation must wikilink its project or hub page",
            ),
        ] {
            assert!(
                normalized.contains(required_clause),
                "server instructions are missing the {policy} policy: {required_clause:?}"
            );
        }
    }

    #[test]
    fn capture_tools_state_the_split_journal_contract() {
        let tools = VaultMcpServer::tool_router().list_all();
        let description = |name: &str| {
            tools
                .iter()
                .find(|tool| tool.name == name)
                .unwrap_or_else(|| panic!("{name} should be registered"))
                .description
                .clone()
                .unwrap_or_default()
        };
        let human = description("vault_journal_capture");
        for required in [
            "user's own journal",
            "explicitly asks",
            "vault_ai_journal_capture",
        ] {
            assert!(
                human.contains(required),
                "human capture contract missing {required:?}: {human}"
            );
        }
        let ai = description("vault_ai_journal_capture");
        for required in [
            "agent-initiated",
            "never writes to the user's own journal",
            "author",
        ] {
            assert!(
                ai.contains(required),
                "ai capture contract missing {required:?}: {ai}"
            );
        }
        assert!(MCP_INSTRUCTIONS.contains("vault_ai_journal_capture"));
        assert!(KIND_TOKENS.contains("AI_JOURNAL"));
    }

    #[test]
    fn truncate_body_leaves_small_bodies_alone() {
        let mut value = json!({"body": "short", "path": "a.md"});
        truncate_body(&mut value, 100);
        assert_eq!(value["body"], "short");
        assert!(value.get("body_truncated").is_none());
    }

    #[test]
    fn truncate_body_cuts_and_flags_large_bodies() {
        let mut value = json!({"body": "x".repeat(200)});
        truncate_body(&mut value, 100);
        assert_eq!(value["body"].as_str().unwrap().len(), 100);
        assert_eq!(value["body_truncated"], true);
    }

    #[test]
    fn truncate_body_respects_char_boundaries() {
        // 'é' is 2 bytes; an odd cut point must back off to a boundary.
        let mut value = json!({"body": "é".repeat(60)});
        truncate_body(&mut value, 99);
        assert_eq!(value["body"].as_str().unwrap().len(), 98);
        assert_eq!(value["body_truncated"], true);
    }

    #[test]
    fn mcp_search_contract_describes_structured_syntax_and_errors() {
        let tool = VaultMcpServer::tool_router()
            .list_all()
            .into_iter()
            .find(|tool| tool.name == "vault_search")
            .expect("vault_search should be registered");
        let description = tool
            .description
            .as_deref()
            .expect("vault_search description")
            .to_lowercase();
        let query_description = tool.input_schema["properties"]["query"]["description"]
            .as_str()
            .expect("query parameter description")
            .to_lowercase();

        for required in [
            "structured",
            "kind",
            "tag",
            "project",
            "attendees:",
            "quoted",
            "whitespace and",
            "`|` or",
            "`-` not",
            "parentheses",
            "invalid",
        ] {
            assert!(
                description.contains(required) || query_description.contains(required),
                "vault_search contract is missing {required:?}: {description} / {query_description}"
            );
        }
    }

    #[test]
    fn mcp_tool_inventory_exposes_the_archive_rubbish_lifecycle() {
        let router = VaultMcpServer::tool_router();
        let mut names: Vec<String> = router
            .list_all()
            .into_iter()
            .map(|t| t.name.to_string())
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "vault_agenda",
                "vault_ai_journal_capture",
                "vault_append_page",
                "vault_archive_page",
                "vault_archive_url",
                "vault_assign",
                "vault_base_query",
                "vault_bases",
                "vault_board",
                "vault_capture_conversation",
                "vault_create_page",
                "vault_cycle_create",
                "vault_cycle_update",
                "vault_edit_page",
                "vault_empty_rubbish",
                "vault_feed_entries",
                "vault_feed_mark_read",
                "vault_folder",
                "vault_get_page",
                "vault_get_properties",
                "vault_get_rubbish_item",
                "vault_import_work",
                "vault_journal_capture",
                "vault_links",
                "vault_list_pages",
                "vault_list_rubbish",
                "vault_move_page",
                "vault_patch_properties",
                "vault_preview_mutation",
                "vault_purge_page",
                "vault_restore_page",
                "vault_search",
                "vault_tags",
                "vault_task_create",
                "vault_task_update",
                "vault_tree",
                "vault_update_page",
            ]
        );
    }

    #[test]
    fn mcp_rubbish_contract_has_narrow_schemas_truthful_descriptions_and_exact_annotations() {
        let tools = VaultMcpServer::tool_router().list_all();
        let tool = |name: &str| {
            tools
                .iter()
                .find(|tool| tool.name == name)
                .unwrap_or_else(|| panic!("{name} should be registered"))
        };

        for (name, read_only, destructive, idempotent) in [
            ("vault_archive_page", false, false, false),
            ("vault_list_rubbish", true, false, true),
            ("vault_get_rubbish_item", true, false, true),
            ("vault_restore_page", false, false, false),
            ("vault_purge_page", false, true, false),
            ("vault_empty_rubbish", false, true, false),
        ] {
            let annotations = tool(name)
                .annotations
                .as_ref()
                .unwrap_or_else(|| panic!("{name} should advertise annotations"));
            assert_eq!(
                annotations.read_only_hint,
                Some(read_only),
                "{name} read-only annotation"
            );
            assert_eq!(
                annotations.destructive_hint,
                Some(destructive),
                "{name} destructive annotation"
            );
            assert_eq!(
                annotations.idempotent_hint,
                Some(idempotent),
                "{name} idempotence annotation"
            );
        }

        let description = |name: &str| {
            tool(name)
                .description
                .as_deref()
                .unwrap_or_else(|| panic!("{name} should have a description"))
                .to_lowercase()
        };
        let archive_description = description("vault_archive_page");
        assert!(archive_description.contains("links"));
        assert!(archive_description.contains("unresolved"));
        assert!(archive_description.contains("restore"));
        let restore_description = description("vault_restore_page");
        assert!(restore_description.contains("original path"));
        assert!(restore_description.contains("only"));
        for name in ["vault_purge_page", "vault_empty_rubbish"] {
            let description = description(name);
            assert!(
                description.contains("permanent") && description.contains("cannot be restored"),
                "{name} must state its irreversible effect: {description}"
            );
        }

        for (name, expected_properties) in [
            ("vault_archive_page", BTreeSet::from(["path"])),
            ("vault_get_rubbish_item", BTreeSet::from(["item_id"])),
            ("vault_restore_page", BTreeSet::from(["item_id"])),
            ("vault_purge_page", BTreeSet::from(["item_id"])),
        ] {
            let schema = &*tool(name).input_schema;
            let properties = schema["properties"]
                .as_object()
                .expect("tool schema properties")
                .keys()
                .map(String::as_str)
                .collect::<BTreeSet<_>>();
            assert_eq!(properties, expected_properties, "{name} request schema");
        }
        for name in ["vault_list_rubbish", "vault_empty_rubbish"] {
            let schema = &*tool(name).input_schema;
            assert!(
                schema["properties"]
                    .as_object()
                    .is_none_or(serde_json::Map::is_empty),
                "{name} should take no request fields: {schema:?}"
            );
        }

        let preview = tool("vault_preview_mutation");
        let preview_schema = &*preview.input_schema;
        assert!(
            preview_schema["properties"].get("rewrite").is_none(),
            "delete-only rewrite must not remain: {preview_schema:?}"
        );
        let operation_values = preview_schema["$defs"]["PreviewOperation"]["oneOf"]
            .as_array()
            .expect("preview operation alternatives")
            .iter()
            .map(|alternative| alternative["const"].as_str().expect("operation token"))
            .collect::<Vec<_>>();
        assert_eq!(operation_values, ["move_page", "move_folder"]);
        assert!(
            tools.iter().all(|tool| tool.name != "vault_delete_page"),
            "permanent page deletion tool must not be advertised"
        );
        let client = ApiClient::new("http://127.0.0.1:1".to_string(), None).unwrap();
        let instructions = VaultMcpServer::new(Arc::new(client))
            .get_info()
            .instructions
            .expect("server instructions")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        for required_clause in [
            "an occupied-path restore conflict means the original path is occupied and the item remains binned",
            "a rubbish item drift conflict means the item remains binned; re-list with vault_list_rubbish and inspect it with vault_get_rubbish_item",
        ] {
            assert!(
                instructions.contains(required_clause),
                "server instructions are missing truthful restore guidance {required_clause:?}: {instructions}"
            );
        }
    }

    #[test]
    fn capture_conversation_schema_restricts_roles_and_requires_turns() {
        let tool = VaultMcpServer::tool_router()
            .list_all()
            .into_iter()
            .find(|tool| tool.name == "vault_capture_conversation")
            .expect("conversation capture tool should be registered");
        let schema = &*tool.input_schema;
        let role_schema = &schema["$defs"]["ConversationRoleParam"];
        assert_eq!(role_schema["enum"], json!(["user", "assistant"]));
        assert!(
            schema["required"]
                .as_array()
                .is_some_and(|required| required.iter().any(|field| field == "turns")),
            "turns should be required: {schema:?}"
        );
    }

    fn capture_turn(role: ConversationRoleParam, content: &str) -> CaptureConversationTurnParams {
        CaptureConversationTurnParams {
            role,
            content: content.to_string(),
            source_turn_id: None,
            timestamp: None,
        }
    }

    #[tokio::test]
    async fn capture_conversation_creates_then_appends_without_exposing_host_id() {
        let (server, _tmp) = serve_seeded_vault().await;
        let params = CaptureConversationParams {
            title: "MCP transcript".into(),
            provider: Some("claude".into()),
            host_conversation_id: Some("mcp-host-id".into()),
            turns: vec![
                capture_turn(ConversationRoleParam::User, "Question"),
                capture_turn(ConversationRoleParam::Assistant, "Answer"),
            ],
        };

        let created = server
            .vault_capture_conversation(Parameters(params))
            .await
            .expect("first capture should succeed");
        assert!(created.contains(r#""operation": "created""#), "{created}");
        assert!(!created.contains("mcp-host-id"), "{created}");

        let appended = server
            .vault_capture_conversation(Parameters(CaptureConversationParams {
                title: "MCP transcript".into(),
                provider: Some("claude".into()),
                host_conversation_id: Some("mcp-host-id".into()),
                turns: vec![
                    capture_turn(ConversationRoleParam::User, "Question"),
                    capture_turn(ConversationRoleParam::Assistant, "Answer"),
                    capture_turn(ConversationRoleParam::User, "Follow-up"),
                ],
            }))
            .await
            .expect("second capture should append");
        assert!(
            appended.contains(r#""operation": "appended""#),
            "{appended}"
        );
        assert!(!appended.contains("mcp-host-id"), "{appended}");
    }

    #[tokio::test]
    async fn capture_conversation_error_does_not_expose_raw_source_turn_id() {
        const SENTINEL_SOURCE_ID: &str = "raw-source-turn-id-must-not-escape";
        let (server, _tmp) = serve_seeded_vault().await;
        let mut first = capture_turn(ConversationRoleParam::User, "Question");
        first.source_turn_id = Some(SENTINEL_SOURCE_ID.into());
        let mut second = capture_turn(ConversationRoleParam::Assistant, "Answer");
        second.source_turn_id = Some(SENTINEL_SOURCE_ID.into());

        let error = server
            .vault_capture_conversation(Parameters(CaptureConversationParams {
                title: "MCP transcript".into(),
                provider: Some("claude".into()),
                host_conversation_id: Some("mcp-host-id".into()),
                turns: vec![first, second],
            }))
            .await
            .expect_err("duplicate source turn IDs should be rejected");

        assert!(error.contains("API error 400"), "{error}");
        assert!(!error.contains(SENTINEL_SOURCE_ID), "{error}");
    }

    /// Spin the real API router over a seeded temp vault on an ephemeral port
    /// and return a `VaultMcpServer` pointed at it. The `TempDir` keeps the
    /// vault alive for the test's duration.
    async fn serve_seeded_vault() -> (VaultMcpServer, tempfile::TempDir) {
        let (server, tmp, _state) = serve_seeded_vault_with_state().await;
        (server, tmp)
    }

    async fn serve_seeded_vault_with_state() -> (
        VaultMcpServer,
        tempfile::TempDir,
        Arc<clep_api::api::AppState>,
    ) {
        serve_seeded_vault_with_config(None).await
    }

    /// Like `serve_seeded_vault_with_state`, writing `config_toml` to the
    /// vault's `.clepsydra/config.toml` before the app state is built.
    async fn serve_seeded_vault_with_config(
        config_toml: Option<&str>,
    ) -> (
        VaultMcpServer,
        tempfile::TempDir,
        Arc<clep_api::api::AppState>,
    ) {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().join("vault");
        clep_api::vault::init::init_vault(&root).unwrap();

        if let Some(config_toml) = config_toml {
            std::fs::write(root.join(".clepsydra/config.toml"), config_toml).unwrap();
        }

        let notes = root.join("notes");
        std::fs::create_dir_all(&notes).unwrap();
        std::fs::write(
            notes.join("alpha.md"),
            "---\nid: 0190f8a0-0000-7000-8000-0000000000a1\ntitle: Alpha\ntags:\n  - testing\n---\n\nzanzibar content linking to [[Beta]].\n",
        )
        .unwrap();
        std::fs::write(
            notes.join("beta.md"),
            "---\nid: 0190f8a0-0000-7000-8000-0000000000b2\ntitle: Beta\ntags:\n  - testing\n---\n\nbeta body.\n",
        )
        .unwrap();

        let state = clep_api::build_app_state(&root).await.unwrap();
        let app = clep_api::build_router(
            Arc::clone(&state),
            1024 * 1024,
            clep_api::api::archive::ArchiveViewConfig::default(),
            true,
            None,
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr: SocketAddr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let client = ApiClient::new(format!("http://{addr}"), None).unwrap();
        (VaultMcpServer::new(Arc::new(client)), tmp, state)
    }

    fn parse(result: Result<String, String>) -> Value {
        serde_json::from_str(&result.expect("tool call should succeed")).unwrap()
    }

    /// Exercise rmcp registration and argument deserialization over its real transport.
    async fn property_tool(server: &VaultMcpServer, name: &str, arguments: Value) -> Value {
        use rmcp::ServiceExt;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        let (client_io, server_io) = tokio::io::duplex(64 * 1024);
        let server = server.clone();
        let serving = tokio::spawn(async move {
            server
                .serve(server_io)
                .await
                .unwrap()
                .waiting()
                .await
                .unwrap();
        });
        let (reader, mut writer) = tokio::io::split(client_io);
        let mut reader = BufReader::new(reader);
        let initialize = json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05", "capabilities": {},
                "clientInfo": {"name": "property-test", "version": "1"}
            }
        });
        writer
            .write_all(format!("{initialize}\n").as_bytes())
            .await
            .unwrap();
        let mut line = String::new();
        reader.read_line(&mut line).await.unwrap();
        let initialized: Value = serde_json::from_str(&line).unwrap();
        assert!(initialized.get("error").is_none(), "{initialized}");
        writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n")
            .await
            .unwrap();
        let request = json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": name, "arguments": arguments}
        });
        writer
            .write_all(format!("{request}\n").as_bytes())
            .await
            .unwrap();
        line.clear();
        reader.read_line(&mut line).await.unwrap();
        let response = serde_json::from_str(&line).unwrap();
        serving.abort();
        response
    }

    fn property_result(response: Value) -> Value {
        assert!(response.get("error").is_none(), "{response}");
        assert_ne!(response["result"]["isError"], true, "{response}");
        serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    #[tokio::test]
    async fn properties_patch_undeclared_custom_value_through_registered_tools() {
        let (server, _tmp) = serve_seeded_vault().await;
        let before = property_result(
            property_tool(
                &server,
                "vault_get_properties",
                json!({"path": "notes/alpha.md"}),
            )
            .await,
        );
        let patched = property_result(
            property_tool(
                &server,
                "vault_patch_properties",
                json!({
                    "id": before["id"], "expected_revision": before["revision"],
                    "set": {"rating": {"type": "number", "value": 4.5}}
                }),
            )
            .await,
        );
        assert_eq!(patched["properties"]["rating"], 4.5);
        assert_ne!(patched["revision"], before["revision"]);
        let after = property_result(
            property_tool(&server, "vault_get_properties", json!({"id": before["id"]})).await,
        );
        assert_eq!(after["values"]["rating"], 4.5);
        assert_eq!(after["revision"], patched["revision"]);
        assert_eq!(after["path"], "notes/alpha.md");
    }

    fn property_error(response: Value) -> String {
        assert!(
            response.get("error").is_some() || response["result"]["isError"] == true,
            "expected a failed tool call: {response}"
        );
        response.to_string()
    }

    #[tokio::test]
    async fn properties_typed_patch_and_clear_preserve_native_dates_comments_and_body() {
        let (server, tmp) = serve_seeded_vault().await;
        let path = tmp.path().join("vault/notes/alpha.md");
        let body = "\n# Original body\n\n- Keep **formatting** and [[Beta]].\n";
        std::fs::write(
            &path,
            format!(
                "+++\nid = \"0190f8a0-0000-7000-8000-0000000000a1\"\n\
             title = \"Alpha\"\n\
             created_at = 2026-10-24T00:00:00Z\n\
             updated_at = 2026-10-24T00:00:00Z\n# Keep this comment\n\
             retained = \"verbatim\" # and this inline comment\n\
             existing_date = 2024-02-29\nremove_me = \"old\"\n+++\n{body}"
            ),
        )
        .unwrap();
        let before = property_result(
            property_tool(
                &server,
                "vault_get_properties",
                json!({"path": "notes/alpha.md"}),
            )
            .await,
        );
        let patched = property_result(property_tool(
            &server, "vault_patch_properties", json!({
                "path": "notes/alpha.md", "expected_revision": before["revision"],
                "set": {
                    "text_value": {"type": "text", "value": "hello"},
                    "integer_value": {"type": "number", "value": 9223372036854775807_i64},
                    "negative_value": {"type": "number", "value": -9223372036854775808_i64},
                    "bool_value": {"type": "bool", "value": false},
                    "date_value": {"type": "date", "value": "2028-02-29"},
                    "datetime_value": {"type": "datetime", "value": "2026-10-24T12:34:56Z"},
                    "local_datetime": {"type": "datetime", "value": "2026-10-24T12:34:56"},
                    "selection": {"type": "select", "value": "reading"},
                    "phase": {"type": "status", "value": "Filed"},
                    "stars": {"type": "rating", "value": 7},
                    "selections": {"type": "multi_select", "value": ["one", "two"]},
                    "url_value": {"type": "url", "value": "https://example.com/a"},
                    "relation_one": {"type": "relation", "value": "[[Beta]]"},
                    "relation_many": {"type": "relation", "value": ["[[Beta]]"]},
                    "relation_empty": {"type": "relation", "value": []},
                    "array_value": {"type": "array", "value": ["text", 2, true, {"x": [3]}]},
                    "object_value": {"type": "object", "value": {"nested": {"n": 1.5}, "empty": []}}
                },
                "clear": ["remove_me"]
            }),
        ).await);
        let values = &patched["properties"];
        assert_eq!(values["text_value"], "hello");
        assert_eq!(values["integer_value"], json!(9223372036854775807_i64));
        assert_eq!(values["negative_value"], json!(-9223372036854775808_i64));
        assert_eq!(values["bool_value"], false);
        assert_eq!(values["selection"], "reading");
        assert_eq!(values["phase"], "Filed");
        assert_eq!(values["stars"], 7);
        assert_eq!(values["selections"], json!(["one", "two"]));
        assert_eq!(values["url_value"], "https://example.com/a");
        assert_eq!(values["relation_one"], "[[Beta]]");
        assert_eq!(values["relation_many"], json!(["[[Beta]]"]));
        assert_eq!(values["relation_empty"], json!([]));
        assert_eq!(values["array_value"], json!(["text", 2, true, {"x": [3]}]));
        assert_eq!(
            values["object_value"],
            json!({"nested": {"n": 1.5}, "empty": []})
        );
        assert!(values.get("remove_me").is_none());
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(
            raw.contains(
                "# Keep this comment\nretained = \"verbatim\" # and this inline comment\n"
            )
        );
        let (frontmatter, actual_body) = raw
            .strip_prefix("+++\n")
            .unwrap()
            .split_once("+++\n")
            .unwrap();
        assert_eq!(actual_body, body);
        let frontmatter: toml::Table = toml::from_str(frontmatter).unwrap();
        for (key, expected) in [
            ("existing_date", "2024-02-29"),
            ("date_value", "2028-02-29"),
            ("datetime_value", "2026-10-24T12:34:56Z"),
            ("local_datetime", "2026-10-24T12:34:56"),
        ] {
            assert_eq!(
                frontmatter[key].as_datetime().unwrap().to_string(),
                expected
            );
        }
        let after = property_result(
            property_tool(&server, "vault_get_properties", json!({"id": before["id"]})).await,
        );
        assert_eq!(after["revision"], patched["revision"]);
        assert_eq!(after["values"]["existing_date"], "2024-02-29");
        assert_eq!(after["values"]["datetime_value"], "2026-10-24T12:34:56Z");
        let cleared = property_result(
            property_tool(
                &server,
                "vault_patch_properties",
                json!({
                    "id": before["id"], "expected_revision": after["revision"],
                    "clear": ["text_value", "relation_many"]
                }),
            )
            .await,
        );
        assert!(cleared["properties"].get("text_value").is_none());
        assert!(cleared["properties"].get("relation_many").is_none());
        assert_eq!(cleared["properties"]["existing_date"], "2024-02-29");
    }

    #[tokio::test]
    async fn properties_preserve_reserved_fields_and_reject_stale_revisions() {
        let (server, tmp) = serve_seeded_vault().await;
        let before = property_result(
            property_tool(
                &server,
                "vault_get_properties",
                json!({"path": "notes/alpha.md"}),
            )
            .await,
        );
        let path = tmp.path().join("vault/notes/alpha.md");
        let original = std::fs::read(&path).unwrap();
        for key in [
            "id",
            "title",
            "type",
            "project",
            "tags",
            "aliases",
            "created_at",
            "updated_at",
            "encryption",
            "conversation",
        ] {
            for patch in [
                json!({"set": {(key): {"type": "text", "value": "forbidden"}}}),
                json!({"clear": [key]}),
            ] {
                let mut args = json!({"id": before["id"], "expected_revision": before["revision"]});
                args.as_object_mut()
                    .unwrap()
                    .extend(patch.as_object().unwrap().clone());
                let error =
                    property_error(property_tool(&server, "vault_patch_properties", args).await);
                assert!(error.contains("system frontmatter key"), "{error}");
                assert_eq!(std::fs::read(&path).unwrap(), original);
            }
        }
        let committed = property_result(
            property_tool(
                &server,
                "vault_patch_properties",
                json!({
                    "id": before["id"], "expected_revision": before["revision"],
                    "set": {"custom": {"type": "text", "value": "committed"}}
                }),
            )
            .await,
        );
        let stale = property_error(
            property_tool(
                &server,
                "vault_patch_properties",
                json!({
                    "path": "notes/alpha.md", "expected_revision": before["revision"],
                    "set": {"custom": {"type": "text", "value": "lost update"}}
                }),
            )
            .await,
        );
        assert!(stale.contains("409"), "{stale}");
        let after = property_result(
            property_tool(&server, "vault_get_properties", json!({"id": before["id"]})).await,
        );
        assert_eq!(after["revision"], committed["revision"]);
        assert_eq!(after["values"]["custom"], "committed");
    }

    #[tokio::test]
    async fn properties_reject_consumer_invalid_shapes_without_mutation() {
        let (server, tmp) = serve_seeded_vault().await;
        let before = property_result(
            property_tool(
                &server,
                "vault_get_properties",
                json!({"path": "notes/alpha.md"}),
            )
            .await,
        );
        let path = tmp.path().join("vault/notes/alpha.md");
        let original = std::fs::read(&path).unwrap();
        for selector in [
            json!({}),
            json!({"id": before["id"], "path": "notes/alpha.md"}),
            json!({"id": "../alpha"}),
        ] {
            property_error(property_tool(&server, "vault_get_properties", selector.clone()).await);
            let mut args = selector;
            args["expected_revision"] = before["revision"].clone();
            args["set"] = json!({"x": {"type": "text", "value": "x"}});
            property_error(property_tool(&server, "vault_patch_properties", args).await);
        }
        for patch in [
            json!({}),
            json!({"set": {}, "clear": []}),
            json!({"set": {"x": {"type": "text", "value": "x"}}, "clear": ["x"]}),
            json!({"set": {"x": {"type": "text", "value": 1}}}),
            json!({"set": {"x": {"type": "number", "value": "1"}}}),
            json!({"set": {"x": {"type": "bool", "value": "false"}}}),
            json!({"set": {"x": {"type": "date", "value": "2026-02-30"}}}),
            json!({"set": {"x": {"type": "date", "value": "2026-10-24T12:00:00Z"}}}),
            json!({"set": {"x": {"type": "datetime", "value": "2026-10-24"}}}),
            json!({"set": {"x": {"type": "datetime", "value": "12:00:00"}}}),
            json!({"set": {"x": {"type": "datetime", "value": "not a datetime"}}}),
            json!({"set": {"x": {"type": "select", "value": ["one"]}}}),
            json!({"set": {"x": {"type": "status", "value": {"value":"Filed", "group":"complete"}}}}),
            json!({"set": {"x": {"type": "rating", "value": 11}}}),
            json!({"set": {"x": {"type": "multi_select", "value": ["one", 2]}}}),
            json!({"set": {"x": {"type": "url", "value": false}}}),
            json!({"set": {"x": {"type": "relation", "value": [2]}}}),
            json!({"set": {"x": {"type": "array", "value": {"x": 2}}}}),
            json!({"set": {"x": {"type": "object", "value": []}}}),
            json!({"set": {"x": {"type": "array", "value": [{"deep": [null]}]}}}),
            json!({"set": {"x": {"type": "object", "value": {"deep": null}}}}),
            json!({"set": {"x": {"type": "number", "value": 9223372036854775808_u64}}}),
            json!({"set": {"x": {"type": "object", "value": {"deep": [18446744073709551615_u64]}}}}),
            json!({"set": {"x": {"type": "text", "value": null}}}),
            json!({"set": {"x": {"type": "text"}}}),
            json!({"set": {"x": {"type": "unknown", "value": "x"}}}),
            json!({"set": {"x": {"type": "text", "value": "x", "ignored": true}}}),
            json!({"set": {"x": {"type": "text", "value": "x"}}, "expected_revision": ""}),
            json!({"clear": [null]}),
        ] {
            let mut args = json!({"id": before["id"], "expected_revision": before["revision"]});
            args.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            property_error(property_tool(&server, "vault_patch_properties", args).await);
            assert_eq!(std::fs::read(&path).unwrap(), original, "{patch}");
        }
        property_error(
            property_tool(
                &server,
                "vault_patch_properties",
                json!({
                    "id": before["id"], "set": {"x": {"type": "text", "value": "x"}}
                }),
            )
            .await,
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }

    #[tokio::test]
    async fn properties_expose_base_conflicts_without_restricting_custom_writes() {
        let (server, _tmp) = serve_seeded_vault().await;
        for (slug, property_type) in [("first", "text"), ("second", "number")] {
            server
                .client
                .post_json(
                    "/api/vault/bases",
                    &json!({
                        "slug": slug, "definition": {
                            "name": slug,
                            "properties": [{"key": "rating", "definition": {"type": property_type}}],
                            "views": [{"name": "All", "layout": "table"}]
                        }
                    }),
                )
                .await
                .unwrap();
        }
        let before = property_result(
            property_tool(
                &server,
                "vault_get_properties",
                json!({"path": "notes/alpha.md"}),
            )
            .await,
        );
        assert_eq!(before["matching_bases"].as_array().unwrap().len(), 2);
        let rating = before["properties"]
            .as_array()
            .unwrap()
            .iter()
            .find(|property| property["key"] == "rating")
            .unwrap();
        assert_eq!(rating["compatibility"], "conflict");
        assert_eq!(rating["blockers"], json!(["schema_conflict"]));
        assert_eq!(rating["declarations"].as_array().unwrap().len(), 2);
        let patched = property_result(
            property_tool(
                &server,
                "vault_patch_properties",
                json!({
                    "id": before["id"], "expected_revision": before["revision"],
                    "set": {"rating": {"type": "number", "value": 5}}
                }),
            )
            .await,
        );
        assert_eq!(patched["properties"]["rating"], 5);
    }

    #[tokio::test]
    async fn properties_get_rejects_a_page_changed_between_its_two_api_reads() {
        let (_server, tmp, state) = serve_seeded_vault_with_state().await;
        let path = tmp.path().join("vault/notes/alpha.md");
        let changed = std::fs::read_to_string(&path).unwrap() + "\nConcurrent edit.\n";
        let app = clep_api::build_router(
            state,
            1024 * 1024,
            clep_api::api::archive::ArchiveViewConfig::default(),
            true,
            None,
        )
        .layer(axum::middleware::from_fn(
            move |request: axum::extract::Request, next: axum::middleware::Next| {
                let path = path.clone();
                let changed = changed.clone();
                async move {
                    if request.uri().path().ends_with("/properties") {
                        std::fs::write(path, changed).unwrap();
                    }
                    next.run(request).await
                }
            },
        ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let serving = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let server = VaultMcpServer::new(Arc::new(
            ApiClient::new(format!("http://{address}"), None).unwrap(),
        ));
        let error = property_error(
            property_tool(
                &server,
                "vault_get_properties",
                json!({"path": "notes/alpha.md"}),
            )
            .await,
        );
        assert!(error.contains("409"), "{error}");
        serving.abort();
    }

    /// Declare `slug` through a PROJECT page so ordinary pages may name it.
    async fn seed_project(server: &VaultMcpServer, slug: &str) {
        server
            .client
            .post_json(
                &format!("/api/vault/pages/projects/{slug}/{slug}.md"),
                &json!({ "title": slug, "kind": "PROJECT", "project": slug }),
            )
            .await
            .expect("project page should be created");
    }

    async fn seed_structured_search_pages(server: &VaultMcpServer) {
        seed_project(server, "atlas").await;
        seed_project(server, "cellar").await;
        for (path, page) in [
            (
                "/api/vault/pages/notes/gamma.md",
                json!({
                    "title": "Gamma",
                    "kind": "NOTE",
                    "tags": ["research", "beer"],
                    "project": "atlas",
                    "body": "gamma tasting notes"
                }),
            ),
            (
                "/api/vault/pages/quotes/delta.md",
                json!({
                    "title": "Delta",
                    "kind": "QUOTE",
                    "tags": ["archive", "wine"],
                    "project": "cellar",
                    "body": "delta tasting notes"
                }),
            ),
        ] {
            server
                .client
                .post_json(path, &page)
                .await
                .expect("structured search page should be created");
        }
    }

    fn sorted_search_paths(value: &Value) -> Vec<String> {
        let mut paths = value
            .as_array()
            .expect("search returns an array")
            .iter()
            .map(|hit| hit["path"].as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        paths.sort_unstable();
        paths
    }

    #[tokio::test]
    async fn search_finds_seeded_content() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_search(Parameters(SearchParams {
                    query: "zanzibar".to_string(),
                    limit: None,
                }))
                .await,
        );
        let hits = value.as_array().expect("search returns an array");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["path"], "notes/alpha.md");
    }

    #[tokio::test]
    async fn search_uses_structured_field_semantics() {
        let (server, _tmp) = serve_seeded_vault().await;
        seed_structured_search_pages(&server).await;
        let value = parse(
            server
                .vault_search(Parameters(SearchParams {
                    query: "kind:note tag:research".to_string(),
                    limit: None,
                }))
                .await,
        );

        assert_eq!(sorted_search_paths(&value), vec!["notes/gamma.md"]);
    }

    #[tokio::test]
    async fn search_grouped_boolean_syntax_matches_http() {
        let (server, _tmp) = serve_seeded_vault().await;
        seed_structured_search_pages(&server).await;
        let query = "(tag:research | tag:archive) tasting";
        let http_value = server
            .client
            .get_json("/api/vault/index/search", &[("q", query.to_string())])
            .await
            .expect("HTTP search should succeed");
        let mcp_value = parse(
            server
                .vault_search(Parameters(SearchParams {
                    query: query.to_string(),
                    limit: None,
                }))
                .await,
        );

        let expected = vec!["notes/gamma.md".to_string(), "quotes/delta.md".to_string()];
        assert_eq!(sorted_search_paths(&http_value), expected);
        assert_eq!(
            sorted_search_paths(&mcp_value),
            sorted_search_paths(&http_value)
        );
    }

    #[tokio::test]
    async fn search_invalid_syntax_returns_the_parser_error() {
        let (server, _tmp) = serve_seeded_vault().await;
        let error = server
            .vault_search(Parameters(SearchParams {
                query: "knd:note".to_string(),
                limit: None,
            }))
            .await
            .expect_err("invalid search syntax must fail");

        assert!(
            error.contains("unknown search field 'knd' at column 1"),
            "{error}"
        );
        assert!(!error.contains("[]"), "{error}");
    }

    #[tokio::test]
    async fn get_page_returns_meta_and_body() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_get_page(Parameters(GetPageParams {
                    path: Some("notes/alpha.md".to_string()),
                    id: None,
                }))
                .await,
        );
        assert_eq!(value["meta"]["title"], "Alpha");
        assert_eq!(value["kind"], "NOTE");
        assert!(value["body"].as_str().unwrap().contains("zanzibar"));
    }

    #[tokio::test]
    async fn get_page_by_id_resolves() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_get_page(Parameters(GetPageParams {
                    path: None,
                    id: Some("0190f8a0-0000-7000-8000-0000000000b2".to_string()),
                }))
                .await,
        );
        assert_eq!(value["meta"]["title"], "Beta");
    }

    #[tokio::test]
    async fn get_page_requires_exactly_one_address() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_get_page(Parameters(GetPageParams {
                path: None,
                id: None,
            }))
            .await
            .expect_err("no address should be rejected");
        assert!(err.contains("exactly one"));
    }

    #[tokio::test]
    async fn get_missing_page_carries_search_hint() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_get_page(Parameters(GetPageParams {
                path: Some("notes/nope.md".to_string()),
                id: None,
            }))
            .await
            .expect_err("missing page should error");
        assert!(err.contains("404"), "unexpected error: {err}");
        assert!(err.contains("vault_search"), "missing hint: {err}");
    }

    #[tokio::test]
    async fn list_pages_paginates() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_list_pages(Parameters(ListPagesParams {
                    limit: Some(1),
                    offset: Some(0),
                    kind: None,
                    tag: None,
                    project: None,
                }))
                .await,
        );
        assert_eq!(value["items"].as_array().unwrap().len(), 1);
        assert_eq!(value["total"], 2);
    }

    #[tokio::test]
    async fn tree_lists_the_notes_folder() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_tree(Parameters(TreeParams { path: None }))
                .await,
        );
        let rendered = value.to_string();
        assert!(
            rendered.contains("notes"),
            "tree missing notes/: {rendered}"
        );
    }

    #[tokio::test]
    async fn backlinks_of_beta_include_alpha() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_links(Parameters(LinksParams {
                    path: "notes/beta.md".to_string(),
                    direction: LinkDirection::Backlinks,
                }))
                .await,
        );
        let rendered = value.to_string();
        assert!(
            rendered.contains("notes/alpha.md"),
            "backlinks missing alpha: {rendered}"
        );
    }

    #[tokio::test]
    async fn tags_report_the_seeded_vocabulary() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(server.vault_tags().await);
        let tags = value.as_array().unwrap();
        assert!(
            tags.iter()
                .any(|t| t["tag"] == "testing" && t["count"] == 2),
            "expected 'testing' tag with count 2: {value}"
        );
    }

    #[tokio::test]
    async fn tags_include_computed_classifications() {
        let (server, _tmp) = serve_seeded_vault().await;
        let mut params = create_params("Computed classification");
        params.kind = Some("JOURNAL".to_string());
        params.tags = Some(vec!["journal".to_string(), "research".to_string()]);
        parse(server.vault_create_page(Parameters(params)).await);

        let value = parse(server.vault_tags().await);
        let journal = value
            .as_array()
            .unwrap()
            .iter()
            .find(|tag| tag["tag"] == "journal")
            .expect("vault_tags should include the computed JOURNAL classification");

        assert_eq!(journal["count"], 1, "the effective tag is counted once");
        assert_eq!(
            journal["computed_count"], 1,
            "vault_tags must preserve computed provenance"
        );
    }

    fn create_params(title: &str) -> CreatePageParams {
        CreatePageParams {
            title: title.to_string(),
            kind: None,
            folder: None,
            body: None,
            tags: None,
            aliases: None,
            project: None,
        }
    }

    #[tokio::test]
    async fn create_page_defaults_to_the_notes_folder() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_create_page(Parameters(CreatePageParams {
                    body: Some("fresh body".to_string()),
                    tags: Some(vec!["testing".to_string()]),
                    ..create_params("Fresh Note")
                }))
                .await,
        );
        let path = value["path"].as_str().unwrap();
        assert!(path.starts_with("notes/"), "unexpected path: {path}");
        let filename = path.rsplit('/').next().unwrap();
        assert!(
            clep_api::vault::path::is_canonical_page_filename(filename),
            "filename not canonical: {filename}"
        );
        assert_eq!(value["meta"]["title"], "Fresh Note");
        assert_eq!(value["body"], "fresh body");

        // The created page is immediately readable back through the API.
        let read = parse(
            server
                .vault_get_page(Parameters(GetPageParams {
                    path: Some(path.to_string()),
                    id: None,
                }))
                .await,
        );
        assert_eq!(read["meta"]["title"], "Fresh Note");
    }

    #[tokio::test]
    async fn create_page_with_kind_files_under_canonical_folder_and_declares_it() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_create_page(Parameters(CreatePageParams {
                    kind: Some("quote".to_string()),
                    body: Some("wise words".to_string()),
                    ..create_params("A Quote")
                }))
                .await,
        );
        assert!(
            value["path"].as_str().unwrap().starts_with("quotes/"),
            "unexpected path: {}",
            value["path"]
        );
        assert_eq!(value["kind"], "QUOTE");
        // Declared via assign, not inferred from the folder.
        assert_eq!(value["inferred"], false);
    }

    #[tokio::test]
    async fn create_page_with_project_files_under_the_project_subfolder() {
        let (server, _tmp) = serve_seeded_vault().await;
        seed_project(&server, "skunkworks").await;
        let value = parse(
            server
                .vault_create_page(Parameters(CreatePageParams {
                    project: Some("skunkworks".to_string()),
                    ..create_params("Project Note")
                }))
                .await,
        );
        assert_eq!(value["project"], "skunkworks");
        assert!(
            value["path"]
                .as_str()
                .unwrap()
                .starts_with("notes/skunkworks/"),
            "project pages live under <kind-folder>/<project>: {}",
            value["path"]
        );
    }

    #[tokio::test]
    async fn create_page_folder_must_sit_under_a_declared_kinds_canonical_folder() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_create_page(Parameters(CreatePageParams {
                kind: Some("quote".to_string()),
                folder: Some("drafts".to_string()),
                ..create_params("Misfiled Quote")
            }))
            .await
            .expect_err("conflicting folder should be rejected");
        assert!(err.contains("quotes"), "{err}");

        let value = parse(
            server
                .vault_create_page(Parameters(CreatePageParams {
                    kind: Some("quote".to_string()),
                    folder: Some("quotes/stoics".to_string()),
                    ..create_params("Filed Quote")
                }))
                .await,
        );
        assert!(
            value["path"]
                .as_str()
                .unwrap()
                .starts_with("quotes/stoics/"),
            "subfolder beneath the canonical folder is allowed: {}",
            value["path"]
        );
        assert_eq!(value["kind"], "QUOTE");
        assert_eq!(value["inferred"], false);
    }

    #[tokio::test]
    async fn create_page_rejects_folder_combined_with_project() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_create_page(Parameters(CreatePageParams {
                project: Some("skunkworks".to_string()),
                folder: Some("drafts".to_string()),
                ..create_params("X")
            }))
            .await
            .expect_err("folder+project should be rejected");
        assert!(err.contains("notes/skunkworks"), "{err}");
    }

    #[tokio::test]
    async fn stale_revision_is_rejected_instead_of_overwriting() {
        let (server, _tmp) = serve_seeded_vault().await;
        // A reader captures the page revision...
        let stale_page = server.fetch_page("notes/alpha.md").await.unwrap();
        let stale_revision =
            VaultMcpServer::page_field(&stale_page, "notes/alpha.md", "revision").unwrap();
        // ...then another writer changes the page...
        server
            .vault_update_page(Parameters(UpdatePageParams {
                path: "notes/alpha.md".to_string(),
                title: None,
                tags: None,
                aliases: None,
                body: Some("rewritten by someone else\n".to_string()),
            }))
            .await
            .unwrap();
        // ...so a write carrying the stale revision must 409, not clobber.
        let err = server
            .client
            .put_json(
                &pages_url("notes/alpha.md"),
                &serde_json::json!({
                    "body": "based on a stale read",
                    "expected_revision": stale_revision,
                }),
            )
            .await
            .expect_err("stale revision should conflict");
        assert!(err.is_conflict(), "expected 409, got: {err}");

        let current = server.fetch_page("notes/alpha.md").await.unwrap();
        let body = VaultMcpServer::page_field(&current, "notes/alpha.md", "body").unwrap();
        assert_eq!(body, "rewritten by someone else\n", "no lost update");
    }

    #[tokio::test]
    async fn list_pages_filters_by_tag_kind_and_project() {
        let (server, _tmp) = serve_seeded_vault().await;
        seed_project(&server, "skunkworks").await;
        server
            .vault_create_page(Parameters(CreatePageParams {
                kind: Some("quote".to_string()),
                project: None,
                ..create_params("Filter Target")
            }))
            .await
            .unwrap();
        server
            .vault_create_page(Parameters(CreatePageParams {
                kind: Some("recipe".to_string()),
                body: Some("INGREDIENTS\n\nSTEPS\n\nNOTES\n".to_string()),
                ..create_params("Recipe Filter Target")
            }))
            .await
            .unwrap();
        server
            .vault_create_page(Parameters(CreatePageParams {
                project: Some("skunkworks".to_string()),
                ..create_params("Project Page")
            }))
            .await
            .unwrap();

        let by_tag = parse(
            server
                .vault_list_pages(Parameters(ListPagesParams {
                    limit: None,
                    offset: None,
                    kind: None,
                    tag: Some("testing".to_string()),
                    project: None,
                }))
                .await,
        );
        assert_eq!(by_tag["total"], 2, "alpha and beta carry 'testing'");

        let by_kind = parse(
            server
                .vault_list_pages(Parameters(ListPagesParams {
                    limit: None,
                    offset: None,
                    kind: Some("quote".to_string()),
                    tag: None,
                    project: None,
                }))
                .await,
        );
        assert_eq!(by_kind["total"], 1);
        assert_eq!(by_kind["items"][0]["title"], "Filter Target");

        let by_recipe = parse(
            server
                .vault_list_pages(Parameters(ListPagesParams {
                    limit: None,
                    offset: None,
                    kind: Some("recipe".to_string()),
                    tag: None,
                    project: None,
                }))
                .await,
        );
        assert_eq!(by_recipe["total"], 1);
        assert_eq!(by_recipe["items"][0]["title"], "Recipe Filter Target");

        let by_project = parse(
            server
                .vault_list_pages(Parameters(ListPagesParams {
                    limit: None,
                    offset: None,
                    kind: None,
                    tag: None,
                    project: Some("skunkworks".to_string()),
                }))
                .await,
        );
        // The PROJECT page declares the slug, so it carries the value too.
        assert_eq!(by_project["total"], 2);
        assert!(
            by_project["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["title"] == "Project Page"),
            "{by_project}"
        );

        let err = server
            .vault_list_pages(Parameters(ListPagesParams {
                limit: None,
                offset: None,
                kind: Some("banana".to_string()),
                tag: None,
                project: None,
            }))
            .await
            .expect_err("unknown kind filter should be rejected");
        assert!(err.contains("RECIPE"), "should list valid kinds: {err}");
    }

    #[test]
    fn resolve_create_folder_enforces_the_projection_contract() {
        // Free-form when nothing is declared.
        assert_eq!(resolve_create_folder(None, None, None).unwrap(), "notes");
        assert_eq!(
            resolve_create_folder(None, None, Some("scratch/inbox")).unwrap(),
            "scratch/inbox"
        );
        // Declared kind pins the top folder.
        assert_eq!(
            resolve_create_folder(Some(Kind::Quote), None, None).unwrap(),
            "quotes"
        );
        assert_eq!(
            resolve_create_folder(Some(Kind::Quote), None, Some("quotes/stoics")).unwrap(),
            "quotes/stoics"
        );
        assert!(resolve_create_folder(Some(Kind::Quote), None, Some("drafts")).is_err());
        // Declared project pins the whole path.
        assert_eq!(
            resolve_create_folder(None, Some("clep"), None).unwrap(),
            "notes/clep"
        );
        assert_eq!(
            resolve_create_folder(Some(Kind::Code), Some("clep"), None).unwrap(),
            "code/clep"
        );
        assert_eq!(
            resolve_create_folder(Some(Kind::Code), Some("clep"), Some("code/clep")).unwrap(),
            "code/clep"
        );
        assert!(resolve_create_folder(None, Some("clep"), Some("drafts")).is_err());
    }

    #[tokio::test]
    async fn create_page_accepts_recipe_and_uses_canonical_folder() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_create_page(Parameters(CreatePageParams {
                    kind: Some("recipe".to_string()),
                    body: Some("INGREDIENTS\n\nSTEPS\n\nNOTES\n".to_string()),
                    ..create_params("Soup")
                }))
                .await,
        );
        assert_eq!(value["kind"], "RECIPE");
        assert!(
            value["path"].as_str().unwrap().starts_with("recipes/"),
            "unexpected path: {}",
            value["path"]
        );
    }

    #[tokio::test]
    async fn create_page_rejects_unknown_kind_and_lists_the_vocabulary() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_create_page(Parameters(CreatePageParams {
                kind: Some("banana".to_string()),
                ..create_params("X")
            }))
            .await
            .expect_err("unknown kind should be rejected");
        assert!(err.contains("banana"), "{err}");
        assert!(err.contains("RECIPE"), "should list valid kinds: {err}");
    }

    #[tokio::test]
    async fn create_page_rejects_empty_title() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_create_page(Parameters(create_params("   ")))
            .await
            .expect_err("empty title should be rejected");
        assert!(err.contains("title"), "{err}");
    }

    #[tokio::test]
    async fn update_page_merges_only_the_provided_fields() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_update_page(Parameters(UpdatePageParams {
                    path: "notes/alpha.md".to_string(),
                    title: Some("Alpha Renamed".to_string()),
                    tags: None,
                    aliases: None,
                    body: None,
                }))
                .await,
        );
        assert_eq!(value["meta"]["title"], "Alpha Renamed");
        // Untouched fields survive.
        assert!(value["body"].as_str().unwrap().contains("zanzibar"));
        assert_eq!(value["meta"]["tags"][0], "testing");
    }

    #[tokio::test]
    async fn update_page_with_no_fields_is_rejected() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_update_page(Parameters(UpdatePageParams {
                path: "notes/alpha.md".to_string(),
                title: None,
                tags: None,
                aliases: None,
                body: None,
            }))
            .await
            .expect_err("empty update should be rejected");
        assert!(err.contains("nothing to update"), "{err}");
    }

    #[tokio::test]
    async fn edit_page_replaces_matched_text() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_edit_page(Parameters(EditPageParams {
                    path: "notes/alpha.md".to_string(),
                    old_string: "zanzibar content".to_string(),
                    new_string: "replaced content".to_string(),
                    replace_all: None,
                }))
                .await,
        );
        assert_eq!(value["replacements"], 1);

        let read = parse(
            server
                .vault_get_page(Parameters(GetPageParams {
                    path: Some("notes/alpha.md".to_string()),
                    id: None,
                }))
                .await,
        );
        let body = read["body"].as_str().unwrap();
        assert!(body.contains("replaced content"), "{body}");
        assert!(!body.contains("zanzibar"), "{body}");
    }

    #[tokio::test]
    async fn edit_page_missing_match_reports_reread_hint() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_edit_page(Parameters(EditPageParams {
                path: "notes/alpha.md".to_string(),
                old_string: "not in the page".to_string(),
                new_string: "x".to_string(),
                replace_all: None,
            }))
            .await
            .expect_err("missing match should error");
        assert!(err.contains("not found"), "{err}");
    }

    #[tokio::test]
    async fn append_page_appends_at_the_end() {
        let (server, _tmp) = serve_seeded_vault().await;
        parse(
            server
                .vault_append_page(Parameters(AppendPageParams {
                    path: "notes/beta.md".to_string(),
                    content: "- appended line".to_string(),
                    heading: None,
                }))
                .await,
        );
        let read = parse(
            server
                .vault_get_page(Parameters(GetPageParams {
                    path: Some("notes/beta.md".to_string()),
                    id: None,
                }))
                .await,
        );
        let body = read["body"].as_str().unwrap();
        assert!(body.ends_with("- appended line\n"), "{body:?}");
        assert!(body.contains("beta body."), "{body:?}");
    }

    #[tokio::test]
    async fn append_page_under_a_heading_extends_that_section() {
        let (server, _tmp) = serve_seeded_vault().await;
        server
            .vault_update_page(Parameters(UpdatePageParams {
                path: "notes/beta.md".to_string(),
                title: None,
                tags: None,
                aliases: None,
                body: Some("# Log\n\nfirst\n\n# Done\n\nshipped\n".to_string()),
            }))
            .await
            .unwrap();

        parse(
            server
                .vault_append_page(Parameters(AppendPageParams {
                    path: "notes/beta.md".to_string(),
                    content: "second".to_string(),
                    heading: Some("Log".to_string()),
                }))
                .await,
        );
        let read = parse(
            server
                .vault_get_page(Parameters(GetPageParams {
                    path: Some("notes/beta.md".to_string()),
                    id: None,
                }))
                .await,
        );
        let body = read["body"].as_str().unwrap();
        let log_section = body.split("# Done").next().unwrap();
        assert!(log_section.contains("second"), "{body:?}");
    }

    #[tokio::test]
    async fn journal_capture_writes_todays_page() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_journal_capture(Parameters(JournalCaptureParams {
                    content: "- captured thought".to_string(),
                }))
                .await,
        );
        let path = value["path"].as_str().unwrap();
        assert!(path.starts_with("journals/"), "unexpected path: {path}");
        assert!(value["body"].as_str().unwrap().contains("captured thought"));

        // A second capture appends rather than replacing.
        let value = parse(
            server
                .vault_journal_capture(Parameters(JournalCaptureParams {
                    content: "- another thought".to_string(),
                }))
                .await,
        );
        let body = value["body"].as_str().unwrap();
        assert!(body.contains("captured thought"), "{body:?}");
        assert!(body.contains("another thought"), "{body:?}");
    }

    #[tokio::test]
    async fn ai_journal_capture_posts_to_the_ai_endpoint() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_ai_journal_capture(Parameters(AiJournalCaptureParams {
                    content: "captured thought".to_string(),
                    author: Some("claude-code".to_string()),
                }))
                .await,
        );
        let path = value["path"].as_str().unwrap();
        assert!(path.starts_with("ai-journals/"), "unexpected path: {path}");
        let body = value["body"].as_str().unwrap();
        assert!(body.contains("captured thought"), "{body:?}");
        assert!(body.contains("[claude-code]"), "{body:?}");

        // A second capture appends rather than replacing.
        let value = parse(
            server
                .vault_ai_journal_capture(Parameters(AiJournalCaptureParams {
                    content: "another thought".to_string(),
                    author: Some("claude-code".to_string()),
                }))
                .await,
        );
        let body = value["body"].as_str().unwrap();
        assert!(body.contains("captured thought"), "{body:?}");
        assert!(body.contains("another thought"), "{body:?}");
    }

    #[tokio::test]
    async fn assign_single_page_declares_kind_and_relocates() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_assign(Parameters(AssignParams {
                    paths: vec!["notes/alpha.md".to_string()],
                    kind: Some("quote".to_string()),
                    project: None,
                    clear_project: None,
                }))
                .await,
        );
        assert_eq!(value["kind"], "QUOTE");
        assert_eq!(value["inferred"], false);
        assert!(
            value["path"].as_str().unwrap().starts_with("quotes/"),
            "assign should relocate to the canonical folder: {}",
            value["path"]
        );
    }

    #[tokio::test]
    async fn assign_bulk_returns_one_atomic_success() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_assign(Parameters(AssignParams {
                    paths: vec!["notes/alpha.md".to_string(), "notes/beta.md".to_string()],
                    kind: Some("TODO".to_string()),
                    project: None,
                    clear_project: None,
                }))
                .await,
        );
        assert_eq!(value["moved"].as_array().unwrap().len(), 2);
        assert_eq!(value["unchanged"], serde_json::json!([]));
        assert!(
            value.get("failed").is_none(),
            "atomic bulk success must not expose per-path failures"
        );
    }

    #[tokio::test]
    async fn assign_requires_something_to_assign() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_assign(Parameters(AssignParams {
                paths: vec!["notes/alpha.md".to_string()],
                kind: None,
                project: None,
                clear_project: None,
            }))
            .await
            .expect_err("no-op assign should be rejected");
        assert!(err.contains("nothing to assign"), "{err}");
    }

    #[tokio::test]
    async fn assign_accepts_recipe() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_assign(Parameters(AssignParams {
                    paths: vec!["notes/alpha.md".to_string()],
                    kind: Some("recipe".to_string()),
                    project: None,
                    clear_project: None,
                }))
                .await,
        );
        assert_eq!(value["kind"], "RECIPE");
        assert!(
            value["path"].as_str().unwrap().starts_with("recipes/"),
            "assign should relocate to the canonical folder: {}",
            value["path"]
        );
    }

    #[tokio::test]
    async fn move_page_relocates_to_the_destination() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_move_page(Parameters(MovePageParams {
                    path: "notes/beta.md".to_string(),
                    destination: "notes/renamed-beta.md".to_string(),
                }))
                .await,
        );
        assert_eq!(value["path"], "notes/renamed-beta.md");

        let err = server
            .vault_get_page(Parameters(GetPageParams {
                path: Some("notes/beta.md".to_string()),
                id: None,
            }))
            .await
            .expect_err("old path should be gone");
        assert!(err.contains("404"), "{err}");
    }

    #[tokio::test]
    async fn folder_create_then_move_then_delete() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_folder(Parameters(FolderParams {
                    action: FolderAction::Create,
                    path: "scratch".to_string(),
                    destination: None,
                    recursive: None,
                }))
                .await,
        );
        assert_eq!(value["path"], "scratch");

        let value = parse(
            server
                .vault_folder(Parameters(FolderParams {
                    action: FolderAction::Move,
                    path: "scratch".to_string(),
                    destination: Some("scratch2".to_string()),
                    recursive: None,
                }))
                .await,
        );
        assert_eq!(value["destination"], "scratch2");

        let value = parse(
            server
                .vault_folder(Parameters(FolderParams {
                    action: FolderAction::Delete,
                    path: "scratch2".to_string(),
                    destination: None,
                    recursive: None,
                }))
                .await,
        );
        assert_eq!(value["deleted"], "scratch2");
    }

    #[tokio::test]
    async fn folder_move_requires_a_destination() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_folder(Parameters(FolderParams {
                action: FolderAction::Move,
                path: "notes".to_string(),
                destination: None,
                recursive: None,
            }))
            .await
            .expect_err("move without destination should be rejected");
        assert!(err.contains("destination"), "{err}");
    }

    #[tokio::test]
    async fn folder_delete_of_nonempty_folder_needs_recursive() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_folder(Parameters(FolderParams {
                action: FolderAction::Delete,
                path: "notes".to_string(),
                destination: None,
                recursive: None,
            }))
            .await
            .expect_err("non-empty folder delete without recursive should fail");
        assert!(err.contains("409"), "{err}");
    }

    #[tokio::test]
    async fn mcp_rubbish_archive_list_detail_restore_and_purge_succeed() {
        let (server, _tmp) = serve_seeded_vault().await;
        let archived = parse(
            server
                .vault_archive_page(Parameters(ArchivePageParams {
                    path: "notes/alpha.md".to_string(),
                }))
                .await,
        );
        let item_id = archived["item_id"].as_str().unwrap();
        assert_eq!(archived["original_path"], "notes/alpha.md");
        assert_eq!(archived["page_id"], "0190f8a0-0000-7000-8000-0000000000a1");

        let listed = parse(server.vault_list_rubbish().await);
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0]["status"], "valid");
        assert_eq!(listed[0]["item"]["item_id"], item_id);

        let detail = parse(
            server
                .vault_get_rubbish_item(Parameters(RubbishItemParams {
                    item_id: item_id.to_string(),
                }))
                .await,
        );
        assert_eq!(detail["item"]["original_path"], "notes/alpha.md");
        assert_eq!(detail["preview"]["read_only"], true);
        assert!(
            detail["preview"]["body"]
                .as_str()
                .unwrap()
                .contains("zanzibar content")
        );

        let restored = parse(
            server
                .vault_restore_page(Parameters(RubbishItemParams {
                    item_id: item_id.to_string(),
                }))
                .await,
        );
        assert_eq!(restored["path"], "notes/alpha.md");
        assert!(
            parse(server.vault_list_rubbish().await)
                .as_array()
                .unwrap()
                .is_empty()
        );

        let archived_again = parse(
            server
                .vault_archive_page(Parameters(ArchivePageParams {
                    path: "notes/alpha.md".to_string(),
                }))
                .await,
        );
        let purge_id = archived_again["item_id"].as_str().unwrap();
        let purged = parse(
            server
                .vault_purge_page(Parameters(RubbishItemParams {
                    item_id: purge_id.to_string(),
                }))
                .await,
        );
        assert_eq!(purged["item_id"], purge_id);
        assert_eq!(purged["original_path"], "notes/alpha.md");
        let error = server
            .vault_get_rubbish_item(Parameters(RubbishItemParams {
                item_id: purge_id.to_string(),
            }))
            .await
            .expect_err("purged item must be permanently unavailable");
        assert!(error.contains("rubbish item not found"), "{error}");
        assert!(
            !error.contains("vault_search"),
            "rubbish errors must not carry page lookup advice: {error}"
        );
    }

    #[tokio::test]
    async fn mcp_rubbish_errors_preserve_archive_and_item_identity_failures() {
        let (server, _tmp) = serve_seeded_vault().await;
        let archive_error = server
            .vault_archive_page(Parameters(ArchivePageParams {
                path: "notes/missing.md".to_string(),
            }))
            .await
            .expect_err("missing active page should not archive");
        assert!(archive_error.contains("page not found: notes/missing.md"));

        let malformed_error = server
            .vault_get_rubbish_item(Parameters(RubbishItemParams {
                item_id: "not-a-uuid".to_string(),
            }))
            .await
            .expect_err("malformed item UUID should be rejected");
        assert!(malformed_error.contains("invalid rubbish item ID"));

        let missing_item = "0190f8a0-0000-7000-8000-0000000000ff";
        for error in [
            server
                .vault_restore_page(Parameters(RubbishItemParams {
                    item_id: missing_item.to_string(),
                }))
                .await
                .expect_err("missing item should not restore"),
            server
                .vault_purge_page(Parameters(RubbishItemParams {
                    item_id: missing_item.to_string(),
                }))
                .await
                .expect_err("missing item should not purge"),
        ] {
            assert!(error.contains("rubbish item not found"), "{error}");
            assert!(!error.contains("vault_search"), "{error}");
        }
    }

    #[tokio::test]
    async fn mcp_rubbish_rejects_dot_segments_and_reserved_item_ids_without_purging() {
        for malicious_item_id in ["../rubbish", "?purge=true#fragment"] {
            let (server, _tmp) = serve_seeded_vault().await;
            for path in ["notes/alpha.md", "notes/beta.md"] {
                parse(
                    server
                        .vault_archive_page(Parameters(ArchivePageParams {
                            path: path.to_string(),
                        }))
                        .await,
                );
            }

            let errors = [
                server
                    .vault_purge_page(Parameters(RubbishItemParams {
                        item_id: malicious_item_id.to_string(),
                    }))
                    .await
                    .expect_err("malformed item ID must not route to Empty Bin"),
                server
                    .vault_get_rubbish_item(Parameters(RubbishItemParams {
                        item_id: malicious_item_id.to_string(),
                    }))
                    .await
                    .expect_err("malformed item ID must not route to the list"),
                server
                    .vault_restore_page(Parameters(RubbishItemParams {
                        item_id: malicious_item_id.to_string(),
                    }))
                    .await
                    .expect_err("malformed item ID must not route elsewhere"),
            ];
            for error in errors {
                assert!(error.contains("API error 400"), "{error}");
                assert!(error.contains("invalid rubbish item ID"), "{error}");
            }

            let retained = parse(server.vault_list_rubbish().await);
            assert_eq!(
                retained.as_array().unwrap().len(),
                2,
                "malformed item ID {malicious_item_id:?} must retain every item"
            );
        }
    }

    #[tokio::test]
    async fn mcp_rubbish_restore_conflict_retains_the_item_at_its_original_path_only() {
        let (server, _tmp) = serve_seeded_vault().await;
        let archived = parse(
            server
                .vault_archive_page(Parameters(ArchivePageParams {
                    path: "notes/beta.md".to_string(),
                }))
                .await,
        );
        let item_id = archived["item_id"].as_str().unwrap();
        server
            .client
            .post_json(
                "/api/vault/pages/notes/beta.md",
                &json!({"title": "Occupying page", "body": "Do not overwrite."}),
            )
            .await
            .unwrap();

        let error = server
            .vault_restore_page(Parameters(RubbishItemParams {
                item_id: item_id.to_string(),
            }))
            .await
            .expect_err("occupied original path should conflict");
        assert!(error.contains("409"), "{error}");
        assert!(error.contains("occupied"), "{error}");
        assert!(
            !error.contains("changed concurrently"),
            "restore conflict advice must remain truthful: {error}"
        );
        let retained = parse(
            server
                .vault_get_rubbish_item(Parameters(RubbishItemParams {
                    item_id: item_id.to_string(),
                }))
                .await,
        );
        assert_eq!(retained["item"]["original_path"], "notes/beta.md");
    }

    #[tokio::test]
    async fn mcp_rubbish_empty_reports_partial_failures_and_retains_failed_items() {
        let (server, tmp) = serve_seeded_vault().await;
        let success_page = parse(
            server
                .vault_create_page(Parameters(CreatePageParams {
                    body: Some("Purge succeeds.".to_string()),
                    ..create_params("Rubbish purge success")
                }))
                .await,
        );
        let success_path = success_page["path"].as_str().unwrap();
        let success_item = parse(
            server
                .vault_archive_page(Parameters(ArchivePageParams {
                    path: success_path.to_string(),
                }))
                .await,
        );
        let success_item_id = success_item["item_id"].as_str().unwrap();

        let failed_page = parse(
            server
                .vault_create_page(Parameters(CreatePageParams {
                    body: Some("Purge fails truthfully.".to_string()),
                    ..create_params("Rubbish purge failure")
                }))
                .await,
        );
        let failed_path = failed_page["path"].as_str().unwrap();
        let failed_page_id = failed_page["meta"]["id"].as_str().unwrap();
        let missing_hash = "0".repeat(64);
        std::fs::write(
            tmp.path().join("vault").join(failed_path),
            format!(
                "---\nid: {failed_page_id}\ntitle: Rubbish purge failure\n\
                 archive:\n  snapshot_hash: \"{missing_hash}\"\n---\n\nPurge fails truthfully.\n"
            ),
        )
        .unwrap();
        let failed_item = parse(
            server
                .vault_archive_page(Parameters(ArchivePageParams {
                    path: failed_path.to_string(),
                }))
                .await,
        );
        let failed_item_id = failed_item["item_id"].as_str().unwrap();

        let emptied = parse(server.vault_empty_rubbish().await);
        let outcomes = emptied["outcomes"].as_array().unwrap();
        assert_eq!(outcomes.len(), 2);
        let failure = outcomes
            .iter()
            .find(|outcome| outcome["item_id"] == failed_item_id)
            .expect("failed outcome should preserve the item ID");
        assert_eq!(failure["status"], "failed");
        assert!(failure["error"].as_str().unwrap().contains(&missing_hash));
        let success = outcomes
            .iter()
            .find(|outcome| outcome["item"]["item_id"] == success_item_id)
            .expect("successful outcome should identify the purged item");
        assert_eq!(success["status"], "purged");

        let retained = parse(
            server
                .vault_get_rubbish_item(Parameters(RubbishItemParams {
                    item_id: failed_item_id.to_string(),
                }))
                .await,
        );
        assert_eq!(retained["item"]["item_id"], failed_item_id);
        let purged_error = server
            .vault_get_rubbish_item(Parameters(RubbishItemParams {
                item_id: success_item_id.to_string(),
            }))
            .await
            .expect_err("successful empty outcome should be permanent");
        assert!(purged_error.contains("rubbish item not found"));
    }

    #[tokio::test]
    async fn mcp_rubbish_preview_supports_moves_only_without_mutating() {
        let (server, _tmp) = serve_seeded_vault().await;
        let result = server
            .vault_preview_mutation(Parameters(PreviewMutationParams {
                operation: PreviewOperation::MovePage,
                source: "notes/beta.md".to_string(),
                destination: Some("notes/beta-moved.md".to_string()),
            }))
            .await;
        assert!(result.is_ok(), "preview failed: {result:?}");
        let read = server
            .vault_get_page(Parameters(GetPageParams {
                path: Some("notes/beta.md".to_string()),
                id: None,
            }))
            .await;
        assert!(read.is_ok(), "preview mutated the vault: {read:?}");
    }

    #[tokio::test]
    async fn mcp_rubbish_preview_move_requires_a_destination() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_preview_mutation(Parameters(PreviewMutationParams {
                operation: PreviewOperation::MovePage,
                source: "notes/beta.md".to_string(),
                destination: None,
            }))
            .await
            .expect_err("move preview without destination should be rejected");
        assert!(err.contains("destination"), "{err}");
    }

    #[test]
    fn task_update_params_distinguish_absent_null_and_value() {
        let params: TaskUpdateParams = serde_json::from_value(json!({
            "task": "TSK-0001",
            "cycle": null,
            "assignee": "kit",
        }))
        .unwrap();
        assert_eq!(params.cycle, Some(None), "null clears");
        assert_eq!(params.assignee, Some(Some("kit".to_string())), "value sets");
        assert_eq!(params.estimate, None, "absent keeps");
        assert_eq!(params.task_type, None, "absent keeps");
        assert_eq!(params.due, None, "absent keeps");
        assert_eq!(params.hold, None, "absent keeps");
        assert_eq!(params.link, None, "absent keeps");
        assert_eq!(params.blocked_by, None, "absent keeps");

        let params: TaskUpdateParams =
            serde_json::from_value(json!({ "task": "TSK-0001", "blocked_by": null })).unwrap();
        assert_eq!(params.blocked_by, Some(None), "null clears");
        let params: TaskUpdateParams =
            serde_json::from_value(json!({ "task": "TSK-0001", "blocked_by": ["TSK-a"] })).unwrap();
        assert_eq!(
            params.blocked_by,
            Some(Some(vec!["TSK-a".to_string()])),
            "list sets"
        );
    }

    #[test]
    fn task_update_schema_advertises_tri_state_fields_as_nullable_strings() {
        let tool = VaultMcpServer::tool_router()
            .list_all()
            .into_iter()
            .find(|tool| tool.name == "vault_task_update")
            .expect("task update tool should be registered");
        let schema = &*tool.input_schema;
        for field in [
            "cycle",
            "assignee",
            "estimate",
            "task_type",
            "parent_epic",
            "due",
            "hold",
            "link",
        ] {
            assert_eq!(
                schema["properties"][field]["type"],
                json!(["string", "null"]),
                "tri-state field {field} should stay a nullable string"
            );
        }
    }

    /// The stable, explicit code for the cycle `serve_board_vault` seeds —
    /// pinned rather than minted so tests can address it by a known literal.
    const SEEDED_CYCLE_CODE: &str = "S-orbit-crane-3f8mq";

    /// Serve a seeded vault with two Projects (`xxii`, `other`) and one
    /// cycle created through the board tools, returning the server for
    /// follow-up assertions. Task `project` values must name a Project.
    async fn serve_board_vault() -> (VaultMcpServer, tempfile::TempDir) {
        let (server, tmp) = serve_seeded_vault().await;
        for slug in ["xxii", "other"] {
            server
                .client
                .post_json(
                    &format!("/api/vault/pages/projects/{slug}.md"),
                    &json!({
                        "title": slug.to_ascii_uppercase(),
                        "kind": "PROJECT",
                        "project": slug,
                    }),
                )
                .await
                .expect("project page create should succeed");
        }
        server
            .client
            .post_json(
                "/api/vault/board/cycles",
                &json!({
                    "label": "Sprint One",
                    "start": "2026-08-10",
                    "end": "2026-08-24",
                    "code": SEEDED_CYCLE_CODE
                }),
            )
            .await
            .expect("cycle create should succeed");
        (server, tmp)
    }

    #[tokio::test]
    async fn task_create_rejects_an_unknown_project() {
        let (server, _tmp) = serve_board_vault().await;
        let err = server
            .vault_task_create(Parameters(TaskCreateParams {
                project: Some("ghost".to_string()),
                ..task_create_params("Orphan")
            }))
            .await
            .expect_err("unknown project should be rejected");
        assert!(err.contains("unknown project: ghost"), "{err}");
    }

    fn task_create_params(title: &str) -> TaskCreateParams {
        TaskCreateParams {
            title: title.to_string(),
            project: None,
            status: None,
            priority: None,
            cycle: None,
            assignee: None,
            estimate: None,
            task_type: None,
            parent_epic: None,
            due: None,
            link: None,
            tags: None,
            body: None,
            checklist: None,
            blocked_by: None,
        }
    }

    fn task_update_params(task: &str) -> TaskUpdateParams {
        TaskUpdateParams {
            task: task.to_string(),
            title: None,
            project: None,
            clear_project: None,
            status: None,
            priority: None,
            tags: None,
            cycle: None,
            assignee: None,
            estimate: None,
            task_type: None,
            parent_epic: None,
            due: None,
            hold: None,
            link: None,
            blocked_by: None,
        }
    }

    #[tokio::test]
    async fn epic_children_round_trip_through_mcp_without_automatic_parent_completion() {
        let (server, _tmp) = serve_board_vault().await;
        let epic = parse(
            server
                .vault_task_create(Parameters(
                    serde_json::from_value(json!({
                        "title": "Ship feature", "project": "xxii", "task_type": "EPIC"
                    }))
                    .unwrap(),
                ))
                .await,
        );
        let parent = epic["code"].as_str().unwrap();
        let child = parse(
            server
                .vault_task_create(Parameters(
                    serde_json::from_value(json!({
                        "title": "Deliver child", "project": "other", "task_type": "FIX",
                        "parent_epic": format!("[[{parent}]]"), "cycle": SEEDED_CYCLE_CODE,
                        "estimate": "2h"
                    }))
                    .unwrap(),
                ))
                .await,
        );
        let code = child["code"].as_str().unwrap();
        assert_eq!(child["parent_epic"], parent);
        assert_eq!(child["project"], "other");
        assert_eq!(child["task_type"], "FIX");
        let done = parse(
            server
                .vault_task_update(Parameters(
                    serde_json::from_value(json!({"task": code, "status": "SEALED"})).unwrap(),
                ))
                .await,
        );
        assert_eq!(
            done["parent_epic"], parent,
            "absent parent keeps the relation"
        );
        let scoped = parse(
            server
                .vault_board(Parameters(BoardParams {
                    project: Some("xxii".to_string()),
                }))
                .await,
        );
        assert_eq!(scoped["tasks"][0]["child_tasks"], json!([code]));
        assert_eq!(scoped["tasks"][0]["child_progress"], json!([1, 1]));
        assert_eq!(scoped["tasks"][0]["status"], "INTAKE");
        assert_eq!(scoped["tasks"][0]["parent_epic"], Value::Null);

        for clear in [Value::Null, json!("")] {
            let cleared = parse(
                server
                    .vault_task_update(Parameters(
                        serde_json::from_value(json!({"task": code, "parent_epic": clear}))
                            .unwrap(),
                    ))
                    .await,
            );
            assert_eq!(cleared["parent_epic"], Value::Null);
            let prefix = parent.rsplit_once('-').unwrap().0;
            let attached = parse(
                server
                    .vault_task_update(Parameters(
                        serde_json::from_value(json!({"task": code, "parent_epic": prefix}))
                            .unwrap(),
                    ))
                    .await,
            );
            assert_eq!(attached["parent_epic"], parent);
        }
        let invalid = server
            .vault_task_update(Parameters(
                serde_json::from_value(json!({"task": code, "task_type": "EPIC"})).unwrap(),
            ))
            .await;
        assert!(
            invalid.is_err(),
            "conversion must reject uncleared leaf fields"
        );
        let converted = parse(
            server
                .vault_task_update(Parameters(
                    serde_json::from_value(json!({
                        "task": code, "task_type": "EPIC", "parent_epic": null,
                        "cycle": null, "estimate": null
                    }))
                    .unwrap(),
                ))
                .await,
        );
        assert_eq!(converted["task_type"], "EPIC");
        assert_eq!(converted["parent_epic"], Value::Null);
        assert_eq!(converted["cycle"], Value::Null);
        assert_eq!(converted["estimate"], Value::Null);
    }

    #[tokio::test]
    async fn mcp_rejects_invalid_epic_relationships_and_preserves_existing_children() {
        let (server, _tmp) = serve_board_vault().await;
        let epic = parse(
            server
                .vault_task_create(Parameters(
                    serde_json::from_value(json!({"title": "Plan", "task_type": "EPIC"})).unwrap(),
                ))
                .await,
        );
        let parent = epic["code"].as_str().unwrap();
        let child = parse(
            server
                .vault_task_create(Parameters(
                    serde_json::from_value(json!({"title": "Child", "parent_epic": parent}))
                        .unwrap(),
                ))
                .await,
        );
        for params in [
            json!({"task": parent, "parent_epic": parent}),
            json!({"task": parent, "task_type": "TASK"}),
            json!({"task": parent, "cycle": SEEDED_CYCLE_CODE}),
            json!({"task": parent, "estimate": "3h"}),
            json!({"task": child["code"], "parent_epic": "TSK-does-not-exist"}),
            json!({"task": child["code"], "parent_epic": child["code"]}),
        ] {
            assert!(
                server
                    .vault_task_update(Parameters(serde_json::from_value(params).unwrap()))
                    .await
                    .is_err()
            );
        }
        let completed = parse(
            server
                .vault_task_update(Parameters(
                    serde_json::from_value(json!({"task": parent, "status": "SEALED"})).unwrap(),
                ))
                .await,
        );
        assert_eq!(
            completed["status"], "SEALED",
            "Epic completion is deliberate"
        );
        assert_eq!(completed["child_tasks"], json!([child["code"]]));
        assert_eq!(completed["child_progress"], json!([0, 1]));
    }

    #[tokio::test]
    async fn task_create_reserves_a_code_and_applies_defaults() {
        let (server, _tmp) = serve_board_vault().await;
        let value = parse(
            server
                .vault_task_create(Parameters(TaskCreateParams {
                    project: Some("xxii".to_string()),
                    checklist: Some(vec!["first step".to_string()]),
                    ..task_create_params("Wire the board")
                }))
                .await,
        );
        let code = value["code"].as_str().unwrap().to_string();
        assert!(
            clep_api::vault::code::is_valid_code(&code),
            "{code}: {value}"
        );
        assert_eq!(value["path"], format!("tasks/xxii/{code}.md"));
        assert_eq!(value["status"], "INTAKE");
        assert_eq!(value["priority"], "P2");
        assert_eq!(value["checks"], json!([0, 1]), "checklist becomes - [ ]");
    }

    #[tokio::test]
    async fn task_create_sends_the_brief_as_the_page_body() {
        let (server, _tmp) = serve_board_vault().await;
        let value = parse(
            server
                .vault_task_create(Parameters(TaskCreateParams {
                    body: Some("Why this matters.".to_string()),
                    checklist: Some(vec!["first step".to_string()]),
                    ..task_create_params("Briefed task")
                }))
                .await,
        );
        assert!(
            value["body_excerpt"]
                .as_str()
                .is_some_and(|excerpt| excerpt.contains("Why this matters")),
            "the brief reaches the page body: {value}"
        );
        assert_eq!(
            value["checks"],
            json!([0, 1]),
            "checklist survives: {value}"
        );
    }

    #[tokio::test]
    async fn task_create_rejects_an_unknown_cycle() {
        let (server, _tmp) = serve_board_vault().await;
        let err = server
            .vault_task_create(Parameters(TaskCreateParams {
                cycle: Some("S-99".to_string()),
                ..task_create_params("Orphan")
            }))
            .await
            .expect_err("unknown cycle should be rejected");
        assert!(err.contains("unknown cycle"), "{err}");
    }

    #[tokio::test]
    async fn board_filters_tasks_and_operations_to_the_project() {
        let (server, _tmp) = serve_board_vault().await;
        server
            .vault_task_create(Parameters(TaskCreateParams {
                project: Some("xxii".to_string()),
                ..task_create_params("In scope")
            }))
            .await
            .unwrap();
        server
            .vault_task_create(Parameters(TaskCreateParams {
                project: Some("other".to_string()),
                ..task_create_params("Out of scope")
            }))
            .await
            .unwrap();

        let full = parse(
            server
                .vault_board(Parameters(BoardParams { project: None }))
                .await,
        );
        assert_eq!(full["tasks"].as_array().unwrap().len(), 2);

        let filtered = parse(
            server
                .vault_board(Parameters(BoardParams {
                    project: Some("xxii".to_string()),
                }))
                .await,
        );
        assert_eq!(filtered["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(filtered["tasks"][0]["title"], "In scope");
        // Columns and cycles are never filtered away.
        assert_eq!(filtered["columns"].as_array().unwrap().len(), 5);
        assert_eq!(filtered["cycles"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn task_update_by_code_sets_and_clears_tri_state_fields() {
        let (server, _tmp) = serve_board_vault().await;
        let created = parse(
            server
                .vault_task_create(Parameters(TaskCreateParams {
                    cycle: Some(SEEDED_CYCLE_CODE.to_string()),
                    assignee: Some("kit".to_string()),
                    ..task_create_params("Move me")
                }))
                .await,
        );
        let code = created["code"].as_str().unwrap().to_string();

        // Address by lowercase code (case-insensitive lookup); move the
        // column, clear the cycle via null, clear the assignee via the
        // empty-string fallback.
        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    status: Some("TRIAGE".to_string()),
                    cycle: Some(None),
                    assignee: Some(Some(String::new())),
                    ..task_update_params(&code.to_lowercase())
                }))
                .await,
        );
        assert_eq!(value["status"], "TRIAGE");
        assert_eq!(value["cycle"], Value::Null);
        assert_eq!(value["assignee"], Value::Null);
    }

    #[tokio::test]
    async fn task_create_and_update_carry_the_task_type() {
        let (server, _tmp) = serve_board_vault().await;
        let created = parse(
            server
                .vault_task_create(Parameters(TaskCreateParams {
                    task_type: Some("feature".to_string()),
                    ..task_create_params("Typed")
                }))
                .await,
        );
        assert_eq!(created["task_type"], "FEATURE", "{created}");
        let code = created["code"].as_str().unwrap().to_string();

        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    task_type: Some(Some("FIX".to_string())),
                    ..task_update_params(&code)
                }))
                .await,
        );
        assert_eq!(value["task_type"], "FIX", "{value}");

        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    task_type: Some(None),
                    ..task_update_params(&code)
                }))
                .await,
        );
        assert_eq!(value["task_type"], Value::Null, "{value}");
    }

    #[tokio::test]
    async fn task_create_and_update_carry_blockers() {
        let (server, _tmp) = serve_board_vault().await;
        let blocker = parse(
            server
                .vault_task_create(Parameters(task_create_params("Blocker")))
                .await,
        );
        let blocker_code = blocker["code"].as_str().unwrap().to_string();
        let created = parse(
            server
                .vault_task_create(Parameters(TaskCreateParams {
                    blocked_by: Some(vec![blocker_code.clone()]),
                    ..task_create_params("Waiting")
                }))
                .await,
        );
        assert_eq!(created["blocked_by"], json!([blocker_code]), "{created}");
        assert_eq!(created["blocked"], true, "{created}");
        let code = created["code"].as_str().unwrap().to_string();

        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    title: Some("Renamed".to_string()),
                    ..task_update_params(&code)
                }))
                .await,
        );
        assert_eq!(value["blocked_by"], json!([blocker_code]), "absent keeps");

        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    blocked_by: Some(None),
                    ..task_update_params(&code)
                }))
                .await,
        );
        assert_eq!(value["blocked_by"], json!([]), "null clears: {value}");

        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    blocked_by: Some(Some(vec![blocker_code.clone()])),
                    ..task_update_params(&code)
                }))
                .await,
        );
        assert_eq!(value["blocked_by"], json!([blocker_code]), "list sets");

        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    blocked_by: Some(Some(vec![])),
                    ..task_update_params(&code)
                }))
                .await,
        );
        assert_eq!(value["blocked_by"], json!([]), "[] clears: {value}");

        // The reverse edge would close a cycle: refused.
        server
            .vault_task_update(Parameters(TaskUpdateParams {
                blocked_by: Some(Some(vec![blocker_code.clone()])),
                ..task_update_params(&code)
            }))
            .await
            .unwrap();
        let refused = server
            .vault_task_update(Parameters(TaskUpdateParams {
                blocked_by: Some(Some(vec![code.clone()])),
                ..task_update_params(&blocker_code)
            }))
            .await;
        assert!(
            refused.as_ref().is_err_and(|error| error.contains("cycle")),
            "{refused:?}"
        );
    }

    #[tokio::test]
    async fn task_update_resolves_paths_and_rejects_unknown_codes() {
        let (server, _tmp) = serve_board_vault().await;
        let created = parse(
            server
                .vault_task_create(Parameters(task_create_params("By path")))
                .await,
        );
        let path = created["path"].as_str().unwrap().to_string();

        let value = parse(
            server
                .vault_task_update(Parameters(TaskUpdateParams {
                    priority: Some("P0".to_string()),
                    ..task_update_params(&path)
                }))
                .await,
        );
        assert_eq!(value["priority"], "P0");

        let err = server
            .vault_task_update(Parameters(TaskUpdateParams {
                status: Some("TRIAGE".to_string()),
                ..task_update_params("TSK-9999")
            }))
            .await
            .expect_err("unknown code should be rejected");
        assert!(err.contains("no task with code 'TSK-9999'"), "{err}");
        assert!(err.contains("vault_board"), "{err}");
    }

    #[tokio::test]
    async fn task_update_rejects_project_combined_with_clear_project() {
        let (server, _tmp) = serve_board_vault().await;
        let err = server
            .vault_task_update(Parameters(TaskUpdateParams {
                project: Some("xxii".to_string()),
                clear_project: Some(true),
                ..task_update_params("TSK-0001")
            }))
            .await
            .expect_err("contradictory project directives should be rejected");
        assert!(err.contains("mutually exclusive"), "{err}");
    }

    #[tokio::test]
    async fn task_update_with_no_fields_is_rejected() {
        let (server, _tmp) = serve_board_vault().await;
        let err = server
            .vault_task_update(Parameters(task_update_params("TSK-0001")))
            .await
            .expect_err("empty update should be rejected");
        assert!(err.contains("nothing to update"), "{err}");
    }

    fn cycle_create_params(label: &str) -> CycleCreateParams {
        CycleCreateParams {
            label: label.to_string(),
            start: "2026-08-10".to_string(),
            end: "2026-08-24".to_string(),
            code: None,
            goal: None,
            state: None,
        }
    }

    fn cycle_update_params(cycle: &str) -> CycleUpdateParams {
        CycleUpdateParams {
            cycle: cycle.to_string(),
            state: None,
            goal: None,
            start: None,
            end: None,
            carry_to: None,
        }
    }

    #[tokio::test]
    async fn cycle_create_mints_distinct_petname_codes() {
        let (server, _tmp) = serve_seeded_vault().await;
        let first = parse(
            server
                .vault_cycle_create(Parameters(cycle_create_params("Sprint One")))
                .await,
        );
        let first_code = first["code"].as_str().unwrap().to_string();
        assert!(
            first_code.starts_with("S-") && clep_api::vault::code::is_valid_code(&first_code),
            "{first_code}"
        );
        assert_eq!(first["state"], "PLANNED");
        assert_eq!(first["label"], "Sprint One");

        let second = parse(
            server
                .vault_cycle_create(Parameters(CycleCreateParams {
                    state: Some("ACTIVE".to_string()),
                    ..cycle_create_params("Sprint Two")
                }))
                .await,
        );
        let second_code = second["code"].as_str().unwrap().to_string();
        assert!(
            second_code.starts_with("S-") && clep_api::vault::code::is_valid_code(&second_code),
            "{second_code}"
        );
        assert_ne!(first_code, second_code, "codes must be distinct");
        assert_eq!(second["state"], "ACTIVE");
    }

    #[tokio::test]
    async fn cycle_create_rejects_closed_and_duplicate_codes() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_cycle_create(Parameters(CycleCreateParams {
                state: Some("CLOSED".to_string()),
                ..cycle_create_params("Stillborn")
            }))
            .await
            .expect_err("CLOSED at creation should be rejected");
        assert!(err.contains("CLOSED"), "{err}");

        server
            .vault_cycle_create(Parameters(CycleCreateParams {
                code: Some("S-quiet-fox-5n2wt".to_string()),
                ..cycle_create_params("Explicit")
            }))
            .await
            .unwrap();
        let err = server
            .vault_cycle_create(Parameters(CycleCreateParams {
                code: Some("S-quiet-fox-5n2wt".to_string()),
                ..cycle_create_params("Duplicate")
            }))
            .await
            .expect_err("duplicate explicit code should conflict");
        assert!(err.contains("409"), "{err}");
        assert!(err.contains("S-quiet-fox-5n2wt"), "{err}");
    }

    #[tokio::test]
    async fn cycle_update_by_code_sets_fields() {
        let (server, _tmp) = serve_board_vault().await;
        let value = parse(
            server
                .vault_cycle_update(Parameters(CycleUpdateParams {
                    state: Some("ACTIVE".to_string()),
                    goal: Some("Ship the board tools".to_string()),
                    ..cycle_update_params(&SEEDED_CYCLE_CODE.to_lowercase())
                }))
                .await,
        );
        assert_eq!(value["code"], SEEDED_CYCLE_CODE);
        assert_eq!(value["state"], "ACTIVE");
        assert_eq!(value["goal"], "Ship the board tools");
    }

    #[tokio::test]
    async fn cycle_seal_with_carry_to_rehomes_unsealed_tasks() {
        let (server, _tmp) = serve_board_vault().await;
        let second_cycle = parse(
            server
                .vault_cycle_create(Parameters(cycle_create_params("Sprint Two")))
                .await,
        );
        let second_code = second_cycle["code"].as_str().unwrap().to_string();
        server
            .vault_task_create(Parameters(TaskCreateParams {
                cycle: Some(SEEDED_CYCLE_CODE.to_string()),
                ..task_create_params("Unfinished work")
            }))
            .await
            .unwrap();

        let sealed = parse(
            server
                .vault_cycle_update(Parameters(CycleUpdateParams {
                    state: Some("CLOSED".to_string()),
                    carry_to: Some(second_code.clone()),
                    ..cycle_update_params(SEEDED_CYCLE_CODE)
                }))
                .await,
        );
        assert_eq!(sealed["state"], "CLOSED");

        let board = parse(
            server
                .vault_board(Parameters(BoardParams { project: None }))
                .await,
        );
        assert_eq!(
            board["tasks"][0]["cycle"], second_code,
            "unsealed task should carry over: {board}"
        );
    }

    #[tokio::test]
    async fn cycle_update_rejects_carry_to_without_closed() {
        let (server, _tmp) = serve_board_vault().await;
        let err = server
            .vault_cycle_update(Parameters(CycleUpdateParams {
                carry_to: Some("BACKLOG".to_string()),
                ..cycle_update_params(SEEDED_CYCLE_CODE)
            }))
            .await
            .expect_err("carry_to without CLOSED should be rejected");
        assert!(err.contains("carry_to"), "{err}");
        assert!(err.contains("CLOSED"), "{err}");
    }

    #[tokio::test]
    async fn cycle_update_rejects_unknown_codes_and_empty_updates() {
        let (server, _tmp) = serve_board_vault().await;
        let err = server
            .vault_cycle_update(Parameters(CycleUpdateParams {
                state: Some("ACTIVE".to_string()),
                ..cycle_update_params("S-99")
            }))
            .await
            .expect_err("unknown code should be rejected");
        assert!(err.contains("no cycle with code 'S-99'"), "{err}");
        assert!(err.contains("vault_board"), "{err}");

        let err = server
            .vault_cycle_update(Parameters(cycle_update_params("S-1")))
            .await
            .expect_err("empty update should be rejected");
        assert!(err.contains("nothing to update"), "{err}");
    }

    #[tokio::test]
    async fn unreachable_server_yields_actionable_error() {
        // A bound-then-dropped listener guarantees a dead port.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);

        let client = ApiClient::new(format!("http://{addr}"), None).unwrap();
        let server = VaultMcpServer::new(Arc::new(client));
        let err = server
            .vault_tags()
            .await
            .expect_err("dead server should error");
        assert!(err.contains("clep serve"), "missing start hint: {err}");
    }

    async fn create_reading_base(server: &VaultMcpServer) {
        server
            .client
            .post_json(
                "/api/vault/bases",
                &json!({
                    "slug": "reading",
                    "definition": {
                        "name": "Reading",
                        "views": [{ "name": "All", "layout": "table" }]
                    }
                }),
            )
            .await
            .expect("base create should succeed");
    }

    #[tokio::test]
    async fn bases_lists_seeded_bases() {
        let (server, _tmp) = serve_seeded_vault().await;
        create_reading_base(&server).await;
        let listing = server.vault_bases().await.expect("vault_bases");
        assert!(listing.contains("\"reading\""), "{listing}");
    }

    #[tokio::test]
    async fn base_query_evaluates_a_view() {
        let (server, _tmp) = serve_seeded_vault().await;
        create_reading_base(&server).await;
        let value = parse(
            server
                .vault_base_query(Parameters(crate::reading::BaseQueryParams {
                    slug: "reading".to_string(),
                    view: "All".to_string(),
                }))
                .await,
        );
        assert!(value["output"].is_object(), "{value}");
        assert!(value["revision"].is_string(), "{value}");
    }

    #[tokio::test]
    async fn agenda_without_range_has_no_calendar() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_agenda(Parameters(crate::reading::AgendaParams {
                    today: Some("2026-10-21".to_string()),
                    from: None,
                    to: None,
                }))
                .await,
        );
        assert!(value["agenda"]["overdue"].is_array(), "{value}");
        assert!(value.get("calendar").is_none(), "{value}");
    }

    #[tokio::test]
    async fn agenda_with_range_has_calendar() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_agenda(Parameters(crate::reading::AgendaParams {
                    today: Some("2026-10-21".to_string()),
                    from: Some("2026-10-01".to_string()),
                    to: Some("2026-10-31".to_string()),
                }))
                .await,
        );
        assert!(value["agenda"].is_object(), "{value}");
        assert!(!value["calendar"].is_null(), "{value}");
    }

    #[tokio::test]
    async fn agenda_rejects_bad_range_before_calling_the_server() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_agenda(Parameters(crate::reading::AgendaParams {
                today: None,
                from: Some("2026-10-31".to_string()),
                to: Some("2026-10-01".to_string()),
            }))
            .await
            .expect_err("from > to must fail");
        assert!(err.contains("from"), "{err}");
    }

    #[tokio::test]
    async fn feed_entries_empty_vault() {
        let (server, _tmp) = serve_seeded_vault().await;
        let value = parse(
            server
                .vault_feed_entries(Parameters(crate::reading::FeedEntriesParams {
                    feed: Some(vec![1, 2]),
                    unread: Some(true),
                    limit: Some(5),
                }))
                .await,
        );
        assert_eq!(
            value["entries"].as_array().map(Vec::len),
            Some(0),
            "{value}"
        );
        assert!(value["next_cursor"].is_null(), "{value}");
    }

    #[tokio::test]
    async fn import_work_validates_before_requesting() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_import_work(Parameters(crate::reading::ImportWorkParams {
                doi: None,
                isbn: None,
                bibtex: None,
            }))
            .await
            .expect_err("no source must fail");
        assert!(err.contains("doi"), "{err}");
    }

    #[tokio::test]
    async fn import_work_bibtex_creates_then_skips() {
        let (server, _tmp) = serve_seeded_vault().await;
        let params = || {
            Parameters(crate::reading::ImportWorkParams {
                doi: None,
                isbn: None,
                bibtex: Some(
                    "@book{knuth1984, title={The TeXbook}, author={Knuth, Donald}, year={1984}}"
                        .to_string(),
                ),
            })
        };
        let first = parse(server.vault_import_work(params()).await);
        assert_eq!(first["results"][0]["status"], "created", "{first}");
        let second = parse(server.vault_import_work(params()).await);
        assert_eq!(second["results"][0]["status"], "skipped", "{second}");
    }

    #[tokio::test]
    async fn feed_mark_read_rejects_empty_ids() {
        let (server, _tmp) = serve_seeded_vault().await;
        let err = server
            .vault_feed_mark_read(Parameters(crate::reading::MarkReadParams { ids: vec![] }))
            .await
            .expect_err("empty ids must fail");
        assert!(err.contains("ids"), "{err}");
    }

    /// Seed one feed with two unread entries; returns their ids (a, b).
    async fn seed_two_entries(state: &clep_api::api::AppState) -> (i64, i64) {
        use chrono::{TimeZone, Utc};
        use clep_api::feeds::types::{
            EntryFilters, EntryView, FetchOutcome, FetchedEntry, ManifestFeed,
        };
        let runtime = state.feed_runtime.as_ref().expect("feeds enabled");
        let at = Utc.with_ymd_and_hms(2026, 8, 9, 12, 0, 0).single().unwrap();
        let entry = |guid: &str| FetchedEntry {
            guid: guid.to_owned(),
            url: Some(format!("https://entries.example/{guid}")),
            title: guid.to_owned(),
            author: None,
            content_html: None,
            published_at: Some(at),
            fetched_at: at,
        };
        runtime
            .feeds
            .reconcile(vec![ManifestFeed {
                url: "https://fixture.example/rss".to_owned(),
                title_override: Some("Fixture".to_owned()),
                group: "Fixtures".to_owned(),
                tags: vec![],
                line: 1,
            }])
            .await
            .unwrap();
        let feed_id = runtime.feeds.list_feeds().await.unwrap()[0].id;
        runtime
            .feeds
            .apply_fetch(
                feed_id,
                FetchOutcome::Success {
                    fetched_at: at,
                    next_fetch_at: Utc.with_ymd_and_hms(2099, 1, 1, 0, 0, 0).unwrap(),
                    fetch_url: "https://fixture.example/rss".to_owned(),
                    etag: None,
                    last_modified: None,
                    title: Some("Fixture".to_owned()),
                    site_url: None,
                    entries: vec![entry("one"), entry("two")],
                },
            )
            .await
            .unwrap();
        let page = runtime
            .feeds
            .list_entries(EntryFilters {
                view: EntryView::Unread,
                feed_ids: vec![],
                groups: vec![],
                tag: None,
                limit: 10,
                cursor: None,
            })
            .await
            .unwrap();
        assert_eq!(page.entries.len(), 2);
        (page.entries[0].id, page.entries[1].id)
    }

    #[tokio::test]
    async fn feed_mark_read_marks_only_the_named_entry() {
        let (server, _tmp, state) = serve_seeded_vault_with_state().await;
        let (a, b) = seed_two_entries(&state).await;
        let value = parse(
            server
                .vault_feed_mark_read(Parameters(crate::reading::MarkReadParams { ids: vec![a] }))
                .await,
        );
        assert_eq!(value["marked"], 1, "{value}");
        assert_eq!(value["failed"].as_array().map(Vec::len), Some(0), "{value}");
        let unread = parse(
            server
                .vault_feed_entries(Parameters(crate::reading::FeedEntriesParams {
                    feed: None,
                    unread: Some(true),
                    limit: None,
                }))
                .await,
        );
        let ids: Vec<i64> = unread["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["id"].as_i64().unwrap())
            .collect();
        assert_eq!(ids, vec![b], "{unread}");
    }

    #[tokio::test]
    async fn feed_mark_read_reports_unknown_entry_in_failed() {
        let (server, _tmp, state) = serve_seeded_vault_with_state().await;
        let (a, _b) = seed_two_entries(&state).await;
        let value = parse(
            server
                .vault_feed_mark_read(Parameters(crate::reading::MarkReadParams {
                    ids: vec![a, 999_999],
                }))
                .await,
        );
        assert_eq!(value["marked"], 1, "{value}");
        assert_eq!(value["failed"][0]["id"], 999_999, "{value}");
        assert!(value["failed"][0]["error"].is_string(), "{value}");
    }

    #[test]
    fn write_tools_carry_their_annotations() {
        let router = VaultMcpServer::tool_router();
        for name in ["vault_import_work", "vault_feed_mark_read"] {
            let tool = router
                .list_all()
                .into_iter()
                .find(|t| t.name == name)
                .unwrap_or_else(|| panic!("{name} missing"));
            let a = tool.annotations.expect("annotations");
            assert_eq!(a.read_only_hint, Some(false), "{name}");
            assert_eq!(a.destructive_hint, Some(false), "{name}");
            assert_eq!(a.idempotent_hint, Some(true), "{name}");
        }
    }

    #[test]
    fn server_instructions_mention_reading_tools() {
        for tool in ["vault_bases", "vault_agenda", "vault_feed_entries"] {
            assert!(MCP_INSTRUCTIONS.contains(tool), "missing {tool}");
        }
    }

    #[test]
    fn archive_url_tool_is_a_non_destructive_idempotent_write() {
        let tool = VaultMcpServer::tool_router()
            .list_all()
            .into_iter()
            .find(|t| t.name == "vault_archive_url")
            .expect("vault_archive_url missing");
        let a = tool.annotations.expect("annotations");
        assert_eq!(a.read_only_hint, Some(false));
        assert_eq!(a.destructive_hint, Some(false));
        assert_eq!(a.idempotent_hint, Some(true));
        let description = tool.description.expect("description");
        for clause in [
            "server-side",
            "browser extension",
            "server-fetch",
            "enabled",
        ] {
            assert!(
                description.contains(clause),
                "missing {clause}: {description}"
            );
        }
    }

    #[tokio::test]
    async fn archive_url_reports_archiving_disabled() {
        let (server, _tmp, _state) =
            serve_seeded_vault_with_config(Some("[archive]\nenabled = false\n")).await;
        let err = server
            .vault_archive_url(Parameters(crate::reading::ArchiveUrlParams {
                url: "https://example.com/post".to_string(),
                tags: None,
            }))
            .await
            .expect_err("disabled archiving must fail");
        assert!(err.contains("archiving is disabled"), "{err}");
    }

    #[tokio::test]
    async fn archive_url_waits_past_the_default_client_timeout() {
        use wiremock::matchers::{body_json, method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        // The route's honest worst case (fetch, permit wait, depth check,
        // extraction) exceeds the 30 s default. The archive call must carry
        // its own, longer timeout, so a client whose default is shorter than
        // the response still gets the answer.
        // Its own server, not one from wiremock's shared pool: the delayed
        // response the timeout abandons must not reach another test.
        let server = MockServer::builder().start().await;
        let created =
            json!({ "page_id": "p1", "vault_path": "archive/example.md", "status": "created" });
        Mock::given(method("POST"))
            .and(path("/api/vault/archive/url"))
            .and(body_json(
                json!({ "url": "https://example.com/post", "tags": ["reading"] }),
            ))
            .respond_with(
                ResponseTemplate::new(201)
                    .set_body_json(&created)
                    .set_delay(std::time::Duration::from_millis(400)),
            )
            .expect(1)
            .mount(&server)
            .await;
        let client = ApiClient::new(server.uri(), None)
            .unwrap()
            .with_timeout(std::time::Duration::from_millis(100))
            .unwrap();
        let mcp = VaultMcpServer::new(Arc::new(client));

        let value = parse(
            mcp.vault_archive_url(Parameters(crate::reading::ArchiveUrlParams {
                url: "https://example.com/post".to_string(),
                tags: Some(vec!["reading".to_string()]),
            }))
            .await,
        );
        assert_eq!(value, created);
    }

    #[test]
    fn archive_url_timeout_covers_the_route_budget() {
        // 20 s fetch + 30 s extraction-permit wait + 5 s depth check, plus
        // extraction and ingest.
        assert!(ARCHIVE_URL_TIMEOUT >= std::time::Duration::from_secs(80));
    }

    #[test]
    fn server_instructions_mention_archive_url_and_import_work() {
        for tool in ["vault_archive_url", "vault_import_work"] {
            assert!(MCP_INSTRUCTIONS.contains(tool), "missing {tool}");
        }
    }
}
