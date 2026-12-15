//! Native repository management helpers for Phase 5.
//!
//! Exposes the native folder picker, local repository validation, and Git
//! executable detection as explicit Tauri commands. Everything the frontend
//! sends is treated as untrusted input; validation happens here in Rust.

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
}
