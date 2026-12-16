//! Native repository management helpers for Phase 5.
//!
//! Exposes the native folder picker, local repository validation, and Git
//! executable detection as explicit Tauri commands. Everything the frontend
//! sends is treated as untrusted input; validation happens here in Rust.

use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;

use crate::git::{locate_git_executable, validate_repository_path, KiltError};

/// The result of validating a candidate repository path.
#[derive(Debug, Clone, Serialize)]
pub struct RepositoryValidation {
  /// The path exactly as submitted.
  pub path: String,
  /// `true` when the path is a directory containing Git metadata.
  pub is_valid: bool,
}

/// The Git executable state reported to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct GitExecutableState {
  pub available: bool,
  /// Resolved executable path when available.
  pub path: Option<String>,
  /// Human-readable reason when unavailable.
  pub error: Option<String>,
}

/// The picked folder result (cancelled yields `None`).
#[derive(Debug, Clone, Serialize)]
pub struct PickedFolder {
  pub path: String,
  /// `true` when the picked directory contains Git metadata.
  pub is_git_repository: bool,
  /// Suggested display name (final path component).
  pub suggested_name: String,
}

/// Final path component of a path, or the path itself when empty.
pub fn suggested_name_from_path(path: &str) -> String {
  let trimmed = path.trim_end_matches(['/', '\\']);
  let name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
  if name.is_empty() {
    trimmed.to_string()
  } else {
    name.to_string()
  }
}

/// Validates a candidate path as a local Git repository.
pub fn validate_candidate(path: &str) -> Result<RepositoryValidation, KiltError> {
  if path.trim().is_empty() {
    return Err(KiltError::InvalidArgument(
      "repository path must not be empty".to_string(),
    ));
  }
  let is_valid = validate_repository_path(path).is_ok();
  Ok(RepositoryValidation {
    path: path.to_string(),
    is_valid,
  })
}

/// Re-validates repository paths before `save_workspace` persists them.
///
/// The renderer is untrusted: every path must be an absolute filesystem path,
/// and either a live Git worktree/repository (same policy as the folder picker)
/// or already present in the previously persisted workspace. The second case
/// keeps moved/missing entries savable so the Locate flow can recover them,
/// while still blocking injection of brand-new non-repository paths.
pub fn validate_paths_for_workspace_save(
  candidate_paths: &[&str],
  previously_persisted_paths: &[&str],
) -> Result<(), KiltError> {
  let known: HashSet<&str> = previously_persisted_paths.iter().copied().collect();
  for path in candidate_paths {
    validate_path_for_workspace_save(path, &known)?;
  }
  Ok(())
}

fn validate_path_for_workspace_save(path: &str, previously_persisted: &HashSet<&str>) -> Result<(), KiltError> {
  let trimmed = path.trim();
  if trimmed.is_empty() {
    return Err(KiltError::InvalidArgument(
      "repository path must not be empty".to_string(),
    ));
  }
  if trimmed.contains('\0') {
    return Err(KiltError::InvalidArgument(
      "repository path must not contain NUL bytes".to_string(),
    ));
  }
  let path_buf = Path::new(trimmed);
  if !path_buf.is_absolute() {
    return Err(KiltError::InvalidArgument(format!(
      "repository path must be absolute: {trimmed}"
    )));
  }
  if validate_repository_path(trimmed).is_ok() {
    return Ok(());
  }
  if previously_persisted.contains(trimmed) {
    // Still registered but missing/moved on disk — allow persist for Locate.
    return Ok(());
  }
  // Prefer the same typed errors the picker/validation path surfaces.
  validate_repository_path(trimmed)
}

/// Reports whether a usable Git executable exists.
pub fn git_state() -> GitExecutableState {
  match locate_git_executable() {
    Ok(path) => GitExecutableState {
      available: true,
      path: Some(path),
      error: None,
    },
    Err(error) => GitExecutableState {
      available: false,
      path: None,
      error: Some(error.to_string()),
    },
  }
}

/// Shows a native folder picker and returns the selected directory.
pub fn pick_folder(
  title: Option<String>,
) -> Result<Option<PickedFolder>, KiltError> {
  let Some(path) = rfd_native::pick_folder(title.as_deref()) else {
    return Ok(None);
  };
  let path = path.to_string_lossy().into_owned();
  let is_git_repository = Path::new(&path).join(".git").exists();
  Ok(Some(PickedFolder {
    suggested_name: suggested_name_from_path(&path),
    is_git_repository,
    path,
  }))
}

/// Minimal indirection over `rfd` so tests can compile without a dialog.
mod rfd_native {
  use std::path::PathBuf;

  pub fn pick_folder(_title: Option<&str>) -> Option<PathBuf> {
    rfd::FileDialog::new()
      .set_title(_title.unwrap_or("Choose a Git repository"))
      .pick_folder()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn suggests_name_from_final_component() {
    assert_eq!(suggested_name_from_path("/Users/dev/code/kilt"), "kilt");
    assert_eq!(suggested_name_from_path("/Users/dev/code/kilt/"), "kilt");
  }

  #[test]
  fn rejects_empty_candidate_paths() {
    let error = validate_candidate("   ").unwrap_err();
    assert!(matches!(error, KiltError::InvalidArgument(_)));
  }

  #[test]
  fn reports_invalid_directory() {
    let validation = validate_candidate("/definitely/not/real").unwrap();
    assert!(!validation.is_valid);
  }

  #[test]
  fn validates_real_repository() {
    let repo_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
      .parent()
      .unwrap();
    let validation = validate_candidate(&repo_root.to_string_lossy()).unwrap();
    assert!(validation.is_valid);
  }

  #[test]
  fn detects_git_state_without_panicking() {
    // Requires Git on the test machine; the MVP targets system Git.
    let state = git_state();
    assert!(state.available);
    assert!(state.path.is_some());
  }

  fn real_repo_path() -> String {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
      .parent()
      .unwrap()
      .to_string_lossy()
      .into_owned()
  }

  #[test]
  fn workspace_save_accepts_live_git_repositories() {
    let repo = real_repo_path();
    assert!(validate_paths_for_workspace_save(&[repo.as_str()], &[]).is_ok());
  }

  #[test]
  fn workspace_save_rejects_relative_and_empty_paths() {
    assert!(validate_paths_for_workspace_save(&[""], &[]).is_err());
    assert!(validate_paths_for_workspace_save(&["relative/repo"], &[]).is_err());
    assert!(validate_paths_for_workspace_save(&["../escape"], &[]).is_err());
  }

  #[test]
  fn workspace_save_rejects_new_non_git_directories() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().to_str().unwrap();
    let error = validate_paths_for_workspace_save(&[path], &[]).unwrap_err();
    assert!(matches!(error, KiltError::NotAGitRepository { .. }));
  }

  #[test]
  fn workspace_save_allows_previously_persisted_missing_paths() {
    // Locate depends on keeping a missing entry in the workspace until the
    // user remaps or removes it; a strict live-Git check would block every
    // layout/repo save while any registered path is gone.
    let missing = "/tmp/kilt-missing-repo-that-does-not-exist";
    assert!(validate_paths_for_workspace_save(&[missing], &[missing]).is_ok());
    assert!(validate_paths_for_workspace_save(&[missing], &[]).is_err());
  }

  #[test]
  fn workspace_save_rejects_nul_in_path() {
    assert!(validate_paths_for_workspace_save(&["/tmp/evil\0repo"], &[]).is_err());
  }
}
