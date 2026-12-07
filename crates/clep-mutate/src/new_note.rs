use std::sync::Arc;

use clep_index::index_handle::IndexHandle;
use clep_vault::Vault;
use clep_vault::page::PageMeta;
use thiserror::Error;

use clep_vault::kind::Kind;
use clep_vault::path::VaultPath;

use crate::mutation_coordinator::{
    CreatePageCommand, MutationCoordinator, MutationError, MutationNotification,
};

#[derive(Debug, Error)]
pub enum NewNoteError {
    #[error("no config.toml found (checked: {0})")]
    ConfigNotFound(String),
    #[error("failed to parse config at {path}: {message}")]
    ConfigParse { path: String, message: String },
    #[error("config at {0} does not define [vault].root")]
    VaultRootMissing(String),
    #[error("note title cannot be empty")]
    EmptyTitle,
    #[error("failed to open vault: {0}")]
    VaultOpen(String),
    #[error("invalid new-note path: {0}")]
    InvalidPath(String),
    #[error("note already exists: {0}")]
    AlreadyExists(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

pub fn build_note_path(
    vault: &clep_vault::Vault,
    title: &str,
    created: chrono::DateTime<chrono::Utc>,
) -> Result<VaultPath, NewNoteError> {
    let short_id = clep_vault::block_id::generate_short_id();
    let filename = clep_vault::page_filename::page_filename(created, title, &short_id);

    let folder = vault
        .config()
        .vault
        .default_page_folder
        .trim()
        .trim_matches('/');

    let combined = if folder.is_empty() {
        filename
    } else {
        format!("{folder}/{filename}")
    };
    VaultPath::new(&combined).map_err(|e| NewNoteError::InvalidPath(e.to_string()))
}

/// Public for the workspace split; not part of the stable API.
pub fn build_projected_note_path(
    title: &str,
    created: chrono::DateTime<chrono::Utc>,
    kind: Kind,
    project: Option<&str>,
    short_id: &str,
) -> Result<VaultPath, NewNoteError> {
    let title = title.trim();
    if title.is_empty() {
        return Err(NewNoteError::EmptyTitle);
    }
    let filename = clep_vault::page_filename::page_filename(created, title, short_id);
    let folder = match project.map(str::trim).filter(|value| !value.is_empty()) {
        Some(project) => format!("{}/{project}", kind.canonical_folder()),
        None => kind.canonical_folder().to_string(),
    };
    VaultPath::new(&format!("{folder}/{filename}"))
        .map_err(|error| NewNoteError::InvalidPath(error.to_string()))
}

/// The picker creates a declaration only if the index still has no matching
/// slug. Ordinary PROJECT page creation remains free to add another page.
pub async fn ensure_project(
    coordinator: &MutationCoordinator,
    vault: &Vault,
    index: &IndexHandle,
    slug: String,
    now: chrono::DateTime<chrono::Utc>,
    notify: Arc<dyn Fn(MutationNotification) + Send + Sync>,
) -> Result<(String, bool), MutationError> {
    clep_vault::project::validate_slug(&slug)
        .map_err(|error| MutationError::InvalidInput(error.to_string()))?;
    let path = build_projected_note_path(
        &slug,
        now,
        Kind::Project,
        Some(&slug),
        &clep_vault::block_id::generate_short_id(),
    )
    .map_err(|error| MutationError::InvalidInput(error.to_string()))?;
    // Two pickers may have allocated different filenames for the same
    // (case-insensitive) draft. Lock the common folder as well as the target,
    // through durable publication AND indexing; unrelated writes proceed.
    let folded = slug.to_lowercase();
    let folder = VaultPath::new(&format!("projects/{folded}"))
        .map_err(|error| MutationError::InvalidInput(error.to_string()))?;
    let guard = coordinator.lock_paths(&[folder, path.clone()]).await;
    let exact = slug.clone();
    let existing = index
        .with_index(move |index, _| {
            // SQLite's default NOCASE folds only ASCII, unlike the picker.
            let mut statement = index.connection().prepare(
                "SELECT DISTINCT project FROM pages WHERE kind = 'PROJECT' AND project IS NOT NULL
                 ORDER BY project = ?1 DESC, project",
            )?;
            for row in statement.query_map([exact], |row| row.get::<_, String>(0))? {
                let candidate = row?;
                if candidate.to_lowercase() == folded {
                    return Ok(Some(candidate));
                }
            }
            Ok::<_, rusqlite::Error>(None)
        })
        .await
        .map_err(MutationError::ProjectLookup)?
        .map_err(|error| MutationError::ProjectLookup(error.into()))?;
    if let Some(existing) = existing {
        return Ok((existing, false));
    }
    let mut meta = PageMeta::new();
    meta.kind = Some(Kind::Project);
    meta.title = Some(slug.clone());
    meta.project = Some(slug.clone());
    meta.created_at = Some(now);
    meta.updated_at = Some(now);
    coordinator
        .create_page_with_guard(
            vault,
            index,
            CreatePageCommand {
                path,
                meta,
                body: String::new(),
            },
            notify,
            guard,
        )
        .await?;
    Ok((slug, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projected_note_path_uses_kind_project_and_supplied_short_id() {
        let created = chrono::DateTime::parse_from_rfc3339("2026-08-09T12:00:00Z")
            .unwrap()
            .to_utc();

        let path = build_projected_note_path(
            "The Left Hand of Darkness",
            created,
            clep_vault::kind::Kind::Book,
            Some("ursula"),
            "Ab3xYz90",
        )
        .unwrap();

        assert_eq!(
            path.as_str(),
            "books/ursula/20260809.the-left-hand-of-darkness.Ab3xYz90.md"
        );
    }

    #[test]
    fn projected_note_path_uses_canonical_kind_folder_without_project() {
        let created = chrono::DateTime::parse_from_rfc3339("2026-08-09T12:00:00Z")
            .unwrap()
            .to_utc();

        let path = build_projected_note_path(
            "Inbox Thought",
            created,
            clep_vault::kind::Kind::Note,
            None,
            "Ab3xYz90",
        )
        .unwrap();

        assert_eq!(path.as_str(), "notes/20260809.inbox-thought.Ab3xYz90.md");
    }

    #[test]
    fn projected_note_path_rejects_project_traversal() {
        let created = chrono::DateTime::parse_from_rfc3339("2026-08-09T12:00:00Z")
            .unwrap()
            .to_utc();

        let error = build_projected_note_path(
            "Escaping Note",
            created,
            clep_vault::kind::Kind::Note,
            Some("../outside"),
            "Ab3xYz90",
        )
        .unwrap_err();

        assert!(matches!(error, NewNoteError::InvalidPath(_)));
    }
}
