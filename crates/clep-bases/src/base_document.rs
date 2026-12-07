//! Revision-aware persistence for canonical base definition documents.
//!
//! Clepsydra writers are serialized process-wide and revision-check again
//! immediately before publication or removal. An external editor can still
//! race in the narrow interval between that final check and the filesystem
//! operation; the platform helpers do not provide compare-and-swap semantics.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::str::FromStr;
use std::sync::{Mutex, MutexGuard};

use serde::Deserialize;
use thiserror::Error;
use toml_edit::{Array, ArrayOfTables, Decor, DocumentMut, InlineTable, Item, Table, Value};
use utoipa::ToSchema;

use crate::base::{
    BaseDefinition, BaseDiagnostic, BaseDiagnosticSeverity, BaseFile, ValidationResult, parse_base,
    validate_definition,
};
use clep_vault::atomic_file::{AtomicPublicationError, atomic_create, atomic_replace};

const MANAGED_KEYS: &[&str] = &[
    "name",
    "description",
    "hide_member_properties",
    "title_template",
    "templates",
    "filter",
    "preview",
    "properties",
    "views",
];
static BASE_DOCUMENT_WRITER: Mutex<()> = Mutex::new(());

#[derive(Debug)]
pub struct StoredBase {
    pub definition: BaseDefinition,
    pub diagnostics: Vec<BaseDiagnostic>,
    pub revision: String,
}

/// Revision-guarded identity for one desired view in an update.
///
/// Existing views name the persisted view they originated from; fresh views
/// intentionally receive a newly serialized raw table with no source metadata.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ViewOrigin {
    Existing { name: String },
    Fresh,
}

#[derive(Debug, Error)]
pub enum BaseDocumentError {
    #[error("invalid base slug `{0}`")]
    InvalidSlug(String),
    #[error("base `{0}` was not found")]
    NotFound(String),
    #[error("base `{0}` already exists")]
    AlreadyExists(String),
    #[error("base changed; current revision is {current_revision}")]
    Conflict { current_revision: String },
    #[error("base definition is invalid")]
    InvalidDefinition(Vec<BaseDiagnostic>),
    #[error("base document cannot be updated safely: {0}")]
    UnsupportedDocument(String),
    #[error("atomic publication completed but was not durable: {0}")]
    PublishedButNotDurable(#[source] io::Error),
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// Read-only preflight for a proposed Base; `create` still publishes without
/// replacing any file that appeared after preview.
pub fn check_available(root: &Path, slug: &str) -> Result<(), BaseDocumentError> {
    match fs::symlink_metadata(base_path(root, slug)?) {
        Ok(_) => Err(BaseDocumentError::AlreadyExists(slug.to_owned())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub fn load(root: &Path, slug: &str) -> Result<StoredBase, BaseDocumentError> {
    let path = base_path(root, slug)?;
    load_stored(&path, slug)
}

#[cfg(test)]
fn load_with_after_read(
    root: &Path,
    slug: &str,
    after_read: impl FnOnce(),
) -> Result<StoredBase, BaseDocumentError> {
    let path = base_path(root, slug)?;
    load_stored_with_after_read(&path, slug, after_read)
}

pub fn create(root: &Path, slug: &str, file: &BaseFile) -> Result<StoredBase, BaseDocumentError> {
    let path = base_path(root, slug)?;
    let _writer = lock_writer();
    reject_blocking_diagnostics(validate_definition(slug, file.clone()))?;
    let content = serialize_managed(file)?;
    fs::create_dir_all(
        path.parent()
            .expect("a resolved base path always has a parent"),
    )?;
    atomic_create(&path, content.as_bytes()).map_err(|error| map_create_error(slug, error))?;
    load_stored(&path, slug)
}

pub fn update(
    root: &Path,
    slug: &str,
    expected_revision: &str,
    file: &BaseFile,
    view_origins: &[ViewOrigin],
) -> Result<StoredBase, BaseDocumentError> {
    update_with_before_publication(root, slug, expected_revision, file, view_origins, || {})
}

fn update_with_before_publication(
    root: &Path,
    slug: &str,
    expected_revision: &str,
    file: &BaseFile,
    view_origins: &[ViewOrigin],
    before_publication: impl FnOnce(),
) -> Result<StoredBase, BaseDocumentError> {
    let path = base_path(root, slug)?;
    let writer = lock_writer();
    update_locked(
        &path,
        slug,
        expected_revision,
        file,
        view_origins,
        writer,
        before_publication,
    )
}

#[cfg(test)]
fn update_with_contention_ack(
    root: &Path,
    slug: &str,
    expected_revision: &str,
    file: &BaseFile,
    view_origins: &[ViewOrigin],
    contention_ack: impl FnOnce(),
) -> Result<StoredBase, BaseDocumentError> {
    let path = base_path(root, slug)?;
    let writer = match BASE_DOCUMENT_WRITER.try_lock() {
        Err(std::sync::TryLockError::WouldBlock) => {
            contention_ack();
            lock_writer()
        }
        Ok(_) => panic!("expected the base document writer lock to be held"),
        Err(std::sync::TryLockError::Poisoned(_)) => {
            panic!("expected a live holder, not a poisoned writer lock")
        }
    };
    update_locked(
        &path,
        slug,
        expected_revision,
        file,
        view_origins,
        writer,
        || {},
    )
}

fn update_locked(
    path: &Path,
    slug: &str,
    expected_revision: &str,
    file: &BaseFile,
    view_origins: &[ViewOrigin],
    _writer: MutexGuard<'static, ()>,
    before_publication: impl FnOnce(),
) -> Result<StoredBase, BaseDocumentError> {
    let raw = read_matching_revision(path, slug, expected_revision)?;
    reject_blocking_diagnostics(validate_definition(slug, file.clone()))?;
    let content = merge_document(&raw, file, view_origins)?;
    before_publication();
    read_matching_revision(path, slug, expected_revision)?;
    atomic_replace(path, content.as_bytes()).map_err(map_publication_error)?;
    load_stored(path, slug)
}

pub fn delete(root: &Path, slug: &str, expected_revision: &str) -> Result<(), BaseDocumentError> {
    delete_with_before_removal(root, slug, expected_revision, || {})
}

fn delete_with_before_removal(
    root: &Path,
    slug: &str,
    expected_revision: &str,
    before_removal: impl FnOnce(),
) -> Result<(), BaseDocumentError> {
    let path = base_path(root, slug)?;
    let _writer = lock_writer();
    read_matching_revision(&path, slug, expected_revision)?;
    before_removal();
    read_matching_revision(&path, slug, expected_revision)?;
    fs::remove_file(path).map_err(|error| map_read_error(slug, error))
}

pub fn revision(raw: &str) -> String {
    blake3::hash(raw.as_bytes()).to_hex().to_string()
}

fn base_path(root: &Path, slug: &str) -> Result<PathBuf, BaseDocumentError> {
    let mut components = Path::new(slug).components();
    let safe =
        matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none();
    if !safe {
        return Err(BaseDocumentError::InvalidSlug(slug.to_owned()));
    }
    Ok(root.join("bases").join(format!("{slug}.base.toml")))
}

fn reject_blocking_diagnostics(
    result: ValidationResult,
) -> Result<ValidationResult, BaseDocumentError> {
    if result
        .diagnostics
        .iter()
        .any(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
    {
        Err(BaseDocumentError::InvalidDefinition(result.diagnostics))
    } else {
        Ok(result)
    }
}

fn lock_writer() -> MutexGuard<'static, ()> {
    BASE_DOCUMENT_WRITER
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn read_matching_revision(
    path: &Path,
    slug: &str,
    expected_revision: &str,
) -> Result<String, BaseDocumentError> {
    let raw = fs::read_to_string(path).map_err(|error| map_read_error(slug, error))?;
    let current_revision = revision(&raw);
    if current_revision != expected_revision {
        return Err(BaseDocumentError::Conflict { current_revision });
    }
    Ok(raw)
}

fn serialize_managed(file: &BaseFile) -> Result<String, BaseDocumentError> {
    toml_edit::ser::to_document(file)
        .map(|document| document.to_string())
        .map_err(|error| BaseDocumentError::UnsupportedDocument(error.to_string()))
}

fn load_stored(path: &Path, slug: &str) -> Result<StoredBase, BaseDocumentError> {
    load_stored_with_after_read(path, slug, || {})
}

fn load_stored_with_after_read(
    path: &Path,
    slug: &str,
    after_read: impl FnOnce(),
) -> Result<StoredBase, BaseDocumentError> {
    let raw = fs::read_to_string(path).map_err(|error| map_read_error(slug, error))?;
    after_read();
    let (definition, diagnostics) = parse_base(path, &raw);
    let definition = definition.ok_or_else(|| {
        let message = diagnostics
            .iter()
            .map(|diagnostic| diagnostic.message.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        BaseDocumentError::UnsupportedDocument(message)
    })?;
    Ok(StoredBase {
        definition,
        diagnostics,
        revision: revision(&raw),
    })
}

fn map_read_error(slug: &str, error: io::Error) -> BaseDocumentError {
    if error.kind() == io::ErrorKind::NotFound {
        BaseDocumentError::NotFound(slug.to_owned())
    } else {
        BaseDocumentError::Io(error)
    }
}

fn map_create_error(slug: &str, error: AtomicPublicationError) -> BaseDocumentError {
    match error {
        AtomicPublicationError::NotPublished(error)
            if error.kind() == io::ErrorKind::AlreadyExists =>
        {
            BaseDocumentError::AlreadyExists(slug.to_owned())
        }
        AtomicPublicationError::NotPublished(error) => BaseDocumentError::Io(error),
        AtomicPublicationError::PublishedButNotDurable(error) => {
            BaseDocumentError::PublishedButNotDurable(error)
        }
    }
}

fn map_publication_error(error: AtomicPublicationError) -> BaseDocumentError {
    match error {
        AtomicPublicationError::NotPublished(error) => BaseDocumentError::Io(error),
        AtomicPublicationError::PublishedButNotDurable(error) => {
            BaseDocumentError::PublishedButNotDurable(error)
        }
    }
}

fn merge_document(
    raw: &str,
    desired_file: &BaseFile,
    view_origins: &[ViewOrigin],
) -> Result<String, BaseDocumentError> {
    let current_file: BaseFile = toml::from_str(raw).map_err(|error| {
        BaseDocumentError::UnsupportedDocument(format!(
            "current managed values cannot be represented safely: {error}"
        ))
    })?;
    let view_mapping = validate_view_origins(&current_file, desired_file, view_origins)?;
    let template_mapping: Vec<Option<usize>> = desired_file
        .templates
        .iter()
        .map(|template| {
            current_file
                .templates
                .iter()
                .position(|current| current.name == template.name)
        })
        .collect();
    let mut document = DocumentMut::from_str(raw).map_err(|error| {
        BaseDocumentError::UnsupportedDocument(format!("current TOML cannot be edited: {error}"))
    })?;
    let current = toml_edit::ser::to_document(&current_file).map_err(|error| {
        BaseDocumentError::UnsupportedDocument(format!(
            "current managed values cannot be serialized: {error}"
        ))
    })?;
    let desired = toml_edit::ser::to_document(desired_file).map_err(|error| {
        BaseDocumentError::UnsupportedDocument(format!(
            "desired managed values cannot be serialized: {error}"
        ))
    })?;

    for key in MANAGED_KEYS {
        let current_item = current.as_table().get(key);
        let desired_item = desired.as_table().get(key);
        if *key == "hide_member_properties" {
            // Explicit false is omitted by model serialization, but is still a
            // managed scalar in a hand-authored document. Retain an existing
            // key when disabling so its comments survive the toggle.
            let raw_current = document.as_table().get(key).cloned();
            let explicit_false = Item::Value(Value::from(false));
            let desired_item =
                desired_item.or_else(|| raw_current.as_ref().map(|_| &explicit_false));
            merge_table_key(
                document.as_table_mut(),
                key,
                raw_current.as_ref(),
                desired_item,
                key,
            )?;
            continue;
        }
        if *key == "preview" {
            merge_preview_key(document.as_table_mut(), key, current_item, desired_item)?;
        } else if *key == "templates" {
            merge_views_key(
                document.as_table_mut(),
                key,
                current_item,
                desired_item,
                &template_mapping,
            )?;
        } else if *key == "views" {
            merge_views_key(
                document.as_table_mut(),
                key,
                current_item,
                desired_item,
                &view_mapping,
            )?;
        } else {
            merge_table_key(
                document.as_table_mut(),
                key,
                current_item,
                desired_item,
                key,
            )?;
        }
    }
    let merged = document.to_string();
    ensure_merge_stores_desired(&merged, desired_file)?;
    Ok(merged)
}

/// Refuse a merged document that would not load as exactly the desired
/// definition. The merge edits TOML syntax in place, and some shapes (an
/// emptied array of tables, an emptied implicit table) render as absence, so
/// the result is read back before anything is published.
fn ensure_merge_stores_desired(
    merged: &str,
    desired_file: &BaseFile,
) -> Result<(), BaseDocumentError> {
    // Compared as TOML values: tables compare without regard to key order
    // (a mix of inline and table-form properties cannot keep every order),
    // arrays compare in order.
    let stored = toml::from_str::<BaseFile>(merged)
        .ok()
        .and_then(|file| toml::Value::try_from(file).ok());
    if stored.is_some() && stored == toml::Value::try_from(desired_file).ok() {
        return Ok(());
    }
    Err(BaseDocumentError::UnsupportedDocument(
        "the merged document would not store the requested definition".to_owned(),
    ))
}

fn validate_view_origins(
    current: &BaseFile,
    desired: &BaseFile,
    origins: &[ViewOrigin],
) -> Result<Vec<Option<usize>>, BaseDocumentError> {
    if origins.len() != desired.views.len() {
        return Err(unsupported(
            "view_origins",
            "must contain exactly one identity for each desired view",
        ));
    }

    for (index, view) in current.views.iter().enumerate() {
        if current.views[..index]
            .iter()
            .any(|known| known.name.eq_ignore_ascii_case(&view.name))
        {
            return Err(unsupported(
                "view_origins",
                "current view names are not unique, so identities are ambiguous",
            ));
        }
    }

    let mut claimed = vec![false; current.views.len()];
    origins
        .iter()
        .enumerate()
        .map(|(index, origin)| match origin {
            ViewOrigin::Fresh => Ok(None),
            ViewOrigin::Existing { name } => {
                let current_index = current
                    .views
                    .iter()
                    .position(|view| view.name == *name)
                    .ok_or_else(|| {
                        unsupported(
                            &format!("view_origins[{index}]"),
                            "existing name does not match a current persisted view",
                        )
                    })?;
                if claimed[current_index] {
                    return Err(unsupported(
                        &format!("view_origins[{index}]"),
                        "a current persisted view may be claimed only once",
                    ));
                }
                claimed[current_index] = true;
                Ok(Some(current_index))
            }
        })
        .collect()
}

fn merge_table_key(
    raw: &mut Table,
    key: &str,
    current: Option<&Item>,
    desired: Option<&Item>,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if canonical_items_equal(current, desired) {
        return Ok(());
    }

    match (current, desired) {
        (None, None) => Ok(()),
        (None, Some(desired)) => {
            if raw.contains_key(key) {
                return Err(unsupported(
                    path,
                    "an unsupported value collides with a managed key",
                ));
            }
            raw.insert(key, desired.clone());
            Ok(())
        }
        (Some(current), None) => {
            if raw
                .key(key)
                .is_some_and(|key| decor_contains_comment(key.leaf_decor()))
            {
                return Err(unsupported(path, "removal would discard a key comment"));
            }
            if let Some(raw_item) = raw.get(key) {
                ensure_removable(raw_item, current, path)?;
                raw.remove(key);
            }
            Ok(())
        }
        (Some(current), Some(desired)) => match raw.get_mut(key) {
            Some(raw_item) => merge_item(raw_item, current, desired, path),
            None => {
                raw.insert(key, desired.clone());
                Ok(())
            }
        },
    }
}

fn merge_preview_key(
    raw: &mut Table,
    key: &str,
    current: Option<&Item>,
    desired: Option<&Item>,
) -> Result<(), BaseDocumentError> {
    match (raw.get_mut(key), current, desired) {
        (
            Some(Item::Value(Value::Array(raw_preview))),
            Some(Item::Value(Value::Array(current_preview))),
            Some(Item::Value(Value::Array(desired_preview))),
        ) => merge_preview_array(raw_preview, current_preview, desired_preview, key),
        _ => merge_table_key(raw, key, current, desired, key),
    }
}

fn merge_preview_array(
    raw: &mut Array,
    current: &Array,
    desired: &Array,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if raw.len() != current.len() {
        return Err(unsupported(
            path,
            "the current array shape is not safely addressable",
        ));
    }

    let current_fields = preview_fields(current, path)?;
    let desired_fields = preview_fields(desired, path)?;
    let mut claimed = vec![false; current.len()];
    let mapping = desired_fields
        .iter()
        .map(|desired_field| {
            current_fields
                .iter()
                .enumerate()
                .find(|(index, current_field)| !claimed[*index] && *current_field == desired_field)
                .map(|(index, _)| {
                    claimed[index] = true;
                    index
                })
        })
        .collect::<Vec<_>>();
    let structurally_changed = mapping.len() != current.len()
        || mapping
            .iter()
            .enumerate()
            .any(|(desired_index, current_index)| *current_index != Some(desired_index));
    if !structurally_changed {
        return merge_array(raw, current, desired, path);
    }

    let decor = raw.decor().clone();
    let trailing = raw.trailing().clone();
    let trailing_comma = raw.trailing_comma();
    let mut source = std::mem::take(raw)
        .into_iter()
        .map(Some)
        .collect::<Vec<_>>();
    let mut merged = Vec::with_capacity(desired.len());
    for (desired_index, current_index) in mapping.into_iter().enumerate() {
        let desired_value = desired.get(desired_index).expect("mapping follows desired");
        let raw_value = match current_index {
            Some(current_index) => {
                let mut raw_value = source[current_index].take().expect("identity is unique");
                merge_value(
                    &mut raw_value,
                    current.get(current_index).expect("field collected"),
                    desired_value,
                    &format!("{path}[{desired_index}]"),
                )?;
                raw_value
            }
            None => desired_value.clone(),
        };
        merged.push(raw_value);
    }
    for (current_index, raw_value) in source.into_iter().enumerate() {
        if let Some(raw_value) = raw_value {
            ensure_value_removable(
                &raw_value,
                current.get(current_index).expect("source follows current"),
                &format!("{path}[{current_index}]"),
            )?;
        }
    }

    *raw = merged.into_iter().collect();
    *raw.decor_mut() = decor;
    raw.set_trailing(trailing);
    raw.set_trailing_comma(trailing_comma);
    Ok(())
}

fn preview_fields<'a>(preview: &'a Array, path: &str) -> Result<Vec<&'a str>, BaseDocumentError> {
    preview
        .iter()
        .map(|value| {
            value
                .as_inline_table()
                .and_then(|entry| entry.get("field"))
                .and_then(Value::as_str)
                .ok_or_else(|| unsupported(path, "a preview entry has no string field identity"))
        })
        .collect()
}

fn merge_views_key(
    raw: &mut Table,
    key: &str,
    current: Option<&Item>,
    desired: Option<&Item>,
    mapping: &[Option<usize>],
) -> Result<(), BaseDocumentError> {
    let identity_unchanged = mapping.len()
        == match current {
            Some(Item::ArrayOfTables(views)) => views.len(),
            Some(Item::Value(Value::Array(views))) => views.len(),
            None => 0,
            _ => usize::MAX,
        }
        && mapping
            .iter()
            .enumerate()
            .all(|(desired_index, current_index)| *current_index == Some(desired_index));
    if identity_unchanged && canonical_items_equal(current, desired) {
        return Ok(());
    }

    if desired.is_none() {
        let current_len = match current {
            Some(Item::ArrayOfTables(current_views)) => Some(current_views.len()),
            Some(Item::Value(Value::Array(current_views))) => Some(current_views.len()),
            _ => None,
        };
        if let Some(current_len) = current_len {
            match raw.get(key) {
                Some(Item::ArrayOfTables(raw_views)) if raw_views.len() == current_len => {
                    raw.remove(key);
                    return Ok(());
                }
                Some(_) => {
                    return Err(unsupported(
                        key,
                        "the current views syntax is not safely addressable",
                    ));
                }
                None => return Ok(()),
            }
        }
    }

    match (raw.get_mut(key), current, desired) {
        (
            Some(Item::ArrayOfTables(raw_views)),
            Some(Item::ArrayOfTables(current_views)),
            Some(Item::ArrayOfTables(desired_views)),
        ) => merge_named_view_tables(raw_views, current_views, desired_views, key, mapping),
        (
            Some(Item::ArrayOfTables(raw_views)),
            Some(Item::Value(Value::Array(current_views))),
            Some(Item::Value(Value::Array(desired_views))),
        ) => merge_named_view_tables_inline(raw_views, current_views, desired_views, key, mapping),
        _ => merge_table_key(raw, key, current, desired, key),
    }
}

fn merge_item(
    raw: &mut Item,
    current: &Item,
    desired: &Item,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if canonical_items_equal(Some(current), Some(desired)) {
        return Ok(());
    }

    match (raw, current, desired) {
        (Item::Value(raw), Item::Value(current), Item::Value(desired)) => {
            merge_value(raw, current, desired, path)
        }
        (
            Item::Table(raw),
            Item::Value(Value::InlineTable(current)),
            Item::Value(Value::InlineTable(desired)),
        ) => merge_table_inline(raw, current, desired, path),
        (
            Item::ArrayOfTables(raw),
            Item::Value(Value::Array(current)),
            Item::Value(Value::Array(desired)),
        ) => merge_array_tables_inline(raw, current, desired, path),
        (Item::Table(raw), Item::Table(current), Item::Table(desired)) => {
            merge_table(raw, current, desired, path)
        }
        (Item::ArrayOfTables(raw), Item::ArrayOfTables(current), Item::ArrayOfTables(desired)) => {
            merge_array_of_tables(raw, current, desired, path)
        }
        _ => Err(unsupported(
            path,
            "the current syntax does not match the managed document shape",
        )),
    }
}

fn merge_table(
    raw: &mut Table,
    current: &Table,
    desired: &Table,
    path: &str,
) -> Result<(), BaseDocumentError> {
    let mut keys = current
        .iter()
        .map(|(key, _)| key.to_owned())
        .collect::<Vec<_>>();
    for (key, _) in desired.iter() {
        if !keys.iter().any(|known| known == key) {
            keys.push(key.to_owned());
        }
    }

    for key in keys {
        let child_path = format!("{path}.{key}");
        merge_table_key(raw, &key, current.get(&key), desired.get(&key), &child_path)?;
    }
    if path == "properties"
        && !current
            .iter()
            .map(|(key, _)| key)
            .eq(desired.iter().map(|(key, _)| key))
    {
        let desired_keys = desired
            .iter()
            .map(|(key, _)| key.to_owned())
            .collect::<Vec<_>>();
        reorder_table_entries(raw, &desired_keys);
    }
    Ok(())
}

fn reorder_table_entries(raw: &mut Table, desired_keys: &[String]) {
    let raw_keys = raw
        .iter()
        .map(|(key, _)| key.to_owned())
        .collect::<Vec<_>>();
    let mut entries = raw_keys
        .into_iter()
        .filter_map(|name| raw.remove_entry(&name).map(|(key, item)| (name, key, item)))
        .collect::<Vec<_>>();
    let position = entries
        .iter()
        .filter(|(name, _, _)| desired_keys.iter().any(|desired| desired == name))
        .filter_map(|(_, _, item)| item_table_position(item))
        .min();
    let mut ordered = Vec::with_capacity(entries.len());

    for desired_key in desired_keys {
        if let Some(index) = entries.iter().position(|(name, _, _)| name == desired_key) {
            ordered.push(entries.remove(index));
        }
    }
    ordered.extend(entries);

    for (name, key, mut item) in ordered {
        if desired_keys.iter().any(|desired| desired == &name)
            && let Some(position) = position
        {
            set_item_table_position(&mut item, position);
        }
        raw.insert_formatted(&key, item);
    }
}

fn merge_table_inline(
    raw: &mut Table,
    current: &InlineTable,
    desired: &InlineTable,
    path: &str,
) -> Result<(), BaseDocumentError> {
    let mut keys = current
        .iter()
        .map(|(key, _)| key.to_owned())
        .collect::<Vec<_>>();
    for (key, _) in desired.iter() {
        if !keys.iter().any(|known| known == key) {
            keys.push(key.to_owned());
        }
    }

    for key in keys {
        let child_path = format!("{path}.{key}");
        let current_value = current.get(&key);
        let desired_value = desired.get(&key);
        if canonical_values_equal(current_value, desired_value) {
            continue;
        }
        match (current_value, desired_value) {
            (None, None) => {}
            (None, Some(desired_value)) => {
                if raw.contains_key(&key) {
                    return Err(unsupported(
                        &child_path,
                        "an unsupported value collides with a managed key",
                    ));
                }
                raw.insert(&key, Item::Value(desired_value.clone()));
            }
            (Some(current_value), None) => {
                if let Some(raw_item) = raw.get(&key) {
                    ensure_raw_value_removable(raw_item, current_value, &child_path)?;
                    raw.remove(&key);
                }
            }
            (Some(current_value), Some(desired_value)) => match raw.get_mut(&key) {
                Some(raw_item) => {
                    merge_raw_value(raw_item, current_value, desired_value, &child_path)?;
                    if raw_item
                        .as_array_of_tables()
                        .is_some_and(ArrayOfTables::is_empty)
                    {
                        // An array of tables without tables renders as
                        // nothing, which would turn a managed empty array
                        // (an empty `any`/`all` group) into an absent key.
                        raw.remove(&key);
                        raw.insert(&key, Item::Value(desired_value.clone()));
                    }
                }
                None => {
                    raw.insert(&key, Item::Value(desired_value.clone()));
                }
            },
        }
    }
    if path == "properties"
        && !current
            .iter()
            .map(|(key, _)| key)
            .eq(desired.iter().map(|(key, _)| key))
    {
        let desired_keys = desired
            .iter()
            .map(|(key, _)| key.to_owned())
            .collect::<Vec<_>>();
        reorder_table_entries(raw, &desired_keys);
    }
    Ok(())
}

fn merge_raw_value(
    raw: &mut Item,
    current: &Value,
    desired: &Value,
    path: &str,
) -> Result<(), BaseDocumentError> {
    match (raw, current, desired) {
        (Item::Value(raw), current, desired) => merge_value(raw, current, desired, path),
        (Item::Table(raw), Value::InlineTable(current), Value::InlineTable(desired)) => {
            merge_table_inline(raw, current, desired, path)
        }
        (Item::ArrayOfTables(raw), Value::Array(current), Value::Array(desired)) => {
            merge_array_tables_inline(raw, current, desired, path)
        }
        _ => Err(unsupported(
            path,
            "the current syntax does not match the managed value shape",
        )),
    }
}

fn merge_array_tables_inline(
    raw: &mut ArrayOfTables,
    current: &Array,
    desired: &Array,
    path: &str,
) -> Result<(), BaseDocumentError> {
    merge_array_tables_inline_positionally(raw, current, desired, path)
}

fn merge_named_view_tables_inline(
    raw: &mut ArrayOfTables,
    current: &Array,
    desired: &Array,
    path: &str,
    mappings: &[Option<usize>],
) -> Result<(), BaseDocumentError> {
    if raw.len() != current.len() {
        return Err(unsupported(
            path,
            "the current array-of-tables shape is not safely addressable",
        ));
    }
    let structurally_changed = mappings.len() != current.len()
        || mappings
            .iter()
            .enumerate()
            .any(|(desired_index, current_index)| *current_index != Some(desired_index));
    if !structurally_changed {
        for index in 0..desired.len() {
            merge_table_inline(
                raw.get_mut(index).expect("length checked"),
                inline_view_table(current, index, path)?,
                inline_view_table(desired, index, path)?,
                &format!("{path}[{index}]"),
            )?;
        }
        return Ok(());
    }

    let position = raw.iter().filter_map(table_subtree_position).min();
    let mut source = std::mem::take(raw)
        .into_iter()
        .map(Some)
        .collect::<Vec<_>>();
    let mut merged = Vec::with_capacity(desired.len());
    for (desired_index, current_index) in mappings.iter().copied().enumerate() {
        let desired_table = inline_view_table(desired, desired_index, path)?;
        let mut raw_table = match current_index {
            Some(current_index) => {
                let mut raw_table = source[current_index].take().expect("identity is unique");
                merge_table_inline(
                    &mut raw_table,
                    inline_view_table(current, current_index, path)?,
                    desired_table,
                    &format!("{path}[{desired_index}]"),
                )?;
                raw_table
            }
            None => desired_table.clone().into_table(),
        };
        if let Some(position) = position {
            set_table_subtree_position(&mut raw_table, position);
        }
        merged.push(raw_table);
    }
    *raw = merged.into_iter().collect();
    Ok(())
}

fn merge_array_tables_inline_positionally(
    raw: &mut ArrayOfTables,
    current: &Array,
    desired: &Array,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if raw.len() != current.len() {
        return Err(unsupported(
            path,
            "the current array-of-tables shape is not safely addressable",
        ));
    }

    let shared = current.len().min(desired.len());
    for index in 0..shared {
        let current_table = current
            .get(index)
            .and_then(Value::as_inline_table)
            .ok_or_else(|| unsupported(path, "the managed array contains a non-table value"))?;
        let desired_table = desired
            .get(index)
            .and_then(Value::as_inline_table)
            .ok_or_else(|| unsupported(path, "the managed array contains a non-table value"))?;
        merge_table_inline(
            raw.get_mut(index).expect("length checked"),
            current_table,
            desired_table,
            &format!("{path}[{index}]"),
        )?;
    }
    for index in (desired.len()..current.len()).rev() {
        let current_table = current
            .get(index)
            .and_then(Value::as_inline_table)
            .ok_or_else(|| unsupported(path, "the managed array contains a non-table value"))?;
        ensure_table_inline_removable(
            raw.get(index).expect("length checked"),
            current_table,
            &format!("{path}[{index}]"),
        )?;
        raw.remove(index);
    }
    for index in current.len()..desired.len() {
        let table = desired
            .get(index)
            .and_then(Value::as_inline_table)
            .ok_or_else(|| unsupported(path, "the managed array contains a non-table value"))?
            .clone()
            .into_table();
        raw.push(table);
    }
    Ok(())
}

fn ensure_raw_value_removable(
    raw: &Item,
    current: &Value,
    path: &str,
) -> Result<(), BaseDocumentError> {
    match (raw, current) {
        (Item::Value(raw), current) => ensure_value_removable(raw, current, path),
        (Item::Table(raw), Value::InlineTable(current)) => {
            ensure_table_inline_removable(raw, current, path)
        }
        (Item::ArrayOfTables(raw), Value::Array(current)) => {
            ensure_array_tables_inline_removable(raw, current, path)
        }
        _ => Err(unsupported(
            path,
            "removal would discard an unsupported shape",
        )),
    }
}

fn ensure_table_inline_removable(
    raw: &Table,
    current: &InlineTable,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if decor_contains_comment(raw.decor()) {
        return Err(unsupported(path, "removal would discard a table comment"));
    }
    for (key, raw_item) in raw.iter() {
        if raw
            .key(key)
            .is_some_and(|key| decor_contains_comment(key.leaf_decor()))
        {
            return Err(unsupported(
                &format!("{path}.{key}"),
                "removal would discard a key comment",
            ));
        }
        let current_value = current.get(key).ok_or_else(|| {
            unsupported(
                &format!("{path}.{key}"),
                "removal would discard an unsupported key",
            )
        })?;
        ensure_raw_value_removable(raw_item, current_value, &format!("{path}.{key}"))?;
    }
    Ok(())
}

fn ensure_array_tables_inline_removable(
    raw: &ArrayOfTables,
    current: &Array,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if raw.len() != current.len() {
        return Err(unsupported(
            path,
            "removal would discard unsupported tables",
        ));
    }
    for index in 0..current.len() {
        let current_table = current
            .get(index)
            .and_then(Value::as_inline_table)
            .ok_or_else(|| unsupported(path, "the managed array contains a non-table value"))?;
        ensure_table_inline_removable(
            raw.get(index).expect("length checked"),
            current_table,
            &format!("{path}[{index}]"),
        )?;
    }
    Ok(())
}

fn merge_value(
    raw: &mut Value,
    current: &Value,
    desired: &Value,
    path: &str,
) -> Result<(), BaseDocumentError> {
    match (raw, current, desired) {
        (Value::InlineTable(raw), Value::InlineTable(current), Value::InlineTable(desired)) => {
            merge_inline_table(raw, current, desired, path)
        }
        (Value::Array(raw), Value::Array(current), Value::Array(desired)) => {
            merge_array(raw, current, desired, path)
        }
        (raw, current, desired) => {
            if !same_value_shape(raw, current) || !same_value_shape(current, desired) {
                // A managed value may change type (for example, a reordered
                // colour predicate). Replace it only when no source-only
                // content or comments would be discarded.
                ensure_value_removable(raw, current, path)?;
            }
            let decor = raw.decor().clone();
            let mut replacement = desired.clone();
            *replacement.decor_mut() = decor;
            *raw = replacement;
            Ok(())
        }
    }
}

fn merge_array(
    raw: &mut Array,
    current: &Array,
    desired: &Array,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if raw.len() != current.len() {
        return Err(unsupported(
            path,
            "the current array shape is not safely addressable",
        ));
    }

    let shared = current.len().min(desired.len());
    let changed = (0..shared)
        .filter(|&index| {
            current.get(index).expect("length checked").to_string()
                != desired.get(index).expect("length checked").to_string()
        })
        .collect::<Vec<_>>();
    if current.len() != desired.len() || changed.len() > 1 {
        for index in &changed {
            let raw_value = raw.get(*index).expect("length checked");
            let current_value = current.get(*index).expect("length checked");
            ensure_value_removable(raw_value, current_value, &format!("{path}[{index}]"))?;
        }
    }

    for index in 0..shared {
        let current_value = current.get(index).expect("length checked");
        let desired_value = desired.get(index).expect("length checked");
        if current_value.to_string() == desired_value.to_string() {
            continue;
        }
        merge_value(
            raw.get_mut(index).expect("length checked"),
            current_value,
            desired_value,
            &format!("{path}[{index}]"),
        )?;
    }
    for index in (desired.len()..current.len()).rev() {
        let raw_value = raw.get(index).expect("length checked");
        let current_value = current.get(index).expect("length checked");
        ensure_value_removable(raw_value, current_value, &format!("{path}[{index}]"))?;
        raw.remove(index);
    }
    for index in current.len()..desired.len() {
        raw.push_formatted(desired.get(index).expect("length checked").clone());
    }
    Ok(())
}

fn merge_inline_table(
    raw: &mut InlineTable,
    current: &InlineTable,
    desired: &InlineTable,
    path: &str,
) -> Result<(), BaseDocumentError> {
    let mut keys = current
        .iter()
        .map(|(key, _)| key.to_owned())
        .collect::<Vec<_>>();
    for (key, _) in desired.iter() {
        if !keys.iter().any(|known| known == key) {
            keys.push(key.to_owned());
        }
    }

    for key in keys {
        let child_path = format!("{path}.{key}");
        let current_value = current.get(&key);
        let desired_value = desired.get(&key);
        if canonical_values_equal(current_value, desired_value) {
            continue;
        }
        match (current_value, desired_value) {
            (None, None) => {}
            (None, Some(desired_value)) => {
                if raw.contains_key(&key) {
                    return Err(unsupported(
                        &child_path,
                        "an unsupported inline value collides with a managed key",
                    ));
                }
                raw.insert(&key, desired_value.clone());
            }
            (Some(current_value), None) => {
                if let Some(raw_value) = raw.get(&key) {
                    ensure_value_removable(raw_value, current_value, &child_path)?;
                    raw.remove(&key);
                }
            }
            (Some(current_value), Some(desired_value)) => match raw.get_mut(&key) {
                Some(raw_value) => {
                    merge_value(raw_value, current_value, desired_value, &child_path)?
                }
                None => {
                    raw.insert(&key, desired_value.clone());
                }
            },
        }
    }
    Ok(())
}

fn merge_array_of_tables(
    raw: &mut ArrayOfTables,
    current: &ArrayOfTables,
    desired: &ArrayOfTables,
    path: &str,
) -> Result<(), BaseDocumentError> {
    merge_array_of_tables_positionally(raw, current, desired, path)
}

fn merge_named_view_tables(
    raw: &mut ArrayOfTables,
    current: &ArrayOfTables,
    desired: &ArrayOfTables,
    path: &str,
    mappings: &[Option<usize>],
) -> Result<(), BaseDocumentError> {
    if raw.len() != current.len() {
        return Err(unsupported(
            path,
            "the current array-of-tables shape is not safely addressable",
        ));
    }
    let structurally_changed = mappings.len() != current.len()
        || mappings
            .iter()
            .enumerate()
            .any(|(desired_index, current_index)| *current_index != Some(desired_index));
    if !structurally_changed {
        for index in 0..desired.len() {
            merge_table(
                raw.get_mut(index).expect("length checked"),
                current.get(index).expect("identity order checked"),
                desired.get(index).expect("identity order checked"),
                &format!("{path}[{index}]"),
            )?;
        }
        return Ok(());
    }

    let position = raw.iter().filter_map(table_subtree_position).min();
    let mut source = std::mem::take(raw)
        .into_iter()
        .map(Some)
        .collect::<Vec<_>>();
    let mut merged = Vec::with_capacity(desired.len());
    for (desired_index, current_index) in mappings.iter().copied().enumerate() {
        let desired_table = desired.get(desired_index).expect("name collected");
        let mut raw_table = match current_index {
            Some(current_index) => {
                let mut raw_table = source[current_index].take().expect("identity is unique");
                merge_table(
                    &mut raw_table,
                    current.get(current_index).expect("name collected"),
                    desired_table,
                    &format!("{path}[{desired_index}]"),
                )?;
                raw_table
            }
            None => desired_table.clone(),
        };
        if let Some(position) = position {
            set_table_subtree_position(&mut raw_table, position);
        }
        merged.push(raw_table);
    }
    *raw = merged.into_iter().collect();
    Ok(())
}

fn inline_view_table<'a>(
    views: &'a Array,
    index: usize,
    path: &str,
) -> Result<&'a InlineTable, BaseDocumentError> {
    views
        .get(index)
        .and_then(Value::as_inline_table)
        .ok_or_else(|| unsupported(&format!("{path}[{index}]"), "expected a table"))
}

fn item_table_position(item: &Item) -> Option<usize> {
    match item {
        Item::Table(table) => table_subtree_position(table),
        Item::ArrayOfTables(tables) => tables.iter().filter_map(table_subtree_position).min(),
        _ => None,
    }
}

fn table_subtree_position(table: &Table) -> Option<usize> {
    table
        .position()
        .into_iter()
        .chain(
            table
                .iter()
                .filter_map(|(_, item)| item_table_position(item)),
        )
        .min()
}

fn set_item_table_position(item: &mut Item, position: usize) {
    match item {
        Item::Table(table) => set_table_subtree_position(table, position),
        Item::ArrayOfTables(tables) => {
            for table in tables.iter_mut() {
                set_table_subtree_position(table, position);
            }
        }
        _ => {}
    }
}

fn set_table_subtree_position(table: &mut Table, position: usize) {
    table.set_position(position);
    for (_, item) in table.iter_mut() {
        set_item_table_position(item, position);
    }
}

fn merge_array_of_tables_positionally(
    raw: &mut ArrayOfTables,
    current: &ArrayOfTables,
    desired: &ArrayOfTables,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if raw.len() != current.len() {
        return Err(unsupported(
            path,
            "the current array-of-tables shape is not safely addressable",
        ));
    }

    let shared = current.len().min(desired.len());
    for index in 0..shared {
        merge_table(
            raw.get_mut(index).expect("length checked"),
            current.get(index).expect("length checked"),
            desired.get(index).expect("length checked"),
            &format!("{path}[{index}]"),
        )?;
    }
    for index in (desired.len()..current.len()).rev() {
        ensure_table_removable(
            raw.get(index).expect("length checked"),
            current.get(index).expect("length checked"),
            &format!("{path}[{index}]"),
        )?;
        raw.remove(index);
    }
    for index in current.len()..desired.len() {
        raw.push(desired.get(index).expect("length checked").clone());
    }
    Ok(())
}

fn ensure_removable(raw: &Item, current: &Item, path: &str) -> Result<(), BaseDocumentError> {
    match (raw, current) {
        (Item::Value(raw), Item::Value(current)) => ensure_value_removable(raw, current, path),
        (Item::Table(raw), Item::Value(Value::InlineTable(current))) => {
            ensure_table_inline_removable(raw, current, path)
        }
        (Item::ArrayOfTables(raw), Item::Value(Value::Array(current))) => {
            ensure_array_tables_inline_removable(raw, current, path)
        }
        (Item::Table(raw), Item::Table(current)) => ensure_table_removable(raw, current, path),
        (Item::ArrayOfTables(raw), Item::ArrayOfTables(current)) => {
            if raw.len() != current.len() {
                return Err(unsupported(
                    path,
                    "removal would discard unsupported tables",
                ));
            }
            for index in 0..current.len() {
                ensure_table_removable(
                    raw.get(index).expect("length checked"),
                    current.get(index).expect("length checked"),
                    &format!("{path}[{index}]"),
                )?;
            }
            Ok(())
        }
        _ => Err(unsupported(
            path,
            "removal would discard an unsupported shape",
        )),
    }
}

fn ensure_table_removable(
    raw: &Table,
    current: &Table,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if decor_contains_comment(raw.decor()) {
        return Err(unsupported(path, "removal would discard a table comment"));
    }
    for (key, raw_item) in raw.iter() {
        if raw
            .key(key)
            .is_some_and(|key| decor_contains_comment(key.leaf_decor()))
        {
            return Err(unsupported(
                &format!("{path}.{key}"),
                "removal would discard a key comment",
            ));
        }
        let current_item = current.get(key).ok_or_else(|| {
            unsupported(
                &format!("{path}.{key}"),
                "removal would discard an unsupported key",
            )
        })?;
        ensure_removable(raw_item, current_item, &format!("{path}.{key}"))?;
    }
    Ok(())
}

fn ensure_value_removable(
    raw: &Value,
    current: &Value,
    path: &str,
) -> Result<(), BaseDocumentError> {
    if decor_contains_comment(raw.decor()) {
        return Err(unsupported(path, "removal would discard a value comment"));
    }
    match (raw, current) {
        (Value::Array(raw), Value::Array(current)) => {
            if raw.len() != current.len()
                || raw
                    .trailing()
                    .as_str()
                    .is_some_and(|text| text.contains('#'))
            {
                return Err(unsupported(
                    path,
                    "removal would discard unsupported array content or a trailing comment",
                ));
            }
            for (index, (raw_value, current_value)) in raw.iter().zip(current.iter()).enumerate() {
                ensure_value_removable(raw_value, current_value, &format!("{path}[{index}]"))?;
            }
            Ok(())
        }
        (Value::InlineTable(raw), Value::InlineTable(current)) => {
            for (key, raw_value) in raw.iter() {
                if raw
                    .key(key)
                    .is_some_and(|key| decor_contains_comment(key.leaf_decor()))
                {
                    return Err(unsupported(
                        &format!("{path}.{key}"),
                        "removal would discard an inline key comment",
                    ));
                }
                let current_value = current.get(key).ok_or_else(|| {
                    unsupported(
                        &format!("{path}.{key}"),
                        "removal would discard an unsupported inline key",
                    )
                })?;
                ensure_value_removable(raw_value, current_value, &format!("{path}.{key}"))?;
            }
            Ok(())
        }
        (raw, current) if same_value_shape(raw, current) => Ok(()),
        _ => Err(unsupported(
            path,
            "removal would discard an unsupported value shape",
        )),
    }
}

fn canonical_items_equal(left: Option<&Item>, right: Option<&Item>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(left), Some(right)) => left.to_string() == right.to_string(),
        _ => false,
    }
}

fn canonical_values_equal(left: Option<&Value>, right: Option<&Value>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(left), Some(right)) => left.to_string() == right.to_string(),
        _ => false,
    }
}

fn same_value_shape(left: &Value, right: &Value) -> bool {
    matches!(
        (left, right),
        (Value::String(_), Value::String(_))
            | (Value::Integer(_), Value::Integer(_))
            | (Value::Float(_), Value::Float(_))
            | (Value::Integer(_), Value::Float(_))
            | (Value::Float(_), Value::Integer(_))
            | (Value::Boolean(_), Value::Boolean(_))
            | (Value::Datetime(_), Value::Datetime(_))
            | (Value::Array(_), Value::Array(_))
            | (Value::InlineTable(_), Value::InlineTable(_))
    )
}

fn decor_contains_comment(decor: &Decor) -> bool {
    decor
        .prefix()
        .into_iter()
        .chain(decor.suffix())
        .filter_map(|raw| raw.as_str())
        .any(|raw| raw.contains('#'))
}

fn unsupported(path: &str, reason: &str) -> BaseDocumentError {
    BaseDocumentError::UnsupportedDocument(format!("{path}: {reason}"))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};

    use tempfile::TempDir;

    use super::*;
    use crate::base::{BaseFile, PreviewFieldDefinition, PropertyDefinition, PropertyType};
    use std::sync::mpsc;
    use std::thread;

    const MINIMAL_BASE: &str = "name = \"Reading\"\nproperties = {}\n";

    struct Fixture {
        root: TempDir,
        path: PathBuf,
    }

    impl Fixture {
        fn root(&self) -> &Path {
            self.root.path()
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    fn fixture_base(content: &str) -> Fixture {
        let root = tempfile::tempdir().unwrap();
        let bases = root.path().join("bases");
        fs::create_dir_all(&bases).unwrap();
        let path = bases.join("reading.base.toml");
        fs::write(&path, content).unwrap();
        Fixture { root, path }
    }

    fn minimal_file() -> BaseFile {
        BaseFile {
            name: "Reading".into(),
            description: None,
            hide_member_properties: false,
            title_template: None,
            filter: None,
            preview: Vec::new(),
            properties: Vec::new(),
            views: Vec::new(),
            templates: Vec::new(),
        }
    }

    fn load_for_test(root: &Path, slug: &str) -> StoredBase {
        let path = root.join("bases").join(format!("{slug}.base.toml"));
        load_stored(&path, slug).unwrap()
    }

    #[test]
    fn member_property_visibility_defaults_and_toggles_preserve_unmanaged_content() {
        for initial in [
            "",
            "hide_member_properties = false # visibility comment\n",
            "hide_member_properties = true # visibility comment\n",
        ] {
            let fixture = fixture_base(&format!(
                "name = \"Reading\"\n{initial}# plugin comment\nplugin_key = \"keep\"\n\n[properties]\nrating = {{ type = \"number\" }}\n"
            ));
            let mut stored = load_for_test(fixture.root(), "reading");
            assert_eq!(
                stored.definition.file.hide_member_properties,
                initial.contains("true")
            );
            for (index, enabled) in [false, true, false].into_iter().enumerate() {
                let mut file = stored.definition.file.clone();
                file.hide_member_properties = enabled;
                stored = update(fixture.root(), "reading", &stored.revision, &file, &[]).unwrap();
                assert_eq!(stored.definition.file.hide_member_properties, enabled);
                let reloaded = load_for_test(fixture.root(), "reading");
                assert_eq!(reloaded.definition.file.hide_member_properties, enabled);
                let raw = fs::read_to_string(fixture.path()).unwrap();
                assert!(raw.contains("# plugin comment"));
                assert!(raw.contains("plugin_key = \"keep\""));
                assert!(raw.contains("rating = { type = \"number\" }"));
                if !initial.is_empty() {
                    assert!(raw.contains("# visibility comment"));
                }
                let parsed: toml::Value = toml::from_str(&raw).unwrap();
                assert_eq!(
                    parsed
                        .get("hide_member_properties")
                        .and_then(toml::Value::as_bool),
                    (!initial.is_empty() || index > 0).then_some(enabled)
                );
            }
        }
    }

    #[test]
    fn revision_is_exact_blake3_of_raw_bytes() {
        assert_eq!(
            revision(""),
            "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262"
        );
        assert_ne!(revision(MINIMAL_BASE), revision("name = \"Reading\"\n"));
    }

    #[test]
    fn load_keeps_definition_and_revision_on_one_raw_snapshot() {
        let fixture = fixture_base(MINIMAL_BASE);
        let external = "name = \"Externally edited\"\nproperties = {}\n";

        let stored = load_with_after_read(fixture.root(), "reading", || {
            fs::write(fixture.path(), external).unwrap();
        })
        .unwrap();

        assert_eq!(stored.definition.file.name, "Reading");
        assert_eq!(stored.revision, revision(MINIMAL_BASE));
        assert_eq!(fs::read_to_string(fixture.path()).unwrap(), external);
    }

    #[test]
    fn unsafe_slugs_are_rejected_before_filesystem_access() {
        let root = tempfile::tempdir().unwrap();
        let unusable_root = root.path().join("not-a-directory");
        fs::write(&unusable_root, b"sentinel").unwrap();

        for slug in ["../escape", "/absolute", "a/b", ".", ""] {
            assert!(matches!(
                create(&unusable_root, slug, &minimal_file()),
                Err(BaseDocumentError::InvalidSlug(value)) if value == slug
            ));
            assert!(matches!(
                update(&unusable_root, slug, "stale", &minimal_file(), &[]),
                Err(BaseDocumentError::InvalidSlug(value)) if value == slug
            ));
            assert!(matches!(
                delete(&unusable_root, slug, "stale"),
                Err(BaseDocumentError::InvalidSlug(value)) if value == slug
            ));
            assert!(matches!(
                load(&unusable_root, slug),
                Err(BaseDocumentError::InvalidSlug(value)) if value == slug
            ));
        }

        assert_eq!(fs::read(&unusable_root).unwrap(), b"sentinel");
    }

    #[test]
    fn existing_registry_compatible_slugs_remain_authorable() {
        let root = tempfile::tempdir().unwrap();
        let bases = root.path().join("bases");
        fs::create_dir(&bases).unwrap();

        for slug in ["reading list", "café", ".hidden"] {
            let path = bases.join(format!("{slug}.base.toml"));
            fs::write(&path, MINIMAL_BASE).unwrap();
            let stored = load(root.path(), slug).unwrap();
            let mut next = stored.definition.file;
            next.name.push_str(" Updated");
            let updated = update(root.path(), slug, &stored.revision, &next, &[]).unwrap();
            delete(root.path(), slug, &updated.revision).unwrap();
            assert!(!path.exists());
        }
    }
    #[test]
    fn create_uses_stable_canonical_serialization() {
        let root = tempfile::tempdir().unwrap();

        let stored = create(root.path(), "reading", &minimal_file()).unwrap();
        let raw = fs::read_to_string(root.path().join("bases/reading.base.toml")).unwrap();

        assert_eq!(raw, MINIMAL_BASE);
        assert_eq!(stored.definition.slug, "reading");
        assert_eq!(stored.definition.file.name, "Reading");
        assert_eq!(stored.revision, revision(MINIMAL_BASE));
    }

    #[test]
    fn create_serializes_ordered_preview_entries_and_view_labels() {
        let root = tempfile::tempdir().unwrap();
        let file: BaseFile = toml::from_str(
            r#"
name = "Reading"
preview = [
    { field = "body", label = "Excerpt" },
    { field = "title", label = "Headline" },
]
properties = {}

[[views]]
name = "All"
labels = { title = "Headline", body = "Excerpt" }
layout = "table"
"#,
        )
        .unwrap();

        let stored = create(root.path(), "reading", &file).unwrap();
        let raw = fs::read_to_string(root.path().join("bases/reading.base.toml")).unwrap();

        assert!(raw.find(r#"field = "body""#).unwrap() < raw.find(r#"field = "title""#).unwrap());
        assert!(raw.contains(r#"labels = { body = "Excerpt", title = "Headline" }"#));
        assert_eq!(stored.revision, revision(&raw));
    }

    #[test]
    fn preview_updates_preserve_root_comments_unknown_keys_and_order() {
        let fixture = fixture_base(
            "# owner note\nname = \"Reading\"\nplugin_key = \"keep\"\nproperties = {}\n",
        );
        let mut stored = load_for_test(fixture.root(), "reading");

        stored.definition.file.preview = vec![
            PreviewFieldDefinition {
                field: "body".into(),
                label: Some("Excerpt".into()),
            },
            PreviewFieldDefinition {
                field: "title".into(),
                label: None,
            },
        ];
        stored = update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &[],
        )
        .unwrap();
        let added = fs::read_to_string(fixture.path()).unwrap();
        assert_eq!(stored.revision, revision(&added));
        assert!(added.starts_with("# owner note\n"));
        assert!(added.contains("plugin_key = \"keep\""));
        assert!(added.contains(r#"field = "body""#), "{added}");
        assert!(added.contains(r#"field = "title""#), "{added}");
        assert!(added.contains(r#"{ field = "title" }"#), "{added}");
        assert!(stored.definition.file.preview[1].label.is_none());
        assert!(
            added.find(r#"field = "body""#).unwrap() < added.find(r#"field = "title""#).unwrap()
        );

        stored.definition.file.preview[0].label = Some("Summary".into());
        stored.definition.file.preview.swap(0, 1);
        stored = update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &[],
        )
        .unwrap();
        let edited = fs::read_to_string(fixture.path()).unwrap();
        assert_eq!(stored.revision, revision(&edited));
        assert!(edited.starts_with("# owner note\n"));
        assert!(edited.contains("plugin_key = \"keep\""));
        assert!(edited.contains(r#"label = "Summary""#));
        assert!(
            edited.find(r#"field = "title""#).unwrap() < edited.find(r#"field = "body""#).unwrap()
        );

        stored.definition.file.preview.remove(0);
        stored = update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &[],
        )
        .unwrap();
        let removed = fs::read_to_string(fixture.path()).unwrap();
        assert!(removed.starts_with("# owner note\n"));
        assert!(removed.contains("plugin_key = \"keep\""));
        assert!(!removed.contains(r#"field = "title""#));
        assert!(removed.contains(r#"field = "body""#));

        stored.definition.file.preview.clear();
        update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &[],
        )
        .unwrap();
        let emptied = fs::read_to_string(fixture.path()).unwrap();
        assert!(emptied.starts_with("# owner note\n"));
        assert!(emptied.contains("plugin_key = \"keep\""));
        assert!(!emptied.contains("preview"));
    }

    #[test]
    fn view_label_updates_preserve_view_comments_and_unknown_keys() {
        let fixture = fixture_base(
            "name = \"Reading\"\nproperties = {}\n\n# saved view\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"keep\"\n",
        );
        let mut stored = load_for_test(fixture.root(), "reading");
        let origins = [ViewOrigin::Existing { name: "All".into() }];

        stored.definition.file.views[0]
            .labels
            .insert("title".into(), "Headline".into());
        stored = update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &origins,
        )
        .unwrap();
        let added = fs::read_to_string(fixture.path()).unwrap();
        assert_eq!(stored.revision, revision(&added));
        assert!(added.contains("# saved view\n[[views]]"));
        assert!(added.contains("plugin_view = \"keep\""));
        assert!(added.contains(r#"labels = { title = "Headline" }"#));

        stored.definition.file.views[0]
            .labels
            .insert("title".into(), "Display title".into());
        stored = update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &origins,
        )
        .unwrap();
        let edited = fs::read_to_string(fixture.path()).unwrap();
        assert_eq!(stored.revision, revision(&edited));
        assert!(edited.contains("# saved view\n[[views]]"));
        assert!(edited.contains("plugin_view = \"keep\""));
        assert!(edited.contains(r#"labels = { title = "Display title" }"#));

        stored.definition.file.views[0].labels.clear();
        update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &origins,
        )
        .unwrap();
        let removed = fs::read_to_string(fixture.path()).unwrap();
        assert!(removed.contains("# saved view\n[[views]]"));
        assert!(removed.contains("plugin_view = \"keep\""));
        assert!(!removed.contains("labels"));
    }

    #[test]
    fn reordered_and_renamed_view_label_edits_follow_view_origins() {
        let fixture = fixture_base(
            "name = \"Reading\"\nproperties = {}\n\n# logical a\n[[views]]\nname = \"A\"\nlabels = { title = \"A title\" }\nlayout = \"table\"\nplugin_view = \"for-a\"\n\n# logical b\n[[views]]\nname = \"B\"\nlabels = { title = \"B title\" }\nlayout = \"table\"\nplugin_view = \"for-b\"\n",
        );
        let mut stored = load_for_test(fixture.root(), "reading");
        stored.definition.file.views.swap(0, 1);
        stored.definition.file.views[0].name = "B renamed".into();
        stored.definition.file.views[0]
            .labels
            .insert("title".into(), "B updated".into());
        stored.definition.file.views[1].name = "A renamed".into();
        stored.definition.file.views[1]
            .labels
            .insert("title".into(), "A updated".into());

        update(
            fixture.root(),
            "reading",
            &stored.revision,
            &stored.definition.file,
            &[
                ViewOrigin::Existing { name: "B".into() },
                ViewOrigin::Existing { name: "A".into() },
            ],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        let b = after.find("# logical b").unwrap();
        let a = after.find("# logical a").unwrap();
        assert!(b < a);
        assert!(after[b..a].contains("name = \"B renamed\""));
        assert!(after[b..a].contains(r#"labels = { title = "B updated" }"#));
        assert!(after[b..a].contains("plugin_view = \"for-b\""));
        assert!(after[a..].contains("name = \"A renamed\""));
        assert!(after[a..].contains(r#"labels = { title = "A updated" }"#));
        assert!(after[a..].contains("plugin_view = \"for-a\""));
    }

    #[test]
    fn commented_presentation_node_removal_is_rejected_without_touching_bytes() {
        let preview_fixture = fixture_base(
            "name = \"Reading\"\npreview = [{ field = \"body\", label = \"Excerpt\" }] # keep preview context\nproperties = {}\n",
        );
        let preview_before = fs::read(preview_fixture.path()).unwrap();
        let preview_stored = load_for_test(preview_fixture.root(), "reading");
        let mut preview_next = preview_stored.definition.file;
        preview_next.preview.clear();

        let preview_error = update(
            preview_fixture.root(),
            "reading",
            &preview_stored.revision,
            &preview_next,
            &[],
        )
        .unwrap_err();

        assert!(matches!(
            preview_error,
            BaseDocumentError::UnsupportedDocument(_)
        ));
        assert_eq!(fs::read(preview_fixture.path()).unwrap(), preview_before);

        let labels_fixture = fixture_base(
            "name = \"Reading\"\nproperties = {}\n\n[[views]]\nname = \"All\"\nlabels = { title = \"Headline\" } # keep labels context\nlayout = \"table\"\n",
        );
        let labels_before = fs::read(labels_fixture.path()).unwrap();
        let labels_stored = load_for_test(labels_fixture.root(), "reading");
        let mut labels_next = labels_stored.definition.file;
        labels_next.views[0].labels.clear();

        let labels_error = update(
            labels_fixture.root(),
            "reading",
            &labels_stored.revision,
            &labels_next,
            &[ViewOrigin::Existing { name: "All".into() }],
        )
        .unwrap_err();

        assert!(matches!(
            labels_error,
            BaseDocumentError::UnsupportedDocument(_)
        ));
        assert_eq!(fs::read(labels_fixture.path()).unwrap(), labels_before);
    }

    #[test]
    fn stale_presentation_update_preserves_exact_bytes() {
        let fixture = fixture_base(
            "# owner note\nname = \"Reading\"\nproperties = {}\n\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"keep\"\n",
        );
        let before = fs::read(fixture.path()).unwrap();
        let mut next = load_for_test(fixture.root(), "reading").definition.file;
        next.preview.push(PreviewFieldDefinition {
            field: "body".into(),
            label: Some("Excerpt".into()),
        });
        next.views[0]
            .labels
            .insert("title".into(), "Headline".into());

        let error = update(
            fixture.root(),
            "reading",
            "stale",
            &next,
            &[ViewOrigin::Existing { name: "All".into() }],
        )
        .unwrap_err();

        assert!(matches!(error, BaseDocumentError::Conflict { .. }));
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
    }

    #[test]
    fn create_never_overwrites_an_existing_base() {
        let fixture = fixture_base("# sentinel\nname = \"Existing\"\n\n[properties]\n");
        let before = fs::read(fixture.path()).unwrap();

        let error = create(fixture.root(), "reading", &minimal_file()).unwrap_err();

        assert!(matches!(error, BaseDocumentError::AlreadyExists(slug) if slug == "reading"));
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
    }

    #[test]
    fn stale_update_does_not_touch_file() {
        let fixture = fixture_base(MINIMAL_BASE);
        let before = fs::read(fixture.path()).unwrap();

        let error = update(fixture.root(), "reading", "stale", &minimal_file(), &[]).unwrap_err();

        assert!(matches!(
            error,
            BaseDocumentError::Conflict { current_revision }
                if current_revision == revision(MINIMAL_BASE)
        ));
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
    }

    #[test]
    fn update_rechecks_revision_immediately_before_publication() {
        let fixture = fixture_base(MINIMAL_BASE);
        let before = fs::read_to_string(fixture.path()).unwrap();
        let external = "name = \"Externally edited\"\nproperties = {}\n";
        let mut next = minimal_file();
        next.description = Some("Books".into());

        let error = update_with_before_publication(
            fixture.root(),
            "reading",
            &revision(&before),
            &next,
            &[],
            || fs::write(fixture.path(), external).unwrap(),
        )
        .unwrap_err();

        assert!(matches!(
            error,
            BaseDocumentError::Conflict { current_revision }
                if current_revision == revision(external)
        ));
        assert_eq!(fs::read_to_string(fixture.path()).unwrap(), external);
    }

    #[test]
    fn clepsydra_updates_serialize_and_the_second_writer_conflicts() {
        let fixture = fixture_base(MINIMAL_BASE);
        let expected_revision = revision(MINIMAL_BASE);
        let mut first = minimal_file();
        first.description = Some("First".into());
        let mut second = minimal_file();
        second.description = Some("Second".into());
        let first_root = fixture.root().to_path_buf();
        let second_root = fixture.root().to_path_buf();
        let first_revision = expected_revision.clone();
        let second_revision = expected_revision.clone();
        let (first_ready_tx, first_ready_rx) = mpsc::channel();
        let (release_first_tx, release_first_rx) = mpsc::channel();
        let (second_contending_tx, second_contending_rx) = mpsc::channel();

        let first_writer = thread::spawn(move || {
            update_with_before_publication(
                &first_root,
                "reading",
                &first_revision,
                &first,
                &[],
                || {
                    first_ready_tx.send(()).unwrap();
                    release_first_rx.recv().unwrap();
                },
            )
        });
        first_ready_rx.recv().unwrap();
        let second_writer = thread::spawn(move || {
            update_with_contention_ack(
                &second_root,
                "reading",
                &second_revision,
                &second,
                &[],
                || second_contending_tx.send(()).unwrap(),
            )
        });
        second_contending_rx.recv().unwrap();
        release_first_tx.send(()).unwrap();

        let first_stored = first_writer.join().unwrap().unwrap();
        let second_error = second_writer.join().unwrap().unwrap_err();

        assert!(matches!(
            second_error,
            BaseDocumentError::Conflict { current_revision }
                if current_revision == first_stored.revision
        ));
        assert_eq!(
            load_for_test(fixture.root(), "reading")
                .definition
                .file
                .description
                .as_deref(),
            Some("First")
        );
    }

    #[test]
    fn publication_errors_preserve_the_atomic_failure_phase() {
        let already_exists = map_create_error(
            "reading",
            AtomicPublicationError::NotPublished(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "destination exists",
            )),
        );
        assert!(matches!(
            already_exists,
            BaseDocumentError::AlreadyExists(slug) if slug == "reading"
        ));

        let create_not_durable = map_create_error(
            "reading",
            AtomicPublicationError::PublishedButNotDurable(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "directory sync failed",
            )),
        );
        assert!(matches!(
            create_not_durable,
            BaseDocumentError::PublishedButNotDurable(error)
                if error.kind() == io::ErrorKind::AlreadyExists
        ));

        let update_not_durable =
            map_publication_error(AtomicPublicationError::PublishedButNotDurable(
                io::Error::other("directory sync failed"),
            ));
        assert!(matches!(
            update_not_durable,
            BaseDocumentError::PublishedButNotDurable(error)
                if error.kind() == io::ErrorKind::Other
        ));
    }

    #[test]
    fn invalid_update_is_rejected_before_atomic_publication() {
        let fixture = fixture_base(MINIMAL_BASE);
        let before = fs::read(fixture.path()).unwrap();
        let mut invalid = minimal_file();
        invalid.name.clear();

        let error = update(
            fixture.root(),
            "reading",
            &revision(MINIMAL_BASE),
            &invalid,
            &[],
        )
        .unwrap_err();

        assert!(matches!(error, BaseDocumentError::InvalidDefinition(_)));
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
    }

    #[test]
    fn update_preserves_comments_unknown_keys_and_unchanged_nodes() {
        let fixture = fixture_base(
            "# owner note\nname = \"Reading\"\nplugin_key = \"keep\"\n\n[properties]\n# vocabulary\nstatus = { type = \"select\", options = [\"queued\"] }\n\n[[views]]\nname = \"All\"\nlayout = \"table\"\n",
        );
        let before = fs::read_to_string(fixture.path()).unwrap();
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.description = Some("Books".into());

        update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[ViewOrigin::Existing { name: "All".into() }],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert!(after.contains("# owner note\nname = \"Reading\""));
        assert!(after.contains("plugin_key = \"keep\""));
        assert!(after.contains(
            "[properties]\n# vocabulary\nstatus = { type = \"select\", options = [\"queued\"] }"
        ));
        assert!(after.contains("[[views]]\nname = \"All\"\nlayout = \"table\""));
        assert!(after.contains("description = \"Books\""));
        assert_ne!(before, after);
    }

    #[test]
    fn changed_nested_tables_preserve_comments_and_unsupported_keys() {
        let fixture = fixture_base(
            "name = \"Reading\"\nplugin_key = \"keep\"\n\n[properties.status]\n# vocabulary kind\ntype = \"select\"\n# vocabulary values\noptions = [\"queued\"]\nplugin_option = \"keep\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.properties[0].1.options.push("done".into());

        update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert!(after.contains("plugin_key = \"keep\""));
        assert!(after.contains("# vocabulary kind\ntype = \"select\""));
        assert!(after.contains("# vocabulary values\noptions = [\"queued\", \"done\"]"));
        assert!(after.contains("plugin_option = \"keep\""));
    }

    #[test]
    fn update_persists_property_order_on_disk_and_after_reload() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n[properties]\n# author property\nauthor = { type = \"text\", plugin_property = \"for-author\" }\n# status property\nstatus = { type = \"select\", options = [\"queued\"], plugin_property = \"for-status\" }\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.properties.swap(0, 1);

        let stored = update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert_eq!(
            stored
                .definition
                .file
                .properties
                .iter()
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>(),
            ["status", "author"]
        );
        let status = "# status property\nstatus = { type = \"select\", options = [\"queued\"], plugin_property = \"for-status\" }";
        let author =
            "# author property\nauthor = { type = \"text\", plugin_property = \"for-author\" }";
        assert!(after.contains(status));
        assert!(after.contains(author));
        assert!(after.find(status).unwrap() < after.find(author).unwrap());
    }

    #[test]
    fn reference_cleanup_removes_filter_children_after_lossless_rename() {
        let tags = r#"{ field = "tags", op = "contains", value = "batch" }"#;
        let state = r#"{ field = "state", op = "eq", value = "queued" }"#;
        for children in [format!("{tags}, {state}"), format!("{state}, {tags}")] {
            let fixture = fixture_base(&format!(
                "# owner note\nname = \"Reading\"\nplugin_key = \"keep\"\nfilter = {{ all = [{children}] }}\nproperties = {{ state = {{ type = \"select\" }} }}\n"
            ));
            let current = load_for_test(fixture.root(), "reading");
            let mut next = current.definition.file.clone();
            next.properties.clear();
            let expected = serde_json::json!({
                "all": [{"field": "tags", "op": "contains", "value": "batch"}]
            });
            next.filter = Some(serde_json::from_value(expected.clone()).unwrap());
            let stored = update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap();
            assert_eq!(
                serde_json::to_value(stored.definition.file.filter).unwrap(),
                expected
            );
            let after = fs::read_to_string(fixture.path()).unwrap();
            assert!(after.contains("# owner note"));
            assert!(after.contains("plugin_key = \"keep\""));
            assert!(!after.contains("\"state\""));
        }
    }

    #[test]
    fn reference_cleanup_preserves_nested_comments_by_refusing_lossy_removal() {
        let fixture = fixture_base(
            "name = \"Reading\"\n[filter]\nall = [\n  { field = \"tags\", op = \"contains\", value = \"batch\" }, # required by owner\n]\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let before = fs::read(fixture.path()).unwrap();
        let mut next = current.definition.file.clone();
        next.filter = None;
        assert!(matches!(
            update(fixture.root(), "reading", &current.revision, &next, &[]),
            Err(BaseDocumentError::UnsupportedDocument(_))
        ));
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
    }

    #[test]
    fn changed_arrays_preserve_element_comments() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n[properties.status]\ntype = \"select\"\noptions = [\n  \"queued\", # keep queued\n]\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.properties[0].1.options.push("done".into());

        update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert!(after.contains("# keep queued"));
        assert!(after.contains("\"done\""));
    }

    #[test]
    fn reordering_decorated_sort_entries_is_rejected_without_touching_the_file() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n[[views]]\nname = \"All\"\nlayout = \"table\"\nsort = [\n  { field = \"title\", dir = \"asc\", plugin_sort = \"for-title\" },\n  { field = \"created\", dir = \"desc\", plugin_sort = \"for-created\" },\n]\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let before = fs::read_to_string(fixture.path()).unwrap();
        let mut next = current.definition.file.clone();
        next.views[0].sort.swap(0, 1);

        let error = update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[ViewOrigin::Existing { name: "All".into() }],
        )
        .unwrap_err();

        assert!(matches!(error, BaseDocumentError::UnsupportedDocument(_)));
        assert_eq!(fs::read_to_string(fixture.path()).unwrap(), before);
    }

    #[test]
    fn reordering_views_moves_each_raw_table_with_its_metadata() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n# all view\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"for-all\"\n\n# queued view\n[[views]]\nname = \"Queued\"\nlayout = \"table\"\nplugin_view = \"for-queued\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.views.swap(0, 1);

        let stored = update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[
                ViewOrigin::Existing {
                    name: "Queued".into(),
                },
                ViewOrigin::Existing { name: "All".into() },
            ],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert_eq!(
            stored
                .definition
                .file
                .views
                .iter()
                .map(|view| view.name.as_str())
                .collect::<Vec<_>>(),
            ["Queued", "All"]
        );
        let queued = "# queued view\n[[views]]\nname = \"Queued\"\nlayout = \"table\"\nplugin_view = \"for-queued\"";
        let all =
            "# all view\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"for-all\"";
        assert!(after.contains(queued));
        assert!(after.contains(all));
        assert!(after.find(queued).unwrap() < after.find(all).unwrap());
    }

    #[test]
    fn deleting_a_view_removes_only_that_logical_raw_table() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n# all view\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"for-all\"\n\n# queued view\n[[views]]\nname = \"Queued\"\nlayout = \"table\"\nplugin_view = \"for-queued\"\n\n# done view\n[[views]]\nname = \"Done\"\nlayout = \"table\"\nplugin_view = \"for-done\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.views.remove(1);

        let stored = update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[
                ViewOrigin::Existing { name: "All".into() },
                ViewOrigin::Existing {
                    name: "Done".into(),
                },
            ],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert_eq!(
            stored
                .definition
                .file
                .views
                .iter()
                .map(|view| view.name.as_str())
                .collect::<Vec<_>>(),
            ["All", "Done"]
        );
        assert!(after.contains(
            "# all view\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"for-all\""
        ));
        assert!(after.contains(
            "# done view\n[[views]]\nname = \"Done\"\nlayout = \"table\"\nplugin_view = \"for-done\""
        ));
        assert!(!after.contains("for-queued"));
        assert!(!after.contains("# queued view"));
    }

    #[test]
    fn duplicating_a_view_adds_a_fresh_table_without_moving_source_metadata() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n# all view\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"for-all\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        let mut duplicate = next.views[0].clone();
        duplicate.name = "All copy".into();
        next.views.push(duplicate);

        let stored = update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[
                ViewOrigin::Existing { name: "All".into() },
                ViewOrigin::Fresh,
            ],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert_eq!(
            stored
                .definition
                .file
                .views
                .iter()
                .map(|view| view.name.as_str())
                .collect::<Vec<_>>(),
            ["All", "All copy"]
        );
        assert!(after.contains(
            "# all view\n[[views]]\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"for-all\""
        ));
        assert_eq!(after.matches("plugin_view = \"for-all\"").count(), 1);
        assert!(after.contains("[[views]]\nname = \"All copy\"\nlayout = \"table\""));
    }

    #[test]
    fn case_only_view_rename_preserves_the_raw_table() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n[[views]]\n# saved view\nname = \"All\"\nlayout = \"table\"\nplugin_view = \"keep\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.views[0].name = "ALL".into();

        update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[ViewOrigin::Existing { name: "All".into() }],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert!(after.contains("# saved view\nname = \"ALL\""));
        assert!(after.contains("plugin_view = \"keep\""));
    }

    #[test]
    fn deleting_b_then_renaming_a_to_b_preserves_a_metadata() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n# logical a\n[[views]]\nname = \"A\"\nlayout = \"table\"\nplugin_view = \"for-a\"\n\n# logical b\n[[views]]\nname = \"B\"\nlayout = \"table\"\nplugin_view = \"for-b\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.views.remove(1);
        next.views[0].name = "B".into();

        update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[ViewOrigin::Existing { name: "A".into() }],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        assert!(after.contains("# logical a\n[[views]]\nname = \"B\""));
        assert!(after.contains("plugin_view = \"for-a\""));
        assert!(!after.contains("plugin_view = \"for-b\""));
        assert!(!after.contains("# logical b"));
    }

    #[test]
    fn renaming_a_then_adding_fresh_a_keeps_source_metadata_on_renamed_view() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n# logical a\n[[views]]\nname = \"A\"\nlayout = \"table\"\nplugin_view = \"for-a\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.views[0].name = "C".into();
        let mut fresh = next.views[0].clone();
        fresh.name = "A".into();
        next.views.push(fresh);

        update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &[ViewOrigin::Existing { name: "A".into() }, ViewOrigin::Fresh],
        )
        .unwrap();
        let after = fs::read_to_string(fixture.path()).unwrap();

        let renamed =
            "# logical a\n[[views]]\nname = \"C\"\nlayout = \"table\"\nplugin_view = \"for-a\"";
        let fresh = "[[views]]\nname = \"A\"\nlayout = \"table\"";
        assert!(after.contains(renamed));
        assert!(after.contains(fresh));
        assert!(after.find(renamed).unwrap() < after.find(fresh).unwrap());
        assert_eq!(after.matches("plugin_view = \"for-a\"").count(), 1);
    }

    #[test]
    fn malformed_view_origins_are_rejected_without_touching_the_file() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n[[views]]\nname = \"A\"\nlayout = \"table\"\n\n[[views]]\nname = \"B\"\nlayout = \"table\"\n",
        );
        let before = fs::read_to_string(fixture.path()).unwrap();
        let current = load_for_test(fixture.root(), "reading");
        let mut two_desired = current.definition.file.clone();
        two_desired.views[1].name = "C".into();
        let cases = [
            (
                current.definition.file.clone(),
                vec![ViewOrigin::Existing { name: "A".into() }],
            ),
            (
                current.definition.file.clone(),
                vec![
                    ViewOrigin::Existing {
                        name: "missing".into(),
                    },
                    ViewOrigin::Existing { name: "B".into() },
                ],
            ),
            (
                two_desired,
                vec![
                    ViewOrigin::Existing { name: "A".into() },
                    ViewOrigin::Existing { name: "A".into() },
                ],
            ),
        ];

        for (desired, origins) in cases {
            let error = update(
                fixture.root(),
                "reading",
                &current.revision,
                &desired,
                &origins,
            )
            .unwrap_err();
            assert!(matches!(error, BaseDocumentError::UnsupportedDocument(_)));
            assert_eq!(fs::read_to_string(fixture.path()).unwrap(), before);
        }
    }

    #[test]
    fn removal_that_would_drop_a_comment_is_rejected() {
        let fixture = fixture_base(
            "name = \"Reading\"\n# keep description context\ndescription = \"Books\"\nproperties = {}\n",
        );
        let before = fs::read_to_string(fixture.path()).unwrap();
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.description = None;

        let error = update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap_err();

        assert!(matches!(error, BaseDocumentError::UnsupportedDocument(_)));
        assert_eq!(fs::read_to_string(fixture.path()).unwrap(), before);
    }

    #[test]
    fn unsafe_managed_shape_is_rejected_without_touching_file() {
        let fixture = fixture_base("name = \"Reading\"\nproperties = []\n");
        let before = fs::read_to_string(fixture.path()).unwrap();

        let error = update(
            fixture.root(),
            "reading",
            &revision(&before),
            &minimal_file(),
            &[],
        )
        .unwrap_err();

        assert!(matches!(error, BaseDocumentError::UnsupportedDocument(_)));
        assert_eq!(fs::read_to_string(fixture.path()).unwrap(), before);
    }

    #[test]
    fn stale_delete_does_not_touch_file() {
        let fixture = fixture_base(MINIMAL_BASE);
        let before = fs::read(fixture.path()).unwrap();

        let error = delete(fixture.root(), "reading", "stale").unwrap_err();

        assert!(matches!(error, BaseDocumentError::Conflict { .. }));
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
    }

    #[test]
    fn delete_rechecks_revision_immediately_before_removal() {
        let fixture = fixture_base(MINIMAL_BASE);
        let external = "name = \"Externally edited\"\nproperties = {}\n";

        let error =
            delete_with_before_removal(fixture.root(), "reading", &revision(MINIMAL_BASE), || {
                fs::write(fixture.path(), external).unwrap()
            })
            .unwrap_err();

        assert!(matches!(
            error,
            BaseDocumentError::Conflict { current_revision }
                if current_revision == revision(external)
        ));
        assert_eq!(fs::read_to_string(fixture.path()).unwrap(), external);
    }

    #[test]
    fn delete_removes_only_the_base_file() {
        let fixture = fixture_base(MINIMAL_BASE);
        let page = fixture.root().join("Reading.md");
        let page_bytes = b"+++\ntitle = \"Reading\"\n+++\nNotes.\n";
        fs::write(&page, page_bytes).unwrap();

        delete(fixture.root(), "reading", &revision(MINIMAL_BASE)).unwrap();

        assert!(!fixture.path().exists());
        assert_eq!(fs::read(page).unwrap(), page_bytes);
    }

    #[test]
    fn changing_a_property_keeps_the_definition_valid() {
        let fixture = fixture_base(MINIMAL_BASE);
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.properties.push((
            "status".into(),
            PropertyDefinition {
                property_type: PropertyType::Select,
                options: vec!["queued".into()],
                max: None,
                many: None,
                description: None,
                default: None,
                format: None,
                currency: None,
                display: None,
                target: None,
            },
        ));

        let stored = update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap();

        assert_eq!(stored.definition.file.properties.len(), 1);
        assert_eq!(stored.definition.file.properties[0].0, "status");
        assert!(stored.diagnostics.is_empty());
    }

    fn stored_filter_json(stored: &StoredBase) -> serde_json::Value {
        serde_json::to_value(&stored.definition.file.filter).unwrap()
    }

    #[test]
    fn emptying_an_array_of_tables_filter_group_keeps_the_empty_group() {
        for group in ["any", "all"] {
            let fixture = fixture_base(&format!(
                "name = \"Reading\"\n\n[[filter.{group}]]\nfield = \"status\"\nop = \"eq\"\nvalue = \"reading\"\n\n[properties]\nrating = {{ type = \"number\" }}\n"
            ));
            let current = load_for_test(fixture.root(), "reading");
            let mut next = current.definition.file.clone();
            next.filter = Some(match group {
                "any" => crate::base::Filter::Any(Vec::new()),
                _ => crate::base::Filter::All(Vec::new()),
            });

            let stored = update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap();

            // An empty `any` matches no page and no filter matches every page,
            // so the emptied group must survive as an empty group.
            assert_eq!(
                stored_filter_json(&stored),
                serde_json::json!({ group: [] })
            );
            let raw = fs::read_to_string(fixture.path()).unwrap();
            assert_eq!(
                raw,
                format!(
                    "name = \"Reading\"\n\n[filter]\n{group} = []\n\n[properties]\nrating = {{ type = \"number\" }}\n"
                )
            );
        }
    }

    #[test]
    fn emptying_a_nested_array_of_tables_filter_group_keeps_the_empty_group() {
        let fixture = fixture_base(
            "name = \"Reading\"\n\n[[filter.all]]\nfield = \"status\"\nop = \"eq\"\nvalue = \"reading\"\n\n[[filter.all]]\n\n[[filter.all.any]]\nfield = \"title\"\nop = \"eq\"\nvalue = \"Dune\"\n",
        );
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        let Some(crate::base::Filter::All(children)) = &mut next.filter else {
            panic!("fixture filter is an `all` group");
        };
        children[1] = crate::base::Filter::Any(Vec::new());

        let stored = update(fixture.root(), "reading", &current.revision, &next, &[]).unwrap();

        assert_eq!(
            stored_filter_json(&stored),
            serde_json::json!({ "all": [
                { "field": "status", "op": "eq", "value": "reading" },
                { "any": [] },
            ] })
        );
    }

    #[test]
    fn emptying_a_color_rule_filter_group_keeps_the_base_loadable() {
        let source = "name = \"Reading\"\n\n[[views]]\nname = \"All\"\n\n[[views.color_rules]]\ncolor = \"sepia\"\n\n[[views.color_rules.filter.any]]\nfield = \"title\"\nop = \"eq\"\nvalue = \"reading\"\n";
        let fixture = fixture_base(source);
        let current = load_for_test(fixture.root(), "reading");
        let mut next = current.definition.file.clone();
        next.views[0].color_rules[0].filter = crate::base::Filter::Any(Vec::new());
        let origins = [ViewOrigin::Existing { name: "All".into() }];

        let stored = update(
            fixture.root(),
            "reading",
            &current.revision,
            &next,
            &origins,
        )
        .unwrap();

        assert_eq!(
            serde_json::to_value(&stored.definition.file.views[0].color_rules[0].filter).unwrap(),
            serde_json::json!({ "any": [] })
        );
        let reloaded = load_for_test(fixture.root(), "reading");
        assert_eq!(reloaded.revision, stored.revision);
    }

    #[test]
    fn a_merge_that_does_not_store_the_desired_definition_is_refused() {
        let mut desired = minimal_file();
        desired.filter = Some(crate::base::Filter::Any(Vec::new()));

        // The merged text parses, but to a base without the desired filter.
        let unfaithful = ensure_merge_stores_desired("name = \"Reading\"\n", &desired);
        assert!(matches!(
            unfaithful,
            Err(BaseDocumentError::UnsupportedDocument(message))
                if message.contains("would not store the requested definition")
        ));
        // The merged text does not parse as a base at all.
        let unparsable = ensure_merge_stores_desired(
            "name = \"Reading\"\n\n[[views]]\nname = \"All\"\n\n[[views.color_rules]]\ncolor = \"sepia\"\n",
            &desired,
        );
        assert!(matches!(
            unparsable,
            Err(BaseDocumentError::UnsupportedDocument(_))
        ));
        assert!(
            ensure_merge_stores_desired(
                "name = \"Reading\"\nplugin = 1\n\n[filter]\nany = []\n",
                &desired
            )
            .is_ok()
        );
    }
}
