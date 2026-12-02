use crate::DictionaryError;
use crate::install::install_async;
use crate::store::{DictionaryStore, OpenStoreOutcome, StoreMetadata};
use clep_config::DictionarySettings;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Installation lifecycle state for the local Webster's 1913 dictionary runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DictionaryInstallState {
    NotInstalled,
    Installing,
    Ready,
    Error,
}

/// Snapshot of the dictionary's installation state, metadata, and active install progress.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictionaryStatus {
    pub state: DictionaryInstallState,
    pub needs_rebuild: bool,
    pub word_count: Option<u64>,
    pub bookname: Option<String>,
    pub wotd_pool_size: Option<u64>,
    pub phase: Option<String>,
    pub progress_pct: Option<u8>,
    pub error: Option<String>,
}

impl DictionaryStatus {
    fn not_installed(needs_rebuild: bool) -> Self {
        Self {
            state: DictionaryInstallState::NotInstalled,
            needs_rebuild,
            word_count: None,
            bookname: None,
            wotd_pool_size: None,
            phase: None,
            progress_pct: None,
            error: None,
        }
    }

    fn installing(phase: impl Into<String>, progress_pct: u8, needs_rebuild: bool) -> Self {
        Self {
            state: DictionaryInstallState::Installing,
            needs_rebuild,
            word_count: None,
            bookname: None,
            wotd_pool_size: None,
            phase: Some(phase.into()),
            progress_pct: Some(progress_pct.min(100)),
            error: None,
        }
    }

    fn ready(meta: &StoreMetadata) -> Self {
        Self {
            state: DictionaryInstallState::Ready,
            needs_rebuild: false,
            word_count: Some(meta.word_count),
            bookname: Some(meta.bookname.clone()),
            wotd_pool_size: Some(meta.wotd_pool_size),
            phase: None,
            progress_pct: None,
            error: None,
        }
    }

    fn error(message: impl Into<String>) -> Self {
        Self {
            state: DictionaryInstallState::Error,
            needs_rebuild: false,
            word_count: None,
            bookname: None,
            wotd_pool_size: None,
            phase: None,
            progress_pct: None,
            error: Some(message.into()),
        }
    }
}

/// Thread-safe handle managing the active read-only [`DictionaryStore`] and background installs.
#[derive(Debug)]
pub struct DictionaryRuntime {
    settings: Option<DictionarySettings>,
    store: RwLock<Option<Arc<DictionaryStore>>>,
    status: RwLock<DictionaryStatus>,
    install_lock: tokio::sync::Mutex<()>,
}

impl DictionaryRuntime {
    fn with_state(
        settings: Option<DictionarySettings>,
        store: Option<Arc<DictionaryStore>>,
        status: DictionaryStatus,
    ) -> Self {
        Self {
            settings,
            store: RwLock::new(store),
            status: RwLock::new(status),
            install_lock: tokio::sync::Mutex::new(()),
        }
    }

    /// Creates an isolated uninstalled runtime without reading disk or resolving user data dirs.
    pub fn uninstalled() -> Self {
        Self::with_state(None, None, DictionaryStatus::not_installed(false))
    }

    /// Opens the configured dictionary store if present, reporting missing or rebuild-needed states.
    pub fn open(settings: &DictionarySettings) -> Self {
        let db_path = match settings.resolved_db_path() {
            Ok(path) => path,
            Err(msg) => {
                return Self::with_state(
                    Some(settings.clone()),
                    None,
                    DictionaryStatus::error(msg),
                );
            }
        };

        match DictionaryStore::open(&db_path) {
            Ok(OpenStoreOutcome::Ready(store)) => {
                let status = DictionaryStatus::ready(store.metadata());
                Self::with_state(Some(settings.clone()), Some(Arc::new(store)), status)
            }
            Ok(OpenStoreOutcome::Missing) => Self::with_state(
                Some(settings.clone()),
                None,
                DictionaryStatus::not_installed(false),
            ),
            Ok(OpenStoreOutcome::NeedsRebuild { .. }) => Self::with_state(
                Some(settings.clone()),
                None,
                DictionaryStatus::not_installed(true),
            ),
            Err(err) => Self::with_state(
                Some(settings.clone()),
                None,
                DictionaryStatus::error(err.to_string()),
            ),
        }
    }

    /// Returns a consistent snapshot of the current installation status and metadata.
    pub fn status(&self) -> DictionaryStatus {
        self.status.read().clone()
    }

    /// Returns the live [`DictionaryStore`] handle, or [`DictionaryError::NotInstalled`] if unavailable.
    pub fn store(&self) -> Result<Arc<DictionaryStore>, DictionaryError> {
        self.store
            .read()
            .as_ref()
            .map(Arc::clone)
            .ok_or(DictionaryError::NotInstalled)
    }

    /// Starts an asynchronous install/rebuild if not already installing (or `Ready` without `force`).
    pub fn start_install(self: &Arc<Self>, force: bool) -> DictionaryStatus {
        let Some(settings) = self.settings.clone() else {
            let mut status = self.status.write();
            *status =
                DictionaryStatus::error("dictionary installation requires configured settings");
            return status.clone();
        };

        let (handle, initial) = {
            let mut status = self.status.write();
            match status.state {
                DictionaryInstallState::Installing => return status.clone(),
                DictionaryInstallState::Ready if !force => return status.clone(),
                _ => match tokio::runtime::Handle::try_current() {
                    Ok(handle) => {
                        *status = DictionaryStatus::installing("starting", 0, status.needs_rebuild);
                        (handle, status.clone())
                    }
                    Err(_) => {
                        *status = DictionaryStatus::error(
                            "no active async runtime available for background dictionary install",
                        );
                        return status.clone();
                    }
                },
            }
        };

        let runtime = Arc::clone(self);
        handle.spawn(async move {
            let _guard = runtime.install_lock.lock().await;
            runtime.run_install_task(&settings).await;
        });

        initial
    }

    async fn run_install_task(self: &Arc<Self>, settings: &DictionarySettings) {
        let outcome = self.execute_install(settings).await;
        match outcome {
            Ok(new_store) => {
                let meta = new_store.metadata().clone();
                // Swap store before marking Ready so callers polling Ready immediately see the store.
                *self.store.write() = Some(Arc::new(new_store));
                *self.status.write() = DictionaryStatus::ready(&meta);
            }
            Err(err) => {
                *self.status.write() = DictionaryStatus::error(err.to_string());
            }
        }
    }

    async fn execute_install(
        self: &Arc<Self>,
        settings: &DictionarySettings,
    ) -> Result<DictionaryStore, DictionaryError> {
        let db_path = settings
            .resolved_db_path()
            .map_err(DictionaryError::Config)?;

        let progress_runtime = Arc::clone(self);
        install_async(settings, None, move |phase, pct| {
            let mut status = progress_runtime.status.write();
            if status.state == DictionaryInstallState::Installing {
                status.phase = Some(phase.to_string());
                status.progress_pct = Some(pct.min(100));
            }
        })
        .await?;

        let reopened = tokio::task::spawn_blocking(move || DictionaryStore::open(&db_path))
            .await
            .map_err(|err| {
                DictionaryError::Io(std::io::Error::other(format!(
                    "dictionary reopen task panicked: {err}"
                )))
            })??;

        match reopened {
            OpenStoreOutcome::Ready(store) => Ok(store),
            other => Err(DictionaryError::InvalidStarDict(format!(
                "newly installed store failed to open cleanly: {other:?}"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::install::test_helpers::{build_stardict_tar_gz_bytes, write_stardict_fixture_dir};
    use crate::install::{install_sync, verify_sha256};
    use sha2::{Digest, Sha256};
    use std::time::Duration;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    async fn poll_until_settled(runtime: &DictionaryRuntime) -> DictionaryStatus {
        for _ in 0..200 {
            let status = runtime.status();
            if status.state != DictionaryInstallState::Installing {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!(
            "timed out waiting for dictionary install; last status: {:?}",
            runtime.status()
        );
    }

    #[tokio::test]
    async fn downloads_from_mock_server_and_hot_swaps_runtime() {
        let server = MockServer::start().await;
        let archive = build_stardict_tar_gz_bytes();

        Mock::given(method("GET"))
            .and(path("/web1913.tar.gz"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(archive))
            .expect(2)
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("web1913.db");
        let settings = DictionarySettings {
            db_path: Some(db_path.clone()),
            source_path: None,
            source_url: Some(format!("{}/web1913.tar.gz", server.uri())),
            wotd_seed: Some(7),
        };

        let runtime = Arc::new(DictionaryRuntime::open(&settings));
        assert_eq!(runtime.status().state, DictionaryInstallState::NotInstalled);
        assert!(matches!(
            runtime.store(),
            Err(DictionaryError::NotInstalled)
        ));

        let started = runtime.start_install(false);
        assert_eq!(started.state, DictionaryInstallState::Installing);

        // Concurrent call while installing must coalesce without starting another download.
        let coalesced = runtime.start_install(false);
        assert_eq!(coalesced.state, DictionaryInstallState::Installing);

        let settled = poll_until_settled(&runtime).await;
        assert_eq!(
            settled.state,
            DictionaryInstallState::Ready,
            "status={settled:?}"
        );
        assert_eq!(settled.word_count, Some(2));
        assert_eq!(settled.bookname.as_deref(), Some("Webster's 1913 Test"));
        assert!(!settled.needs_rebuild);

        // Non-forced install while Ready is a no-op.
        let redundant = runtime.start_install(false);
        assert_eq!(redundant.state, DictionaryInstallState::Ready);

        let store = runtime.store().unwrap();
        let lookup = store.lookup("Apricity").unwrap().unwrap();
        assert_eq!(lookup.entry.headword, "Apricity");

        // Forced reinstall while Ready refreshes the store.
        let forced = runtime.start_install(true);
        assert_eq!(forced.state, DictionaryInstallState::Installing);
        let resettled = poll_until_settled(&runtime).await;
        assert_eq!(resettled.state, DictionaryInstallState::Ready);
        assert_eq!(
            runtime
                .store()
                .unwrap()
                .lookup("Halcyon")
                .unwrap()
                .unwrap()
                .entry
                .headword,
            "Halcyon"
        );
    }

    #[tokio::test]
    async fn checksum_mismatch_preserves_existing_store() {
        let tmp = tempfile::tempdir().unwrap();
        let src_dir = tmp.path().join("src");
        write_stardict_fixture_dir(&src_dir);
        let db_path = tmp.path().join("web1913.db");

        let seed_settings = DictionarySettings {
            db_path: Some(db_path.clone()),
            source_path: Some(src_dir),
            source_url: None,
            wotd_seed: Some(11),
        };
        install_sync(&seed_settings, None, |_, _| {}).unwrap();
        let original_db_bytes = std::fs::read(&db_path).unwrap();

        let expected = format!("{:x}", Sha256::digest(b"valid archive bytes"));
        let err = verify_sha256(b"tampered archive bytes", &expected).unwrap_err();
        assert!(matches!(err, DictionaryError::ChecksumMismatch { .. }));

        // Verify tampered archive bytes over HTTP fail checksum validation without touching DB.
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/tampered.tgz"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"tampered payload".to_vec()))
            .mount(&server)
            .await;

        let wrong_err = crate::install::install_from_url_with_checksum(
            &format!("{}/tampered.tgz", server.uri()),
            Some(&expected),
            &db_path,
            11,
            |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(matches!(
            wrong_err,
            DictionaryError::ChecksumMismatch { .. }
        ));
        assert_eq!(std::fs::read(&db_path).unwrap(), original_db_bytes);

        // Verify a failing HTTP reinstall also leaves the live store and DB intact.
        Mock::given(method("GET"))
            .and(path("/broken.tgz"))
            .respond_with(ResponseTemplate::new(500))
            .mount(&server)
            .await;

        let broken_settings = DictionarySettings {
            db_path: Some(db_path.clone()),
            source_path: None,
            source_url: Some(format!("{}/broken.tgz", server.uri())),
            wotd_seed: Some(11),
        };
        let runtime_with_existing = Arc::new(DictionaryRuntime::open(&broken_settings));
        assert_eq!(
            runtime_with_existing.status().state,
            DictionaryInstallState::Ready
        );

        let started = runtime_with_existing.start_install(true);
        assert_eq!(started.state, DictionaryInstallState::Installing);
        let settled = poll_until_settled(&runtime_with_existing).await;
        assert_eq!(settled.state, DictionaryInstallState::Error);
        assert!(
            settled.error.as_deref().unwrap_or_default().contains("500"),
            "expected HTTP 500 error, got: {:?}",
            settled.error
        );
        assert_eq!(std::fs::read(&db_path).unwrap(), original_db_bytes);

        // Existing store handle and on-disk DB remain intact and queryable.
        let store = runtime_with_existing.store().unwrap();
        let lookup = store.lookup("Halcyon").unwrap().unwrap();
        assert_eq!(lookup.entry.headword, "Halcyon");
    }

    #[test]
    fn installs_offline_from_local_source_path() {
        let tmp = tempfile::tempdir().unwrap();
        let src_dir = tmp.path().join("local-stardict");
        write_stardict_fixture_dir(&src_dir);
        let db_path = tmp.path().join("nested/web1913.db");

        let settings = DictionarySettings {
            db_path: Some(db_path.clone()),
            source_path: Some(src_dir),
            source_url: Some("http://127.0.0.1:9/must-not-be-called".to_string()),
            wotd_seed: Some(17),
        };

        let meta = install_sync(&settings, None, |_, _| {}).unwrap();
        assert_eq!(meta.word_count, 2);

        let runtime = DictionaryRuntime::open(&settings);
        let status = runtime.status();
        assert_eq!(status.state, DictionaryInstallState::Ready);
        assert_eq!(status.word_count, Some(2));
        let entry = runtime
            .store()
            .unwrap()
            .lookup("Apricity")
            .unwrap()
            .unwrap();
        assert_eq!(entry.entry.headword, "Apricity");
    }

    #[tokio::test]
    async fn runtime_start_install_supports_offline_local_source_path() {
        let tmp = tempfile::tempdir().unwrap();
        let src_dir = tmp.path().join("local-stardict");
        write_stardict_fixture_dir(&src_dir);
        let db_path = tmp.path().join("web1913.db");

        let settings = DictionarySettings {
            db_path: Some(db_path),
            source_path: Some(src_dir),
            source_url: Some("http://127.0.0.1:9/must-not-be-called".to_string()),
            wotd_seed: Some(23),
        };

        let runtime = Arc::new(DictionaryRuntime::open(&settings));
        assert_eq!(runtime.status().state, DictionaryInstallState::NotInstalled);

        let started = runtime.start_install(false);
        assert_eq!(started.state, DictionaryInstallState::Installing);

        let settled = poll_until_settled(&runtime).await;
        assert_eq!(settled.state, DictionaryInstallState::Ready);
        assert_eq!(settled.word_count, Some(2));
        assert_eq!(runtime.store().unwrap().metadata().wotd_seed, 23);
    }

    #[test]
    fn uninstalled_runtime_reports_not_installed_without_touching_disk() {
        let runtime = Arc::new(DictionaryRuntime::uninstalled());
        let status = runtime.status();
        assert_eq!(status.state, DictionaryInstallState::NotInstalled);
        assert!(!status.needs_rebuild);
        assert!(status.word_count.is_none());
        assert!(matches!(
            runtime.store(),
            Err(DictionaryError::NotInstalled)
        ));

        let install_status = runtime.start_install(false);
        assert_eq!(install_status.state, DictionaryInstallState::Error);
        assert!(install_status.error.is_some());
        assert_eq!(runtime.status().state, DictionaryInstallState::Error);
    }

    #[test]
    fn open_reports_needs_rebuild_for_outdated_schema_and_serializes_snake_case() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("old.db");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta (key, value) VALUES ('schema_version', '0');",
        )
        .unwrap();
        drop(conn);

        let settings = DictionarySettings {
            db_path: Some(db_path),
            ..DictionarySettings::default()
        };
        let runtime = DictionaryRuntime::open(&settings);
        let status = runtime.status();
        assert_eq!(status.state, DictionaryInstallState::NotInstalled);
        assert!(status.needs_rebuild);

        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["state"], "not_installed");
        assert_eq!(json["needs_rebuild"], true);
    }

    #[tokio::test]
    async fn start_install_without_tokio_runtime_preserves_installing_and_ready_states() {
        let tmp = tempfile::tempdir().unwrap();
        let src_dir = tmp.path().join("local-stardict");
        write_stardict_fixture_dir(&src_dir);
        let db_path = tmp.path().join("web1913.db");

        let settings = DictionarySettings {
            db_path: Some(db_path),
            source_path: Some(src_dir),
            source_url: None,
            wotd_seed: Some(31),
        };
        let runtime = Arc::new(DictionaryRuntime::open(&settings));

        // Hold install_lock so the spawned install remains deterministically in `Installing`.
        let held_lock = runtime.install_lock.lock().await;
        let started = runtime.start_install(false);
        assert_eq!(started.state, DictionaryInstallState::Installing);

        // A plain OS thread has no Tokio runtime; calling start_install(false) must short-circuit
        // without clobbering the active Installing state into Error.
        let rt_for_thread = Arc::clone(&runtime);
        let from_sync_during_install =
            std::thread::spawn(move || rt_for_thread.start_install(false))
                .join()
                .unwrap();
        assert_eq!(
            from_sync_during_install.state,
            DictionaryInstallState::Installing
        );
        assert_eq!(runtime.status().state, DictionaryInstallState::Installing);

        drop(held_lock);
        let settled = poll_until_settled(&runtime).await;
        assert_eq!(settled.state, DictionaryInstallState::Ready);

        // Calling start_install(false) from a non-Tokio thread while Ready must remain a Ready no-op.
        let rt_for_thread = Arc::clone(&runtime);
        let from_sync_when_ready = std::thread::spawn(move || rt_for_thread.start_install(false))
            .join()
            .unwrap();
        assert_eq!(from_sync_when_ready.state, DictionaryInstallState::Ready);
        assert_eq!(from_sync_when_ready.word_count, Some(2));
        assert_eq!(runtime.status().state, DictionaryInstallState::Ready);
        assert!(runtime.store().is_ok());
    }

    #[test]
    fn start_install_without_tokio_runtime_errors_when_not_installed() {
        let tmp = tempfile::tempdir().unwrap();
        let src_dir = tmp.path().join("local-stardict");
        write_stardict_fixture_dir(&src_dir);

        let settings = DictionarySettings {
            db_path: Some(tmp.path().join("web1913.db")),
            source_path: Some(src_dir),
            source_url: None,
            wotd_seed: None,
        };
        let runtime = Arc::new(DictionaryRuntime::open(&settings));
        assert_eq!(runtime.status().state, DictionaryInstallState::NotInstalled);

        let status = runtime.start_install(false);
        assert_eq!(status.state, DictionaryInstallState::Error);
        assert!(
            status
                .error
                .as_deref()
                .unwrap_or_default()
                .contains("no active async runtime")
        );
    }
}
