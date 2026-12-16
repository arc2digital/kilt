//! Integration tests: status, history, branch listing, branch creation,
//! switch, and checkout against real temporary Git repositories.

mod common;

use app_lib::git::KiltError;
use app_lib::git_parse::{parse_branches, parse_log, parse_status_v2};

use common::*;

#[test]
fn status_reports_clean_worktree_and_branch() {
  let repo = TempRepo::new();
  let reg = registry();
  let result = run(&reg, &command_id("status"), &repo.str_path(), status_args()).expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");

  assert_eq!(status.branch.as_deref(), Some("main"));
  assert!(status.staged.is_empty());
  assert!(status.unstaged.is_empty());
  assert!(status.untracked.is_empty());
  assert_eq!(status.ahead, 0);
  assert_eq!(status.behind, 0);
}

#[test]
fn status_reports_staged_unstaged_and_untracked_changes() {
  let repo = TempRepo::new();
  repo.write_file("README.md", "changed\n");
  repo.write_file("staged.txt", "staged\n");
  repo.write_file("untracked.txt", "untracked\n");
  git_in(&repo.path, &["add", "staged.txt"]);

  let reg = registry();
  let result = run(&reg, &command_id("status2"), &repo.str_path(), status_args()).expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");

  assert!(status.staged.iter().any(|c| c.path == "staged.txt"));
  assert!(status.unstaged.iter().any(|c| c.path == "README.md"));
  assert!(status.untracked.iter().any(|c| c.path == "untracked.txt"));
}

#[test]
fn status_lists_files_inside_untracked_directories() {
  // Regression: with Git's default `normal` untracked mode, a directory whose
  // contents are all untracked collapses to a single `? scripts/` entry. The
  // Changes panel then shows `scripts` instead of `scripts/check-modals.ts`,
  // and that row is not a real path, so staging/diffing it fails.
  let repo = TempRepo::new();
  repo.write_file("scripts/check-modals.ts", "export const ok = true\n");
  repo.write_file("scripts/nested/deep.txt", "deep\n");

  let reg = registry();
  let result = run(&reg, &command_id("untrackeddir"), &repo.str_path(), status_args()).expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");

  let untracked: Vec<&str> = status.untracked.iter().map(|c| c.path.as_str()).collect();
  assert!(
    untracked.contains(&"scripts/check-modals.ts"),
    "expected the untracked file to be listed individually, got {untracked:?}"
  );
  assert!(
    untracked.contains(&"scripts/nested/deep.txt"),
    "expected nested untracked files to be listed individually, got {untracked:?}"
  );
  assert!(
    !untracked.iter().any(|path| !path.contains('.') && std::path::Path::new(path).is_dir()),
    "untracked directories must be expanded, got {untracked:?}"
  );
}

#[test]
fn status_reports_dirty_working_tree() {
  let repo = TempRepo::new();
  repo.write_file("README.md", "dirty\n");

  let reg = registry();
  let result = run(&reg, &command_id("dirty"), &repo.str_path(), status_args()).expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");

  assert!(!status.unstaged.is_empty(), "dirty tree should show unstaged changes");
}

#[test]
fn history_returns_commits_in_order_with_metadata() {
  let repo = TempRepo::new();
  repo.write_file("a.txt", "a\n");
  repo.commit_all("second commit");
  repo.write_file("b.txt", "b\n");
  repo.commit_all("third commit");

  let reg = registry();
  let result = run(&reg, &command_id("log"), &repo.str_path(), history_args(10)).expect("log should succeed");
  let commits = parse_log(&result.stdout).expect("log should parse");

  assert_eq!(commits.len(), 3);
  assert_eq!(commits[0].subject, "third commit");
  assert_eq!(commits[2].subject, "initial commit");
  assert!(commits[0].hash.starts_with(commits[0].short_hash.as_str()));
  assert_eq!(commits[0].author_email, "kilt@example.invalid");
  assert!(commits[0].refs.iter().any(|r| r == "main" || r == "HEAD" || r.contains("main")));
}

#[test]
fn history_respects_limit() {
  let repo = TempRepo::new();
  for i in 0..5 {
    repo.write_file(&format!("f{i}.txt"), "x\n");
    repo.commit_all(&format!("commit {i}"));
  }

  let reg = registry();
  let result = run(&reg, &command_id("loglimit"), &repo.str_path(), history_args(2)).expect("log should succeed");
  let commits = parse_log(&result.stdout).expect("log should parse");
  assert_eq!(commits.len(), 2);
}

#[test]
fn graph_history_keeps_complete_ancestry_across_all_refs() {
  let repo = TempRepo::new();
  repo.write_file("base.txt", "base\n");
  repo.commit_all("shared base");
  let base = git_in(&repo.path, &["rev-parse", "HEAD"]).trim().to_string();

  git_in(&repo.path, &["switch", "-c", "feature"]);
  repo.write_file("feature.txt", "feature\n");
  repo.commit_all("feature work");
  git_in(&repo.path, &["switch", "main"]);
  repo.write_file("main.txt", "main\n");
  repo.commit_all("main work");

  // Agent Host stores private recovery checkpoints under refs/agents. Model
  // that with an otherwise-unreachable commit so the graph must exclude it.
  let tree = git_in(&repo.path, &["write-tree"]);
  let checkpoint = git_in(
    &repo.path,
    &["commit-tree", tree.trim(), "-p", &base, "-m", "Agent host session test - baseline checkpoint"],
  );
  git_in(
    &repo.path,
    &["update-ref", "refs/agents/test-session/checkpoints/turn/0", checkpoint.trim()],
  );

  let result = run(
    &registry(),
    &command_id("graph-excludes-agent-checkpoints"),
    &repo.str_path(),
    vec![
      "log".to_string(),
      "--exclude=refs/agents/*".to_string(),
      "--all".to_string(),
      "--topo-order".to_string(),
      format!("--format={}%x{:x}", app_lib::git_parse::LOG_FORMAT, app_lib::git_parse::RECORD_SEP as u32),
    ],
  )
  .expect("graph log should succeed when Agent Host checkpoint refs exist");
  let commits = parse_log(&result.stdout).expect("graph commits should parse");

  assert!(commits.iter().any(|commit| commit.hash == base), "shared base must be present");
  assert!(commits.iter().all(|commit| !commit.subject.contains("Agent host session")), "agent checkpoint commits must be excluded");
  assert_eq!(commits.len(), 4, "private agent checkpoint refs must not add graph commits");
  let feature = commits.iter().find(|commit| commit.subject == "feature work").unwrap();
  let main = commits.iter().find(|commit| commit.subject == "main work").unwrap();
  assert_eq!(feature.parents, vec![base.clone()]);
  assert_eq!(main.parents, vec![base]);
  assert_eq!(commits.len(), 4, "all branch tips and their common ancestry must be returned");
}

#[test]
fn history_log_with_unusual_subject_characters_parses() {
  let repo = TempRepo::new();
  repo.write_file("x.txt", "x\n");
  repo.commit_all("subject with\ttab, %x1f delim and\nnewline-ish chars");

  let reg = registry();
  let result = run(&reg, &command_id("logchars"), &repo.str_path(), history_args(10)).expect("log should succeed");
  let commits = parse_log(&result.stdout).expect("log should parse");
  assert_eq!(commits.len(), 2);
  assert!(commits[0].subject.contains("tab,"));
}

#[test]
fn branch_create_lists_new_branch_without_switching() {
  let repo = TempRepo::new();
  let reg = registry();
  let id = command_id("branchcreate");

  run_str(&reg, &id, &repo.str_path(), &["branch", "feature"]).expect("branch create should succeed");

  let result = run(&reg, &command_id("branches"), &repo.str_path(), branch_list_args()).expect("branch list should succeed");
  let branches = parse_branches(&result.stdout).expect("branches should parse");

  assert!(branches.iter().any(|b| b.name == "feature" && b.branch_type == "local"));
  // current branch must still be main (HEAD marker on main, not feature)
  assert!(branches.iter().any(|b| b.name == "main" && b.is_current),
    "main should be current; got {branches:?}");
  assert!(!branches.iter().any(|b| b.name == "feature" && b.is_current));

  let current = git_in(&repo.path, &["symbolic-ref", "--short", "HEAD"]);
  assert_eq!(current.trim(), "main");
}

#[test]
fn branch_create_with_start_point() {
  let repo = TempRepo::new();
  repo.write_file("later.txt", "later\n");
  repo.commit_all("second commit");

  let reg = registry();
  run_str(&reg, &command_id("b1"), &repo.str_path(), &["branch", "from-head"]).expect("branch create should succeed");

  // Create a branch at the first commit (initial commit hash).
  let first = git_in(&repo.path, &["rev-list", "--max-parents=0", "HEAD"]);
  let first = first.trim();
  run_str(&reg, &command_id("b2"), &repo.str_path(), &["branch", "from-first", first])
    .expect("branch create at start point should succeed");
}

#[test]
fn switch_moves_head_to_existing_branch() {
  let repo = TempRepo::new();
  let reg = registry();
  run_str(&reg, &command_id("bc"), &repo.str_path(), &["branch", "topic"]).expect("branch create should succeed");

  run_str(&reg, &command_id("sw"), &repo.str_path(), &["switch", "topic"]).expect("switch should succeed");

  let current = git_in(&repo.path, &["symbolic-ref", "--short", "HEAD"]);
  assert_eq!(current.trim(), "topic");
}

#[test]
fn switch_to_missing_branch_fails_with_exit_code_1() {
  let repo = TempRepo::new();
  let reg = registry();
  let result = run_str(&reg, &command_id("swmiss"), &repo.str_path(), &["switch", "no-such-branch"]);
  match result {
    // git switch exits 128 for an unknown branch.
    Err(KiltError::GitFailed { exit_code: 128, .. }) => {}
    other => panic!("expected GitFailed(128), got {other:?}"),
  }
}

#[test]
fn switch_with_local_changes_carries_them_over() {
  let repo = TempRepo::new();
  let reg = registry();
  run_str(&reg, &command_id("bc2"), &repo.str_path(), &["branch", "topic"]).expect("branch create should succeed");

  repo.write_file("README.md", "modified before switch\n");
  run_str(&reg, &command_id("sw2"), &repo.str_path(), &["switch", "topic"]).expect("switch should succeed");

  let current = git_in(&repo.path, &["symbolic-ref", "--short", "HEAD"]);
  assert_eq!(current.trim(), "topic");
  // Change is carried to the new branch (still present on disk).
  let contents = std::fs::read_to_string(repo.path.join("README.md")).expect("read README");
  assert!(contents.contains("modified before switch"));
}

#[test]
fn checkout_commit_detaches_head() {
  let repo = TempRepo::new();
  repo.write_file("b.txt", "b\n");
  repo.commit_all("second commit");
  let first = git_in(&repo.path, &["rev-list", "--max-parents=0", "HEAD"]);
  let first = first.trim().to_string();

  let reg = registry();
  run_str(&reg, &command_id("co"), &repo.str_path(), &["checkout", &first]).expect("checkout should succeed");

  let head = git_in(&repo.path, &["rev-parse", "HEAD"]);
  assert_eq!(head.trim(), first);
}

#[test]
fn checkout_create_switches_to_new_branch() {
  let repo = TempRepo::new();
  let reg = registry();
  run_str(&reg, &command_id("cob"), &repo.str_path(), &["checkout", "-b", "fresh", "main"])
    .expect("checkout -b should succeed");

  let current = git_in(&repo.path, &["symbolic-ref", "--short", "HEAD"]);
  assert_eq!(current.trim(), "fresh");
}

#[test]
fn invalid_refs_are_rejected_before_git_runs() {
  assert!(app_lib::git::validate_ref("-oProxyCommand").is_err());
  assert!(app_lib::git::validate_ref("main..origin/main").is_err());
  assert!(app_lib::git::validate_ref("bad name").is_err());
  assert!(app_lib::git::validate_ref("").is_err());

  // Raw run through the layer with the same args would fail on git, but the
  // typed commands must refuse first — simulate by validating like git_switch.
  let branch = "--upload-pack=evil";
  assert!(app_lib::git::validate_ref(branch).is_err());
}
