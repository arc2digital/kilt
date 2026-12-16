//! Parsing and redaction utilities for the Kilt Git layer.
//!
//! Everything Git prints is treated as untrusted text. These helpers turn
//! delimiter-safe Git output into typed DTOs for the frontend, and redact
//! credentials before output is ever emitted to the frontend or logs.

use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;

use crate::git::KiltError;

/// Field separator between components of a single record (ASCII unit sep).
pub const FIELD_SEP: char = '\u{1f}';
/// Record separator between records (ASCII record sep).
pub const RECORD_SEP: char = '\u{1e}';

/// String forms of the separators for building test fixtures and formats.
pub const FIELD_SEP_STR: &str = "\u{1f}";
pub const RECORD_SEP_STR: &str = "\u{1e}";

fn parse_error(what: &str) -> KiltError {
  KiltError::Other(format!("Unable to parse Git output: {what}"))
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/// Token prefixes that indicate an authentication credential. Any
/// whitespace-delimited word beginning with one of these is replaced.
const SECRET_TOKEN_PREFIXES: [&str; 8] = [
  "ghp_", "gho_", "ghs_", "ghu_", "ghr_", "github_pat_", "xox", "AKIA",
];

/// Redacts credentials and secrets from arbitrary text so it can be shown in
/// the console or written to logs safely.
///
/// Handles:
/// - URL credentials (`https://user:pass@host/…` → `https://user:***@host/…`)
/// - scp-style remotes (`user:pass@host:owner/repo` → `user:***@host:…`)
/// - well-known token formats (`ghp_…`, `AKIA…`, `xox…`)
pub fn redact_credentials(text: &str) -> String {
  // Redact each whitespace-delimited word; separators are copied verbatim so
  // the redacted text keeps the original whitespace exactly.
  text
    .split_inclusive(char::is_whitespace)
    .map(|part| {
      let split = part.find(char::is_whitespace).unwrap_or(part.len());
      let (word, trailing_ws) = part.split_at(split);
      format!("{}{}", redact_word(word), trailing_ws)
    })
    .collect()
}

/// Redacts a single whitespace-delimited word.
fn redact_word(word: &str) -> String {
  if SECRET_TOKEN_PREFIXES.iter().any(|p| word.starts_with(p)) {
    return "***".to_string();
  }
  if let Some(redacted) = redact_url_word(word) {
    return redacted;
  }
  if let Some(redacted) = redact_scp_word(word) {
    return redacted;
  }
  word.to_string()
}

/// Redacts `scheme://user:pass@host/…` inside a word. Returns `None` when the
/// word does not contain a scheme-qualified URL with credentials.
fn redact_url_word(word: &str) -> Option<String> {
  let scheme = word.find("://")?;
  let auth_start = scheme + 3;
  let auth_end = word[auth_start..]
    .find(['/', '?', '#'])
    .map(|i| auth_start + i)
    .unwrap_or(word.len());
  let auth = &word[auth_start..auth_end];
  let at = auth.rfind('@')?;
  let userinfo = &auth[..at];
  let host = &auth[at + 1..];
  let redacted_auth = match userinfo.find(':') {
    // `user:password@host` → keep the username, mask the password.
    Some(colon) => format!("{}:***@{}", &userinfo[..colon], host),
  // A bare userinfo (e.g. `https://token@host/…`) is a credential when it
  // looks like a secret token, so it is masked; conventional usernames such
  // as `git@` in SSH URLs are left intact.
    None if SECRET_TOKEN_PREFIXES.iter().any(|p| userinfo.starts_with(p)) => {
      format!("***@{host}")
    }
    None => format!("{userinfo}@{host}"),
  };
  let mut result = String::with_capacity(word.len());
  result.push_str(&word[..scheme]);
  result.push_str("://");
  result.push_str(&redacted_auth);
  result.push_str(&word[auth_end..]);
  Some(result)
}

/// Redacts scp-style remotes such as `user:pass@host:owner/repo.git`.
/// Returns `None` when the word is not scp-style with credentials.
fn redact_scp_word(word: &str) -> Option<String> {
  if word.contains("://") {
    return None;
  }
  let at = word.find('@')?;
  let userinfo = &word[..at];
  let colon = userinfo.find(':')?;
  Some(format!(
    "{}:***{}",
    &userinfo[..colon],
    &word[at..]
  ))
}

// ---------------------------------------------------------------------------
// In-progress operation detection
// ---------------------------------------------------------------------------

/// A multi-step Git operation that has paused and left the repository in a
/// state the user must resolve or abandon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationInProgress {
  Merge,
  Rebase,
  RebaseInteractive,
  CherryPick,
  Revert,
}

impl OperationInProgress {
  /// The label shown in the UI. Names the operation the user must act on.
  pub fn label(&self) -> &'static str {
    match self {
      OperationInProgress::Merge => "Merge in progress",
      OperationInProgress::Rebase => "Rebase in progress",
      OperationInProgress::RebaseInteractive => "Interactive rebase in progress",
      OperationInProgress::CherryPick => "Cherry-pick in progress",
      OperationInProgress::Revert => "Revert in progress",
    }
  }

  /// The Git subcommand that abandons this operation.
  ///
  /// `merge --abort`, `rebase --abort`, `cherry-pick --abort`, and
  /// `revert --abort` are distinct commands: the one that works is the one
  /// matching the operation actually in progress.
  pub fn abort_args(&self) -> &'static [&'static str] {
    match self {
      OperationInProgress::Merge => &["merge", "--abort"],
      OperationInProgress::Rebase | OperationInProgress::RebaseInteractive => {
        &["rebase", "--abort"]
      }
      OperationInProgress::CherryPick => &["cherry-pick", "--abort"],
      OperationInProgress::Revert => &["revert", "--abort"],
    }
  }
}

/// Git state files/directories that mark a paused operation, in priority
/// order. Merge is checked first because a merge is the operation this feature
/// was built for and its marker is the cheapest to test.
const OPERATION_MARKERS: [(&str, OperationInProgress); 5] = [
  ("MERGE_HEAD", OperationInProgress::Merge),
  ("rebase-merge", OperationInProgress::Rebase),
  ("rebase-apply", OperationInProgress::RebaseInteractive),
  ("CHERRY_PICK_HEAD", OperationInProgress::CherryPick),
  ("REVERT_HEAD", OperationInProgress::Revert),
];

/// Resolves the repository's git directory for read-only marker checks.
///
/// `git rev-parse --absolute-git-dir` is used rather than assuming `.git`,
/// because a linked worktree stores its git directory under the *main*
/// repository's `.git/worktrees/<name>/`, and a subdirectory of the worktree
/// is a different path again. Anything unresolvable falls back to `.git` so a
/// repository Git itself accepts still gets a best-effort answer.
fn git_dir_for(repository_path: &str) -> PathBuf {
  let output = Command::new("git")
    .arg("rev-parse")
    .arg("--absolute-git-dir")
    .current_dir(repository_path)
    .output();
  match output {
    Ok(output) if output.status.success() => {
      let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
      if resolved.is_empty() {
        PathBuf::from(repository_path).join(".git")
      } else {
        PathBuf::from(resolved)
      }
    }
    _ => PathBuf::from(repository_path).join(".git"),
  }
}

/// Detects a merge, rebase, cherry-pick, or revert that has stopped and left
/// the repository mid-operation.
///
/// Porcelain v2 status output carries no in-progress header, so the state
/// files Git writes into the git directory are the only signal available.
/// Without this the UI could not describe — or let the user escape — a
/// conflicted merge, which is the specific dead end this closes.
pub fn detect_operation_in_progress(repository_path: &str) -> Option<OperationInProgress> {
  let git_dir = git_dir_for(repository_path);
  OPERATION_MARKERS
    .iter()
    .find(|(marker, _)| git_dir.join(marker).exists())
    .map(|(_, operation)| *operation)
}

// ---------------------------------------------------------------------------
// Shared DTOs
// ---------------------------------------------------------------------------

fn kind_of(status: char) -> &'static str {
  match status {
    'A' => "added",
    'M' => "modified",
    'D' => "deleted",
    'R' => "renamed",
    'C' => "copied",
    'T' => "typechange",
    // Unmerged entries are reported through `FileChangeDto::conflict`
    // instead of `kind`; they never reach `kind_of` for their staged or
    // unstaged entries because a conflict is listed only once.
    'U' => "conflicted",
    _ => "modified",
  }
}

/// The three-way merge state of an unmerged path, from a porcelain v2 `<XY>`
/// field such as `UU`, `AA`, `DU`, or `UD`.
///
/// The letters describe how the two sides of the merge disagree: the first is
/// the stage-2 ("ours") status, the second is the stage-3 ("theirs") status,
/// and `U` means unmerged on that side.
///
/// This is read from `<XY>`, **not** from `<sub>`. In an unmerged porcelain v2
/// entry `<sub>` is the *submodule* state — `N...` for an ordinary file — and
/// carries no conflict information at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictType {
  /// `UU` — both sides modified the same region.
  BothModified,
  /// `AA` — both sides added the same path.
  BothAdded,
  /// `DU` — deleted by them, modified by us.
  DeletedByThem,
  /// `UD` — deleted by us, modified by them.
  DeletedByUs,
  /// `AU` — added by us, unmerged by them.
  AddedByUs,
  /// `UA` — unmerged by us, added by them.
  AddedByThem,
  /// `DD` — deleted by both sides.
  BothDeleted,
  /// Any `<sub>` that does not match a known pair, including states added by
  /// later Git versions. Reported as a generic conflict rather than being
  /// dropped or guessed at, so an unknown shape is still shown to the user.
  Unmerged,
}

impl ConflictType {
  /// Parses a porcelain v2 `<XY>` pair. Anything unrecognised is a generic
  /// conflict, so an unknown shape is still surfaced to the user.
  fn parse(xy: &str) -> Self {
    match xy {
      "UU" => ConflictType::BothModified,
      "AA" => ConflictType::BothAdded,
      "DU" => ConflictType::DeletedByThem,
      "UD" => ConflictType::DeletedByUs,
      "AU" => ConflictType::AddedByUs,
      "UA" => ConflictType::AddedByThem,
      "DD" => ConflictType::BothDeleted,
      _ => ConflictType::Unmerged,
    }
  }
}

#[derive(Debug, Clone, Serialize)]
pub struct FileChangeDto {
  pub kind: String,
  pub path: String,
  pub original_path: Option<String>,
  pub staged: bool,
  /// The three-way merge state for a conflicted path, or `None` for every
  /// ordinary staged/unstaged/untracked entry.
  pub conflict: Option<ConflictType>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitStatusDto {
  pub branch: Option<String>,
  pub upstream: Option<String>,
  pub ahead: u32,
  pub behind: u32,
  pub staged: Vec<FileChangeDto>,
  pub unstaged: Vec<FileChangeDto>,
  pub untracked: Vec<FileChangeDto>,
  /// Unmerged paths, each listed exactly once. A conflicted file is *not*
  /// also present in `staged` or `unstaged`: an unmerged entry occupies all
  /// three index stages at once, so pushing it into both lists reported the
  /// same path twice and labelled it `modified`, hiding the very state the
  /// user must resolve.
  pub conflicts: Vec<FileChangeDto>,
  pub operation_in_progress: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitDto {
  pub hash: String,
  pub short_hash: String,
  pub parents: Vec<String>,
  /// Tag names pointing at this commit, kept separate from `refs` so the UI
  /// can badge tags and branches differently.
  pub tags: Vec<String>,
  pub subject: String,
  pub body: Option<String>,
  pub author_name: String,
  pub author_email: String,
  /// Committer date (`%cI`). Matches the public clock hosts like GitHub show
  /// after a rewrite; author date stays on the commit object separately.
  pub committed_at: String,
  pub refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BranchDto {
  pub name: String,
  pub full_ref: String,
  pub branch_type: String,
  pub head: String,
  pub is_current: bool,
  pub upstream: Option<String>,
  pub ahead: u32,
  pub behind: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemoteInfoDto {
  pub provider: String,
  pub host: String,
  pub owner_repo: Option<String>,
  /// Remote URL with any credentials redacted.
  pub url: String,
}

/// How two refs relate to each other, independent of remote-tracking state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AheadBehindRelation {
  /// `<ref>` is an ancestor of HEAD, so integrating it is a fast-forward.
  Ancestor,
  /// HEAD is an ancestor of `<ref>`, so the merge has nothing to bring in.
  Descendant,
  /// The refs have diverged: a merge would produce a real merge commit.
  Diverged,
}

/// Commit counts describing how `HEAD` and another ref relate.
///
/// These are deliberately distinct from `GitStatusDto::ahead`/`behind`, which
/// come from `%(upstream:track)` and describe distance from the *remote
/// tracking* branch. Reusing them for a merge comparison would silently answer
/// a different question whenever the two branches track different upstreams.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct AheadBehindDto {
  /// Commits on `<ref>` that HEAD does not have.
  pub ahead: u32,
  /// Commits on HEAD that `<ref>` does not have.
  pub behind: u32,
  pub relation: AheadBehindRelation,
  /// `true` when the ref names a commit both refs contain — i.e. the merge
  /// would fast-forward.
  pub is_fast_forward: bool,
}

// ---------------------------------------------------------------------------
// Path unquoting (git C-style quoted paths)
// ---------------------------------------------------------------------------

/// Decodes a git-quoted path (`"src/caf\303\251.rs"`) into a plain string.
/// Unquoted input is returned unchanged.
pub fn unquote_path(raw: &str) -> String {
  let bytes = raw.as_bytes();
  if bytes.first() != Some(&b'"') || bytes.last() != Some(&b'"') || raw.len() < 2 {
    return raw.to_string();
  }
  let inner = &raw[1..raw.len() - 1];
  let mut decoded: Vec<u8> = Vec::with_capacity(inner.len());
  let mut chars = inner.chars();
  while let Some(c) = chars.next() {
    if c != '\\' {
      let mut buf = [0u8; 4];
      decoded.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
      continue;
    }
    match chars.next() {
      Some('a') => decoded.push(0x07),
      Some('b') => decoded.push(0x08),
      Some('t') => decoded.push(b'\t'),
      Some('n') => decoded.push(b'\n'),
      Some('v') => decoded.push(0x0b),
      Some('f') => decoded.push(0x0c),
      Some('r') => decoded.push(b'\r'),
      Some('"') => decoded.push(b'"'),
      Some('\\') => decoded.push(b'\\'),
      Some(octal) if octal.is_ascii_digit() => {
        let mut value = octal.to_digit(8).unwrap_or(0);
        for _ in 0..2 {
          match chars.next().and_then(|c| c.to_digit(8)) {
            Some(d) => value = value * 8 + d,
            None => break,
          }
        }
        decoded.push(value as u8);
      }
      Some(other) => {
        let mut buf = [0u8; 4];
        decoded.extend_from_slice(other.encode_utf8(&mut buf).as_bytes());
      }
      None => decoded.push(b'\\'),
    }
  }
  String::from_utf8_lossy(&decoded).into_owned()
}

// ---------------------------------------------------------------------------
// `git status --porcelain=v2 --branch` parsing
// ---------------------------------------------------------------------------

/// Arguments for the typed status command.
///
/// `--untracked-files=all` is required for correctness, not a preference. With
/// Git's default `normal` mode, a directory whose contents are all untracked
/// collapses to a single `? scripts/` entry, so the Changes panel lists the
/// directory instead of the files inside it — and a row like that cannot be
/// staged, diffed, or reverted, because it is not a real path. `all` expands
/// each such directory into its individual untracked files.
pub const STATUS_ARGS: [&str; 4] = [
  "status",
  "--porcelain=v2",
  "--branch",
  "--untracked-files=all",
];

/// Parses `git status --porcelain=v2 --branch --untracked-files=all` output.
pub fn parse_status_v2(stdout: &str) -> Result<GitStatusDto, KiltError> {
  let mut status = GitStatusDto {
    branch: None,
    upstream: None,
    ahead: 0,
    behind: 0,
    staged: Vec::new(),
    unstaged: Vec::new(),
    untracked: Vec::new(),
    conflicts: Vec::new(),
    operation_in_progress: None,
  };

  for line in stdout.lines() {
    if let Some(rest) = line.strip_prefix("# branch.head ") {
      if rest != "(detached)" {
        status.branch = Some(rest.to_string());
      }
    } else if let Some(rest) = line.strip_prefix("# branch.upstream ") {
      status.upstream = Some(rest.to_string());
    } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
      for part in rest.split_whitespace() {
        if let Some(ahead) = part.strip_prefix('+') {
          status.ahead = ahead.parse().map_err(|_| parse_error("branch.ab ahead"))?;
        } else if let Some(behind) = part.strip_prefix('-') {
          status.behind = behind.parse().map_err(|_| parse_error("branch.ab behind"))?;
        }
      }
    } else if line.starts_with("1 ") || line.starts_with("2 ") || line.starts_with("u ") {
      let change = parse_changed_entry(line)?;
      // A conflict is reported once, in its own list. An unmerged entry has no
      // meaningful index-vs-worktree split — it occupies stages 1, 2, and 3 at
      // the same time — so filing it under both `staged` and `unstaged` is
      // what previously listed the path twice and hid the conflict.
      if let Some(conflict) = change.conflict {
        status.conflicts.push(conflict);
        continue;
      }
      if let Some(index) = change.index {
        status.staged.push(index);
      }
      if let Some(worktree) = change.worktree {
        status.unstaged.push(worktree);
      }
    } else if let Some(rest) = line.strip_prefix("? ") {
      status.untracked.push(FileChangeDto {
        kind: "untracked".to_string(),
        path: unquote_path(rest),
        original_path: None,
        staged: false,
        conflict: None,
      });
    }
    // `!` (ignored) entries and unknown header lines are skipped.
  }

  Ok(status)
}

struct EntryChange {
  index: Option<FileChangeDto>,
  worktree: Option<FileChangeDto>,
  /// Set for unmerged (`u`) entries, which are reported once as a conflict
  /// rather than as a staged and an unstaged change.
  conflict: Option<FileChangeDto>,
}

/// Parses a `1` (changed), `2` (renamed), or `u` (unmerged) porcelain entry.
fn parse_changed_entry(line: &str) -> Result<EntryChange, KiltError> {
  let mut parts = line.splitn(2, ' ');
  let code = parts.next().ok_or_else(|| parse_error("empty entry"))?;
  let rest = parts.next().ok_or_else(|| parse_error("entry without fields"))?;

  if code == "u" {
    // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    //
    // `<XY>` at index 0 is the conflict pair (UU, AA, DU, …); `<sub>` at index 1
    // is the submodule state and is not the conflict type. `splitn(10, ' ')`
    // caps the split so a path containing spaces stays intact in the final
    // field instead of being torn across several.
    let fields: Vec<&str> = rest.splitn(10, ' ').collect();
    if fields.len() < 10 {
      return Err(parse_error("truncated unmerged entry"));
    }
    let conflict = FileChangeDto {
      kind: "conflicted".to_string(),
      path: unquote_path(fields[9]),
      original_path: None,
      staged: false,
      conflict: Some(ConflictType::parse(fields[0])),
    };
    return Ok(EntryChange {
      index: None,
      worktree: None,
      conflict: Some(conflict),
    });
  }

  // 1: <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path…>
  // 2: <XY> <sub> <mH> <mI> <mW> <hH> <hI> <score> <path…>
  //
  // Cap the split so the final field keeps a path that contains spaces.
  // Ordinary changed entries have 7 fixed fields before the path (`splitn(8)`);
  // renames add `<score>` (`splitn(9)`). Using one-too-many slots tears the
  // path at the first space, so later operations (`git rm --cached`, restore)
  // target a truncated path and `--ignore-unmatch` turns that into a silent
  // no-op — staged files with spaces in the path cannot be unstaged.
  let field_limit = if code == "2" { 9 } else { 8 };
  let mut fields = rest.splitn(field_limit, ' ');
  let xy = fields.next().ok_or_else(|| parse_error("entry without XY"))?;
  let mut chars = xy.chars();
  let index_char = chars.next().unwrap_or('.');
  let work_char = chars.next().unwrap_or('.');
  // Skip <sub> <mH> <mI> <mW> <hH> <hI>; rename (`2`) entries also carry a
  // <score> field before the paths.
  let skip = if code == "2" { 7 } else { 6 };
  for _ in 0..skip {
    fields.next();
  }
  let tail = fields.next().unwrap_or("");

  let (path_raw, original_raw) = if code == "2" {
    // Renames use a TAB between the new and original path.
    tail
      .split_once('\t')
      .map(|(p, o)| (p, Some(o)))
      .unwrap_or((tail, None))
  } else {
    (tail, None)
  };

  let path = unquote_path(path_raw);
  let original_path = original_raw.map(unquote_path);

  let index = if index_char != '.' {
    Some(FileChangeDto {
      kind: kind_of(index_char).to_string(),
      path: path.clone(),
      original_path: original_path.clone(),
      staged: true,
      conflict: None,
    })
  } else {
    None
  };

  let worktree = if work_char != '.' {
    Some(FileChangeDto {
      kind: kind_of(work_char).to_string(),
      path,
      original_path,
      staged: false,
      conflict: None,
    })
  } else {
    None
  };

  Ok(EntryChange {
    index,
    worktree,
    conflict: None,
  })
}

// ---------------------------------------------------------------------------
// Delimiter-safe `git log` parsing
// ---------------------------------------------------------------------------

/// Format string for delimiter-safe history output. Fields are separated by
/// `\x1f` and records by `\x1e`, so commit messages containing newlines,
/// tabs, or separators cannot corrupt the parse.
pub const LOG_FORMAT: &str = "%H%x1f%h%x1f%P%x1f%B%x1f%an%x1f%ae%x1f%cI%x1f%D";

/// Parses `git log --format={LOG_FORMAT}` output into commits.
pub fn parse_log(stdout: &str) -> Result<Vec<CommitDto>, KiltError> {
  let mut commits = Vec::new();
  for record in stdout.split(RECORD_SEP) {
    let record = record.trim_start_matches('\n');
    if record.trim().is_empty() {
      continue;
    }
    let fields: Vec<&str> = record.split(FIELD_SEP).collect();
    if fields.len() < 8 {
      return Err(parse_error("truncated log record"));
    }
    // `%D` mixes `HEAD -> main`, `origin/main`, and `tag: v1.0` in one
    // list. Branch and tag names are kept apart so the UI can badge them.
    let mut tags: Vec<String> = Vec::new();
    let refs: Vec<String> = fields[7]
      .split(", ")
      .map(|r| r.trim())
      .map(|r| {
        if let Some(tag) = r.strip_prefix("tag: ") {
          tags.push(tag.trim().to_string());
          return r.to_string();
        }
        r.trim_start_matches("HEAD -> ").to_string()
      })
      .filter(|r| !r.is_empty())
      .collect();

    // `%s` folds every line in the first paragraph into one line. Parse the
    // raw `%B` message instead so commits without a blank line after their
    // subject retain their original multiline message.
    let message = fields[3].trim_end_matches('\n');
    let (subject, body) = match message.split_once('\n') {
      Some((subject, body)) => {
        let body = body.trim_start_matches('\n');
        (subject, (!body.is_empty()).then(|| body.to_string()))
      }
      None => (message, None),
    };

    commits.push(CommitDto {
      hash: fields[0].to_string(),
      short_hash: fields[1].to_string(),
      parents: fields[2].split_whitespace().map(ToString::to_string).collect(),
      tags: tags.clone(),
      subject: subject.to_string(),
      body,
      author_name: fields[4].to_string(),
      author_email: fields[5].to_string(),
      committed_at: fields[6].to_string(),
      refs,
    });
  }
  Ok(commits)
}

// ---------------------------------------------------------------------------
// `git for-each-ref` branch parsing
// ---------------------------------------------------------------------------

/// Format string for delimiter-safe branch listing.
///
/// `for-each-ref` does not expand `%xNN` hex escapes (unlike `git log`), so
/// decimal escapes `%1f` (field sep) and `%1e` (record sep) are used instead.
pub const BRANCH_FORMAT: &str = "%(refname)%1f%(objectname:short)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track,nobracket)";

/// Parses `git for-each-ref refs/heads refs/remotes --format={BRANCH_FORMAT}`.
pub fn parse_branches(stdout: &str) -> Result<Vec<BranchDto>, KiltError> {
  let mut branches = Vec::new();
  for record in stdout.split(RECORD_SEP) {
    let record = record.trim_start_matches('\n');
    if record.trim().is_empty() {
      continue;
    }
    let fields: Vec<&str> = record.split(FIELD_SEP).collect();
    if fields.len() < 5 {
      return Err(parse_error("truncated branch record"));
    }
    let full_ref = fields[0];
    let (name, branch_type) = if let Some(local) = full_ref.strip_prefix("refs/heads/") {
      (local.to_string(), "local")
    } else if let Some(remote) = full_ref.strip_prefix("refs/remotes/") {
      // Skip the remote's own HEAD alias (e.g. `refs/remotes/origin/HEAD`).
      if remote.ends_with("/HEAD") {
        continue;
      }
      (remote.to_string(), "remote")
    } else {
      (full_ref.to_string(), "local")
    };

    let (ahead, behind) = parse_track(fields[4]);
    branches.push(BranchDto {
      name,
      full_ref: full_ref.to_string(),
      branch_type: branch_type.to_string(),
      head: fields[1].to_string(),
      is_current: fields[2] == "*",
      upstream: (!fields[3].is_empty()).then(|| fields[3].to_string()),
      ahead,
      behind,
    });
  }
  Ok(branches)
}

/// Parses an `%(upstream:track,nobracket)` value such as `ahead 2`,
/// `behind 3`, or `ahead 2, behind 1`. `gone` yields `0/0`.
fn parse_track(track: &str) -> (u32, u32) {
  let mut ahead = 0;
  let mut behind = 0;
  for part in track.split(',') {
    // `split_whitespace` already skips leading whitespace, so the value needs
    // no `trim()` first.
    let mut words = part.split_whitespace();
    match (words.next(), words.next()) {
      (Some("ahead"), Some(n)) => ahead = n.parse().unwrap_or(0),
      (Some("behind"), Some(n)) => behind = n.parse().unwrap_or(0),
      _ => {}
    }
  }
  (ahead, behind)
}

/// Parses an `%(ahead-behind:HEAD)` value such as `2 0` (two commits ahead,
/// none behind) or `0 3` (three behind). An empty value — returned when Git
/// cannot resolve the commit graph — yields `None` so the candidate is never
/// mistaken for an ancestor.
fn parse_ahead_behind(value: &str) -> Option<(u32, u32)> {
  let mut words = value.split_whitespace();
  let ahead = words.next()?.parse().ok()?;
  let behind = words.next()?.parse().ok()?;
  Some((ahead, behind))
}

/// Format string for the ahead/behind-vs-target query.
///
/// `for-each-ref` does not expand `%xNN` hex escapes (unlike `git log`), so
/// decimal escapes `%1f` (field sep) and `%1e` (record sep) are used instead.
/// The `%1f` after the count is what keeps the following atom from being
/// glued onto it — `%(ahead-behind:HEAD)` is itself space-delimited, but
/// `%(objectname:short)` would otherwise be appended directly to the digits.
pub const AHEAD_BEHIND_FORMAT: &str = "%(ahead-behind:HEAD)%1f%(objectname:short)";

/// Parses the `%(ahead-behind:HEAD)` output for a single ref into counts plus
/// the relationship between HEAD and that ref.
///
/// `%(ahead-behind:HEAD)` is measured with HEAD as the left side, so `ahead`
/// counts commits the ref has that HEAD does not, and `behind` counts commits
/// HEAD has that the ref does not.
///
/// A ref is an ancestor only when it is ahead by exactly zero — `0 24` still
/// means "ancestor, 24 commits back". An empty value means Git could not
/// resolve the commit graph (an unborn HEAD or a shallow repository); that
/// yields an error rather than a misleading `0/0`.
pub fn parse_ahead_behind_target(stdout: &str) -> Result<AheadBehindDto, KiltError> {
  // Only the first field is the count. `AHEAD_BEHIND_FORMAT` follows it with a
  // separator and the ref's short hash, so the remainder must be dropped before
  // parsing — passing the whole record to `parse_ahead_behind` fails, because
  // that helper reads exactly two whitespace-separated words.
  let counts = stdout
    .trim()
    .split(FIELD_SEP)
    .next()
    .unwrap_or_default()
    .trim();
  let (ahead, behind) = parse_ahead_behind(counts)
    .ok_or_else(|| parse_error("unresolvable ahead-behind for target ref"))?;
  let relation = match (ahead, behind) {
    (0, 0) => AheadBehindRelation::Ancestor,
    // An ancestor is ahead by zero. Any non-zero `ahead` means the ref has
    // commits HEAD lacks, so HEAD cannot be its ancestor.
    (_, 0) => AheadBehindRelation::Descendant,
    (0, _) => AheadBehindRelation::Ancestor,
    _ => AheadBehindRelation::Diverged,
  };
  Ok(AheadBehindDto {
    ahead,
    behind,
    relation,
    // A fast-forward only happens when the ref has commits HEAD lacks and
    // HEAD has none that the ref lacks.
    is_fast_forward: ahead > 0 && behind == 0,
  })
}

// ---------------------------------------------------------------------------
// Base branch ("branched off from") resolution
// ---------------------------------------------------------------------------

/// Format string for delimiter-safe base-branch candidates.
///
/// `for-each-ref` does not expand `%xNN` hex escapes (unlike `git log`), so
/// decimal escapes `%1f` (field sep) and `%1e` (record sep) are used instead.
/// `%(symref)` resolves `refs/remotes/<remote>/HEAD` to the default branch it
/// points at, so the repository's default branch is discoverable from the same
/// single process as the local candidates.
pub const BASE_BRANCH_FORMAT: &str = "%(refname)%1f%(HEAD)%1f%(committerdate:unix)%1f%(ahead-behind:HEAD)%1f%(symref)";

/// How confidently a base branch was identified.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BaseBranchConfidence {
  /// The base is a strict ancestor of HEAD, so the current branch is a
  /// descendant of it. This is the highest-confidence signal.
  Ancestor,
  /// No ancestor candidate existed, so the base is the closest plausible
  /// default branch (the current branch was branched off after its base
  /// already moved on, which breaks the ancestor test).
  DefaultBranch,
}

/// A resolved "branched off from" answer for the current branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BaseBranchDto {
  /// Display name of the base branch, e.g. `main`.
  pub name: String,
  /// Full ref form, e.g. `refs/heads/main`.
  pub ref_name: String,
  /// Why this branch was chosen, so the UI can qualify the answer.
  pub confidence: BaseBranchConfidence,
}

/// A single parsed `for-each-ref` candidate used to rank base branches.
struct BaseBranchCandidate {
  ref_name: String,
  name: String,
  is_current: bool,
  /// Committer date of the branch tip, in seconds. Used as a tie-breaker
  /// when no candidate is an ancestor of HEAD.
  committer_date: i64,
  /// Commits the candidate is ahead/behind HEAD, when Git could compute it.
  ahead: Option<u32>,
}

impl BaseBranchCandidate {
  /// Refers to a local branch (`refs/heads/…`).
  fn is_local(&self) -> bool {
    self.ref_name.starts_with("refs/heads/")
  }

  /// A candidate whose tip is fully contained in HEAD's history. Only
  /// ancestors can be a true "branched off from" target.
  fn is_ancestor_of_head(&self) -> bool {
    matches!(self.ahead, Some(0))
  }
}

/// Resolves which branch the current branch was branched off from.
///
/// Candidate resolution is a single `git for-each-ref` pass over local and
/// remote refs, ranked in this order:
///
/// 1. **Ancestor candidates** — local branches whose tip is an ancestor of
///    `HEAD`. The most recently committed ancestor wins, so stacked feature
///    branches report the branch they were actually created from rather than
///    the repository's root branch.
/// 2. **Default-branch fallback** — when a branch's base has moved on (so it
///    is no longer an ancestor of HEAD), the repository's default branch
///    (`refs/remotes/*/HEAD`, or a `main`/`master` local branch) is the best
///    remaining answer.
///
/// The current branch is never returned as its own base, and the remote
/// counterpart of a local branch (e.g. `origin/main` vs `main`) is
/// de-duplicated so the answer is always a local name when one exists.
pub fn parse_base_branch(stdout: &str) -> Result<Option<BaseBranchDto>, KiltError> {
  let mut candidates: Vec<BaseBranchCandidate> = Vec::new();
  // `refs/remotes/<remote>/HEAD` is a symbolic alias rather than a real
  // branch, so it is never a candidate itself. It is still read for the ref
  // it points at, which identifies the repository's default branch.
  let mut remote_head_target: Option<String> = None;
  for record in stdout.split(RECORD_SEP) {
    let record = record.trim_start_matches('\n');
    if record.trim().is_empty() {
      continue;
    }
    let fields: Vec<&str> = record.split(FIELD_SEP).collect();
    if fields.len() < 4 {
      return Err(parse_error("truncated base branch record"));
    }
    let ref_name = fields[0].to_string();
    let symref = fields
      .get(4)
      .map(|target| target.trim())
      .filter(|target| !target.is_empty())
      .map(|target| target.to_string());
    if ref_name.starts_with("refs/remotes/") && ref_name.ends_with("/HEAD") {
      remote_head_target = symref;
      continue;
    }
    let name = ref_name
      .strip_prefix("refs/heads/")
      .or_else(|| ref_name.strip_prefix("refs/remotes/"))
      .unwrap_or(&ref_name)
      .to_string();
    candidates.push(BaseBranchCandidate {
      is_current: fields[1] == "*",
      name,
      ref_name,
      committer_date: fields[2].parse().unwrap_or(0),
      // `%(ahead-behind:HEAD)` is empty when Git cannot resolve the commit
      // graph (a shallow or unborn repository). Treat that as "not a known
      // ancestor" rather than guessing a relationship.
      ahead: parse_ahead_behind(fields[3]).map(|(ahead, _)| ahead),
    });
  }

  // Tier 1: the most recently committed local ancestor of HEAD. Remote
  // ancestors are ignored here because their local counterpart is preferred.
  let mut ancestors: Vec<&BaseBranchCandidate> = candidates
    .iter()
    .filter(|candidate| candidate.is_local() && !candidate.is_current && candidate.is_ancestor_of_head())
    .collect();
  ancestors.sort_by_key(|candidate| std::cmp::Reverse(candidate.committer_date));
  if let Some(base) = ancestors.first() {
    return Ok(Some(to_dto(base, BaseBranchConfidence::Ancestor)));
  }

  // Tier 2: fall back to the repository's default branch. The ref mirrored by
  // `refs/remotes/<remote>/HEAD` is preferred so the answer reads as `trunk`
  // rather than `origin/trunk`.
  if let Some(default_ref) = default_branch_ref(&candidates, remote_head_target.as_deref()) {
    if let Some(base) = candidates
      .iter()
      .find(|candidate| candidate.ref_name == default_ref && !candidate.is_current)
    {
      return Ok(Some(to_dto(base, BaseBranchConfidence::DefaultBranch)));
    }
  }

  Ok(None)
}

/// Picks the repository's default branch ref: the local branch mirrored by a
/// remote's symbolic `HEAD` when one exists, otherwise a conventional
/// `main`/`master` local branch.
fn default_branch_ref(
  candidates: &[BaseBranchCandidate],
  remote_head_target: Option<&str>,
) -> Option<String> {
  // `refs/remotes/origin/HEAD` resolves to e.g. `refs/remotes/origin/trunk`;
  // map that back to the local `refs/heads/trunk` when it exists.
  let local_ref = remote_head_target
    .and_then(|target| target.strip_prefix("refs/remotes/"))
    .and_then(|rest| rest.split_once('/'))
    .map(|(_, branch)| format!("refs/heads/{branch}"));
  if let Some(local_ref) = local_ref
    .filter(|local_ref| candidates.iter().any(|candidate| candidate.ref_name == *local_ref))
  {
    return Some(local_ref);
  }
  // Fall back to conventional default branch names.
  for conventional in ["main", "master"] {
    if let Some(found) = candidates
      .iter()
      .find(|candidate| candidate.is_local() && candidate.name == conventional)
    {
      return Some(found.ref_name.clone());
    }
  }
  None
}

/// Converts a chosen candidate into the DTO the frontend renders.
fn to_dto(candidate: &BaseBranchCandidate, confidence: BaseBranchConfidence) -> BaseBranchDto {
  BaseBranchDto {
    name: candidate.name.clone(),
    ref_name: candidate.ref_name.clone(),
    confidence,
  }
}

// ---------------------------------------------------------------------------
// Remote URL parsing and normalization
// ---------------------------------------------------------------------------

/// Parses and normalizes a remote URL, classifying the host provider and
/// extracting `owner/repo` where possible. The returned URL is redacted.
pub fn normalize_remote_url(raw: &str) -> Result<RemoteInfoDto, KiltError> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Err(parse_error("empty remote URL"));
  }

  // scp-style: [user@]host:owner/repo.git
  let (host, path) = if let Some(scheme_end) = trimmed.find("://") {
    let after_scheme = &trimmed[scheme_end + 3..];
    let host_end = after_scheme
      .find(['/', '?', '#'])
      .unwrap_or(after_scheme.len());
    let host_part = &after_scheme[..host_end];
    // Strip userinfo before the host.
    let host = host_part.rsplit('@').next().unwrap_or(host_part);
    // Strip an explicit port.
    let host = host.split(':').next().unwrap_or(host);
    let path = if host_end < after_scheme.len() {
      &after_scheme[host_end..]
    } else {
      ""
    };
    (host.to_string(), path.to_string())
  } else if let Some(colon) = trimmed.find(':') {
    if trimmed[..colon].contains('@') || !trimmed[..colon].contains('/') {
      let after_user = trimmed.rsplit('@').next().unwrap_or(trimmed);
      let colon = after_user.find(':').unwrap_or(colon);
      (
        after_user[..colon].to_string(),
        after_user[colon + 1..].to_string(),
      )
    } else {
      return Err(parse_error("unrecognized remote URL"));
    }
  } else {
    return Err(parse_error("unrecognized remote URL"));
  };

  let path = path
    // Drop any query string or fragment before trimming suffixes.
    .split(['?', '#'])
    .next()
    .unwrap_or("")
    .trim_start_matches('/')
    .trim_end_matches('/')
    .trim_end_matches(".git")
    .trim_end_matches('/')
    .to_string();

  let provider = if host.contains("github") {
    "github"
  } else if host.contains("gitlab") {
    "gitlab"
  } else if host.contains("bitbucket") {
    "bitbucket"
  } else {
    "unknown"
  };

  Ok(RemoteInfoDto {
    provider: provider.to_string(),
    host,
    owner_repo: (!path.is_empty()).then_some(path),
    url: redact_credentials(trimmed),
  })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn redacts_url_credentials() {
    let text = "remote: https://user:s3cret@github.com/owner/repo.git ok";
    let redacted = redact_credentials(text);
    assert!(redacted.contains("https://user:***@github.com/owner/repo.git"), "{redacted}");
    assert!(!redacted.contains("s3cret"));
    assert!(redacted.ends_with(" ok"));
  }

  #[test]
  fn redacts_url_without_password_unchanged() {
    // A bare URL with no credentials is left as-is.
    let text = "https://github.com/a/b";
    assert_eq!(redact_credentials(text), text);
  }

  #[test]
  fn redacts_userinfo_token_in_https_url() {
    // `https://token@host/…` leaks an access token in the userinfo field even
    // without a password; the whole userinfo must be redacted.
    let text = "https://ghp_abcdef123@github.com/owner/repo.git";
    let redacted = redact_credentials(text);
    assert!(!redacted.contains("ghp_abcdef123"), "{redacted}");
    assert!(redacted.contains("github.com/owner/repo.git"), "{redacted}");
  }

  #[test]
  fn redacts_scp_style_credentials() {
    let text = "git push user:hunter2@github.com:owner/repo.git";
    let redacted = redact_credentials(text);
    assert!(redacted.contains("user:***@github.com:owner/repo.git"), "{redacted}");
    assert!(!redacted.contains("hunter2"));
  }

  #[test]
  fn redacts_known_tokens() {
    for token in ["ghp_abcdef123", "gho_x", "github_pat_11aaa_bb", "AKIAIOSFODNN7EXAMPLE", "xoxb-123"] {
      assert_eq!(redact_credentials(token), "***");
    }
  }

  #[test]
  fn leaves_plain_text_untouched() {
    let text = "On branch main\nnothing to commit, working tree clean\n";
    assert_eq!(redact_credentials(text), text);
  }

  #[test]
  fn parses_clean_status_v2() {
    let stdout = "\
# branch.oid 1234567890abcdef
# branch.head main
# branch.upstream origin/main
# branch.ab +2 -1
1 .M N... 000000 100644 100644 1234567 89abcde src/main.rs
1 A. N... 000000 100644 100644 1234567 89abcde new-file.txt
? scratch.txt
";
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.branch.as_deref(), Some("main"));
    assert_eq!(status.upstream.as_deref(), Some("origin/main"));
    assert_eq!(status.ahead, 2);
    assert_eq!(status.behind, 1);
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].kind, "added");
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].kind, "modified");
    assert_eq!(status.untracked.len(), 1);
    assert_eq!(status.untracked[0].path, "scratch.txt");
    assert_eq!(status.operation_in_progress, None);
  }

  #[test]
  fn parses_detached_and_renamed_status() {
    let stdout = "\
# branch.head (detached)
2 RM N... 000000 100644 100644 1234567 89abcde R100 new\told
";
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.branch, None);
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].kind, "renamed");
    assert_eq!(status.staged[0].path, "new");
    assert_eq!(status.staged[0].original_path.as_deref(), Some("old"));
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].kind, "modified");
  }

  #[test]
  fn parses_staged_added_path_with_spaces() {
    let stdout = "\
1 A. N... 000000 100644 100644 0000000000000000000000000000000000000000 abcdef tmp/client-certificates-2026/Series 3 - Individuals/file.docx
";
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(
      status.staged[0].path,
      "tmp/client-certificates-2026/Series 3 - Individuals/file.docx"
    );
  }

  #[test]
  fn parses_renamed_paths_with_spaces() {
    let stdout = "\
2 R. N... 000000 100644 100644 1234567 89abcde R100 path with spaces/new file.txt\tobs path/old file.txt
";
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].path, "path with spaces/new file.txt");
    assert_eq!(
      status.staged[0].original_path.as_deref(),
      Some("obs path/old file.txt")
    );
  }

  #[test]
  fn parses_quoted_paths_in_status() {
    let stdout = "? \"caf\\303\\251 with\\tspace.txt\"\n";
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.untracked[0].path, "café with\tspace.txt");
  }

  #[test]
  fn parses_delimiter_safe_log() {
    let stdout = format!(
      "abc123{}abc1{}{}First commit\n{}Alice{}alice@example.com{}2026-01-01T00:00:00+00:00{}HEAD -> main, tag: v1.0{}\n\
       def456{}def4{}abc123{}Multi-line\n\nbody line 1\nbody line 2\n{}Bob{}bob@example.com{}2026-01-02T00:00:00+00:00{}{}\n",
      FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, RECORD_SEP,
      FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, RECORD_SEP,
    );
    let commits = parse_log(&stdout).unwrap();
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0].hash, "abc123");
    assert_eq!(commits[0].subject, "First commit");
    assert_eq!(commits[0].refs, vec!["main", "tag: v1.0"]);
    assert_eq!(commits[0].tags, vec!["v1.0"]);
    assert_eq!(commits[1].body.as_deref(), Some("body line 1\nbody line 2"));
    assert_eq!(commits[1].refs.len(), 0);
    assert!(commits[1].tags.is_empty());
    assert_eq!(commits[1].author_email, "bob@example.com");
  }

  #[test]
  fn preserves_multiline_subject_paragraph_from_raw_commit_message() {
    let stdout = format!(
      "abc123{}abc1{}{}Repository groups UX improved\n- Add groups works and is styled\n- Drag&drop works for adding repos to group\n- Details tab wan't syncing to working tree in central tab\n{}Alice{}alice@example.com{}2026-01-01T00:00:00+00:00{}{}\n",
      FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, FIELD_SEP, RECORD_SEP,
    );
    let commits = parse_log(&stdout).unwrap();

    assert_eq!(commits[0].subject, "Repository groups UX improved");
    assert_eq!(
      commits[0].body.as_deref(),
      Some("- Add groups works and is styled\n- Drag&drop works for adding repos to group\n- Details tab wan't syncing to working tree in central tab")
    );
  }

  #[test]
  fn rejects_truncated_log_record() {
    let error = parse_log(&format!("abc{}short", FIELD_SEP)).unwrap_err();
    assert!(matches!(error, KiltError::Other(_)));
  }

  #[test]
  fn parses_branch_listing() {
    let stdout = [
      ["refs/heads/main", "a1b2c3", "*", "origin/main", "ahead 2, behind 1"].join(FIELD_SEP_STR),
      ["refs/heads/feature/login", "d4e5f6", " ", "", ""].join(FIELD_SEP_STR),
      ["refs/remotes/origin/main", "a1b2c3", " ", "", ""].join(FIELD_SEP_STR),
      ["refs/remotes/origin/HEAD", "a1b2c3", " ", "", ""].join(FIELD_SEP_STR),
    ]
    .map(|mut line| { line.push_str(RECORD_SEP_STR); line })
    .join("\n");
    let branches = parse_branches(&stdout).unwrap();
    assert_eq!(branches.len(), 3);
    assert_eq!(branches[0].name, "main");
    assert_eq!(branches[0].branch_type, "local");
    assert!(branches[0].is_current);
    assert_eq!(branches[0].upstream.as_deref(), Some("origin/main"));
    assert_eq!(branches[0].ahead, 2);
    assert_eq!(branches[0].behind, 1);
    assert_eq!(branches[1].name, "feature/login");
    assert!(!branches[1].is_current);
    assert_eq!(branches[1].ahead, 0);
    assert_eq!(branches[2].name, "origin/main");
    assert_eq!(branches[2].branch_type, "remote");
  }

  // -- Base branch ("branched off from") -----------------------------------

  /// Builds `for-each-ref` fixture records for the base-branch format:
  /// refname, HEAD marker, committerdate, ahead-behind, symref.
  fn base_refs(rows: &[(&str, &str, &str, &str, &str)]) -> String {
    rows
      .iter()
      .map(|(refname, head, date, ahead_behind, symref)| {
        let record = [
          *refname,
          *head,
          *date,
          *ahead_behind,
          *symref,
        ]
        .join(FIELD_SEP_STR);
        format!("{record}{RECORD_SEP_STR}\n")
      })
      .collect()
  }

  #[test]
  fn resolves_default_branch_as_base_when_it_is_the_only_ancestor() {
    let stdout = base_refs(&[
      ("refs/heads/feature/login", "*", "1700000002", "0 0", ""),
      ("refs/heads/main", " ", "1700000000", "0 2", ""),
    ]);
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.name, "main");
    assert_eq!(base.ref_name, "refs/heads/main");
    assert_eq!(base.confidence, BaseBranchConfidence::Ancestor);
  }

  #[test]
  fn prefers_the_nearest_ancestor_over_the_root_branch() {
    // feature/ui branched from feature/api, which itself came from main.
    // Only feature/api is the immediate base, so it must win.
    let stdout = base_refs(&[
      ("refs/heads/feature/ui", "*", "1700000003", "0 0", ""),
      ("refs/heads/feature/api", " ", "1700000002", "0 1", ""),
      ("refs/heads/main", " ", "1700000000", "0 3", ""),
    ]);
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.name, "feature/api");
    assert_eq!(base.confidence, BaseBranchConfidence::Ancestor);
  }

  #[test]
  fn never_reports_the_current_branch_as_its_own_base() {
    // main is the only ancestor and is also HEAD: there is no base.
    let stdout = base_refs(&[("refs/heads/main", "*", "1700000000", "0 0", "")]);
    assert_eq!(parse_base_branch(&stdout).unwrap(), None);
  }

  #[test]
  fn falls_back_to_default_branch_when_base_has_moved_on() {
    // main is no longer an ancestor (it has new commits) so the ancestor test
    // cannot resolve the base; main is still the repository default branch.
    let stdout = base_refs(&[
      ("refs/heads/feature/login", "*", "1700000002", "0 0", ""),
      ("refs/heads/main", " ", "1700000003", "1 0", ""),
    ]);
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.name, "main");
    assert_eq!(base.confidence, BaseBranchConfidence::DefaultBranch);
  }

  #[test]
  fn resolves_non_main_default_branch_through_remote_head_symref() {
    // A repository whose default branch is `trunk`: the local branch mirrored
    // by `refs/remotes/origin/HEAD` is the base, not `origin/trunk`.
    let stdout = base_refs(&[
      ("refs/heads/feature/login", "*", "1700000002", "0 0", ""),
      ("refs/heads/trunk", " ", "1700000003", "1 0", ""),
      ("refs/remotes/origin/HEAD", " ", "1700000003", "", "refs/remotes/origin/trunk"),
      ("refs/remotes/origin/trunk", " ", "1700000003", "1 0", ""),
    ]);
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.name, "trunk");
    assert_eq!(base.ref_name, "refs/heads/trunk");
    assert_eq!(base.confidence, BaseBranchConfidence::DefaultBranch);
  }

  #[test]
  fn ignores_remote_candidates_when_a_local_ancestor_exists() {
    // origin/main is also an ancestor, but the local name is preferred.
    let stdout = base_refs(&[
      ("refs/heads/feature/login", "*", "1700000002", "0 0", ""),
      ("refs/heads/main", " ", "1700000000", "0 2", ""),
      ("refs/remotes/origin/main", " ", "1700000000", "0 2", ""),
    ]);
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.name, "main");
    assert_eq!(base.ref_name, "refs/heads/main");
  }

  #[test]
  fn treats_unresolvable_ahead_behind_as_not_an_ancestor() {
    // A shallow repository yields an empty ahead-behind; that must not be read
    // as "zero ahead", which would make every branch look like an ancestor.
    let stdout = base_refs(&[
      ("refs/heads/feature/login", "*", "1700000002", "0 0", ""),
      ("refs/heads/main", " ", "1700000000", "", ""),
    ]);
    // main is not provably an ancestor, so the default-branch fallback wins
    // and the answer is still reported rather than lost.
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.name, "main");
    assert_eq!(base.confidence, BaseBranchConfidence::DefaultBranch);
  }

  #[test]
  fn returns_none_for_a_root_branch_with_no_ancestors() {
    let stdout = base_refs(&[("refs/heads/main", "*", "1700000000", "0 0", "")]);
    assert_eq!(parse_base_branch(&stdout).unwrap(), None);
  }

  #[test]
  fn returns_none_for_an_empty_repository() {
    assert_eq!(parse_base_branch("").unwrap(), None);
  }

  #[test]
  fn rejects_truncated_base_branch_record() {
    let error = parse_base_branch(&format!("refs/heads/main{}a1b2c3", FIELD_SEP)).unwrap_err();
    assert!(matches!(error, KiltError::Other(_)));
  }

  #[test]
  fn resolves_base_branch_from_real_for_each_ref_output() {
    // Captured verbatim from a real repository (HEAD on `v0.0.1-plan-completed`)
    // so the format string, separators, and `%(symref)` alias are exercised
    // exactly as Git emits them.
    let stdout = base_refs(&[
      ("refs/heads/v0.0.1-plan-completed", "*", "1790512821", "0 0", ""),
      ("refs/remotes/origin/v0.0.1-plan-completed", " ", "1790512821", "0 0", ""),
      ("refs/heads/main", " ", "1790123171", "0 24", ""),
      (
        "refs/remotes/origin/HEAD",
        " ",
        "1790123171",
        "0 24",
        "refs/remotes/origin/main",
      ),
      ("refs/remotes/origin/main", " ", "1790123171", "0 24", ""),
    ]);
    // `%(ahead-behind:HEAD)` of `0 24` means `main` has no commits that HEAD
    // lacks, so its tip is contained in HEAD's history: it is a true ancestor
    // and the local name wins over the `origin/HEAD` alias.
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.name, "main");
    assert_eq!(base.ref_name, "refs/heads/main");
    assert_eq!(base.confidence, BaseBranchConfidence::Ancestor);
  }

  #[test]
  fn a_branch_ahead_of_head_is_not_an_ancestor() {
    // `1 0` means the candidate has a commit HEAD lacks, so it branched off
    // HEAD rather than the other way round and must fall to tier 2.
    let stdout = base_refs(&[
      ("refs/heads/feature/login", "*", "1700000002", "0 0", ""),
      ("refs/heads/main", " ", "1700000003", "1 0", ""),
    ]);
    let base = parse_base_branch(&stdout).unwrap().unwrap();
    assert_eq!(base.confidence, BaseBranchConfidence::DefaultBranch);
  }

  #[test]
  fn parses_ahead_behind_counts() {
    assert_eq!(parse_ahead_behind("2 0"), Some((2, 0)));
    assert_eq!(parse_ahead_behind("0 3"), Some((0, 3)));
    assert_eq!(parse_ahead_behind("0 0"), Some((0, 0)));
    // Empty (unresolvable) and malformed values never count as ancestors.
    assert_eq!(parse_ahead_behind(""), None);
    assert_eq!(parse_ahead_behind("2"), None);
    assert_eq!(parse_ahead_behind("garbage"), None);
  }

  #[test]
  fn normalizes_https_remote() {
    let info = normalize_remote_url("https://github.com/owner/repo.git/").unwrap();
    assert_eq!(info.provider, "github");
    assert_eq!(info.host, "github.com");
    assert_eq!(info.owner_repo.as_deref(), Some("owner/repo"));
    assert_eq!(info.url, "https://github.com/owner/repo.git/");
  }

  #[test]
  fn normalizes_ssh_remote() {
    let info = normalize_remote_url("ssh://git@gitlab.example.com:2222/group/project.git").unwrap();
    assert_eq!(info.provider, "gitlab");
    assert_eq!(info.host, "gitlab.example.com");
    assert_eq!(info.owner_repo.as_deref(), Some("group/project"));
    assert_eq!(info.url, "ssh://git@gitlab.example.com:2222/group/project.git");
  }

  #[test]
  fn normalizes_scp_style_remote() {
    let info = normalize_remote_url("git@github.com:owner/repo.git").unwrap();
    assert_eq!(info.provider, "github");
    assert_eq!(info.host, "github.com");
    assert_eq!(info.owner_repo.as_deref(), Some("owner/repo"));
    assert_eq!(info.url, "git@github.com:owner/repo.git");
  }

  #[test]
  fn redacts_remote_url_credentials() {
    let info = normalize_remote_url("https://user:secret@github.com/owner/repo.git").unwrap();
    assert_eq!(info.url, "https://user:***@github.com/owner/repo.git");
  }

  #[test]
  fn rejects_empty_remote_url() {
    assert!(normalize_remote_url("   ").is_err());
    assert!(normalize_remote_url("not a url").is_err());
  }

  #[test]
  fn unquotes_and_passes_through_paths() {
    assert_eq!(unquote_path("plain.txt"), "plain.txt");
    assert_eq!(unquote_path("\"tab\\there\""), "tab\there");
    assert_eq!(unquote_path("\"caf\\303\\251\""), "café");
  }

  // -- Gap coverage -------------------------------------------------------

  #[test]
  fn parses_unmerged_and_unusual_status_kinds() {
    // An unmerged (`u`) entry is reported ONCE, as a conflict — not pushed
    // into both the staged and unstaged lists, which listed the same path
    // twice and labelled it `modified`.
    let stdout = "u UU N... 100644 100644 100644 100644 4cb29ea38f70d7c61b2a3a25b02e3bdf44905402 7b669d46ea68a544419359f80f92a004363af5e6 51009bcc400dcd7cce6d81f3f5c6b3a325f24033 conflict.txt\n";
    let status = parse_status_v2(stdout).unwrap();
    assert!(status.staged.is_empty(), "a conflict must not appear as staged");
    assert!(status.unstaged.is_empty(), "a conflict must not appear as unstaged");
    assert_eq!(status.conflicts.len(), 1);
    assert_eq!(status.conflicts[0].path, "conflict.txt");
    assert_eq!(status.conflicts[0].kind, "conflicted");
    assert_eq!(status.conflicts[0].conflict, Some(ConflictType::BothModified));

    // Copied and typechange kinds map through `kind_of`. XY order: index
    // char first, worktree char second.
    let stdout = "1 AC a1b2c3 0000000 a1b2c3 a1b2c3 copied.txt\n1 MT a1b2c3 a1b2c3 a1b2c3 a1b2c3 a1b2c3 typed.txt\n";
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.staged[0].kind, "added");
    assert_eq!(status.unstaged[0].kind, "copied");
    assert_eq!(status.staged[1].kind, "modified");
    assert_eq!(status.unstaged[1].kind, "typechange");
    // Ordinary entries carry no conflict type.
    assert_eq!(status.staged[0].conflict, None);
    assert!(status.conflicts.is_empty());
  }

  #[test]
  fn parses_each_unmerged_conflict_type() {
    // The `<XY>` pair distinguishes why a path is unmerged, so the UI can
    // describe the conflict rather than showing a generic marker. `<sub>` is
    // the submodule state (`N...`) and must not be read as the type.
    let cases = [
      ("UU", ConflictType::BothModified),
      ("AA", ConflictType::BothAdded),
      ("DU", ConflictType::DeletedByThem),
      ("UD", ConflictType::DeletedByUs),
      ("AU", ConflictType::AddedByUs),
      ("UA", ConflictType::AddedByThem),
      ("DD", ConflictType::BothDeleted),
      // An unrecognised pair must degrade to a generic conflict rather than
      // being dropped or guessed at.
      ("ZZ", ConflictType::Unmerged),
    ];
    for (xy, expected) in cases {
      let stdout = format!(
        "u {xy} N... 100644 100644 100644 100644 aaa bbb ccc conflict.txt\n"
      );
      let status = parse_status_v2(&stdout).unwrap();
      assert_eq!(status.conflicts.len(), 1, "xy {xy} must yield one conflict");
      assert_eq!(status.conflicts[0].conflict, Some(expected), "xy {xy}");
    }
  }

  #[test]
  fn unmerged_path_with_spaces_stays_one_field() {
    // `splitn(10, ' ')` caps the field count, so a path containing spaces
    // survives intact instead of being torn across the trailing fields.
    let stdout = "u UU N... 100644 100644 100644 100644 aaa bbb ccc my spaced file.txt\n";
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.conflicts.len(), 1);
    assert_eq!(status.conflicts[0].path, "my spaced file.txt");
    assert_eq!(status.conflicts[0].conflict, Some(ConflictType::BothModified));
  }

  #[test]
  fn reports_conflicts_and_ordinary_changes_side_by_side() {
    // A conflicted path must not suppress unrelated staged/unstaged/untracked
    // work, and each still lands in its own list.
    let stdout = concat!(
      "# branch.oid 1111111111111111111111111111111111111111\n",
      "1 M. N... 100644 100644 100644 aaa bbb staged.txt\n",
      "1 .M N... 100644 100644 100644 aaa bbb unstaged.txt\n",
      "? untracked.txt\n",
      "u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.txt\n",
    );
    let status = parse_status_v2(stdout).unwrap();
    assert_eq!(status.conflicts.len(), 1);
    assert_eq!(status.conflicts[0].path, "conflict.txt");
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].path, "staged.txt");
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].path, "unstaged.txt");
    assert_eq!(status.untracked.len(), 1);
    assert_eq!(status.untracked[0].path, "untracked.txt");
  }

  #[test]
  fn rejects_truncated_unmerged_entry() {
    let error = parse_status_v2("u UU N... 100644 100644\n").unwrap_err();
    assert!(matches!(error, KiltError::Other(_)));
  }

  #[test]
  fn detects_no_operation_in_a_clean_repository() {
    let directory = tempfile::tempdir().expect("temp dir");
    std::process::Command::new("git")
      .args(["init", "--initial-branch=main"])
      .current_dir(directory.path())
      .output()
      .expect("git init");
    let path = directory.path().to_string_lossy().into_owned();
    assert_eq!(detect_operation_in_progress(&path), None);
  }

  #[test]
  fn each_operation_marker_maps_to_its_own_abort_command() {
    // The wrong `--abort` fails, so each operation must be distinguishable.
    assert_eq!(OperationInProgress::Merge.abort_args(), &["merge", "--abort"]);
    assert_eq!(OperationInProgress::Rebase.abort_args(), &["rebase", "--abort"]);
    assert_eq!(
      OperationInProgress::RebaseInteractive.abort_args(),
      &["rebase", "--abort"]
    );
    assert_eq!(
      OperationInProgress::CherryPick.abort_args(),
      &["cherry-pick", "--abort"]
    );
    assert_eq!(OperationInProgress::Revert.abort_args(), &["revert", "--abort"]);
  }

  #[test]
  fn detects_a_marker_file_in_the_git_directory() {
    let directory = tempfile::tempdir().expect("temp dir");
    let git_dir = directory.path().join(".git");
    std::fs::create_dir_all(&git_dir).expect("create .git");
    let path = directory.path().to_string_lossy().into_owned();
    assert_eq!(detect_operation_in_progress(&path), None);

    // `MERGE_HEAD` is a file…
    std::fs::write(git_dir.join("MERGE_HEAD"), "deadbeef\n").expect("write MERGE_HEAD");
    assert_eq!(
      detect_operation_in_progress(&path),
      Some(OperationInProgress::Merge)
    );

    // …while a rebase is marked by a *directory*.
    std::fs::remove_file(git_dir.join("MERGE_HEAD")).expect("remove MERGE_HEAD");
    std::fs::create_dir_all(git_dir.join("rebase-merge")).expect("create rebase-merge");
    assert_eq!(
      detect_operation_in_progress(&path),
      Some(OperationInProgress::Rebase)
    );

    std::fs::remove_dir_all(git_dir.join("rebase-merge")).expect("remove rebase-merge");
    std::fs::create_dir_all(git_dir.join("rebase-apply")).expect("create rebase-apply");
    assert_eq!(
      detect_operation_in_progress(&path),
      Some(OperationInProgress::RebaseInteractive)
    );
  }

  #[test]
  fn merge_marker_wins_when_several_are_present() {
    // A merge is the operation this feature exists for, so it takes priority
    // rather than being shadowed by a leftover rebase directory.
    let directory = tempfile::tempdir().expect("temp dir");
    let git_dir = directory.path().join(".git");
    std::fs::create_dir_all(git_dir.join("rebase-merge")).expect("create rebase-merge");
    std::fs::write(git_dir.join("MERGE_HEAD"), "deadbeef\n").expect("write MERGE_HEAD");
    let path = directory.path().to_string_lossy().into_owned();
    assert_eq!(
      detect_operation_in_progress(&path),
      Some(OperationInProgress::Merge)
    );
  }

  #[test]
  fn labels_name_the_operation_the_user_must_act_on() {
    assert_eq!(OperationInProgress::Merge.label(), "Merge in progress");
    assert_eq!(OperationInProgress::Rebase.label(), "Rebase in progress");
    assert_eq!(
      OperationInProgress::CherryPick.label(),
      "Cherry-pick in progress"
    );
  }

  #[test]
  fn classifies_ahead_behind_target_relationships() {
    // `%(ahead-behind:HEAD)` measures the ref as the LEFT side, so `ahead`
    // counts commits the ref has that HEAD lacks, and `behind` counts commits
    // HEAD has that the ref lacks.
    //
    // An ancestor is ahead by exactly zero — `0 24` is still an ancestor, 24
    // commits back. Classifying it any other way would report a merge that
    // fast-forwards as one that creates a merge commit.
    let ancestor = parse_ahead_behind_target("0 24\n").unwrap();
    assert_eq!(ancestor.ahead, 0);
    assert_eq!(ancestor.behind, 24);
    assert_eq!(ancestor.relation, AheadBehindRelation::Ancestor);
    assert!(!ancestor.is_fast_forward);

    // The same commit: neither ahead nor behind, so nothing to integrate.
    let identical = parse_ahead_behind_target("0 0\n").unwrap();
    assert_eq!(identical.relation, AheadBehindRelation::Ancestor);
    assert!(!identical.is_fast_forward);

    // HEAD is an ancestor of the ref, so merging it into HEAD fast-forwards.
    let fast_forward = parse_ahead_behind_target("5 0\n").unwrap();
    assert_eq!(fast_forward.relation, AheadBehindRelation::Descendant);
    assert!(fast_forward.is_fast_forward);

    // Diverged: both sides moved. This is the merge that needs a real commit.
    let diverged = parse_ahead_behind_target("12 3\n").unwrap();
    assert_eq!(diverged.ahead, 12);
    assert_eq!(diverged.behind, 3);
    assert_eq!(diverged.relation, AheadBehindRelation::Diverged);
    assert!(!diverged.is_fast_forward);
  }

  #[test]
  fn treats_unresolvable_ahead_behind_target_as_an_error() {
    // An empty value means Git could not resolve the commit graph (unborn
    // HEAD, shallow clone). Reporting 0/0 here would claim the branches are
    // in sync when nothing was actually compared.
    let error = parse_ahead_behind_target("\n").unwrap_err();
    assert!(matches!(error, KiltError::Other(_)));
    assert!(parse_ahead_behind_target("2\n").is_err());
    assert!(parse_ahead_behind_target("garbage\n").is_err());
  }

  #[test]
  fn parses_ahead_behind_target_from_real_for_each_ref_output() {
    // Real `%(ahead-behind:HEAD)%1f%(objectname:short)` output. Only the count
    // field is read; the hash field is present to keep the atoms separated.
    let dto = parse_ahead_behind_target("12 3\u{1f}9ae5031\n").unwrap();
    assert_eq!(dto.ahead, 12);
    assert_eq!(dto.behind, 3);
    assert_eq!(dto.relation, AheadBehindRelation::Diverged);
  }

  #[test]
  fn parses_track_gone_and_garbage_as_zero() {
    let stdout = [
      ["refs/heads/main", "a1b2c3", "*", "origin/main", "gone"].join(FIELD_SEP_STR),
      ["refs/heads/other", "d4e5f6", " ", "", "garbage track"].join(FIELD_SEP_STR),
    ]
    .map(|mut line| { line.push_str(RECORD_SEP_STR); line })
    .join("\n");
    let branches = parse_branches(&stdout).unwrap();
    assert_eq!(branches[0].ahead, 0);
    assert_eq!(branches[0].behind, 0);
    assert_eq!(branches[1].ahead, 0);
    assert_eq!(branches[1].behind, 0);
  }

  #[test]
  fn rejects_truncated_branch_record() {
    let error = parse_branches(&format!("refs/heads/main{}a1b2c3", FIELD_SEP)).unwrap_err();
    assert!(matches!(error, KiltError::Other(_)));
  }

  #[test]
  fn userinfo_only_https_remote_extracts_host_without_credentials() {
    let info = normalize_remote_url("https://ghp_abcdef123@github.com/owner/repo.git").unwrap();
    assert_eq!(info.host, "github.com");
    assert_eq!(info.owner_repo.as_deref(), Some("owner/repo"));
    assert!(!info.url.contains("ghp_abcdef123"));
  }

  #[test]
  fn remote_url_with_query_is_parsed() {
    let info = normalize_remote_url("https://github.com/owner/repo.git?foo=bar").unwrap();
    assert_eq!(info.host, "github.com");
    assert_eq!(info.owner_repo.as_deref(), Some("owner/repo"));
  }
}
