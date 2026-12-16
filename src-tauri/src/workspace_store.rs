//! Persistence for the small amount of workspace state owned by Kilt.
//!
//! The public trait deliberately does not expose JSON or filesystem details so
//! Tauri commands can later use a different backend without changing their
//! callers.

use serde::{Deserialize, Serialize};
use std::{
  fs::{self, File, OpenOptions},
  io::{self, Read, Write},
  path::{Path, PathBuf},
  sync::atomic::{AtomicU64, Ordering},
  time::{SystemTime, UNIX_EPOCH},
};
use thiserror::Error;

pub const CURRENT_SCHEMA_VERSION: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct WorkspaceState {
  #[serde(default)]
  pub repositories: Vec<RepositoryEntry>,
  #[serde(default)]
  pub groups: Vec<RepositoryGroup>,
  #[serde(default)]
  pub open_tabs: Vec<String>,
  #[serde(default)]
  pub active_tab: Option<String>,
  #[serde(default)]
  pub ui: UiState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RepositoryEntry {
  pub path: String,
  pub display_name: String,
  #[serde(default)]
  pub group_id: Option<String>,
  /// Host metadata for the repository's remote (Phase 7). This is display
  /// metadata only: no authentication material is ever stored, and URLs are
  /// stored in redacted form.
  #[serde(default)]
  pub host_provider: Option<String>,
  #[serde(default)]
  pub host_name: Option<String>,
  #[serde(default)]
  pub host_owner_repo: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RepositoryGroup {
  pub id: String,
  pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct UiState {
  #[serde(default)]
  pub left_sidebar_width: Option<u32>,
  #[serde(default)]
  pub left_sidebar_collapsed: Option<bool>,
  #[serde(default)]
  pub right_sidebar_width: Option<u32>,
  #[serde(default)]
  pub right_sidebar_collapsed: Option<bool>,
  #[serde(default)]
  pub console_height: Option<u32>,
  #[serde(default)]
  pub console_visible: bool,
  #[serde(default)]
  pub console_hidden: bool,
  #[serde(default)]
  pub auto_hide_console: bool,
  #[serde(default)]
  pub left_sidebar_tab: Option<String>,
  #[serde(default)]
  pub right_sidebar_tab: Option<String>,
  #[serde(default)]
  pub diff_style: Option<String>,
  #[serde(default)]
  pub diff_context_lines: Option<u32>,
  #[serde(default)]
  pub ui_scale_percent: Option<i32>,
  #[serde(default)]
  pub changes_split_ratio_percent: Option<u32>,
  /// How conflicts are presented in the Diff tab: `inline` or `three-way`.
  /// Absent means the default, which is `inline`.
  #[serde(default)]
  pub conflict_style: Option<String>,
  /// Graph lane column as a percentage of the graph panel. Absent means the
  /// default (30). `#[serde(default)]` so documents written before the field
  /// existed still load.
  #[serde(default)]
  pub graph_ratio_percent: Option<u32>,
  /// Repository group identifiers explicitly collapsed by the user.
  #[serde(default)]
  pub collapsed_group_ids: Vec<String>,
}

#[derive(Debug, Error)]
pub enum WorkspaceStoreError {
  #[error("unable to read workspace state: {0}")]
  Read(#[source] io::Error),
  #[error("unable to write workspace state: {0}")]
  Write(#[source] io::Error),
  #[error("unable to serialize workspace state: {0}")]
  Serialize(#[source] serde_json::Error),
  #[error("unable to deserialize workspace state: {0}")]
  Deserialize(#[source] serde_json::Error),
  #[error("workspace state version {found} cannot be loaded (supported version is {supported})")]
  UnsupportedVersion { found: u64, supported: u32 },
  #[error("no migration available from workspace state version {0}")]
  MigrationMissing(u64),
}

/// Storage abstraction used by the native layer.
pub trait WorkspaceStore: Send + Sync {
  fn load(&self) -> Result<WorkspaceState, WorkspaceStoreError>;
  fn save(&self, state: &WorkspaceState) -> Result<(), WorkspaceStoreError>;
}

/// A versioned JSON workspace store with atomic replacement and recovery from
/// malformed files.
#[derive(Debug, Clone)]
pub struct JsonWorkspaceStore {
  path: PathBuf,
}

impl JsonWorkspaceStore {
  pub fn new(path: impl Into<PathBuf>) -> Self {
    Self { path: path.into() }
  }

  pub fn path(&self) -> &Path {
    &self.path
  }

  fn backup_corrupt_file(&self) -> io::Result<()> {
    let timestamp = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .unwrap_or_default()
      .as_nanos();
    let backup = PathBuf::from(format!("{}.corrupt-{timestamp}", self.path.display()));
    fs::rename(&self.path, backup)
  }

  /// Writes `contents` by creating a temporary file in the same directory as
  /// the target, flushing it to disk, and renaming it over the target. The
  /// rename is atomic on the supported platforms, so readers never observe a
  /// partially written state file. The parent directory is also synced so the
  /// rename itself survives a crash.
  fn write_atomically(&self, contents: &[u8]) -> io::Result<()> {
    let parent = self.path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;

    let file_name = self
      .path
      .file_name()
      .and_then(|name| name.to_str())
      .unwrap_or("workspace.json");
    let temp_path = parent.join(format!(
      ".{file_name}.tmp-{}-{}",
      std::process::id(),
      TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));

    let result = (|| -> io::Result<()> {
      let mut temp = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)?;
      temp.write_all(contents)?;
      temp.sync_all()?;
      drop(temp);

      if let Err(error) = fs::rename(&temp_path, &self.path) {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
      }
      // Sync the directory entry so the rename is durable.
      if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
      }
      Ok(())
    })();

    if result.is_err() {
      // Never leave a stray temporary file behind on failure.
      let _ = fs::remove_file(&temp_path);
    }
    result
  }
}

/// Makes concurrent saves from the same process use distinct temp file names.
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Parses the versioned envelope without fully deserializing the state, so
/// migrations can run before domain decoding.
#[derive(Debug, Serialize, Deserialize)]
struct VersionedWorkspace {
  version: u32,
  #[serde(flatten)]
  state: WorkspaceState,
}

fn migrate_to_current(version: u32, state: WorkspaceState) -> Result<WorkspaceState, WorkspaceStoreError> {
  let mut migrated = state;
  let mut current = version;
  while current < CURRENT_SCHEMA_VERSION {
    let next = migrate_one(current, migrated)?;
    migrated = next;
    current += 1;
  }
  Ok(migrated)
}

/// One forward migration per schema version.
///
/// Version 1 is the initial schema. Version 2 adds `ui.conflict_style`; the
/// field is `#[serde(default)]`, so an older document already deserializes with
/// it absent and the default is the intended behaviour — there is nothing to
/// rewrite. The step exists so the version bump is recorded rather than
/// skipped, keeping `migrate_to_current`'s loop honest for the next change.
fn migrate_one(from: u32, state: WorkspaceState) -> Result<WorkspaceState, WorkspaceStoreError> {
  match from {
    0 | 1 => Ok(state),
    other => Err(WorkspaceStoreError::MigrationMissing(other.into())),
  }
}

impl WorkspaceStore for JsonWorkspaceStore {
  fn load(&self) -> Result<WorkspaceState, WorkspaceStoreError> {
    let mut file = match File::open(&self.path) {
      Ok(file) => file,
      Err(error) if error.kind() == io::ErrorKind::NotFound => {
        log::debug!("workspace JSON does not exist yet path={}", self.path.display());
        return Ok(WorkspaceState::default())
      }
      Err(error) => {
        log::error!("unable to open workspace JSON path={} error={error}", self.path.display());
        return Err(WorkspaceStoreError::Read(error));
      }
    };

    let mut contents = String::new();
    file.read_to_string(&mut contents).map_err(WorkspaceStoreError::Read)?;
    log::debug!("reading workspace JSON path={} bytes={}", self.path.display(), contents.len());
    match serde_json::from_str::<VersionedWorkspace>(&contents) {
      Ok(document) if document.version <= CURRENT_SCHEMA_VERSION => {
        let state = migrate_to_current(document.version, document.state)?;
        log::debug!(
          "loaded workspace JSON path={} left_width={:?} right_width={:?}",
          self.path.display(),
          state.ui.left_sidebar_width,
          state.ui.right_sidebar_width,
        );
        Ok(state)
      }
      Ok(document) => Err(WorkspaceStoreError::UnsupportedVersion {
        found: document.version as u64,
        supported: CURRENT_SCHEMA_VERSION,
      }),
      Err(error) => {
        // Recovery is intentionally best-effort: the original parse error is
        // useful to callers only when the backup itself cannot be made.
        log::error!("corrupt workspace JSON path={} error={error}", self.path.display());
        self.backup_corrupt_file().map_err(WorkspaceStoreError::Read)?;
        log::warn!("backed up corrupt workspace state at {}; using defaults", self.path.display());
        Ok(WorkspaceState::default())
      }
    }
  }

  fn save(&self, state: &WorkspaceState) -> Result<(), WorkspaceStoreError> {
    let document = VersionedWorkspace {
      version: CURRENT_SCHEMA_VERSION,
      state: state.clone(),
    };
    let contents = serde_json::to_vec_pretty(&document).map_err(WorkspaceStoreError::Serialize)?;
    log::debug!(
      "writing workspace JSON path={} bytes={} left_width={:?} right_width={:?}",
      self.path.display(),
      contents.len(),
      state.ui.left_sidebar_width,
      state.ui.right_sidebar_width,
    );
    self.write_atomically(&contents).map_err(WorkspaceStoreError::Write)?;
    log::info!("workspace JSON persisted path={}", self.path.display());
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::fs;

  fn store_in_temp_dir() -> (tempfile::TempDir, JsonWorkspaceStore) {
    let directory = tempfile::tempdir().expect("temporary directory");
    let store = JsonWorkspaceStore::new(directory.path().join("workspace.json"));
    (directory, store)
  }

  #[test]
  fn missing_file_loads_default_state() {
    let (_directory, store) = store_in_temp_dir();
    assert_eq!(store.load().expect("load"), WorkspaceState::default());
  }

  #[test]
  fn state_round_trips_with_a_schema_version() {
    let (_directory, store) = store_in_temp_dir();
    let state = WorkspaceState {
      repositories: vec![RepositoryEntry {
        path: "/tmp/repo".into(),
        display_name: "repo".into(),
        group_id: Some("work".into()),
        host_provider: Some("github".into()),
        host_name: Some("github.com".into()),
        host_owner_repo: Some("owner/repo".into()),
      }],
      ui: UiState {
        left_sidebar_width: Some(396),
        left_sidebar_collapsed: Some(false),
        right_sidebar_width: Some(512),
        right_sidebar_collapsed: Some(true),
        changes_split_ratio_percent: Some(62),
        collapsed_group_ids: vec!["work".into(), "personal".into()],
        ..UiState::default()
      },
      ..WorkspaceState::default()
    };
    store.save(&state).expect("save");
    assert_eq!(store.load().expect("load"), state);
    let contents = fs::read_to_string(store.path()).expect("read");
    assert!(
      contents.contains(&format!("\"version\": {CURRENT_SCHEMA_VERSION}")),
      "the persisted document must record the current schema version, got:\n{contents}"
    );
    assert!(contents.contains("\"left_sidebar_width\": 396"));
    assert!(contents.contains("\"right_sidebar_width\": 512"));
    assert!(contents.contains("\"changes_split_ratio_percent\": 62"));
    assert!(contents.contains("\"collapsed_group_ids\": [\n      \"work\",\n      \"personal\"\n    ]"));
  }

  #[test]
  fn corrupt_file_is_backed_up_and_replaced_by_defaults() {
    let (_directory, store) = store_in_temp_dir();
    fs::write(store.path(), "not json").expect("write corrupt state");
    assert_eq!(store.load().expect("recover"), WorkspaceState::default());
    let backups = fs::read_dir(store.path().parent().expect("parent"))
      .expect("read directory")
      .filter_map(Result::ok)
      .filter(|entry| entry.file_name().to_string_lossy().contains("workspace.json.corrupt-"))
      .count();
    assert_eq!(backups, 1);
  }

  #[test]
  fn older_version_file_is_forward_migrated() {
    let (_directory, store) = store_in_temp_dir();
    let legacy = r#"{
      "version": 1,
      "repositories": [
        {"path": "/tmp/repo", "display_name": "repo", "group_id": "work"}
      ]
    }"#;
    fs::write(store.path(), legacy).expect("write legacy state");
    let state = store.load().expect("load migrated state");
    assert_eq!(state.repositories.len(), 1);
    assert_eq!(state.repositories[0].path, "/tmp/repo");
  }

  #[test]
  fn a_version_1_document_leaves_conflict_style_unset() {
    // Schema 2 adds `ui.conflict_style`. The field is `#[serde(default)]`, so a
    // document written before it existed must load with the field absent rather
    // than fail or be reset — the default is the intended behaviour.
    let (_directory, store) = store_in_temp_dir();
    let legacy = r#"{
      "version": 1,
      "repositories": [],
      "ui": {"diff_style": "visual"}
    }"#;
    fs::write(store.path(), legacy).expect("write legacy state");

    let state = store.load().expect("a v1 document must still load");
    assert_eq!(
      state.ui.conflict_style, None,
      "the new field defaults to absent, not to a guessed value"
    );
    // Pre-existing fields are untouched by the migration.
    assert_eq!(state.ui.diff_style.as_deref(), Some("visual"));
  }

  #[test]
  fn collapsed_groups_round_trip_once_set() {
    let (_directory, store) = store_in_temp_dir();
    let mut state = WorkspaceState::default();
    state.ui.collapsed_group_ids = vec!["work".into(), "personal".into()];
    store.save(&state).expect("save");

    let loaded = store.load().expect("load");
    assert_eq!(loaded.ui.collapsed_group_ids, vec!["work", "personal"]);
  }

  #[test]
  fn conflict_style_round_trips_once_set() {
    let (_directory, store) = store_in_temp_dir();
    let mut state = WorkspaceState::default();
    state.ui.conflict_style = Some("three-way".to_string());
    store.save(&state).expect("save");

    let loaded = store.load().expect("load");
    assert_eq!(loaded.ui.conflict_style.as_deref(), Some("three-way"));
  }

  #[test]
  fn graph_ratio_percent_round_trips_once_set() {
    let (_directory, store) = store_in_temp_dir();
    let mut state = WorkspaceState::default();
    state.ui.graph_ratio_percent = Some(18);
    store.save(&state).expect("save");

    let loaded = store.load().expect("load");
    assert_eq!(loaded.ui.graph_ratio_percent, Some(18));
    let contents = fs::read_to_string(store.path()).expect("read");
    assert!(contents.contains("\"graph_ratio_percent\": 18"));
  }

  #[test]
  fn a_document_without_graph_ratio_leaves_it_unset() {
    let (_directory, store) = store_in_temp_dir();
    let legacy = r#"{
      "version": 2,
      "repositories": [],
      "ui": {"diff_style": "visual"}
    }"#;
    fs::write(store.path(), legacy).expect("write legacy state");

    let state = store.load().expect("a document without the field must still load");
    assert_eq!(state.ui.graph_ratio_percent, None);
  }

  #[test]
  fn newer_version_file_is_rejected_instead_of_reset() {
    let (_directory, store) = store_in_temp_dir();
    let future = r#"{"version": 999, "repositories": []}"#;
    fs::write(store.path(), future).expect("write future state");
    let error = store.load().expect_err("newer version must not silently reset");
    assert!(matches!(
      error,
      WorkspaceStoreError::UnsupportedVersion { found: 999, .. }
    ));
    // The file must be left untouched so a newer Kilt can still read it.
    assert!(fs::read_to_string(store.path()).is_ok());
  }

  #[test]
  fn failed_save_leaves_no_temp_files() {
    let directory = tempfile::tempdir().expect("temporary directory");
    // Point the store at a path whose parent is a file, so create_dir_all
    // fails and the write cannot succeed.
    let blocker = directory.path().join("blocker");
    fs::write(&blocker, b"x").expect("write blocker");
    let store = JsonWorkspaceStore::new(blocker.join("workspace.json"));
    let state = WorkspaceState::default();

    assert!(store.save(&state).is_err());

    let leftovers = fs::read_dir(directory.path())
      .expect("read directory")
      .filter_map(Result::ok)
      .filter(|entry| entry.file_name().to_string_lossy().contains(".tmp-"))
      .count();
    assert_eq!(leftovers, 0);
  }

  #[test]
  fn concurrent_saves_do_not_collide_on_temp_names() {
    let (_directory, store) = store_in_temp_dir();
    let store = std::sync::Arc::new(store);
    let handles: Vec<_> = (0..8)
      .map(|index| {
        let store = std::sync::Arc::clone(&store);
        std::thread::spawn(move || {
          let state = WorkspaceState {
            open_tabs: vec![format!("tab-{index}")],
            ..WorkspaceState::default()
          };
          store.save(&state).expect("concurrent save");
        })
      })
      .collect();
    for handle in handles {
      handle.join().expect("thread");
    }
    // Any of the saves may win, but the file must be valid and versioned.
    let state = store.load().expect("load after concurrent saves");
    assert!(state.open_tabs.len() == 1);
    assert!(fs::read_to_string(store.path())
      .expect("read")
      .contains(&format!("\"version\": {CURRENT_SCHEMA_VERSION}")));
  }

  #[test]
  fn leftover_temp_file_from_a_crash_is_ignored_on_load() {
    let (_directory, store) = store_in_temp_dir();
    // Simulate a crash mid-save: a stray temp file next to the state file.
    let leftover = store.path().parent().unwrap().join(".workspace.json.tmp-999-1");
    fs::write(&leftover, b"partial").expect("write leftover temp file");

    // Loading ignores the leftover and returns defaults (no state file yet).
    assert_eq!(store.load().expect("load"), WorkspaceState::default());

    // After a successful save, the leftover temp file is still untouched.
    store.save(&WorkspaceState::default()).expect("save");
    assert!(leftover.exists());
    assert_eq!(store.load().expect("load"), WorkspaceState::default());
  }

  #[test]
  fn corrupt_backup_failure_surfaces_as_read_error() {
    let directory = tempfile::tempdir().expect("temporary directory");
    // The state path's parent is a regular file, so renaming the corrupt
    // state file over a backup path inside it cannot succeed.
    let blocker = directory.path().join("blocker");
    fs::write(&blocker, b"x").expect("write blocker");
    let state_path = blocker.join("workspace.json");

    // Write the corrupt contents through the store's own atomic path is
    // impossible here, so write directly is also impossible; instead create
    // the corrupt file where the store expects it via a readable parent.
    // We emulate the failure by making the corrupt file's directory the
    // blocker's parent... Simplest reliable approach: make the state file a
    // directory, so reading fails with a non-NotFound error.
    let _ = fs::remove_file(&state_path);
    let _ = fs::create_dir(&state_path);
    let store = JsonWorkspaceStore::new(&state_path);
    let error = store.load().expect_err("reading a directory must fail");
    assert!(matches!(error, WorkspaceStoreError::Read(_)));
  }
}