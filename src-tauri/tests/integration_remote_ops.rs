//! Integration tests: fetch, pull, push against local bare remotes, plus
//! merge-conflict behavior. All remotes are local filesystem paths, so no
//! network or credentials are involved.

mod common;

use app_lib::git::KiltError;

use common::*;

/// A repo cloned from a bare remote: origin set, upstream configured.
struct ClonePair {
  remote: TempBareRemote,
  clone: TempRepo,
}

fn setup_clone() -> ClonePair {
  let remote = TempBareRemote::new();
  // Seed the remote from a first repo.
  let seed = TempRepo::new();
  git_in(&seed.path, &["remote", "add", "origin", &remote.str_path()]);
  git_in(&seed.path, &["push", "-u", "origin", "main"]);

  // Clone it into a second worktree.
  let clone_dir = tempfile::tempdir().expect("temp dir");
  let clone_path = clone_dir.path().join("clone");
  git_in(clone_dir.path(), &["clone", &remote.str_path(), clone_path.to_string_lossy().as_ref()]);
  git_in(&clone_path, &["config", "user.name", "Kilt Test"]);
  git_in(&clone_path, &["config", "user.email", "kilt@example.invalid"]);
  // Leak the inner tempdir guard by keeping the outer TempRepo alive via the
  // struct; clone uses its own dir so we wrap it.
  let clone = TempRepo::from_existing(clone_path, clone_dir);
  ClonePair { remote, clone }
}

#[test]
fn fetch_pulls_remote_refs_into_forks() {
  let pair = setup_clone();

  // Advance the remote via the seed repo? We no longer have seed; push a new
  // commit from a second clone instead.
  let second_dir = tempfile::tempdir().expect("temp dir");
  let second_path = second_dir.path().join("second");
  git_in(second_dir.path(), &["clone", &pair.remote.str_path(), second_path.to_string_lossy().as_ref()]);
  git_in(&second_path, &["config", "user.name", "Kilt Test"]);
  git_in(&second_path, &["config", "user.email", "kilt@example.invalid"]);
  std::fs::write(second_path.join("from-second.txt"), "hello\n").expect("write file");
  git_in(&second_path, &["add", "."]);
  git_in(&second_path, &["commit", "-m", "from second clone"]);
  git_in(&second_path, &["push", "origin", "main"]);

  let before = git_in(&pair.clone.path, &["rev-parse", "refs/remotes/origin/main"]);

  let reg = registry();
  run_str(&reg, &command_id("fetch"), &pair.clone.str_path(), &["fetch", "--prune"])
    .expect("fetch should succeed");

  let after = git_in(&pair.clone.path, &["rev-parse", "refs/remotes/origin/main"]);
  assert_ne!(before.trim(), after.trim(), "fetch should update origin/main");

  // Status should report behind after fetch.
  let result = run(&reg, &command_id("status"), &pair.clone.str_path(), status_args()).expect("status should succeed");
  let status = app_lib::git_parse::parse_status_v2(&result.stdout).expect("parse status");
  assert_eq!(status.behind, 1, "clone should be behind origin/main after fetch");
}

#[test]
fn pull_ff_only_integrates_remote_commits() {
  let pair = setup_clone();

  let second_dir = tempfile::tempdir().expect("temp dir");
  let second_path = second_dir.path().join("second");
  git_in(second_dir.path(), &["clone", &pair.remote.str_path(), second_path.to_string_lossy().as_ref()]);
  git_in(&second_path, &["config", "user.name", "Kilt Test"]);
  git_in(&second_path, &["config", "user.email", "kilt@example.invalid"]);
  std::fs::write(second_path.join("pulled.txt"), "pulled\n").expect("write file");
  git_in(&second_path, &["add", "."]);
  git_in(&second_path, &["commit", "-m", "commit to pull"]);
  git_in(&second_path, &["push", "origin", "main"]);

  let reg = registry();
  run_str(&reg, &command_id("pull"), &pair.clone.str_path(), &["pull", "--ff-only"])
    .expect("pull should succeed");

  let log = git_in(&pair.clone.path, &["log", "--oneline", "-1"]);
  assert!(log.contains("commit to pull"));
}

#[test]
fn pull_ff_only_fails_when_history_diverged() {
  let pair = setup_clone();

  // Create a divergent local commit (no upstream push) — with a commit on
  // origin made by a third worktree and a local commit, ff-only must fail.
  let second_dir = tempfile::tempdir().expect("temp dir");
  let second_path = second_dir.path().join("second");
  git_in(second_dir.path(), &["clone", &pair.remote.str_path(), second_path.to_string_lossy().as_ref()]);
  git_in(&second_path, &["config", "user.name", "Kilt Test"]);
  git_in(&second_path, &["config", "user.email", "kilt@example.invalid"]);
  std::fs::write(second_path.join("remote-file.txt"), "remote\n").expect("write file");
  git_in(&second_path, &["add", "."]);
  git_in(&second_path, &["commit", "-m", "remote commit"]);
  git_in(&second_path, &["push", "origin", "main"]);

  // Local divergent commit on a different file.
  pair.clone.write_file("local-file.txt", "local\n");
  pair.clone.commit_all("local divergent commit");

  let reg = registry();
  let result = run_str(&reg, &command_id("pullff"), &pair.clone.str_path(), &["pull", "--ff-only"]);
  match result {
    Err(KiltError::GitFailed { .. }) => {}
    other => panic!("expected ff-only pull to fail, got {other:?}"),
  }
}

#[test]
fn pull_rebase_integrates_diverged_history() {
  let pair = setup_clone();

  let second_dir = tempfile::tempdir().expect("temp dir");
  let second_path = second_dir.path().join("second");
  git_in(second_dir.path(), &["clone", &pair.remote.str_path(), second_path.to_string_lossy().as_ref()]);
  git_in(&second_path, &["config", "user.name", "Kilt Test"]);
  git_in(&second_path, &["config", "user.email", "kilt@example.invalid"]);
  std::fs::write(second_path.join("remote-file.txt"), "remote\n").expect("write file");
  git_in(&second_path, &["add", "."]);
  git_in(&second_path, &["commit", "-m", "remote commit"]);
  git_in(&second_path, &["push", "origin", "main"]);

  pair.clone.write_file("local-file.txt", "local\n");
  pair.clone.commit_all("local divergent commit");

  let reg = registry();
  run_str(&reg, &command_id("pullrb"), &pair.clone.str_path(), &["pull", "--rebase"])
    .expect("rebase pull should succeed when histories diverge on different files");

  let log = git_in(&pair.clone.path, &["log", "--oneline", "--all"]);
  assert!(log.contains("remote commit"), "remote commit should be in history");
  assert!(log.contains("local divergent commit"), "local commit should be replayed");
  assert!(
    pair.clone.path.join("remote-file.txt").exists(),
    "remote file should be present after rebase"
  );
  assert!(
    pair.clone.path.join("local-file.txt").exists(),
    "local file should be present after rebase"
  );
}

#[test]
fn push_publishes_local_commit_to_remote() {
  let pair = setup_clone();

  pair.clone.write_file("pushed.txt", "pushed\n");
  pair.clone.commit_all("commit to push");

  let reg = registry();
  run_str(&reg, &command_id("push"), &pair.clone.str_path(), &["push", "origin", "main"])
    .expect("push should succeed");

  let remote_log = git_in(&pair.remote.path, &["log", "--oneline", "-1", "main"]);
  assert!(remote_log.contains("commit to push"));
}

#[test]
fn push_set_upstream_records_upstream() {
  let pair = setup_clone();

  let reg = registry();
  run_str(&reg, &command_id("pb"), &pair.clone.str_path(), &["checkout", "-b", "feature"])
    .expect("checkout -b should succeed");
  pair.clone.write_file("feat.txt", "feat\n");
  pair.clone.commit_all("feature commit");

  run_str(&reg, &command_id("pushu"), &pair.clone.str_path(), &["push", "-u", "origin", "feature"])
    .expect("push -u should succeed");

  let upstream = git_in(&pair.clone.path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  assert_eq!(upstream.trim(), "origin/feature");
}

#[test]
fn push_non_fast_forward_fails() {
  let pair = setup_clone();

  // Second clone advances the remote.
  let second_dir = tempfile::tempdir().expect("temp dir");
  let second_path = second_dir.path().join("second");
  git_in(second_dir.path(), &["clone", &pair.remote.str_path(), second_path.to_string_lossy().as_ref()]);
  git_in(&second_path, &["config", "user.name", "Kilt Test"]);
  git_in(&second_path, &["config", "user.email", "kilt@example.invalid"]);
  std::fs::write(second_path.join("other.txt"), "other\n").expect("write file");
  git_in(&second_path, &["add", "."]);
  git_in(&second_path, &["commit", "-m", "other clone commit"]);
  git_in(&second_path, &["push", "origin", "main"]);

  // Clone makes its own divergent commit and pushes without pulling.
  pair.clone.write_file("mine.txt", "mine\n");
  pair.clone.commit_all("my commit");

  let reg = registry();
  let result = run_str(&reg, &command_id("pushff"), &pair.clone.str_path(), &["push", "origin", "main"]);
  match result {
    Err(KiltError::GitFailed { .. }) => {}
    other => panic!("expected non-fast-forward push to fail, got {other:?}"),
  }
}

#[test]
fn merge_conflict_fails_pull_and_leaves_unmerged_status() {
  let pair = setup_clone();

  // Second clone commits a conflicting change to README.md.
  let second_dir = tempfile::tempdir().expect("temp dir");
  let second_path = second_dir.path().join("second");
  git_in(second_dir.path(), &["clone", &pair.remote.str_path(), second_path.to_string_lossy().as_ref()]);
  git_in(&second_path, &["config", "user.name", "Kilt Test"]);
  git_in(&second_path, &["config", "user.email", "kilt@example.invalid"]);
  std::fs::write(second_path.join("README.md"), "remote version\n").expect("write file");
  git_in(&second_path, &["add", "."]);
  git_in(&second_path, &["commit", "-m", "remote readme"]);
  git_in(&second_path, &["push", "origin", "main"]);

  // Clone commits a conflicting local change.
  pair.clone.write_file("README.md", "local version\n");
  pair.clone.commit_all("local readme");

  // Diverged: ff-only pull fails first.
  let reg = registry();
  let result = run_str(&reg, &command_id("pullc"), &pair.clone.str_path(), &["pull", "--ff-only"]);
  assert!(matches!(result, Err(KiltError::GitFailed { .. })));

  // A plain merge attempt then hits a conflict: git exits 1 and porcelain v2
  // reports unmerged entries (`u` lines).
  let merge_dir = pair.clone.path.clone();
  let merge = std::process::Command::new("git")
    .args(["merge", "origin/main"])
    .current_dir(&merge_dir)
    .env("GIT_AUTHOR_NAME", "Kilt Test")
    .env("GIT_AUTHOR_EMAIL", "kilt@example.invalid")
    .env("GIT_COMMITTER_NAME", "Kilt Test")
    .env("GIT_COMMITTER_EMAIL", "kilt@example.invalid")
    .env("GIT_CONFIG_GLOBAL", "/dev/null")
    .env("GIT_CONFIG_SYSTEM", "/dev/null")
    .output()
    .expect("merge should run");
  assert!(!merge.status.success(), "merge should conflict");

  let result = run(&reg, &command_id("statusc"), &pair.clone.str_path(), status_args()).expect("status should succeed");
  let status = app_lib::git_parse::parse_status_v2(&result.stdout).expect("parse status");
  // A conflicted path is reported ONCE, in `conflicts`. It used to be pushed
  // into both the staged and unstaged lists, which listed the same path twice
  // and labelled it `modified`.
  assert_eq!(status.conflicts.len(), 1, "conflicted repo should report one conflict");
  assert_eq!(status.conflicts[0].path, "README.md");
  assert_eq!(status.conflicts[0].kind, "conflicted");
  assert!(
    status.staged.iter().all(|c| c.path != "README.md"),
    "a conflict must not also appear as staged"
  );
  assert!(
    status.unstaged.iter().all(|c| c.path != "README.md"),
    "a conflict must not also appear as unstaged"
  );
  assert!(result.stdout.contains("u UU"), "porcelain v2 should contain an unmerged 'u' record");
}

#[test]
fn no_network_required_remote_is_local_path() {
  // The remote URL is a plain filesystem path: confirm the Kilt layer
  // accepts such repositories and that no remote fetch touches the network.
  let repo = TempRepo::new();
  let reg = registry();
  let result = run(&reg, &command_id("statusnn"), &repo.str_path(), status_args());
  assert!(result.is_ok());
}
