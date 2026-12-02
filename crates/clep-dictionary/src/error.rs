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
