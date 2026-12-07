pub mod academic;
pub mod agenda;
pub mod ai_journal;
pub mod archive;
pub mod archive_url;
pub mod attachments;
pub mod base_csv;
pub mod base_members;
pub mod base_render;
pub mod base_templates;
pub mod bases;
pub mod bcl;
pub mod blocks;
pub mod board;
pub mod bookmarks;
pub mod calendar;
pub mod conversations;
pub mod deeplink;
pub mod dictionary;
pub mod encryption;
pub mod error;
pub mod events;
pub mod external_previews;
pub mod features;
pub mod feeds;
pub mod folders;
pub mod index_routes;
pub mod journal;
pub mod location;
pub mod mcp_analytics;
pub mod openapi;
pub mod page_export;
pub(crate) mod page_identity;
pub(crate) mod page_update;
pub mod pages;
pub mod pagination;
pub mod projects;
pub mod properties;
pub mod query;
pub mod quires;
pub mod rubbish;
pub mod sync;
pub mod tag_management;
pub mod tasks;
pub mod uptime;

use std::sync::Arc;

use axum::Router;
use tokio::sync::broadcast;

use crate::api::events::SyncNotification;
use crate::vault::Vault;
use crate::vault::cas::ContentStore;
use crate::vault::index_handle::IndexHandle;
use crate::vault::rubbish::RubbishStore;

/// Time source for date-sensitive API behavior.
pub trait Clock: Send + Sync {
    fn now(&self) -> chrono::DateTime<chrono::Utc>;
}

/// Production UTC wall clock.
#[derive(Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> chrono::DateTime<chrono::Utc> {
        chrono::Utc::now()
    }
}

/// Shared application state threaded through all API handlers.
pub struct AppState {
    /// Monotonic instant captured when this state is built at startup. The
    /// `/uptime` endpoint reports `started_at.elapsed()`, giving true server
    /// uptime independent of any client's tab lifetime.
    pub started_at: std::time::Instant,
    /// Startup feature switches resolved from configuration and environment.
    pub features: crate::FeatureFlags,
    /// Time source for date-sensitive API behavior. Defaults to `SystemClock`.
    pub clock: Arc<dyn Clock>,
    /// Vault instance, shared across all API handlers.
    pub vault: Vault,
    /// Index handle, shared across all API handlers.
    pub index: IndexHandle,
    /// Content-addressable storage (CAS) instance, shared across all API handlers.
    pub cas: Arc<parking_lot::Mutex<ContentStore>>,
    /// Authoritative reversible page-lifecycle store beneath the vault root.
    pub rubbish: RubbishStore,
    /// Broadcast channel for notifying API clients of vault changes.
    pub warnings: parking_lot::Mutex<Vec<String>>,
    /// Broadcast channel for notifying API clients of vault changes.
    pub change_tx: broadcast::Sender<SyncNotification>,
    /// Hooks for post-move and post-delete operations, shared across all API handlers.
    pub hooks: Arc<Vec<Box<dyn crate::vault::hooks::PostMoveHook>>>,
    /// Hooks for post-delete operations, shared across all API handlers.
    pub delete_hooks: Arc<Vec<Box<dyn crate::vault::hooks::PostDeleteHook>>>,
    /// Hooks invoked while a rubbish item is being purged, shared across all API handlers.
    pub purge_hooks: Arc<Vec<Box<dyn crate::vault::hooks::RubbishPurgeHook>>>,
    /// Mutation coordinator for serializing vault mutations, shared across all API handlers.
    pub mutation_coordinator: crate::vault::mutation_coordinator::MutationCoordinator,
    /// Git-backed sync runtime, present only when the vault is
    /// sync-initialised (D3). `None` means the sync endpoints report an
    /// uninitialised vault rather than doing anything.
    pub sync: Option<Arc<crate::sync_runtime::SyncRuntime>>,
    /// Pause flag shared with the filesystem watcher. Held set for the whole
    /// of a sync window so a merge's own writes are dropped instead of being
    /// re-indexed path by path behind the closed mutation gate (D10).
    pub watcher_paused: Arc<std::sync::atomic::AtomicBool>,
    /// Resources allocated only when the Feeds feature is enabled.
    pub feed_runtime: Option<Arc<crate::feeds::runtime::FeedRuntime>>,
    /// Opt-in, disposable external-link preview cache, separate from the vault.
    pub external_previews: Arc<crate::external_previews::PreviewRuntime>,
    /// Local Webster's 1913 dictionary runtime (uninstalled until explicitly installed).
    pub dictionary: Arc<clep_dictionary::DictionaryRuntime>,
    /// Serializes archive ingest to prevent concurrent race conditions
    /// (duplicate URL check, path collision, file write/index atomicity).
    pub archive_ingest_lock: tokio::sync::Mutex<()>,
    /// Serializes archive snapshot retrieval and rewrite working sets.
    pub archive_view_semaphore: Arc<tokio::sync::Semaphore>,
    /// Bounds concurrent CAS resource reads to an approximately 256 MiB
    /// configured working set.
    pub archive_resource_semaphore: Arc<tokio::sync::Semaphore>,
    /// Optional Brimley-Cocoon Line birth date, loaded once at startup from
    /// `<vault>/.clepsydra/bcl` (with a one-time copy from `~/.config/bcl`
    /// when the vault file is absent). `None` means the feature is hidden.
    pub bcl: Option<chrono::NaiveDate>,
    /// Vault location, loaded at startup from
    /// `<vault>/.clepsydra/location.toml` (with a one-time copy from
    /// `~/.config/clepsydra/location.toml` when the vault file is absent).
    /// `None` means the feature is hidden. Wrapped in an `RwLock` so the
    /// `PUT /location` handler can update it live without a restart.
    pub location: parking_lot::RwLock<Option<crate::vault::location::Location>>,
}

impl AppState {
    pub(crate) fn feed_runtime(&self) -> &crate::feeds::runtime::FeedRuntime {
        self.feed_runtime
            .as_deref()
            .expect("feed routes and scheduler are mounted only when the feed runtime exists")
    }

    /// The scheduler's view of this server: runtime, vault root and a
    /// change notifier that fans out on the SSE bus.
    pub fn feed_host(&self) -> crate::feeds::scheduler::FeedHost {
        let change_tx = self.change_tx.clone();
        crate::feeds::scheduler::FeedHost {
            runtime: Arc::clone(
                self.feed_runtime
                    .as_ref()
                    .expect("feed_host called with feeds disabled"),
            ),
            vault_root: self.vault.root().to_path_buf(),
            on_change: Arc::new(move || {
                let _ = change_tx.send(events::SyncNotification::FeedChanged);
            }),
        }
    }
}

pub(crate) fn mutation_notifier(
    state: &AppState,
) -> Arc<dyn Fn(crate::vault::mutation_coordinator::MutationNotification) + Send + Sync> {
    let change_tx = state.change_tx.clone();
    Arc::new(move |notification| {
        let _ = change_tx.send(SyncNotification::IndexChanged {
            upserted: notification.upserted,
            removed: notification.removed,
        });
    })
}

pub(crate) fn mutation_error(
    error: crate::vault::mutation_coordinator::MutationError,
) -> error::ApiError {
    use crate::vault::mutation_coordinator::MutationError;

    match error {
        MutationError::InvalidInput(message) => error::ApiError::bad_request(message),
        MutationError::NotFound(path) => {
            error::ApiError::not_found(format!("page not found: {}", path.as_str()))
        }
        MutationError::RubbishItemNotFound(item_id) => {
            error::ApiError::not_found(format!("rubbish item not found: {item_id}"))
        }
        MutationError::Conflict(message) => error::ApiError::conflict(message),
        MutationError::Stale(path) => {
            error::ApiError::conflict(format!("page changed during mutation: {}", path.as_str()))
        }
        MutationError::ReadOnly(path) => error::ApiError::forbidden(format!(
            "page body is read-only: {}. Set `readonly = false` in its frontmatter to edit it.",
            path.as_str()
        )),
        MutationError::Filesystem { .. }
        | MutationError::FilesystemRollback { .. }
        | MutationError::ProjectLookup(_)
        | MutationError::Index { .. }
        | MutationError::IndexRollback { .. }
        | MutationError::IndexCompensation { .. }
        | MutationError::Reconcile { .. }
        | MutationError::Hook { .. }
        | MutationError::BatchPrepare { .. }
        | MutationError::BatchPublish { .. }
        | MutationError::BatchRollback { .. }
        | MutationError::BatchRecovery { .. }
        | MutationError::RubbishEnumeration { .. }
        | MutationError::RubbishStore { .. }
        | MutationError::RubbishPageMetadata { .. }
        | MutationError::RubbishPageIdentity { .. }
        | MutationError::RubbishCleanup { .. }
        | MutationError::RubbishCatalog { .. }
        | MutationError::RubbishRemovalCatalogReconcile { .. } => {
            error::ApiError::internal(error.to_string())
        }
    }
}

/// Map a coordinator error as [`mutation_error`] does, except that `Stale`
/// becomes a revision conflict carrying the page's current revision. Only a
/// stale write calls `current_revision`, and its own error wins.
pub(crate) async fn stale_to_revision_conflict<Fut>(
    error: crate::vault::mutation_coordinator::MutationError,
    current_revision: impl FnOnce() -> Fut,
) -> error::ApiError
where
    Fut: std::future::Future<Output = Result<String, error::ApiError>>,
{
    match error {
        crate::vault::mutation_coordinator::MutationError::Stale(_) => {
            match current_revision().await {
                Ok(revision) => error::ApiError::revision_conflict(revision),
                Err(error) => error,
            }
        }
        error => mutation_error(error),
    }
}

/// Build the API router mounted at `/api/vault`.
pub fn api_router() -> Router<Arc<AppState>> {
    // Derived from a 250 MB decoded-content budget; see `archive_body_limit_bytes`.
    api_router_with_archive_limit(
        archive::archive_body_limit_bytes(250),
        archive::ArchiveViewConfig::default(),
        crate::FeatureFlags::default(),
    )
}

/// Build the API router with a custom archive ingest body limit (in bytes) and
/// a configuration-derived snapshot view policy.
pub fn api_router_with_archive_limit(
    archive_body_limit: usize,
    archive_view_config: archive::ArchiveViewConfig,
    features: crate::FeatureFlags,
) -> Router<Arc<AppState>> {
    let mut router = Router::new()
        .route("/events", axum::routing::get(events::event_stream))
        .merge(external_previews::router())
        .nest("/encryption", encryption::router())
        .nest("/pages", pages::router())
        .route("/bookmarks", axum::routing::post(bookmarks::create))
        .route("/projects", axum::routing::post(projects::ensure_project))
        .nest("/pages-move", pages::move_router())
        .nest("/pages-assign", pages::assign_router())
        .route(
            "/pages-export/word/{*path}",
            axum::routing::get(page_export::export_word),
        )
        .route(
            "/pages-export/html/{*path}",
            axum::routing::get(page_export::export_html),
        )
        .nest("/rubbish", rubbish::router())
        .nest("/sync", sync::router())
        .route(
            "/pages-assign-bulk",
            axum::routing::post(pages::assign_bulk),
        )
        .nest("/folders", folders::router())
        .nest("/folders-move", folders::move_router())
        .nest("/attachments", attachments::router())
        .nest(
            "/archive",
            archive::router_with_body_limit(archive_body_limit, archive_view_config),
        )
        .nest("/cas", archive::cas_router())
        .nest("/index", index_routes::router())
        .nest("/mcp", mcp_analytics::router())
        .nest("/journal", journal::router())
        .nest("/ai-journal", ai_journal::router())
        .nest("/tasks", tasks::router())
        .nest("/conversations", conversations::router())
        .nest("/board", board::router())
        .nest("/agenda", agenda::router())
        .nest("/bases", bases::router())
        .nest("/base-templates", base_templates::router())
        .nest("/base-render", base_render::router())
        .nest("/query", query::router())
        .nest("/quires", quires::router())
        .nest("/blocks", blocks::router())
        .route("/bcl", axum::routing::get(bcl::get_bcl))
        .route(
            "/location",
            axum::routing::get(location::get_location).put(location::put_location),
        )
        .route("/geocode", axum::routing::get(location::geocode_search))
        .route("/uptime", axum::routing::get(uptime::get_uptime))
        .merge(deeplink::router());

    if features.academic {
        router = router.nest("/academic", academic::router());
    }
    if features.feeds {
        router = router.nest("/feeds", feeds::router());
    }

    router
}
