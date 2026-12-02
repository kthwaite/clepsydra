use crate::DictionaryError;
use crate::stardict::read_stardict_source;
use crate::store::{StoreMetadata, build_store_atomic};
use clep_config::DictionarySettings;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tempfile::TempPath;
use tokio::io::AsyncWriteExt;

/// Pinned immutable GitHub raw URL for the upstream Webster's 1913 StarDict tarball.
pub const DEFAULT_STARDICT_ARCHIVE_URL: &str = "https://raw.githubusercontent.com/ahacop/websters-dict-1913-stardict/7f9c6d6725eb1b0d8545a6f74904610fa2a2c71e/stardict-dictd-web1913-2.4.2.tgz";

/// Verified lowercase hex SHA-256 digest of [`DEFAULT_STARDICT_ARCHIVE_URL`].
pub const DEFAULT_STARDICT_SHA256: &str =
    "44bc44574277fe28fb7ee0b3fb4eee8fece77c1d27e8f1535bedaffb40776b43";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
const APPROX_ARCHIVE_BYTES: u64 = 12 * 1024 * 1024;

/// Verifies that `bytes` match the expected hex-encoded SHA-256 digest.
pub fn verify_sha256(bytes: &[u8], expected_hex: &str) -> Result<(), DictionaryError> {
    let actual = format!("{:x}", Sha256::digest(bytes));
    verify_sha256_hex(&actual, expected_hex)
}

fn verify_sha256_hex(actual_hex: &str, expected_hex: &str) -> Result<(), DictionaryError> {
    let expected_trimmed = expected_hex.trim();
    if actual_hex.eq_ignore_ascii_case(expected_trimmed) {
        Ok(())
    } else {
        Err(DictionaryError::ChecksumMismatch {
            expected: expected_trimmed.to_ascii_lowercase(),
            actual: actual_hex.to_ascii_lowercase(),
        })
    }
}

fn detect_archive_extension(url: &str) -> Option<&'static str> {
    let path_only = reqwest::Url::parse(url)
        .map(|parsed| parsed.path().to_string())
        .unwrap_or_else(|_| url.split(['?', '#']).next().unwrap_or_default().to_string());
    let file_name = path_only.rsplit('/').next().unwrap_or_default();
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".tar.gz") {
        Some(".tar.gz")
    } else if lower.ends_with(".tgz") {
        Some(".tgz")
    } else if lower.ends_with(".zip") {
        Some(".zip")
    } else {
        None
    }
}

/// Determines the temporary archive filename extension from a URL path, defaulting to `.tgz`.
pub fn archive_extension_for_url(url: &str) -> &'static str {
    detect_archive_extension(url).unwrap_or(".tgz")
}

fn resolve_archive_extension(response_url: &str, original_url: &str) -> &'static str {
    detect_archive_extension(response_url)
        .or_else(|| detect_archive_extension(original_url))
        .unwrap_or(".tgz")
}

fn index_source_sync(
    source_path: &Path,
    db_path: &Path,
    source_label: &str,
    wotd_seed: u64,
) -> Result<StoreMetadata, DictionaryError> {
    let data = read_stardict_source(source_path)?;
    build_store_atomic(&data, db_path, source_label, wotd_seed)
}

async fn index_source_async(
    source_path: PathBuf,
    db_path: PathBuf,
    source_label: String,
    wotd_seed: u64,
    on_progress: &(dyn Fn(&str, u8) + Send + Sync),
) -> Result<StoreMetadata, DictionaryError> {
    on_progress("indexing", 70);
    let metadata = tokio::task::spawn_blocking(move || {
        index_source_sync(&source_path, &db_path, &source_label, wotd_seed)
    })
    .await
    .map_err(|err| {
        DictionaryError::Io(std::io::Error::other(format!(
            "dictionary indexing task panicked: {err}"
        )))
    })??;
    on_progress("indexing", 100);
    Ok(metadata)
}

/// Downloads a StarDict archive from `url`, verifies an optional SHA-256 digest, and builds the SQLite store.
pub async fn install_from_url_with_checksum(
    url: &str,
    expected_sha256: Option<&str>,
    db_path: &Path,
    wotd_seed: u64,
    on_progress: impl Fn(&str, u8) + Send + Sync,
) -> Result<StoreMetadata, DictionaryError> {
    let temp_archive =
        download_archive_to_temp(url, expected_sha256, db_path, &on_progress).await?;
    let metadata = index_source_async(
        temp_archive.to_path_buf(),
        db_path.to_path_buf(),
        url.to_string(),
        wotd_seed,
        &on_progress,
    )
    .await?;
    drop(temp_archive);
    Ok(metadata)
}

/// Installs the dictionary asynchronously from `path_override`, `settings.source_path`, or download URL.
pub async fn install_async(
    settings: &DictionarySettings,
    path_override: Option<&Path>,
    on_progress: impl Fn(&str, u8) + Send + Sync,
) -> Result<StoreMetadata, DictionaryError> {
    let db_path = settings
        .resolved_db_path()
        .map_err(DictionaryError::Config)?;
    let wotd_seed = settings.wotd_seed.unwrap_or(crate::DEFAULT_WOTD_SEED);

    if let Some(source_path) = resolve_local_source(settings, path_override) {
        let source_label = source_path.display().to_string();
        return index_source_async(source_path, db_path, source_label, wotd_seed, &on_progress)
            .await;
    }

    let (url, expected_sha256) = resolve_source_url(settings)?;
    install_from_url_with_checksum(&url, expected_sha256, &db_path, wotd_seed, on_progress).await
}

/// Synchronously installs the dictionary from `path_override`, `settings.source_path`, or download URL.
pub fn install_sync(
    settings: &DictionarySettings,
    path_override: Option<&Path>,
    on_progress: impl Fn(&str, u8) + Send + Sync,
) -> Result<StoreMetadata, DictionaryError> {
    let db_path = settings
        .resolved_db_path()
        .map_err(DictionaryError::Config)?;
    let wotd_seed = settings.wotd_seed.unwrap_or(crate::DEFAULT_WOTD_SEED);

    if let Some(source_path) = resolve_local_source(settings, path_override) {
        let source_label = source_path.display().to_string();
        on_progress("indexing", 70);
        let metadata = index_source_sync(&source_path, &db_path, &source_label, wotd_seed)?;
        on_progress("indexing", 100);
        return Ok(metadata);
    }

    let (url, expected_sha256) = resolve_source_url(settings)?;
    run_async_blocking(install_from_url_with_checksum(
        &url,
        expected_sha256,
        &db_path,
        wotd_seed,
        on_progress,
    ))
}

fn resolve_local_source(
    settings: &DictionarySettings,
    path_override: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(raw) = path_override {
        let expanded = raw
            .to_str()
            .and_then(clep_config::expand_tilde)
            .unwrap_or_else(|| raw.to_path_buf());
        return Some(expanded);
    }
    settings.resolved_source_path()
}

pub(crate) fn resolve_source_url(
    settings: &DictionarySettings,
) -> Result<(String, Option<&'static str>), DictionaryError> {
    match settings.source_url.as_deref() {
        None => Ok((
            DEFAULT_STARDICT_ARCHIVE_URL.to_string(),
            Some(DEFAULT_STARDICT_SHA256),
        )),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(DictionaryError::Config(
                    "dictionary source_url must not be empty".to_string(),
                ));
            }
            if trimmed == DEFAULT_STARDICT_ARCHIVE_URL {
                Ok((trimmed.to_string(), Some(DEFAULT_STARDICT_SHA256)))
            } else {
                Ok((trimmed.to_string(), None))
            }
        }
    }
}

fn ensure_parent_dir(dest_path: &Path) -> Result<PathBuf, DictionaryError> {
    let parent = match dest_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    if parent != Path::new(".") {
        std::fs::create_dir_all(&parent)?;
    }
    Ok(parent)
}

fn compute_download_progress(downloaded: u64, content_length: Option<u64>) -> u8 {
    match content_length {
        Some(total) if total > 0 => ((downloaded.min(total).saturating_mul(60)) / total) as u8,
        _ => {
            ((downloaded.min(APPROX_ARCHIVE_BYTES).saturating_mul(59)) / APPROX_ARCHIVE_BYTES) as u8
        }
    }
}

async fn download_archive_to_temp(
    url: &str,
    expected_sha256: Option<&str>,
    db_path: &Path,
    on_progress: &(dyn Fn(&str, u8) + Send + Sync),
) -> Result<TempPath, DictionaryError> {
    let parent_dir = ensure_parent_dir(db_path)?;

    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .user_agent(concat!("clepsydra/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| DictionaryError::Http(format!("failed to build HTTP client: {err}")))?;

    on_progress("downloading", 0);
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|err| DictionaryError::Http(format!("request to {url} failed: {err}")))?;

    if !response.status().is_success() {
        return Err(DictionaryError::Http(format!(
            "download from {url} failed with HTTP {}",
            response.status()
        )));
    }

    let ext = resolve_archive_extension(response.url().as_str(), url);
    let content_length = response.content_length();
    let named_tmp = tempfile::Builder::new()
        .prefix("clep-dict-download-")
        .suffix(ext)
        .tempfile_in(&parent_dir)?;
    let (std_file, temp_path) = named_tmp.into_parts();
    let mut file = tokio::fs::File::from_std(std_file);

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_pct: u8 = 0;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| DictionaryError::Http(format!("download stream from {url} failed: {err}")))?
    {
        hasher.update(&chunk);
        file.write_all(&chunk).await?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        let pct = compute_download_progress(downloaded, content_length);
        if pct > last_pct {
            last_pct = pct;
            on_progress("downloading", pct);
        }
    }

    file.flush().await?;
    drop(file);

    if last_pct < 60 {
        on_progress("downloading", 60);
    }

    if let Some(expected) = expected_sha256 {
        let actual_hex = format!("{:x}", hasher.finalize());
        verify_sha256_hex(&actual_hex, expected)?;
    }

    Ok(temp_path)
}

fn run_async_blocking<F, T>(fut: F) -> Result<T, DictionaryError>
where
    F: std::future::Future<Output = Result<T, DictionaryError>> + Send,
    T: Send,
{
    let exec = || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        rt.block_on(fut)
    };

    // Avoid panicking if a caller invokes `install_sync` from inside an active Tokio runtime.
    if tokio::runtime::Handle::try_current().is_ok() {
        std::thread::scope(|scope| {
            scope.spawn(exec).join().map_err(|_| {
                DictionaryError::Io(std::io::Error::other("dictionary download thread panicked"))
            })?
        })
    } else {
        exec()
    }
}

#[cfg(test)]
pub(crate) mod test_helpers {
    use flate2::{Compression, write::GzEncoder};
    use std::fs::File;
    use std::io::Write;
    use std::path::Path;
    use zip::write::SimpleFileOptions;

    pub fn write_stardict_fixture_dir(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        let mut dict_bytes = Vec::new();
        let mut idx_bytes = Vec::new();

        let entries = [
            (
                "Apricity",
                "Apricity, n. Etym: [L. apricitas.] 1. The warmth of the sun in winter, a genial and cheering mildness of weather.\n\"Sweet apricity of December noons.\" --Cockeram.\n[1913 Webster]",
            ),
            (
                "Halcyon",
                "Halcyon, n. Etym: [L., fr. Gr. kingfisher.] 1. (Poet.) A fabled bird supposed to breed in a nest floating on the sea at the winter solstice.\n[1913 Webster]",
            ),
        ];

        for (word, def) in entries {
            let offset = dict_bytes.len() as u32;
            dict_bytes.extend_from_slice(def.as_bytes());
            let size = (dict_bytes.len() as u32) - offset;
            idx_bytes.extend_from_slice(word.as_bytes());
            idx_bytes.push(0);
            idx_bytes.extend_from_slice(&offset.to_be_bytes());
            idx_bytes.extend_from_slice(&size.to_be_bytes());
        }

        let ifo = format!(
            "StarDict's dict ifo file\nversion=2.4.2\nwordcount={}\nidxfilesize={}\nbookname=Webster's 1913 Test\nsametypesequence=m\n",
            entries.len(),
            idx_bytes.len()
        );
        std::fs::write(dir.join("web1913.ifo"), ifo).unwrap();
        std::fs::write(dir.join("web1913.idx"), &idx_bytes).unwrap();
        std::fs::write(dir.join("web1913.dict"), &dict_bytes).unwrap();
    }

    pub fn build_stardict_tar_gz_bytes() -> Vec<u8> {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        write_stardict_fixture_dir(&src);

        let tar_path = tmp.path().join("fixture.tar.gz");
        let file = File::create(&tar_path).unwrap();
        let enc = GzEncoder::new(file, Compression::default());
        let mut tar = tar::Builder::new(enc);
        tar.append_dir_all("stardict-web1913", &src).unwrap();
        tar.into_inner().unwrap().finish().unwrap();

        std::fs::read(&tar_path).unwrap()
    }

    pub fn build_stardict_zip_bytes() -> Vec<u8> {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        write_stardict_fixture_dir(&src);

        let zip_path = tmp.path().join("fixture.zip");
        let file = File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        for name in ["web1913.ifo", "web1913.idx", "web1913.dict"] {
            writer
                .start_file(format!("stardict-web1913/{name}"), opts)
                .unwrap();
            let bytes = std::fs::read(src.join(name)).unwrap();
            writer.write_all(&bytes).unwrap();
        }
        writer.finish().unwrap();

        std::fs::read(&zip_path).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::test_helpers::{
        build_stardict_tar_gz_bytes, build_stardict_zip_bytes, write_stardict_fixture_dir,
    };
    use super::*;
    use sha2::{Digest, Sha256};
    use std::sync::Mutex;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn pinned_constants_match_expected_format() {
        assert!(DEFAULT_STARDICT_ARCHIVE_URL.starts_with("https://raw.githubusercontent.com/"));
        assert!(DEFAULT_STARDICT_ARCHIVE_URL.ends_with(".tgz"));
        assert_eq!(DEFAULT_STARDICT_SHA256.len(), 64);
        assert!(
            DEFAULT_STARDICT_SHA256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        );
    }

    #[test]
    fn resolve_source_url_enforces_pinned_sha_for_default_and_skips_custom() {
        let default_settings = DictionarySettings::default();
        let (url, sha) = resolve_source_url(&default_settings).unwrap();
        assert_eq!(url, DEFAULT_STARDICT_ARCHIVE_URL);
        assert_eq!(sha, Some(DEFAULT_STARDICT_SHA256));

        let same_url = DictionarySettings {
            source_url: Some(DEFAULT_STARDICT_ARCHIVE_URL.to_string()),
            ..DictionarySettings::default()
        };
        let (_, sha_same) = resolve_source_url(&same_url).unwrap();
        assert_eq!(sha_same, Some(DEFAULT_STARDICT_SHA256));

        let custom = DictionarySettings {
            source_url: Some("https://mirror.example.test/web1913.tgz".to_string()),
            ..DictionarySettings::default()
        };
        let (custom_url, custom_sha) = resolve_source_url(&custom).unwrap();
        assert_eq!(custom_url, "https://mirror.example.test/web1913.tgz");
        assert_eq!(custom_sha, None);

        let empty = DictionarySettings {
            source_url: Some("   ".to_string()),
            ..DictionarySettings::default()
        };
        assert!(matches!(
            resolve_source_url(&empty),
            Err(DictionaryError::Config(_))
        ));
    }

    #[test]
    fn archive_extension_for_url_preserves_formats_and_defaults_to_tgz() {
        assert_eq!(
            archive_extension_for_url("https://example.com/dict/web1913.tar.gz"),
            ".tar.gz"
        );
        assert_eq!(
            archive_extension_for_url("https://example.com/dict/web1913.tgz?raw=1#frag"),
            ".tgz"
        );
        assert_eq!(
            archive_extension_for_url("https://example.com/dict/WEB1913.ZIP"),
            ".zip"
        );
        assert_eq!(
            archive_extension_for_url("https://example.com/download"),
            ".tgz"
        );
        assert_eq!(
            resolve_archive_extension(
                "https://cdn.example.com/dict/web1913.zip?dl=1",
                "https://example.com/latest"
            ),
            ".zip"
        );
        assert_eq!(
            resolve_archive_extension(
                "https://cdn.example.com/dict/web1913.tar.gz",
                "https://example.com/latest"
            ),
            ".tar.gz"
        );
        assert_eq!(
            resolve_archive_extension(
                "https://cdn.example.com/blob?id=1",
                "https://example.com/dict/web1913.zip"
            ),
            ".zip"
        );
    }

    #[test]
    fn verify_sha256_accepts_matching_and_rejects_tampered_bytes() {
        let data = b"webster-1913-payload";
        let expected = format!("{:x}", Sha256::digest(data));
        assert!(verify_sha256(data, &expected.to_ascii_uppercase()).is_ok());

        let err = verify_sha256(b"tampered", &expected).unwrap_err();
        assert!(matches!(err, DictionaryError::ChecksumMismatch { .. }));
    }

    #[tokio::test]
    async fn install_from_url_with_checksum_enforces_hash_and_cleans_temp_files() {
        let server = MockServer::start().await;
        let archive = build_stardict_tar_gz_bytes();
        let sha = format!("{:x}", Sha256::digest(&archive));

        Mock::given(method("GET"))
            .and(path("/archive-no-ext"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(archive.clone()))
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("dict/web1913.db");
        let phases = Mutex::new(Vec::new());

        let meta = install_from_url_with_checksum(
            &format!("{}/archive-no-ext", server.uri()),
            Some(&sha),
            &db_path,
            crate::DEFAULT_WOTD_SEED,
            |phase, pct| {
                phases.lock().unwrap().push((phase.to_string(), pct));
            },
        )
        .await
        .unwrap();

        assert_eq!(meta.word_count, 2);
        assert!(db_path.exists());
        {
            let recorded = phases.lock().unwrap();
            assert!(recorded.iter().any(|(p, _)| p == "downloading"));
            assert!(
                recorded
                    .iter()
                    .any(|(p, pct)| p == "indexing" && *pct == 100)
            );
        }

        // Temp archive should be cleaned up after install
        let entries: Vec<_> = std::fs::read_dir(db_path.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["web1913.db"]);

        // Now verify mismatch leaves existing DB intact and removes temp archive
        let original_bytes = std::fs::read(&db_path).unwrap();
        let wrong_sha = "0".repeat(64);
        let err = install_from_url_with_checksum(
            &format!("{}/archive-no-ext", server.uri()),
            Some(&wrong_sha),
            &db_path,
            crate::DEFAULT_WOTD_SEED,
            |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(matches!(err, DictionaryError::ChecksumMismatch { .. }));
        assert_eq!(std::fs::read(&db_path).unwrap(), original_bytes);

        let entries_after: Vec<_> = std::fs::read_dir(db_path.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries_after, vec!["web1913.db"]);
    }

    #[tokio::test]
    async fn install_from_url_supports_zip_archives() {
        let server = MockServer::start().await;
        let zip_bytes = build_stardict_zip_bytes();

        Mock::given(method("GET"))
            .and(path("/dict.zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(zip_bytes))
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("web1913.db");
        let meta = install_from_url_with_checksum(
            &format!("{}/dict.zip", server.uri()),
            None,
            &db_path,
            42,
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(meta.word_count, 2);
        assert_eq!(meta.wotd_seed, 42);
    }

    #[tokio::test]
    async fn install_from_url_follows_redirect_and_uses_redirected_zip_extension() {
        let server = MockServer::start().await;
        let zip_bytes = build_stardict_zip_bytes();

        Mock::given(method("GET"))
            .and(path("/latest"))
            .respond_with(
                ResponseTemplate::new(302)
                    .insert_header("location", format!("{}/files/dict.zip", server.uri())),
            )
            .mount(&server)
            .await;

        Mock::given(method("GET"))
            .and(path("/files/dict.zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(zip_bytes))
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("web1913.db");
        let meta = install_from_url_with_checksum(
            &format!("{}/latest", server.uri()),
            None,
            &db_path,
            7,
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(meta.word_count, 2);
        assert_eq!(meta.wotd_seed, 7);
    }

    #[test]
    fn install_sync_supports_path_override_over_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let override_dir = tmp.path().join("override");
        write_stardict_fixture_dir(&override_dir);
        let db_path = tmp.path().join("web1913.db");
        let settings = DictionarySettings {
            db_path: Some(db_path.clone()),
            source_path: Some(tmp.path().join("nonexistent-src")),
            source_url: Some("http://127.0.0.1:9/unused".to_string()),
            wotd_seed: Some(99),
        };

        let meta = install_sync(&settings, Some(&override_dir), |_, _| {}).unwrap();
        assert_eq!(meta.word_count, 2);
        assert_eq!(meta.wotd_seed, 99);
        assert!(db_path.exists());
    }

    #[tokio::test]
    async fn install_sync_downloads_over_http_even_inside_tokio_runtime() {
        let server = MockServer::start().await;
        let archive = build_stardict_tar_gz_bytes();

        Mock::given(method("GET"))
            .and(path("/sync.tgz"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(archive))
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("web1913.db");
        let settings = DictionarySettings {
            db_path: Some(db_path.clone()),
            source_path: None,
            source_url: Some(format!("{}/sync.tgz", server.uri())),
            wotd_seed: Some(5),
        };

        let meta = install_sync(&settings, None, |_, _| {}).unwrap();
        assert_eq!(meta.word_count, 2);
        assert_eq!(meta.wotd_seed, 5);
        assert!(db_path.exists());
    }
}
