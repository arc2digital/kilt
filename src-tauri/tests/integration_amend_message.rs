//! Integration tests for rewriting a commit message on the current branch.

mod common;

use app_lib::git::amend_commit_message;
use app_lib::git_parse::parse_log;
use common::*;

#[test]
fn history_timestamp_follows_committer_date_after_amend() {
  // Public hosts (GitHub) show the committer clock for rewritten commits.
  // Kilt must use the same clock for `committed_at`, or the UI keeps the
  // original author time and misleads about the public record.
  let repo = TempRepo::new();
  repo.write_file("stamp.txt", "v1\n");
  std::process::Command::new("git")
    .args(["add", "."])
    .current_dir(&repo.path)
    .status()
    .expect("git add");
  let status = std::process::Command::new("git")
    .args(["commit", "-m", "stamped"])
    .current_dir(&repo.path)
    .env("GIT_AUTHOR_NAME", "Kilt Test")
    .env("GIT_AUTHOR_EMAIL", "kilt@example.invalid")
    .env("GIT_COMMITTER_NAME", "Kilt Test")
    .env("GIT_COMMITTER_EMAIL", "kilt@example.invalid")
    .env("GIT_AUTHOR_DATE", "2020-01-01T00:00:00+00:00")
    .env("GIT_COMMITTER_DATE", "2020-01-01T00:00:00+00:00")
    .env("GIT_CONFIG_GLOBAL", "/dev/null")
    .env("GIT_CONFIG_SYSTEM", "/dev/null")
    .status()
    .expect("git commit");
  assert!(status.success());

  let reg = registry();
  let head = run_str(&reg, &command_id("stamp-head"), &repo.str_path(), &["rev-parse", "HEAD"])
    .expect("resolve HEAD")
    .stdout
    .trim()
    .to_string();

  // Ensure committer date moves forward on rewrite while author date stays put.
  std::thread::sleep(std::time::Duration::from_secs(1));
  amend_commit_message(
    &reg,
    &command_id("stamp-amend"),
    &repo.str_path(),
    &head,
    "stamped rewritten",
  )
  .expect("amend should succeed");

  let author_date = run_str(
    &reg,
    &command_id("stamp-author"),
    &repo.str_path(),
    &["log", "-1", "--format=%aI"],
  )
  .expect("author date")
  .stdout
  .trim()
  .to_string();
  let committer_date = run_str(
    &reg,
    &command_id("stamp-committer"),
    &repo.str_path(),
    &["log", "-1", "--format=%cI"],
  )
  .expect("committer date")
  .stdout
  .trim()
  .to_string();
  assert!(author_date.starts_with("2020-01-01"), "author date must stay original: {author_date}");
  assert!(
    !committer_date.starts_with("2020-01-01"),
    "committer date must move on rewrite: {committer_date}"
  );

  let history = run(
    &reg,
    &command_id("stamp-history"),
    &repo.str_path(),
    history_args(5),
  )
  .expect("history should succeed");
  let commits = parse_log(&history.stdout).expect("history should parse");
  let tip = &commits[0];
  assert_eq!(tip.subject, "stamped rewritten");
  assert_eq!(
    tip.committed_at, committer_date,
    "committed_at must match the public committer clock, not the preserved author clock"
  );
}

#[test]
fn amends_the_message_of_head_without_changing_the_tree() {
  let repo = TempRepo::new();
  repo.write_file("readme.txt", "hello\n");
  repo.commit_all("original subject");

  let reg = registry();
  let head_before = run_str(&reg, &command_id("head-before"), &repo.str_path(), &["rev-parse", "HEAD"])
    .expect("resolve HEAD")
    .stdout
    .trim()
    .to_string();
  let tree_before = run_str(
    &reg,
    &command_id("tree-before"),
    &repo.str_path(),
    &["rev-parse", "HEAD^{tree}"],
  )
  .expect("resolve tree")
  .stdout
  .trim()
  .to_string();

  amend_commit_message(
    &reg,
    &command_id("amend-head"),
    &repo.str_path(),
    &head_before,
    "fixed subject\n\nwith a body",
  )
  .expect("amending HEAD message should succeed");

  let head_after = run_str(&reg, &command_id("head-after"), &repo.str_path(), &["rev-parse", "HEAD"])
    .expect("resolve rewritten HEAD")
    .stdout
    .trim()
    .to_string();
  let tree_after = run_str(
    &reg,
    &command_id("tree-after"),
    &repo.str_path(),
    &["rev-parse", "HEAD^{tree}"],
  )
  .expect("resolve rewritten tree")
  .stdout
  .trim()
  .to_string();
  let message = run_str(
    &reg,
    &command_id("message-after"),
    &repo.str_path(),
    &["log", "-1", "--format=%B"],
  )
  .expect("read message")
  .stdout;

  assert_ne!(head_before, head_after, "amending must change the commit hash");
  assert_eq!(tree_before, tree_after, "amending must not change the tree");
  assert!(message.starts_with("fixed subject\n\nwith a body"));
}

#[test]
fn amends_an_older_commit_and_rebases_descendants() {
  let repo = TempRepo::new();
  let reg = registry();
  repo.write_file("a.txt", "one\n");
  repo.commit_all("first");
  let first = run_str(&reg, &command_id("first"), &repo.str_path(), &["rev-parse", "HEAD"])
    .expect("resolve first")
    .stdout
    .trim()
    .to_string();
  repo.write_file("b.txt", "two\n");
  repo.commit_all("second");

  amend_commit_message(
    &reg,
    &command_id("amend-older"),
    &repo.str_path(),
    &first,
    "first fixed",
  )
  .expect("amending an older ancestor should succeed");

  let messages = run_str(
    &reg,
    &command_id("log-messages"),
    &repo.str_path(),
    &["log", "--format=%s", "--reverse"],
  )
  .expect("read log")
  .stdout;
  let subjects: Vec<&str> = messages.lines().collect();
  assert_eq!(subjects, vec!["initial commit", "first fixed", "second"]);
}

#[test]
fn refuses_a_commit_that_is_not_an_ancestor_of_head() {
  let repo = TempRepo::new();
  repo.write_file("main.txt", "main\n");
  repo.commit_all("on main");
  repo.branch_with_change("feature", "feature.txt", "feature\n", "on feature");

  let reg = registry();
  let feature_tip = run_str(
    &reg,
    &command_id("feature-tip"),
    &repo.str_path(),
    &["rev-parse", "feature"],
  )
  .expect("resolve feature")
  .stdout
  .trim()
  .to_string();

  let error = amend_commit_message(
    &reg,
    &command_id("amend-other-branch"),
    &repo.str_path(),
    &feature_tip,
    "should fail",
  )
  .expect_err("amending a commit not on HEAD must fail");

  assert!(
    error.to_string().contains("not on the current branch"),
    "unexpected error: {error}"
  );
}
