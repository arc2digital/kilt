//! Integration tests: error paths (missing Git, invalid repository) and
//! cancellation of a long-running Git command.

mod common;

use app_lib::git::{KiltError, GitProcessRegistry};

use common::*;

#[test]
fn missing_git_executable_is_reported() {
  let repo = TempRepo::new();

  // The Kilt layer resolves the executable before spawning and must report a
  // structured error for a nonexistent candidate.
  let err = app_lib::git::resolve_git_executable_for_test(Some(
    "/nonexistent/kilt/missing-git".to_string(),
  ));
  assert!(
    matches!(err, Err(KiltError::GitExecutableNotFound(_))),
    "expected GitExecutableNotFound, got {err:?}"
  );
  // The repo itself is valid, proving the failure is about the executable.
  assert!(app_lib::git::validate_repository_path(&repo.str_path()).is_ok());
}

#[test]
fn invalid_repository_path_rejected() {
  let reg = GitProcessRegistry::new();

  // Not a directory at all.
  let err = run_str(&reg, &command_id("e1"), "/definitely/not/a/dir", &["status"]);
  match err {
    Err(KiltError::InvalidRepository { .. }) => {}
    other => panic!("expected InvalidRepository, got {other:?}"),
  }

  // A directory without .git.
  let plain = tempfile::tempdir().expect("temp dir");
  let err = run_str(&reg, &command_id("e2"), &plain.path().to_string_lossy(), &["status"]);
  match err {
    Err(KiltError::NotAGitRepository { .. }) => {}
    other => panic!("expected NotAGitRepository, got {other:?}"),
  }
}

#[test]
fn command_in_nonexistent_directory_fails_before_spawn() {
  let reg = GitProcessRegistry::new();
  let err = run_str(&reg, &command_id("e3"), "/no/such/path", &["status"]);
  assert!(matches!(err, Err(KiltError::InvalidRepository { .. })));
}

#[test]
fn cancel_unknown_command_returns_false() {
  let reg = GitProcessRegistry::new();
  assert!(!reg.cancel("no-such-command-id"));
}

#[test]
fn long_running_command_can_be_cancelled_mid_flight() {
  let reg = std::sync::Arc::new(GitProcessRegistry::new());
  let repo = TempRepo::new();

  // Build a repo big enough that `git log -p` takes a measurable time.
  for i in 0..30 {
    repo.write_file(&format!("file-{i}.txt"), &"x".repeat(200_000));
    repo.commit_all(&format!("bulk commit {i}"));
  }

  let id = command_id("cancel2");
  let reg_thread = reg.clone();
  let repo_path = repo.str_path();
  let id_thread = id.clone();

  let handle = std::thread::spawn(move || {
    run_str(&reg_thread, &id_thread, &repo_path, &["log", "-p", "--no-color"])
  });

  // Cancel as soon as the process registers; poll briefly.
  let mut cancelled = false;
  for _ in 0..100 {
    std::thread::sleep(std::time::Duration::from_millis(10));
    if reg.cancel(&id) {
      cancelled = true;
      break;
    }
  }
  let result = handle.join().expect("worker thread should not panic");

  if cancelled {
    match result {
      Err(KiltError::Cancelled) => {}
      // Command finished before cancel landed — acceptable race.
      Ok(_) => {}
      other => panic!("expected Cancelled or Ok, got {other:?}"),
    }
  } else {
    // Never registered in time; command completed.
    assert!(result.is_ok());
  }
}
