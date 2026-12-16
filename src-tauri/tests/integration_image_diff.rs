//! Image Diff side resolution (#4).
//!
//! Exercises `file_image_sides` against real temporary repositories so add,
//! modify, delete, and oversized sides are confirmed with actual Git blobs.

mod common;

use app_lib::file_image_sides;
use app_lib::ImageDiffMode;
use base64::Engine;
use common::{command_id, git_in, registry, TempRepo};
use app_lib::git::MAX_CAPTURED_OUTPUT_BYTES;

/// Minimal 1×1 PNG (red pixel).
const TINY_PNG: &[u8] = &[
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
  0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xFE, 0xD4, 0xEF, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

/// A second tiny PNG so old/new bytes differ.
const TINY_PNG_ALT: &[u8] = &[
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0x60, 0x00, 0x00,
  0x00, 0x02, 0x00, 0x01, 0xE2, 0x21, 0xBC, 0x33, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44,
  0xAE, 0x42, 0x60, 0x82,
];

fn write_bytes(repo: &TempRepo, name: &str, bytes: &[u8]) {
  let full = repo.path.join(name);
  if let Some(parent) = full.parent() {
    std::fs::create_dir_all(parent).expect("create parent dirs");
  }
  std::fs::write(full, bytes).expect("write bytes");
}

fn decode_side(side: &app_lib::FileImageSideDto) -> Vec<u8> {
  base64::engine::general_purpose::STANDARD
    .decode(&side.base64)
    .expect("valid base64")
}

#[test]
fn working_tree_modified_image_returns_old_and_new() {
  let repo = TempRepo::new();
  write_bytes(&repo, "logo.png", TINY_PNG);
  git_in(&repo.path, &["add", "logo.png"]);
  git_in(&repo.path, &["commit", "-m", "add logo"]);
  write_bytes(&repo, "logo.png", TINY_PNG_ALT);

  let sides = file_image_sides(
    &registry(),
    &command_id("img-wt"),
    &repo.str_path(),
    "logo.png",
    ImageDiffMode::WorkingTree {
      staged: false,
      untracked: false,
    },
  )
  .expect("image sides");

  assert!(!sides.old_truncated && !sides.new_truncated);
  assert_eq!(decode_side(sides.old.as_ref().expect("old")), TINY_PNG);
  assert_eq!(decode_side(sides.new.as_ref().expect("new")), TINY_PNG_ALT);
  assert_eq!(sides.old.as_ref().unwrap().mime, "image/png");
}

#[test]
fn staged_image_reads_index_blob_as_new() {
  let repo = TempRepo::new();
  write_bytes(&repo, "logo.png", TINY_PNG);
  git_in(&repo.path, &["add", "logo.png"]);
  git_in(&repo.path, &["commit", "-m", "add logo"]);
  write_bytes(&repo, "logo.png", TINY_PNG_ALT);
  git_in(&repo.path, &["add", "logo.png"]);

  let sides = file_image_sides(
    &registry(),
    &command_id("img-staged"),
    &repo.str_path(),
    "logo.png",
    ImageDiffMode::WorkingTree {
      staged: true,
      untracked: false,
    },
  )
  .expect("image sides");

  assert_eq!(decode_side(sides.old.as_ref().expect("old")), TINY_PNG);
  assert_eq!(decode_side(sides.new.as_ref().expect("new")), TINY_PNG_ALT);
}

#[test]
fn untracked_image_has_empty_old_side() {
  let repo = TempRepo::new();
  write_bytes(&repo, "new.png", TINY_PNG);

  let sides = file_image_sides(
    &registry(),
    &command_id("img-untracked"),
    &repo.str_path(),
    "new.png",
    ImageDiffMode::WorkingTree {
      staged: false,
      untracked: true,
    },
  )
  .expect("image sides");

  assert!(sides.old.is_none());
  assert_eq!(decode_side(sides.new.as_ref().expect("new")), TINY_PNG);
  assert!(!sides.old_truncated && !sides.new_truncated);
}

#[test]
fn deleted_worktree_image_has_empty_new_side() {
  let repo = TempRepo::new();
  write_bytes(&repo, "gone.png", TINY_PNG);
  git_in(&repo.path, &["add", "gone.png"]);
  git_in(&repo.path, &["commit", "-m", "add gone"]);
  std::fs::remove_file(repo.path.join("gone.png")).expect("delete");

  let sides = file_image_sides(
    &registry(),
    &command_id("img-deleted"),
    &repo.str_path(),
    "gone.png",
    ImageDiffMode::WorkingTree {
      staged: false,
      untracked: false,
    },
  )
  .expect("image sides");

  assert_eq!(decode_side(sides.old.as_ref().expect("old")), TINY_PNG);
  assert!(sides.new.is_none());
}

#[test]
fn commit_image_diff_returns_parent_and_commit_blobs() {
  let repo = TempRepo::new();
  write_bytes(&repo, "logo.png", TINY_PNG);
  git_in(&repo.path, &["add", "logo.png"]);
  git_in(&repo.path, &["commit", "-m", "add logo"]);
  write_bytes(&repo, "logo.png", TINY_PNG_ALT);
  git_in(&repo.path, &["add", "logo.png"]);
  git_in(&repo.path, &["commit", "-m", "change logo"]);
  let hash = git_in(&repo.path, &["rev-parse", "HEAD"]).trim().to_string();

  let sides = file_image_sides(
    &registry(),
    &command_id("img-commit"),
    &repo.str_path(),
    "logo.png",
    ImageDiffMode::Commit {
      commit_hash: hash,
    },
  )
  .expect("image sides");

  assert_eq!(decode_side(sides.old.as_ref().expect("old")), TINY_PNG);
  assert_eq!(decode_side(sides.new.as_ref().expect("new")), TINY_PNG_ALT);
}

#[test]
fn oversized_worktree_image_sets_truncated_without_partial_new() {
  let repo = TempRepo::new();
  write_bytes(&repo, "logo.png", TINY_PNG);
  git_in(&repo.path, &["add", "logo.png"]);
  git_in(&repo.path, &["commit", "-m", "add logo"]);

  let oversized = vec![0u8; MAX_CAPTURED_OUTPUT_BYTES + 1];
  write_bytes(&repo, "logo.png", &oversized);

  let sides = file_image_sides(
    &registry(),
    &command_id("img-big"),
    &repo.str_path(),
    "logo.png",
    ImageDiffMode::WorkingTree {
      staged: false,
      untracked: false,
    },
  )
  .expect("image sides");

  assert!(!sides.old_truncated);
  assert!(sides.new_truncated);
  assert!(sides.new.is_none(), "oversized new side must not serve partial bytes");
  assert_eq!(decode_side(sides.old.as_ref().expect("old")), TINY_PNG);
}

#[test]
fn rejects_non_image_paths() {
  let repo = TempRepo::new();
  let error = file_image_sides(
    &registry(),
    &command_id("img-txt"),
    &repo.str_path(),
    "README.md",
    ImageDiffMode::WorkingTree {
      staged: false,
      untracked: false,
    },
  )
  .expect_err("non-image must be rejected");
  assert!(error.to_string().contains("not a Diff-panel image"));
}
