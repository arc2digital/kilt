//! Integration tests: branch integration (merge, rebase, merge --abort),
//! conflict status parsing, and the ahead/behind-vs-target query, all against
//! real temporary Git repositories.

mod common;

use app_lib::git_parse::{
  parse_ahead_behind_target, parse_status_v2, AheadBehindRelation, ConflictType,
};

use common::*;

/// Builds a repository where `feature` and `main` both changed the same line,
/// so a merge is guaranteed to conflict. Leaves HEAD on `main`.
fn diverged_conflict_repo() -> TempRepo {
  let repo = TempRepo::new();
  repo.write_file("conflict.txt", "one\ntwo\nthree\n");
  repo.commit_all("base content");
  repo.branch_with_change("feature", "conflict.txt", "one\ntwo-feature\nthree\n", "feature change");
  repo.write_file("conflict.txt", "one\ntwo-main\nthree\n");
  repo.commit_all("main change");
  repo
}

// ---------------------------------------------------------------------------
// Conflict status parsing
// ---------------------------------------------------------------------------

#[test]
fn conflicted_file_is_reported_once_as_a_conflict() {
  // Regression: an unmerged entry used to be pushed into BOTH the staged and
  // unstaged lists, so a conflicted path appeared twice and was labelled
  // `modified`, hiding the state the user has to resolve.
  let repo = diverged_conflict_repo();
  let reg = registry();

  let merge = run(&reg, &command_id("conflict-merge"), &repo.str_path(), merge_args("feature", false));
  assert!(merge.is_err(), "a conflicting merge must report failure");
  assert!(
    repo.git_dir_file("MERGE_HEAD").is_some(),
    "a conflicting merge must leave MERGE_HEAD behind"
  );

  let result = run(&reg, &command_id("conflict-status"), &repo.str_path(), status_args()).expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");

  assert_eq!(status.conflicts.len(), 1, "the conflict must be listed once");
  assert_eq!(status.conflicts[0].path, "conflict.txt");
  assert_eq!(status.conflicts[0].kind, "conflicted");
  assert_eq!(status.conflicts[0].conflict, Some(ConflictType::BothModified));

  assert!(
    status.staged.iter().all(|c| c.path != "conflict.txt"),
    "a conflict must not also appear as staged"
  );
  assert!(
    status.unstaged.iter().all(|c| c.path != "conflict.txt"),
    "a conflict must not also appear as unstaged"
  );
}

#[test]
fn conflicts_and_unrelated_changes_coexist() {
  // Resolving a conflict must not hide ordinary staged/unstaged/untracked
  // work reported alongside it.
  let repo = diverged_conflict_repo();
  repo.write_file("untracked.txt", "new file\n");
  repo.write_file("README.md", "dirty readme\n");

  let reg = registry();
  let _ = run(&reg, &command_id("mixed-merge"), &repo.str_path(), merge_args("feature", false));
  let result = run(&reg, &command_id("mixed-status"), &repo.str_path(), status_args()).expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");

  assert_eq!(status.conflicts.len(), 1);
  assert!(status.unstaged.iter().any(|c| c.path == "README.md"));
  assert!(status.untracked.iter().any(|c| c.path == "untracked.txt"));
}

// ---------------------------------------------------------------------------
// merge
// ---------------------------------------------------------------------------

#[test]
fn merge_fast_forwards_a_branch_that_is_strictly_ahead() {
  let repo = TempRepo::new();
  repo.write_file("file.txt", "base\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "file.txt", "base\nmore\n", "feature work");

  let reg = registry();
  let result = run(&reg, &command_id("ff-merge"), &repo.str_path(), merge_args("feature", false))
    .expect("fast-forward merge should succeed");

  assert!(result.success);
  let head_subject = git_in(&repo.path, &["log", "-1", "--format=%s"]).trim().to_string();
  assert_eq!(head_subject, "feature work", "a fast-forward moves HEAD to the merged tip");
  assert_eq!(
    repo.git_dir_file("MERGE_HEAD"),
    None,
    "a completed fast-forward leaves no MERGE_HEAD"
  );
}

#[test]
fn merge_creates_a_merge_commit_for_diverged_branches() {
  // The case `--ff-only` cannot express, and the reason merge does not
  // restrict itself to fast-forward.
  let repo = TempRepo::new();
  repo.write_file("file.txt", "base\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "other.txt", "feature\n", "feature work");
  repo.write_file("README.md", "main moved on\n");
  repo.commit_all("main work");

  let reg = registry();
  let result = run(&reg, &command_id("diverged-merge"), &repo.str_path(), merge_args("feature", false))
    .expect("a clean diverged merge should succeed");

  assert!(result.success);
  let parents = git_in(&repo.path, &["log", "-1", "--format=%P"]).trim().to_string();
  assert_eq!(
    parents.split_whitespace().count(),
    2,
    "a diverged merge must record two parents, got '{parents}'"
  );
}

#[test]
fn merge_no_ff_forces_a_merge_commit_even_when_fast_forward_is_possible() {
  let repo = TempRepo::new();
  repo.write_file("file.txt", "base\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "file.txt", "base\nmore\n", "feature work");

  let reg = registry();
  run(&reg, &command_id("noff-merge"), &repo.str_path(), merge_args("feature", true))
    .expect("no-ff merge should succeed");

  let parents = git_in(&repo.path, &["log", "-1", "--format=%P"]).trim().to_string();
  assert_eq!(
    parents.split_whitespace().count(),
    2,
    "--no-ff must create a merge commit rather than fast-forwarding"
  );
}

// ---------------------------------------------------------------------------
// merge --abort
// ---------------------------------------------------------------------------

#[test]
fn merge_abort_restores_the_pre_merge_state() {
  // The escape hatch that keeps a conflicted merge from stranding the user.
  let repo = diverged_conflict_repo();
  let reg = registry();

  let _ = run(&reg, &command_id("abort-merge"), &repo.str_path(), merge_args("feature", false));
  assert!(repo.git_dir_file("MERGE_HEAD").is_some());

  run(&reg, &command_id("abort"), &repo.str_path(), merge_abort_args())
    .expect("merge --abort should succeed");

  assert!(
    repo.git_dir_file("MERGE_HEAD").is_none(),
    "abort must clear MERGE_HEAD"
  );
  let head_subject = git_in(&repo.path, &["log", "-1", "--format=%s"]).trim().to_string();
  assert_eq!(head_subject, "main change", "HEAD must return to the pre-merge commit");

  let result = run(&reg, &command_id("abort-status"), &repo.str_path(), status_args()).expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");
  assert!(status.conflicts.is_empty(), "abort must leave no conflicts behind");
}

// ---------------------------------------------------------------------------
// rebase
// ---------------------------------------------------------------------------

#[test]
fn rebase_replays_commits_onto_the_target() {
  let repo = TempRepo::new();
  repo.write_file("file.txt", "base\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "feature.txt", "feature\n", "feature work");
  repo.write_file("README.md", "main moved on\n");
  repo.commit_all("main work");

  let reg = registry();
  run(&reg, &command_id("rebase"), &repo.str_path(), rebase_args("feature", "main"))
    .expect("a clean rebase should succeed");

  let parent_subject = git_in(&repo.path, &["log", "-1", "--format=%s"]).trim().to_string();
  assert_eq!(parent_subject, "feature work", "feature's work must sit on top of main");
  let log = git_in(&repo.path, &["log", "--format=%s"]);
  assert!(
    log.contains("main work") && log.contains("feature work"),
    "both sides must remain in history, got:\n{log}"
  );
}

// ---------------------------------------------------------------------------
// Ahead/behind versus target
// ---------------------------------------------------------------------------

#[test]
fn ahead_behind_counts_commits_against_the_merge_target() {
  // These counts must describe distance from the MERGE TARGET, not from the
  // remote tracking branch — `Branch::ahead`/`behind` are upstream values and
  // answer a different question.
  let repo = TempRepo::new();
  repo.write_file("file.txt", "base\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "feature.txt", "a\n", "feature 1");
  git_in(&repo.path, &["checkout", "feature"]);
  repo.write_file("feature2.txt", "b\n");
  repo.commit_all("feature 2");
  git_in(&repo.path, &["checkout", "main"]);
  repo.write_file("README.md", "main work\n");
  repo.commit_all("main work");

  let reg = registry();
  let result = run(&reg, &command_id("ab"), &repo.str_path(), ahead_behind_args("feature"))
    .expect("ahead-behind query should succeed");
  let counts = parse_ahead_behind_target(&result.stdout).expect("counts should parse");

  assert_eq!(counts.ahead, 2, "feature has two commits HEAD lacks");
  assert_eq!(counts.behind, 1, "HEAD has one commit feature lacks");
  assert_eq!(counts.relation, AheadBehindRelation::Diverged);
  assert!(!counts.is_fast_forward);
}

#[test]
fn ahead_behind_identifies_a_fast_forwardable_target() {
  let repo = TempRepo::new();
  repo.write_file("file.txt", "base\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "feature.txt", "a\n", "feature work");

  let reg = registry();
  let result = run(&reg, &command_id("ab-ff"), &repo.str_path(), ahead_behind_args("feature"))
    .expect("ahead-behind query should succeed");
  let counts = parse_ahead_behind_target(&result.stdout).expect("counts should parse");

  assert_eq!(counts.ahead, 1);
  assert_eq!(counts.behind, 0);
  assert_eq!(counts.relation, AheadBehindRelation::Descendant);
  assert!(counts.is_fast_forward, "a strictly-ahead target merges by fast-forward");
}

#[test]
fn ahead_behind_reports_an_ancestor_as_up_to_date() {
  // `0 24` is still an ancestor, 24 commits back. Misreading that as diverged
  // would tell the user a merge creates a commit when it fast-forwards.
  let reg = registry();
  let repo = TempRepo::new();
  repo.write_file("file.txt", "base\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "feature.txt", "a\n", "feature work");
  git_in(&repo.path, &["checkout", "feature"]);
  repo.write_file("feature2.txt", "b\n");
  repo.commit_all("feature 2");

  let result = run(&reg, &command_id("ab-anc"), &repo.str_path(), ahead_behind_args("main"))
    .expect("ahead-behind query should succeed");
  let counts = parse_ahead_behind_target(&result.stdout).expect("counts should parse");

  assert_eq!(counts.ahead, 0, "main is an ancestor of HEAD");
  assert_eq!(counts.relation, AheadBehindRelation::Ancestor);
  assert!(!counts.is_fast_forward, "merging an ancestor brings nothing in");
}

#[test]
fn ahead_behind_fails_clearly_for_an_unknown_branch() {
  // Empty stdout means the pattern matched no ref. That is "no such branch",
  // not a crash, and not a misleading 0/0.
  let repo = TempRepo::new();
  let reg = registry();
  let result = run(&reg, &command_id("ab-missing"), &repo.str_path(), ahead_behind_args("nope"))
    .expect("the query itself should still succeed");
  assert!(
    parse_ahead_behind_target(&result.stdout).is_err(),
    "empty output must not be reported as in-sync"
  );
}

// ---------------------------------------------------------------------------
// stdin piping (S4)
// ---------------------------------------------------------------------------

/// A patch that rewrites `target.txt`'s middle line, produced by Git itself.
///
/// Hand-written unified diffs are easy to get subtly wrong — a missing
/// trailing context line makes Git report "corrupt patch" — and a malformed
/// fixture would test the fixture rather than the stdin plumbing. Generating
/// it with `git diff` keeps the test honest.
fn patch_rewriting_middle_line(repo: &TempRepo) -> String {
  repo.write_file("target.txt", "one\ntwo\nthree\n");
  repo.commit_all("base");
  repo.write_file("target.txt", "one\nTWO\nthree\n");
  let patch = git_in(&repo.path, &["diff", "--no-ext-diff", "--", "target.txt"]);
  repo.run_git(&["checkout", "--", "target.txt"]);
  assert!(
    patch.contains("+TWO") && patch.contains("-two"),
    "fixture patch must actually change the line, got:\n{patch}"
  );
  patch
}

#[test]
fn applies_a_patch_piped_on_stdin() {
  // The primitive S5/S6 depend on. Without a real pipe, `git apply` reads
  // nothing (or blocks forever) and hunk staging cannot work at all.
  let repo = TempRepo::new();
  let patch = patch_rewriting_middle_line(&repo);

  let reg = registry();
  let result = apply_patch(&reg, &command_id("apply"), &repo.str_path(), &patch, false)
    .expect("git apply should succeed");

  assert!(result.success, "apply failed: {}", result.stderr);
  let contents = std::fs::read_to_string(repo.path.join("target.txt")).expect("read file");
  assert_eq!(contents, "one\nTWO\nthree\n");
}

#[test]
fn applies_a_patch_to_the_index_when_cached() {
  // `--cached` is how a synthesized patch stages a change without also
  // touching the working tree.
  let repo = TempRepo::new();
  let patch = patch_rewriting_middle_line(&repo);

  let reg = registry();
  apply_patch(&reg, &command_id("apply-cached"), &repo.str_path(), &patch, true)
    .expect("git apply --cached should succeed");

  let result = run(&reg, &command_id("apply-cached-status"), &repo.str_path(), status_args())
    .expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");
  assert!(
    status.staged.iter().any(|change| change.path == "target.txt"),
    "the patch must land in the index, got staged={:?}",
    status.staged.iter().map(|c| &c.path).collect::<Vec<_>>()
  );
}

#[test]
fn piping_stdin_does_not_deadlock_on_a_large_patch() {
  // A patch larger than the pipe buffer (64 KiB on macOS) blocks in
  // `write_all` until the child drains it. Writing inline instead of on a
  // writer thread deadlocks here and the command never returns.
  let repo = TempRepo::new();
  let base: String = (0..4000).map(|i| format!("base line {i} aaaaaaaaaaaaaaaaaaaa\n")).collect();
  repo.write_file("big.txt", &base);
  repo.commit_all("base");

  // Append 4000 more lines so the diff is one contiguous added block; the
  // single write is what exceeds the pipe buffer.
  let mut grown = base.clone();
  for index in 4000..8000 {
    grown.push_str(&format!("added line {index} bbbbbbbbbbbbbbbbbbbb\n"));
  }
  repo.write_file("big.txt", &grown);
  let patch = git_in(&repo.path, &["diff", "--no-ext-diff", "--", "big.txt"]);
  // Restore the committed content first: `git apply` refuses a patch whose
  // context no longer matches, and the working tree still holds the change
  // the patch describes.
  repo.run_git(&["checkout", "--", "big.txt"]);
  assert!(
    patch.len() > 64 * 1024,
    "patch must exceed the pipe buffer to be a meaningful test, got {} bytes",
    patch.len()
  );

  let reg = registry();
  let result = apply_patch(&reg, &command_id("apply-big"), &repo.str_path(), &patch, false)
    .expect("a large patch must apply without deadlocking");
  assert!(result.success, "large apply failed: {}", result.stderr);

  let applied = std::fs::read_to_string(repo.path.join("big.txt")).expect("read file");
  assert_eq!(applied.lines().count(), 8000);
}

#[test]
fn a_command_that_ignores_stdin_still_succeeds() {
  // Every command now gets a piped stdin. Commands that never read it must be
  // unaffected — closing the handle immediately delivers EOF rather than
  // leaving the child waiting on a descriptor it will never see data on.
  let repo = TempRepo::new();
  let reg = registry();
  let result = run(&reg, &command_id("apply-noop"), &repo.str_path(), status_args())
    .expect("status must still work with a piped stdin");
  assert!(result.success);
}

#[test]
fn console_marks_a_command_that_received_piped_input() {
  // The console string is built from arguments alone, so a `git apply` entry
  // would show no input and read as a failed or empty command.
  let repo = TempRepo::new();
  let patch = patch_rewriting_middle_line(&repo);

  let reg = registry();
  let result = apply_patch(&reg, &command_id("apply-display"), &repo.str_path(), &patch, false)
    .expect("apply should succeed");
  assert!(
    result.command.contains("input:") && result.command.contains("piped on stdin"),
    "the console entry must mark that input was piped, got '{}'",
    result.command
  );
  assert!(
    result.command.starts_with("git apply"),
    "the command must still read as `git apply`, got '{}'",
    result.command
  );
  // The patch content itself must not be echoed into the console record.
  assert!(!result.command.contains("+TWO"), "patch content must not appear in the command display");
}

#[test]
fn a_rejected_patch_fails_without_corrupting_the_working_tree() {
  // A patch that does not apply must surface as a command failure, leaving the
  // file untouched, so the caller can report it rather than assume success.
  let repo = TempRepo::new();
  repo.write_file("target.txt", "one\ntwo\nthree\n");
  repo.commit_all("base");

  // Context that does not match the real file, so `git apply` must reject it.
  let patch = "--- a/target.txt\n+++ b/target.txt\n@@ -1,3 +1,3 @@\n-nope\n+changed\n nope\n nope\n";
  let reg = registry();
  let result = apply_patch(&reg, &command_id("apply-bad"), &repo.str_path(), patch, false);
  assert!(result.is_err(), "a non-applying patch must fail");

  let contents = std::fs::read_to_string(repo.path.join("target.txt")).expect("read file");
  assert_eq!(contents, "one\ntwo\nthree\n", "a rejected patch must not modify the file");
}

// ---------------------------------------------------------------------------
// Conflict resolution (S6)
// ---------------------------------------------------------------------------

/// Number of unmerged index entries. Zero means the path is resolved.
fn unmerged_entries(repo: &TempRepo, path: &str) -> usize {
  git_in(&repo.path, &["ls-files", "-u", "--", path])
    .lines()
    .filter(|line| !line.trim().is_empty())
    .count()
}

#[test]
fn accepting_ours_resolves_the_conflict_and_stages_our_side() {
  let repo = diverged_conflict_repo();
  let reg = registry();
  let _ = run(&reg, &command_id("res-ours-merge"), &repo.str_path(), merge_args("feature", false));

  resolve_conflict(&reg, &command_id("res-ours"), &repo.str_path(), "conflict.txt", "ours", None)
    .expect("checkout --ours then add should succeed");

  assert_eq!(unmerged_entries(&repo, "conflict.txt"), 0, "the path must no longer be unmerged");
  let contents = std::fs::read_to_string(repo.path.join("conflict.txt")).expect("read file");
  assert_eq!(contents, "one\ntwo-main\nthree\n", "our side is the checked-out branch");

  // The resolution is staged, so the merge can now be committed.
  let result = run(&reg, &command_id("res-ours-status"), &repo.str_path(), status_args())
    .expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");
  assert!(status.conflicts.is_empty(), "no conflicts remain after resolving");
}

#[test]
fn accepting_theirs_resolves_the_conflict_and_stages_their_side() {
  let repo = diverged_conflict_repo();
  let reg = registry();
  let _ = run(&reg, &command_id("res-theirs-merge"), &repo.str_path(), merge_args("feature", false));

  resolve_conflict(&reg, &command_id("res-theirs"), &repo.str_path(), "conflict.txt", "theirs", None)
    .expect("checkout --theirs then add should succeed");

  assert_eq!(unmerged_entries(&repo, "conflict.txt"), 0);
  let contents = std::fs::read_to_string(repo.path.join("conflict.txt")).expect("read file");
  assert_eq!(contents, "one\ntwo-feature\nthree\n", "their side is the merged-in branch");
}

#[test]
fn accepting_both_keeps_each_side_and_resolves() {
  // There is no single Git command for this; the resolved content is written
  // and then staged, leaving no unmerged entries.
  let repo = diverged_conflict_repo();
  let reg = registry();
  let _ = run(&reg, &command_id("res-both-merge"), &repo.str_path(), merge_args("feature", false));

  let resolved = "one\ntwo-main\ntwo-feature\nthree\n";
  resolve_conflict(&reg, &command_id("res-both"), &repo.str_path(), "conflict.txt", "both", Some(resolved))
    .expect("writing both sides then add should succeed");

  assert_eq!(unmerged_entries(&repo, "conflict.txt"), 0);
  let contents = std::fs::read_to_string(repo.path.join("conflict.txt")).expect("read file");
  assert_eq!(contents, resolved, "both sides are kept, markers gone");
  assert!(!contents.contains("<<<<<<<"), "conflict markers must not survive");
}

#[test]
fn marking_resolved_stages_the_current_content_unchanged() {
  // After a manual edit, "mark resolved" must not alter the file.
  let repo = diverged_conflict_repo();
  let reg = registry();
  let _ = run(&reg, &command_id("res-keep-merge"), &repo.str_path(), merge_args("feature", false));

  let edited = "one\nhand written resolution\nthree\n";
  std::fs::write(repo.path.join("conflict.txt"), edited).expect("manual edit");

  resolve_conflict(&reg, &command_id("res-keep"), &repo.str_path(), "conflict.txt", "keep", None)
    .expect("git add should succeed");

  assert_eq!(unmerged_entries(&repo, "conflict.txt"), 0);
  let contents = std::fs::read_to_string(repo.path.join("conflict.txt")).expect("read file");
  assert_eq!(contents, edited, "marking resolved must not change the file");
}

#[test]
fn a_resolution_can_be_committed_to_finish_the_merge() {
  // The point of resolving: the merge becomes completable.
  let repo = diverged_conflict_repo();
  let reg = registry();
  let _ = run(&reg, &command_id("res-commit-merge"), &repo.str_path(), merge_args("feature", false));
  resolve_conflict(&reg, &command_id("res-commit"), &repo.str_path(), "conflict.txt", "ours", None)
    .expect("resolve should succeed");

  git_in(&repo.path, &["commit", "-m", "resolve conflict"]);
  assert!(
    repo.git_dir_file("MERGE_HEAD").is_none(),
    "committing the resolution ends the merge"
  );
  let parents = git_in(&repo.path, &["log", "-1", "--format=%P"]).trim().to_string();
  assert_eq!(parents.split_whitespace().count(), 2, "the merge commit has two parents");
}

#[test]
fn a_resolved_file_leaves_the_merge_continuable_for_other_files() {
  // Resolving one file must not disturb another conflicted file.
  let repo = TempRepo::new();
  repo.write_file("a.txt", "one\ntwo\nthree\n");
  repo.write_file("b.txt", "one\ntwo\nthree\n");
  repo.commit_all("base");
  // Build both changes on `feature` in one branch, then return to `main`.
  git_in(&repo.path, &["checkout", "-b", "feature"]);
  repo.write_file("a.txt", "one\nA-f\nthree\n");
  repo.commit_all("change a on feature");
  repo.write_file("b.txt", "one\nB-f\nthree\n");
  repo.commit_all("change b on feature");
  git_in(&repo.path, &["checkout", "main"]);
  repo.write_file("a.txt", "one\nA-m\nthree\n");
  repo.commit_all("change a on main");
  repo.write_file("b.txt", "one\nB-m\nthree\n");
  repo.commit_all("change b on main");

  let reg = registry();
  let _ = run(&reg, &command_id("res-two-merge"), &repo.str_path(), merge_args("feature", false));

  let result = run(&reg, &command_id("res-two-status"), &repo.str_path(), status_args())
    .expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");
  assert_eq!(status.conflicts.len(), 2, "both files conflict");

  resolve_conflict(&reg, &command_id("res-two-a"), &repo.str_path(), "a.txt", "ours", None)
    .expect("resolving a.txt should succeed");

  assert_eq!(unmerged_entries(&repo, "a.txt"), 0, "a.txt is resolved");
  assert_eq!(unmerged_entries(&repo, "b.txt"), 3, "b.txt is still unmerged");

  let result = run(&reg, &command_id("res-two-status2"), &repo.str_path(), status_args())
    .expect("status should succeed");
  let status = parse_status_v2(&result.stdout).expect("status should parse");
  assert_eq!(status.conflicts.len(), 1, "only b.txt remains conflicted");
  assert_eq!(status.conflicts[0].path, "b.txt");
}

#[test]
fn three_way_read_returns_base_ours_and_theirs() {
  // The three-way view reads these directly; each is a blob already in the
  // object database, so no write capability is involved.
  let repo = diverged_conflict_repo();
  let reg = registry();
  let _ = run(&reg, &command_id("tw-merge"), &repo.str_path(), merge_args("feature", false));

  let base = read_stage(&reg, &command_id("tw-1"), &repo.str_path(), "conflict.txt", 1)
    .expect("stage 1 (base) must exist for a content conflict");
  let ours = read_stage(&reg, &command_id("tw-2"), &repo.str_path(), "conflict.txt", 2)
    .expect("stage 2 (ours) must exist");
  let theirs = read_stage(&reg, &command_id("tw-3"), &repo.str_path(), "conflict.txt", 3)
    .expect("stage 3 (theirs) must exist");

  assert_eq!(base, "one\ntwo\nthree\n", "stage 1 is the common ancestor");
  assert_eq!(ours, "one\ntwo-main\nthree\n", "stage 2 is our side");
  assert_eq!(theirs, "one\ntwo-feature\nthree\n", "stage 3 is their side");
  assert_ne!(ours, theirs, "the two sides must differ for this to be a conflict");
}

#[test]
fn three_way_read_reports_no_base_for_an_add_add_conflict() {
  // Both sides added the same path, so there is no common ancestor. A missing
  // stage is a legitimate answer and must not fail the whole read.
  let repo = TempRepo::new();
  repo.write_file("README.md", "base\n");
  repo.commit_all("base");

  git_in(&repo.path, &["checkout", "-b", "feature"]);
  repo.write_file("added.txt", "from feature\n");
  repo.commit_all("feature adds file");
  git_in(&repo.path, &["checkout", "main"]);
  repo.write_file("added.txt", "from main\n");
  repo.commit_all("main adds file");

  let reg = registry();
  let merge = run(&reg, &command_id("tw-aa-merge"), &repo.str_path(), merge_args("feature", false));
  assert!(merge.is_err(), "adding the same path on both sides must conflict");

  assert_eq!(
    read_stage(&reg, &command_id("tw-aa-1"), &repo.str_path(), "added.txt", 1),
    None,
    "an add/add conflict has no ancestor stage"
  );
  assert_eq!(
    read_stage(&reg, &command_id("tw-aa-2"), &repo.str_path(), "added.txt", 2),
    Some("from main\n".to_string())
  );
  assert_eq!(
    read_stage(&reg, &command_id("tw-aa-3"), &repo.str_path(), "added.txt", 3),
    Some("from feature\n".to_string())
  );
}

#[test]
fn three_way_read_works_for_a_conflicted_rebase() {
  // During a rebase the stage meaning is swapped, and the read must still
  // return whatever Git actually holds — the caller is responsible for
  // labelling, not the native layer.
  let repo = TempRepo::new();
  repo.write_file("conflict.txt", "one\ntwo\nthree\n");
  repo.commit_all("base");
  repo.branch_with_change("feature", "conflict.txt", "one\ntwo-feature\nthree\n", "feature change");
  repo.write_file("conflict.txt", "one\ntwo-main\nthree\n");
  repo.commit_all("main change");

  let reg = registry();
  let rebase = run(&reg, &command_id("tw-rb"), &repo.str_path(), rebase_args("feature", "main"));
  assert!(rebase.is_err(), "the rebase must stop on the conflict");

  let ours = read_stage(&reg, &command_id("tw-rb-2"), &repo.str_path(), "conflict.txt", 2)
    .expect("stage 2 must exist during a rebase");
  let theirs = read_stage(&reg, &command_id("tw-rb-3"), &repo.str_path(), "conflict.txt", 3)
    .expect("stage 3 must exist during a rebase");

  assert_eq!(
    ours, "one\ntwo-main\nthree\n",
    "during a rebase stage 2 is the branch being rebased onto"
  );
  assert_eq!(
    theirs, "one\ntwo-feature\nthree\n",
    "during a rebase stage 3 is the commit being replayed"
  );
}

#[test]
fn three_way_read_of_a_clean_file_reports_no_stages() {
  // A path with no conflict has no index stages at all. Every stage read fails,
  // so the caller must render "no conflict" rather than treating it as an error.
  let repo = TempRepo::new();
  let reg = registry();
  for stage in 1..=3 {
    assert_eq!(
      read_stage(&reg, &command_id("tw-clean"), &repo.str_path(), "README.md", stage),
      None,
      "stage {stage} must not exist for a clean path"
    );
  }
}

// ---------------------------------------------------------------------------
// In-progress detection (S3)
// ---------------------------------------------------------------------------

/// Reads status through the Kilt layer the way the typed `git_status` command
/// does, including the in-progress detection the command layers on top.
fn read_status(reg: &std::sync::Arc<app_lib::git::GitProcessRegistry>, repo: &TempRepo, tag: &str) -> app_lib::git_parse::GitStatusDto {
  let result = run(reg, &command_id(tag), &repo.str_path(), status_args()).expect("status should succeed");
  let mut status = parse_status_v2(&result.stdout).expect("status should parse");
  status.operation_in_progress = app_lib::git_parse::detect_operation_in_progress(&repo.str_path())
    .map(|operation| operation.label().to_string());
  status
}

#[test]
fn status_reports_no_operation_in_progress_when_the_tree_is_clean() {
  // `operationInProgress` was declared and surfaced in the UI but never
  // assigned, so it was permanently `None`.
  let repo = TempRepo::new();
  let reg = registry();
  let status = read_status(&reg, &repo, "inprogress-clean");
  assert_eq!(status.operation_in_progress, None);
}

#[test]
fn status_reports_a_conflicted_merge_in_progress() {
  // Without this the UI cannot describe — or let the user escape — a
  // conflicted merge, which is the dead end S3 exists to remove.
  let repo = diverged_conflict_repo();
  let reg = registry();
  let _ = run(&reg, &command_id("ip-merge"), &repo.str_path(), merge_args("feature", false));

  let status = read_status(&reg, &repo, "inprogress-merge");
  assert_eq!(
    status.operation_in_progress.as_deref(),
    Some("Merge in progress"),
    "a conflicted merge must be describable"
  );

  // …and it is escapable.
  run(&reg, &command_id("ip-merge-abort"), &repo.str_path(), merge_abort_args())
    .expect("merge --abort should succeed");
  let status = read_status(&reg, &repo, "inprogress-after-abort");
  assert_eq!(status.operation_in_progress, None);
  assert!(status.conflicts.is_empty());
}

#[test]
fn status_reports_a_stopped_rebase_in_progress_and_aborts_it() {
  // Both sides change the SAME line so the rebase genuinely stops; a rebase
  // of a cleanly-applied branch completes and leaves no marker to detect.
  let repo = TempRepo::new();
  repo.write_file("conflict.txt", "one\ntwo\nthree\n");
  repo.commit_all("base content");
  repo.branch_with_change("feature", "conflict.txt", "one\ntwo-feature\nthree\n", "feature change");
  repo.write_file("conflict.txt", "one\ntwo-main\nthree\n");
  repo.commit_all("main change");

  let reg = registry();
  let result = run(&reg, &command_id("ip-rebase-conflict"), &repo.str_path(), rebase_args("feature", "main"));
  assert!(result.is_err(), "a conflicting rebase must report failure");

  let status = read_status(&reg, &repo, "inprogress-rebase-stopped");
  assert_eq!(status.operation_in_progress.as_deref(), Some("Rebase in progress"));

  run(&reg, &command_id("ip-rebase-abort"), &repo.str_path(), operation_abort_args("rebase"))
    .expect("rebase --abort should succeed");
  let status = read_status(&reg, &repo, "inprogress-after-rebase-abort");
  assert_eq!(status.operation_in_progress, None);
}

#[test]
fn detects_a_conflicted_merge_in_a_linked_worktree() {
  // Regression risk in the detector: a linked worktree keeps its git
  // directory under the MAIN repository's `.git/worktrees/<name>/`, so a
  // detector that assumed `<repo>/.git` would miss the marker entirely.
  let repo = diverged_conflict_repo();
  let worktree_path = repo.path.join("linked");
  git_in(&repo.path, &["worktree", "add", worktree_path.to_str().expect("utf-8 path")]);
  let worktree = worktree_path.to_string_lossy().into_owned();

  // Produce the conflict inside the linked worktree. `git_try_in` because a
  // conflicting merge exits non-zero by design.
  assert!(
    !git_try_in(&worktree_path, &["merge", "feature"]),
    "the linked worktree merge must conflict"
  );
  assert!(
    worktree_path.join(".git").exists(),
    "a linked worktree's .git is a file, not a directory"
  );

  assert_eq!(
    app_lib::git_parse::detect_operation_in_progress(&worktree),
    Some(app_lib::git_parse::OperationInProgress::Merge),
    "the marker lives in the main repo's worktree gitdir, not under the worktree"
  );

  // The main repository must NOT be reported as mid-merge.
  assert_eq!(
    app_lib::git_parse::detect_operation_in_progress(&repo.str_path()),
    None,
    "a conflict in a linked worktree must not mark the main repository"
  );

  let reg = registry();
  run(&reg, &command_id("wt-abort"), &worktree, merge_abort_args())
    .expect("merge --abort should succeed in the linked worktree");
  assert_eq!(app_lib::git_parse::detect_operation_in_progress(&worktree), None);
}