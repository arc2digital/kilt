//! Shared helpers for Kilt integration tests.
//!
//! Every test builds real temporary Git repositories and bare remotes on
//! disk using the system Git executable. No network access and no GitHub
//! credentials are required: remotes are local bare repositories reached via
//! filesystem paths.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use app_lib::git::{GitProcessRegistry, GitResult, KiltError};

/// Unique suffix so parallel test threads never collide on ids or branches.
static COUNTER: AtomicU64 = AtomicU64::new(0);

fn unique() -> u64 {
  COUNTER.fetch_add(1, Ordering::SeqCst)
}

/// Runs `git` directly (test-side setup, not through the Kilt layer).
/// Panics on failure so test setup errors are loud.
pub fn git_in(dir: &Path, args: &[&str]) -> String {
  let output = Command::new("git")
    .args(args)
    .current_dir(dir)
    .env("GIT_AUTHOR_NAME", "Kilt Test")
    .env("GIT_AUTHOR_EMAIL", "kilt@example.invalid")
    .env("GIT_COMMITTER_NAME", "Kilt Test")
    .env("GIT_COMMITTER_EMAIL", "kilt@example.invalid")
    .env("GIT_CONFIG_GLOBAL", "/dev/null")
    .env("GIT_CONFIG_SYSTEM", "/dev/null")
    .output()
    .expect("git should be runnable");
  assert!(
    output.status.success(),
    "git {:?} failed: {}",
    args,
    String::from_utf8_lossy(&output.stderr)
  );
  String::from_utf8_lossy(&output.stdout).into_owned()
}

/// Runs `git` and returns its exit status without asserting, for commands that
/// are expected to fail (a conflicting merge, a rebase that stops). Use
/// [`git_in`] when success is the expectation.
pub fn git_try_in(dir: &Path, args: &[&str]) -> bool {
  Command::new("git")
    .args(args)
    .current_dir(dir)
    .env("GIT_AUTHOR_NAME", "Kilt Test")
    .env("GIT_AUTHOR_EMAIL", "kilt@example.invalid")
    .env("GIT_COMMITTER_NAME", "Kilt Test")
    .env("GIT_COMMITTER_EMAIL", "kilt@example.invalid")
    .env("GIT_CONFIG_GLOBAL", "/dev/null")
    .env("GIT_CONFIG_SYSTEM", "/dev/null")
    .output()
    .expect("git should be runnable")
    .status
    .success()
}

/// A real temporary Git worktree with an initial commit on `main`.
pub struct TempRepo {
  pub path: PathBuf,
  pub(crate) _guard: tempfile::TempDir,
}

impl TempRepo {
  /// Wraps an existing directory path (used by remote-ops tests that clone
  /// into their own temp dir).
  pub fn from_existing(path: PathBuf, guard: tempfile::TempDir) -> Self {
    Self { path, _guard: guard }
  }

  /// Creates an empty temp dir initialized as a Git repository with an
  /// initial commit on the `main` branch.
  pub fn new() -> Self {
    let guard = tempfile::tempdir().expect("temp dir should be creatable");
    let path = guard.path().to_path_buf();
    git_in(&path, &["init", "--initial-branch=main"]);
    git_in(&path, &["config", "user.name", "Kilt Test"]);
    git_in(&path, &["config", "user.email", "kilt@example.invalid"]);
    std::fs::write(path.join("README.md"), "# kilt-test\n").expect("write README");
    git_in(&path, &["add", "."]);
    git_in(&path, &["commit", "-m", "initial commit"]);
    Self { path, _guard: guard }
  }

  pub fn str_path(&self) -> String {
    self.path.to_string_lossy().into_owned()
  }

  /// Writes a file at a repository-relative path, creating any intermediate
  /// directories so tests can describe nested paths like `scripts/a/b.ts`.
  pub fn write_file(&self, name: &str, contents: &str) {
    let full = self.path.join(name);
    if let Some(parent) = full.parent() {
      std::fs::create_dir_all(parent).expect("parent directories should be creatable");
    }
    std::fs::write(full, contents).expect("file write should succeed");
  }

  pub fn commit_all(&self, message: &str) {
    git_in(&self.path, &["add", "."]);
    git_in(&self.path, &["commit", "-m", message]);
  }

  /// Creates `branch` from the current HEAD and commits `contents` to
  /// `file`, leaving the repository back on its original branch.
  pub fn branch_with_change(&self, branch: &str, file: &str, contents: &str, message: &str) {
    git_in(&self.path, &["checkout", "-b", branch]);
    self.write_file(file, contents);
    self.commit_all(message);
    git_in(&self.path, &["checkout", "-"]);
  }

  /// Runs Git in this repository without asserting success, for commands that
/// are expected to work but whose output the test does not need to capture.
pub fn run_git(&self, args: &[&str]) {
    git_try_in(&self.path, args);
  }

  /// Path of a Git state file, or `None` when it does not exist.
  pub fn git_dir_file(&self, name: &str) -> Option<std::path::PathBuf> {
    let path = self.path.join(".git").join(name);
    path.exists().then_some(path)
  }
}

/// Runs Git through the Kilt layer with a patch piped on stdin. Mirrors
/// `lib.rs` `git_apply`, reading the shared shape of the argument list so the
/// test cannot drift from the real command.
pub fn apply_patch(
  registry: &GitProcessRegistry,
  command_id: &str,
  repo_path: &str,
  patch: &str,
  cached: bool,
) -> Result<GitResult, KiltError> {
  let mut args = vec!["apply".to_string()];
  if cached {
    args.push("--cached".to_string());
  }
  args.push("--whitespace=nowarn".to_string());
  app_lib::git::run_git_args_with_stdin(registry, command_id, repo_path, args, patch.as_bytes())
}

/// Resolves a conflict the way `lib.rs` `git_resolve_conflict` does: perform
/// the content step, then always `git add`. Mirrors the command's two-step
/// sequence so a test cannot drift from the real behaviour.
pub fn resolve_conflict(
  registry: &GitProcessRegistry,
  command_id: &str,
  repo_path: &str,
  file_path: &str,
  action: &str,
  resolved_content: Option<&str>,
) -> Result<GitResult, KiltError> {
  match action {
    "ours" | "theirs" => {
      app_lib::git::run_git_args(
        registry,
        command_id,
        repo_path,
        vec![
          "checkout".to_string(),
          format!("--{action}"),
          "--".to_string(),
          file_path.to_string(),
        ],
      )?;
    }
    "both" => {
      let content = resolved_content.expect("`both` requires resolved content");
      // Stand-in for the native working-tree write.
      std::fs::write(std::path::Path::new(repo_path).join(file_path), content)
        .expect("write resolved content");
    }
    "keep" => {}
    other => panic!("unsupported resolution action '{other}'"),
  }
  // Always stage: without this the path stays unmerged.
  app_lib::git::run_git_args(
    registry,
    command_id,
    repo_path,
    vec!["add".to_string(), "--".to_string(), file_path.to_string()],
  )
}

/// Reads one index stage of an unmerged path, mirroring `lib.rs`
/// `git_three_way`. Returns `None` when the stage does not exist.
pub fn read_stage(
  registry: &GitProcessRegistry,
  command_id: &str,
  repo_path: &str,
  file_path: &str,
  stage: u8,
) -> Option<String> {
  match app_lib::git::run_git_args(
    registry,
    command_id,
    repo_path,
    vec![
      "cat-file".to_string(),
      "blob".to_string(),
      format!(":{stage}:{file_path}"),
    ],
  ) {
    Ok(result) => Some(result.stdout),
    Err(_) => None,
  }
}

/// A bare local repository usable as a remote.
pub struct TempBareRemote {
  pub path: PathBuf,
  _guard: tempfile::TempDir,
}

impl TempBareRemote {
  pub fn new() -> Self {
    let guard = tempfile::tempdir().expect("temp dir should be creatable");
    let path = guard.path().to_path_buf();
    git_in(&path, &["init", "--bare", "--initial-branch=main"]);
    Self { path, _guard: guard }
  }

  pub fn str_path(&self) -> String {
    self.path.to_string_lossy().into_owned()
  }
}

/// A fresh registry per test avoids cross-test cancellation state.
pub fn registry() -> Arc<GitProcessRegistry> {
  Arc::new(GitProcessRegistry::new())
}

/// Unique command id for a test.
pub fn command_id(tag: &str) -> String {
  format!("test-{tag}-{}", unique())
}

/// Runs Git through the Kilt layer (validation, timing, events) without a
/// Tauri app handle. Events are discarded.
pub fn run(
  registry: &GitProcessRegistry,
  command_id: &str,
  repo_path: &str,
  args: Vec<String>,
) -> Result<GitResult, KiltError> {
  app_lib::git::run_git_args(registry, command_id, repo_path, args)
}

/// Convenience: string arg list.
pub fn run_str(
  registry: &GitProcessRegistry,
  command_id: &str,
  repo_path: &str,
  args: &[&str],
) -> Result<GitResult, KiltError> {
  run(
    registry,
    command_id,
    repo_path,
    args.iter().map(|a| a.to_string()).collect(),
  )
}

/// The typed status/history/branch commands from `lib.rs` are Tauri
/// commands; tests replicate their exact argument lists here so the parsed
/// DTOs are exercised end-to-end against real repositories.
///
/// `status_args` reads the shared constant rather than restating the flags, so
/// a change to the real command cannot silently leave integration tests
/// exercising a different invocation.
pub fn status_args() -> Vec<String> {
  app_lib::git_parse::STATUS_ARGS
    .iter()
    .map(|arg| arg.to_string())
    .collect()
}

pub fn history_args(limit: u32) -> Vec<String> {
  const RECORD_SEP_CODE: u32 = app_lib::git_parse::RECORD_SEP as u32;
  let format_arg = format!("--format={}%x{:x}", app_lib::git_parse::LOG_FORMAT, RECORD_SEP_CODE);
  vec![
    "log".to_string(),
    format_arg,
    "-n".to_string(),
    limit.to_string(),
  ]
}

pub fn branch_list_args() -> Vec<String> {
  // Must match lib.rs git_branches exactly: `for-each-ref` does not expand
  // `%xNN` hex escapes, so the record separator is the decimal escape `%1e`.
  let format_arg = format!("--format={}%1e", app_lib::git_parse::BRANCH_FORMAT);
  vec![
    "for-each-ref".to_string(),
    "refs/heads".to_string(),
    "refs/remotes".to_string(),
    format_arg,
    "--sort=refname".to_string(),
  ]
}

/// Argument list for the ahead/behind-vs-target query, mirroring `lib.rs`
/// `git_ahead_behind`. Reads the shared format constant so the test cannot
/// drift from the real command.
pub fn ahead_behind_args(branch: &str) -> Vec<String> {
  let format_arg = format!(
    "--format={}%1e",
    app_lib::git_parse::AHEAD_BEHIND_FORMAT
  );
  vec![
    "for-each-ref".to_string(),
    format_arg,
    format!("refs/heads/{branch}"),
  ]
}

/// Argument list for `lib.rs` `git_merge`. `--no-edit` is always present so
/// Git never blocks waiting for an editor the GUI child process cannot supply.
pub fn merge_args(branch: &str, no_ff: bool) -> Vec<String> {
  let mut args = vec!["merge".to_string()];
  if no_ff {
    args.push("--no-ff".to_string());
  }
  args.push("--no-edit".to_string());
  args.push(branch.to_string());
  args
}

pub fn rebase_args(branch: &str, onto: &str) -> Vec<String> {
  vec![
    "rebase".to_string(),
    onto.to_string(),
    branch.to_string(),
  ]
}

pub fn merge_abort_args() -> Vec<String> {
  vec!["merge".to_string(), "--abort".to_string()]
}

/// Argument list for `lib.rs` `git_operation_abort`. Mirrors the renderer-
/// supplied operation name being validated against a known set.
pub fn operation_abort_args(operation: &str) -> Vec<String> {
  match operation {
    "rebase" => vec!["rebase".to_string(), "--abort".to_string()],
    "cherry-pick" => vec!["cherry-pick".to_string(), "--abort".to_string()],
    "revert" => vec!["revert".to_string(), "--abort".to_string()],
    other => panic!("unsupported abort operation '{other}'"),
  }
}
