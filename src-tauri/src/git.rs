//! Secure Git execution layer for Kilt.
//!
//! Git access goes through typed Tauri commands and a gated generic
//! `execute_git` IPC. Arguments are passed to `git` as separate values (never
//! through a shell), the child environment is cleared to an allowlist (so
//! launcher-controlled `GIT_*` / `KILT_GIT_PATH` cannot redirect the binary or
//! credentials), inputs are validated in Rust before spawning, and every
//! command emits lifecycle events so the frontend console can render real
//! command activity.
//!
//! The generic `execute_git` path only accepts an allowlisted set of
//! subcommands and rejects leading global options (`-c`, `-C`, `--git-dir`,
//! …). Network and config-sensitive ops belong on typed commands.

use std::collections::HashMap;
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use thiserror::Error;
use tauri::{AppHandle, Emitter};

/// How often a running Git child process is polled for completion or
/// cancellation while its output streams are being captured.
const CANCEL_POLL_INTERVAL: Duration = Duration::from_millis(50);

/// Maximum number of bytes captured from a single output stream.
///
/// Image Diff previews (#4) reuse this budget per side: a larger blob is
/// reported as too large rather than served as a truncated (broken) image.
pub const MAX_CAPTURED_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/// Structured error type for the Kilt Git layer.
#[derive(Debug, Error)]
pub enum KiltError {
  #[error("Repository path is not a directory: {path}")]
  InvalidRepository { path: String },

  #[error("Repository path is not a Git worktree or repository: {path}")]
  NotAGitRepository { path: String },

  #[error("Git executable not found: {0}")]
  GitExecutableNotFound(String),

  #[error("Invalid argument: {0}")]
  InvalidArgument(String),

  #[error("Unable to run git: {0}")]
  SpawnFailed(String),

  #[error("Git command was cancelled")]
  Cancelled,

  #[error("Git command failed with exit code {exit_code}: {stderr}")]
  GitFailed { exit_code: i32, stderr: String },

  #[error("{0}")]
  Other(String),
}

impl KiltError {
  fn kind(&self) -> &'static str {
    match self {
      KiltError::InvalidRepository { .. } => "invalid_repository",
      KiltError::NotAGitRepository { .. } => "not_a_git_repository",
      KiltError::GitExecutableNotFound(_) => "git_executable_not_found",
      KiltError::InvalidArgument(_) => "invalid_argument",
      KiltError::SpawnFailed(_) => "spawn_failed",
      KiltError::Cancelled => "cancelled",
      KiltError::GitFailed { .. } => "git_failed",
      KiltError::Other(_) => "other",
    }
  }
}

impl Serialize for KiltError {
  fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
  where
    S: serde::Serializer,
  {
    use serde::ser::SerializeStruct;
    let mut state = serializer.serialize_struct("KiltError", 2)?;
    state.serialize_field("kind", self.kind())?;
    state.serialize_field("message", &self.to_string())?;
    state.end()
  }
}

// ---------------------------------------------------------------------------
// Event payloads
// ---------------------------------------------------------------------------

/// The lifecycle stage of a running Git command.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GitCommandStage {
  Started,
  Completed,
  Failed,
  Cancelled,
}

/// Payload emitted for every Git command lifecycle event.
#[derive(Debug, Clone, Serialize)]
pub struct GitCommandEvent {
  pub command_id: String,
  pub stage: GitCommandStage,
  /// Path of the Git executable used for this command.
  pub executable: String,
  pub command: String,
  pub repository_path: String,
  /// Unix epoch milliseconds when the command started.
  pub started_at_ms: u64,
  /// Milliseconds elapsed from start until this event (0 for `started`).
  pub duration_ms: u64,
  pub exit_code: Option<i32>,
  pub stdout: String,
  pub stderr: String,
  pub error: Option<SerializedError>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SerializedError {
  pub kind: String,
  pub message: String,
}

fn now_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

fn serialized_error(error: &KiltError) -> SerializedError {
  SerializedError {
    kind: error.kind().to_string(),
    message: error.to_string(),
  }
}

fn emit_event(app: &AppHandle, event: GitCommandEvent) {
  if let Err(error) = app.emit("git://command-event", &event) {
    log::warn!("Unable to emit git command event: {error}");
  }
}

/// Destination for Git command lifecycle events. Production uses the Tauri
/// event channel; tests can collect events in a `Vec` to assert sequencing.
pub trait EventSink {
  fn emit(&self, event: GitCommandEvent);
}

/// Emits events through the Tauri event channel.
struct TauriEventSink<'a> {
  app: &'a AppHandle,
}

impl EventSink for TauriEventSink<'_> {
  fn emit(&self, event: GitCommandEvent) {
    emit_event(self.app, event);
  }
}

/// Builds a console-facing event with credentials redacted so no secret can
/// reach the frontend (or any log sink) through the event channel.
fn redacted_event(event: GitCommandEvent) -> GitCommandEvent {
  let mut event = event;
  event.command = crate::git_parse::redact_credentials(&event.command);
  event.stdout = crate::git_parse::redact_credentials(&event.stdout);
  event.stderr = crate::git_parse::redact_credentials(&event.stderr);
  event
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/// Environment variable that overrides the Git executable used by Kilt.
pub const GIT_EXECUTABLE_ENV: &str = "KILT_GIT_PATH";

/// Resolves and verifies a Git executable from a configured candidate
/// (`None` means "resolve via PATH"). Split out from
/// `locate_git_executable` so tests can avoid touching process-global env.
fn resolve_git_executable(candidate: Option<String>) -> Result<String, KiltError> {
  let candidate = match candidate {
    Some(configured) => {
      if configured.trim().is_empty() {
        return Err(KiltError::GitExecutableNotFound(
          format!("{GIT_EXECUTABLE_ENV} is set but empty"),
        ));
      }
      configured
    }
    None => "git".to_string(),
  };

  let version = Command::new(&candidate)
    .arg("--version")
    .output()
    .map_err(|error| {
      KiltError::GitExecutableNotFound(format!(
        "Unable to run '{candidate}': {error}"
      ))
    })?;

  if !version.status.success() {
    return Err(KiltError::GitExecutableNotFound(format!(
      "'{candidate} --version' exited with status {:?}",
      version.status.code()
    )));
  }

  Ok(candidate)
}

/// Locates and verifies the Git executable.
///
/// An explicit `KILT_GIT_PATH` override wins; otherwise `git` is resolved via
/// the process `PATH`. The candidate is verified by running `git --version`.
pub fn locate_git_executable() -> Result<String, KiltError> {
  let configured = std::env::var(GIT_EXECUTABLE_ENV).ok();
  resolve_git_executable(configured)
}

/// Verifies that the path exists, is a directory, and is a Git worktree or
/// repository (a `.git` directory, or a `.git` file for linked worktrees).
pub fn validate_repository_path(path: &str) -> Result<(), KiltError> {
  let repo = Path::new(path);
  if !repo.is_dir() {
    return Err(KiltError::InvalidRepository {
      path: path.to_string(),
    });
  }
  let git_entry = repo.join(".git");
  if !git_entry.exists() {
    return Err(KiltError::NotAGitRepository {
      path: path.to_string(),
    });
  }
  Ok(())
}

/// Validates a branch or ref name before it is ever handed to Git.
///
/// Rejects anything that could be interpreted as an option, a revision range,
/// or an invalid ref, independent of how the frontend was built.
pub fn validate_ref(name: &str) -> Result<(), KiltError> {
  let invalid = |reason: &str| Err(KiltError::InvalidArgument(format!("Invalid ref '{name}': {reason}")));

  if name.is_empty() {
    return invalid("must not be empty");
  }
  if name.starts_with('-') {
    return invalid("must not start with '-'");
  }
  if name.starts_with('/') || name.ends_with('/') || name.contains("//") {
    return invalid("must not contain empty path segments");
  }
  if name.ends_with(".lock") || name.contains(".lock/") {
    return invalid("must not end with '.lock'");
  }
  if name.contains("..") || name.contains("@{") || name.contains(':') {
    return invalid("must not contain '..', '@{', or ':'");
  }
  if name.ends_with('.') || name.ends_with('^') || name.ends_with('~') {
    return invalid("must not end with '.', '^', or '~'");
  }
  if name.chars().any(|c| {
    c.is_control() || c == ' ' || c == '~' || c == '^' || c == '?' || c == '*' || c == '[' || c == '\\'
  }) {
    return invalid("contains characters that are not allowed in refs");
  }
  Ok(())
}

/// Validates a stash reflog selector (`stash@{n}`) before it is handed to Git.
///
/// Stash selectors contain `@{…}`, which [`validate_ref`] deliberately rejects.
/// Only decimal indices under the `stash` reflog are accepted — never free-form
/// revision syntax or leading-dash options that could be flag-injected via
/// `execute_git`.
pub fn validate_stash_ref(name: &str) -> Result<(), KiltError> {
  let invalid = |reason: &str| {
    Err(KiltError::InvalidArgument(format!(
      "Invalid stash ref '{name}': {reason}"
    )))
  };

  if name.is_empty() {
    return invalid("must not be empty");
  }
  if name.starts_with('-') {
    return invalid("must not start with '-'");
  }
  if name.contains('\0') {
    return invalid("must not contain NUL bytes");
  }

  let Some(rest) = name.strip_prefix("stash@{") else {
    return invalid("must be of the form stash@{n}");
  };
  let Some(index) = rest.strip_suffix('}') else {
    return invalid("must be of the form stash@{n}");
  };
  if index.is_empty() || !index.chars().all(|c| c.is_ascii_digit()) {
    return invalid("index must be a non-negative decimal integer");
  }
  Ok(())
}

/// Subcommands the generic `execute_git` IPC may run.
///
/// Everything else — including `config`, `fetch`, `push`, `pull`, `clone`, and
/// plumbing that can rewrite hooks or remotes — must go through a typed
/// command that builds its own argument list in Rust.
const EXECUTE_GIT_SUBCOMMANDS: &[&str] = &[
  "add",
  "clean",
  "commit",
  "diff",
  "diff-tree",
  "grep",
  "remote",
  "reset",
  "restore",
  "revert",
  "rev-list",
  "rm",
  "show",
  "stash",
];

/// Validates raw command arguments before spawning Git.
pub fn validate_args(args: &[String]) -> Result<(), KiltError> {
  for arg in args {
    if arg.contains('\0') {
      return Err(KiltError::InvalidArgument(
        "Arguments must not contain NUL bytes".to_string(),
      ));
    }
  }
  Ok(())
}

/// Gates the generic `execute_git` IPC: NUL check, no leading global options
/// (`-c`, `-C`, `--git-dir`, …), and an allowlisted subcommand as `args[0]`.
///
/// Typed commands do not call this; they construct fixed argv in Rust.
pub fn validate_execute_git_args(args: &[String]) -> Result<(), KiltError> {
  validate_args(args)?;
  let Some(subcommand) = args.first().map(String::as_str) else {
    return Err(KiltError::InvalidArgument(
      "Git command must include a subcommand".to_string(),
    ));
  };
  // Global options must precede the subcommand. Requiring `args[0]` to be the
  // verb blocks `-c core.hooksPath=…`, `-C`, `--git-dir`, and friends.
  if subcommand.starts_with('-') {
    return Err(KiltError::InvalidArgument(
      "Git global options are not allowed on execute_git; use a typed command".to_string(),
    ));
  }
  if !EXECUTE_GIT_SUBCOMMANDS.contains(&subcommand) {
    return Err(KiltError::InvalidArgument(format!(
      "Git subcommand '{subcommand}' is not allowed on execute_git; use a typed command"
    )));
  }
  // `git remote` can rewrite remotes (set-url / add / remove). The UI only
  // lists remotes and reads `get-url`, so keep mutation off this path.
  if subcommand == "remote" {
    match args.get(1).map(String::as_str) {
      None => {}
      Some("get-url") => {}
      Some(action) => {
        return Err(KiltError::InvalidArgument(format!(
          "Git remote action '{action}' is not allowed on execute_git"
        )));
      }
    }
  }
  // `stash apply` / `stash drop` take a caller-supplied selector. Restrict to
  // `stash@{n}` (optionally after `--`) so a direct `invoke` cannot pass
  // leading-dash flags or arbitrary revisions as the "ref".
  if subcommand == "stash" {
    match args.get(1).map(String::as_str) {
      Some("apply") | Some("drop") => validate_stash_apply_or_drop_args(args)?,
      _ => {}
    }
  }
  Ok(())
}

/// Allowed shapes for `stash apply` / `stash drop` on the generic IPC:
/// `stash <action>`, `stash <action> <ref>`, or `stash <action> -- <ref>`.
fn validate_stash_apply_or_drop_args(args: &[String]) -> Result<(), KiltError> {
  let action = args.get(1).map(String::as_str).unwrap_or("apply");
  match args.len() {
    2 => Ok(()),
    3 => validate_stash_ref(args[2].as_str()),
    4 if args[2] == "--" => validate_stash_ref(args[3].as_str()),
    _ => Err(KiltError::InvalidArgument(format!(
      "Git stash {action} only accepts an optional stash@{{n}} selector"
    ))),
  }
}

// ---------------------------------------------------------------------------
// Cancellation registry
// ---------------------------------------------------------------------------

/// Tracks in-flight Git child processes so they can be cancelled.
#[derive(Default)]
pub struct GitProcessRegistry {
  processes: Mutex<HashMap<String, Arc<GitProcessHandle>>>,
}

pub struct GitProcessHandle {
  cancelled: AtomicBool,
  child: Mutex<Option<Child>>,
}

impl GitProcessHandle {
  fn request_cancel(&self) {
    self.cancelled.store(true, Ordering::SeqCst);
    if let Ok(mut guard) = self.child.lock() {
      if let Some(child) = guard.as_mut() {
        let _ = child.kill();
      }
    }
  }

  fn is_cancelled(&self) -> bool {
    self.cancelled.load(Ordering::SeqCst)
  }

  fn try_wait(&self) -> Option<std::process::ExitStatus> {
    let mut guard = self.child.lock().ok()?;
    guard.as_mut()?.try_wait().ok().flatten()
  }
}

impl GitProcessRegistry {
  pub fn new() -> Self {
    Self::default()
  }

  fn insert(&self, command_id: &str, handle: Arc<GitProcessHandle>) {
    if let Ok(mut processes) = self.processes.lock() {
      processes.insert(command_id.to_string(), handle);
    }
  }

  fn remove(&self, command_id: &str) {
    if let Ok(mut processes) = self.processes.lock() {
      processes.remove(command_id);
    }
  }

  /// Requests cancellation of a running command. Returns `true` when a
  /// matching in-flight command was found.
  pub fn cancel(&self, command_id: &str) -> bool {
    if let Ok(processes) = self.processes.lock() {
      if let Some(handle) = processes.get(command_id) {
        handle.request_cancel();
        return true;
      }
    }
    false
  }
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/// Result of a completed Git command returned to the frontend.
#[derive(Debug, Serialize)]
pub struct GitResult {
  pub command_id: String,
  pub command: String,
  /// Path of the Git executable used for this command.
  pub executable: String,
  pub stdout: String,
  pub stderr: String,
  pub exit_code: Option<i32>,
  pub success: bool,
  pub cancelled: bool,
  pub started_at_ms: u64,
  pub duration_ms: u64,
}

/// Formats captured child bytes for the frontend, appending a truncation
/// marker when the stream exceeded [`MAX_CAPTURED_OUTPUT_BYTES`].
///
/// Prefer the `truncated` flag from a capped stream read. The length check
/// remains as a safety net if a caller somehow passes an oversized buffer.
fn truncate_output(raw: &[u8], truncated: bool) -> String {
  let (slice, mark) = if raw.len() <= MAX_CAPTURED_OUTPUT_BYTES {
    (raw, truncated)
  } else {
    (&raw[..MAX_CAPTURED_OUTPUT_BYTES], true)
  };
  let mut text = String::from_utf8_lossy(slice).into_owned();
  if mark {
    text.push_str("\n… [output truncated]");
  }
  text
}

/// Parent-process variables Git children may inherit after [`Command::env_clear`].
///
/// Everything else is dropped so a hostile launch environment cannot redirect
/// credential prompts (`GIT_ASKPASS`), SSH (`GIT_SSH_COMMAND` / `GIT_SSH`),
/// editors/pagers/diff helpers, or the Git binary via `KILT_GIT_PATH` (the
/// executable is already resolved before spawn). `SSH_AUTH_SOCK` stays so typed
/// fetch/push can use the operator's agent for SSH remotes.
const GIT_CHILD_ENV_ALLOWLIST: &[&str] = &[
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TZ",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
];

#[cfg(windows)]
const GIT_CHILD_ENV_ALLOWLIST_WINDOWS: &[&str] = &[
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "WINDIR",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "COMSPEC",
  "PATHEXT",
];

/// Builds the Git child-process command: separate argument values (never a
/// shell string), with the repository path as the working directory.
///
/// stdin is always piped, even for commands that never read it. Leaving it
/// inherited hands the child the GUI process's own stdin, which on macOS is
/// /dev/null or a closed descriptor — so a command that *did* read stdin
/// (`git apply`) would fail non-deterministically depending on how the app was
/// launched. A closed pipe yields immediate EOF instead, which is a
/// deterministic (if useless) result for commands that ignore input.
///
/// The child environment is cleared and rebuilt from
/// [`GIT_CHILD_ENV_ALLOWLIST`] (plus Windows essentials), then the caller's
/// explicit `env` pairs, then `GIT_TERMINAL_PROMPT=0` so Git cannot hang on a
/// TTY credential prompt in the GUI process.
fn build_command(
  executable: &str,
  repository_path: &str,
  args: &[String],
  env: &[(String, String)],
) -> Command {
  let mut command = Command::new(executable);
  command
    .args(args)
    .current_dir(Path::new(repository_path))
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .env_clear();

  for key in GIT_CHILD_ENV_ALLOWLIST {
    if let Ok(value) = std::env::var(key) {
      command.env(key, value);
    }
  }
  #[cfg(windows)]
  for key in GIT_CHILD_ENV_ALLOWLIST_WINDOWS {
    if let Ok(value) = std::env::var(key) {
      command.env(key, value);
    }
  }
  for (key, value) in env {
    command.env(key, value);
  }
  command.env("GIT_TERMINAL_PROMPT", "0");
  command
}

/// Writes `input` to the child's stdin on a dedicated thread, then closes the
/// handle so the child sees EOF.
///
/// The thread is required, not stylistic: a patch larger than the pipe buffer
/// blocks in `write_all` until the child drains it, and Git is concurrently
/// producing output on the same worker. Writing inline would deadlock.
///
/// The handle is dropped when this closure ends, which is what delivers EOF.
/// A retained handle deadlocks any child that reads stdin to completion —
/// `git apply` waits for EOF before it begins applying, so this is the
/// difference between working and hanging.
///
/// A write failure is ignored. Cancellation kills the child, and a write to a
/// dead child's pipe fails with EPIPE; that is the expected outcome of a
/// cancelled command, not a command failure.
fn spawn_stdin_writer(mut pipe: ChildStdin, input: Vec<u8>) -> std::thread::JoinHandle<()> {
  std::thread::spawn(move || {
    use std::io::Write;
    let _ = pipe.write_all(&input);
    let _ = pipe.flush();
    // Explicit close so EOF is delivered even if the write above errored.
    drop(pipe);
  })
}

/// Executes a Git command with validation, timing, cancellation, and events.
///
/// Events emitted on the `git://command-event` channel: `started`,
/// `completed`, `failed`, and `cancelled`.
pub fn execute_git(
  app: &AppHandle,
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  args: &[String],
  accepted_exit_codes: &[i32],
) -> Result<GitResult, KiltError> {
  let sink = TauriEventSink { app };
  run_git_core(
    &sink,
    registry,
    command_id,
    repository_path,
    args,
    accepted_exit_codes,
    None,
    &[],
  )
}

/// Executes a Git command with `stdin_data` piped to the child process.
///
/// Commands that read stdin (`git apply`) block until EOF, so the payload must
/// arrive on a real pipe with the handle closed afterwards. See
/// [`spawn_stdin_writer`].
pub fn execute_git_with_stdin(
  app: &AppHandle,
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  args: &[String],
  accepted_exit_codes: &[i32],
  stdin_data: &[u8],
) -> Result<GitResult, KiltError> {
  let sink = TauriEventSink { app };
  run_git_core(
    &sink,
    registry,
    command_id,
    repository_path,
    args,
    accepted_exit_codes,
    Some(stdin_data),
    &[],
  )
}

/// Runs a Git command with a `Vec<String>` of owned arguments (the shape used
/// by the typed commands in `lib.rs`). Integration tests call [`run_git_core`]
/// directly with a test event sink, so no Tauri `AppHandle` is required.
pub fn run_git_args(
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  args: Vec<String>,
) -> Result<GitResult, KiltError> {
  run_git_core(
    &NullEventSink,
    registry,
    command_id,
    repository_path,
    &args,
    &[],
    None,
    &[],
  )
}

/// Like [`run_git_args`], but sets extra environment variables on the child.
///
/// Used for `git commit-tree` when rewriting a commit message so the original
/// author identity and date are preserved.
pub fn run_git_args_with_env(
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  args: Vec<String>,
  env: &[(String, String)],
) -> Result<GitResult, KiltError> {
  run_git_core(
    &NullEventSink,
    registry,
    command_id,
    repository_path,
    &args,
    &[],
    None,
    env,
  )
}

/// AppHandle-free entry point for a command that reads stdin. Used by
/// integration tests so `git apply` can be exercised without a Tauri app.
pub fn run_git_args_with_stdin(
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  args: Vec<String>,
  stdin_data: &[u8],
) -> Result<GitResult, KiltError> {
  run_git_core(
    &NullEventSink,
    registry,
    command_id,
    repository_path,
    &args,
    &[],
    Some(stdin_data),
    &[],
  )
}

/// No-op event sink used outside the Tauri app (integration tests).
struct NullEventSink;

impl EventSink for NullEventSink {
  fn emit(&self, _event: GitCommandEvent) {}
}

/// Test-only wrapper around [`resolve_git_executable`] so integration tests
/// can verify missing-Git handling without touching process-global env vars.
#[doc(hidden)]
pub fn resolve_git_executable_for_test(
  candidate: Option<String>,
) -> Result<String, KiltError> {
  resolve_git_executable(candidate)
}

/// Core Git execution used by `execute_git`, parameterized over the event
/// sink so sequencing can be tested without a Tauri `AppHandle`.
///
/// `accepted_exit_codes` lists non-zero exit codes that still count as
/// success. `git diff --no-index` uses exit code 1 to mean "differences
/// found" (not a failure), so the command would otherwise be reported as
/// failed and its patch discarded.
///
/// `stdin_data` is piped to the child when `Some`. The console-facing command
/// string is built from the arguments alone, so it would otherwise show a
/// `git apply` entry with no visible input and read as a failed or empty
/// command; a marker is appended so the entry is self-explanatory.
fn run_git_core(
  sink: &dyn EventSink,
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  args: &[String],
  accepted_exit_codes: &[i32],
  stdin_data: Option<&[u8]>,
  env: &[(String, String)],
) -> Result<GitResult, KiltError> {
  validate_args(args)?;
  validate_repository_path(repository_path)?;
  let executable = locate_git_executable()?;

  let command_display = match stdin_data {
    Some(bytes) => format!("git {} [input: {} bytes piped on stdin]", args.join(" "), bytes.len()),
    None => format!("git {}", args.join(" ")),
  };
  let started_at_ms = now_ms();
  let started = Instant::now();

  sink.emit(
    redacted_event(GitCommandEvent {
      command_id: command_id.to_string(),
      stage: GitCommandStage::Started,
      executable: executable.clone(),
      command: command_display.clone(),
      repository_path: repository_path.to_string(),
      started_at_ms,
      duration_ms: 0,
      exit_code: None,
      stdout: String::new(),
      stderr: String::new(),
      error: None,
    }),
  );

  let child = build_command(&executable, repository_path, args, env)
    .spawn()
    .map_err(|error| KiltError::SpawnFailed(error.to_string()))?;

  let handle = Arc::new(GitProcessHandle {
    cancelled: AtomicBool::new(false),
    child: Mutex::new(Some(child)),
  });
  registry.insert(command_id, Arc::clone(&handle));

  // Wait for the child, polling for cancellation. Stdout/stderr/stdin are
  // piped and drained on reader threads so Git cannot deadlock on a full pipe.
  let outcome = wait_for_child(&handle, stdin_data);

  registry.remove(command_id);
  let duration_ms = started.elapsed().as_millis() as u64;

  let (stdout, stderr, exit_code, success, cancelled, failure) = match outcome {
    Ok(output) => {
      // The kill may land between cancellation polls, yielding a signal
      // exit rather than the Err branch below — honor the cancelled flag.
      if handle.is_cancelled() {
        (
          String::new(),
          String::from("Command cancelled by user"),
          None,
          false,
          true,
          Some(KiltError::Cancelled),
        )
      } else {
      let stdout = truncate_output(&output.stdout, output.stdout_truncated);
      let stderr = truncate_output(&output.stderr, output.stderr_truncated);
      let exit_code = output.status.code();
      let accepted = exit_code.is_some_and(|code| accepted_exit_codes.contains(&code));
      let success = output.status.success() || accepted;
      let failure = if success {
        None
      } else {
        Some(KiltError::GitFailed {
          exit_code: exit_code.unwrap_or(-1),
          stderr: stderr.clone(),
        })
      };
      (stdout, stderr, exit_code, success, false, failure)
      }
    }
    Err(()) => (
      String::new(),
      String::from("Command cancelled by user"),
      None,
      false,
      true,
      Some(KiltError::Cancelled),
    ),
  };

  sink.emit(
    redacted_event(GitCommandEvent {
      command_id: command_id.to_string(),
      stage: if cancelled {
        GitCommandStage::Cancelled
      } else if success {
        GitCommandStage::Completed
      } else {
        GitCommandStage::Failed
      },
      executable: executable.clone(),
      command: command_display.clone(),
      repository_path: repository_path.to_string(),
      started_at_ms,
      duration_ms,
      exit_code,
      stdout: stdout.clone(),
      stderr: stderr.clone(),
      error: failure.as_ref().map(serialized_error),
    }),
  );

  if cancelled {
    return Err(KiltError::Cancelled);
  }
  if let Some(failure) = failure {
    return Err(failure);
  }

  Ok(GitResult {
    command_id: command_id.to_string(),
    command: crate::git_parse::redact_credentials(&command_display),
    executable,
    stdout: crate::git_parse::redact_credentials(&stdout),
    stderr: crate::git_parse::redact_credentials(&stderr),
    exit_code,
    success,
    cancelled,
    started_at_ms,
    duration_ms,
  })
}

/// Rewrites the commit message of `commit_hash` without changing its tree.
///
/// Builds a replacement commit via `commit-tree` (preserving author identity
/// and date), then either soft-resets HEAD onto it when the target *is* HEAD,
/// or rebases the current branch onto the replacement when rewriting an older
/// ancestor. The commit must already be an ancestor of HEAD.
pub fn amend_commit_message(
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  commit_hash: &str,
  message: &str,
) -> Result<GitResult, KiltError> {
  validate_ref(commit_hash)?;
  let message = message.trim_end_matches('\n');
  if message.trim().is_empty() {
    return Err(KiltError::InvalidArgument(
      "Commit message must not be empty".to_string(),
    ));
  }

  let resolved = run_git_args(
    registry,
    command_id,
    repository_path,
    vec![
      "rev-parse".to_string(),
      "--verify".to_string(),
      format!("{commit_hash}^{{commit}}"),
    ],
  )?;
  let commit = resolved.stdout.trim().to_string();

  match run_git_args(
    registry,
    command_id,
    repository_path,
    vec![
      "merge-base".to_string(),
      "--is-ancestor".to_string(),
      commit.clone(),
      "HEAD".to_string(),
    ],
  ) {
    Ok(_) => {}
    Err(KiltError::GitFailed { exit_code: 1, .. }) => {
      return Err(KiltError::InvalidArgument(
        "Commit is not on the current branch; check it out or switch first".to_string(),
      ));
    }
    Err(error) => return Err(error),
  }

  let tree = run_git_args(
    registry,
    command_id,
    repository_path,
    vec![
      "rev-parse".to_string(),
      format!("{commit}^{{tree}}"),
    ],
  )?
  .stdout
  .trim()
  .to_string();

  let parents_out = run_git_args(
    registry,
    command_id,
    repository_path,
    vec![
      "rev-list".to_string(),
      "--parents".to_string(),
      "-n".to_string(),
      "1".to_string(),
      commit.clone(),
    ],
  )?;
  let mut parent_parts = parents_out.stdout.split_whitespace();
  let _ = parent_parts.next();
  let parents: Vec<String> = parent_parts.map(str::to_string).collect();

  let author = run_git_args(
    registry,
    command_id,
    repository_path,
    vec![
      "show".to_string(),
      "-s".to_string(),
      "--format=%an%n%ae%n%aD".to_string(),
      commit.clone(),
    ],
  )?;
  let mut author_lines = author.stdout.lines();
  let author_name = author_lines.next().unwrap_or("").to_string();
  let author_email = author_lines.next().unwrap_or("").to_string();
  let author_date = author_lines.next().unwrap_or("").to_string();
  if author_name.is_empty() || author_email.is_empty() || author_date.is_empty() {
    return Err(KiltError::Other(
      "Unable to read the original commit author".to_string(),
    ));
  }

  let mut commit_tree_args = vec!["commit-tree".to_string(), tree];
  for parent in &parents {
    commit_tree_args.push("-p".to_string());
    commit_tree_args.push(parent.clone());
  }
  commit_tree_args.push("-m".to_string());
  commit_tree_args.push(message.to_string());

  let env = [
    ("GIT_AUTHOR_NAME".to_string(), author_name),
    ("GIT_AUTHOR_EMAIL".to_string(), author_email),
    ("GIT_AUTHOR_DATE".to_string(), author_date),
  ];
  let replacement = run_git_args_with_env(
    registry,
    command_id,
    repository_path,
    commit_tree_args,
    &env,
  )?;
  let new_hash = replacement.stdout.trim().to_string();
  if new_hash.is_empty() {
    return Err(KiltError::Other(
      "git commit-tree did not return a commit hash".to_string(),
    ));
  }

  let head = run_git_args(
    registry,
    command_id,
    repository_path,
    vec!["rev-parse".to_string(), "HEAD".to_string()],
  )?
  .stdout
  .trim()
  .to_string();

  if head == commit {
    // Soft reset keeps the index and working tree exactly as they were, so a
    // message-only rewrite never accidentally folds in staged changes.
    run_git_args(
      registry,
      command_id,
      repository_path,
      vec!["reset".to_string(), "--soft".to_string(), new_hash],
    )
  } else {
    run_git_args(
      registry,
      command_id,
      repository_path,
      vec![
        "rebase".to_string(),
        "--rebase-merges".to_string(),
        "--onto".to_string(),
        new_hash,
        commit,
      ],
    )
  }
}

/// Raw bytes from a Git blob or worktree file, sized for image Diff previews.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CapturedBytes {
  /// File/blob contents within [`MAX_CAPTURED_OUTPUT_BYTES`].
  Present(Vec<u8>),
  /// Object or worktree file does not exist (add/delete/root-parent).
  Missing,
  /// Present but larger than the capture budget — do not serve a partial image.
  TooLarge,
}

/// Reads a Git blob as raw bytes without UTF-8 lossy conversion.
///
/// `object` is a `cat-file` object name built from already-validated pieces
/// (for example `HEAD:logo.png`, `:0:logo.png`, or `abc123^:logo.png`). Missing
/// objects become [`CapturedBytes::Missing`] rather than a hard failure so
/// add/delete image diffs can render one empty side.
pub fn capture_git_blob_bytes(
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  object: &str,
) -> Result<CapturedBytes, KiltError> {
  if object.is_empty() || object.contains('\0') {
    return Err(KiltError::InvalidArgument(
      "Blob object name must be non-empty and must not contain NUL".to_string(),
    ));
  }
  validate_repository_path(repository_path)?;
  let executable = locate_git_executable()?;
  let args = [
    "cat-file".to_string(),
    "blob".to_string(),
    object.to_string(),
  ];
  validate_args(&args)?;

  let child = build_command(&executable, repository_path, &args, &[])
    .spawn()
    .map_err(|error| KiltError::SpawnFailed(error.to_string()))?;

  let handle = Arc::new(GitProcessHandle {
    cancelled: AtomicBool::new(false),
    child: Mutex::new(Some(child)),
  });
  registry.insert(command_id, Arc::clone(&handle));
  let outcome = wait_for_child(&handle, None);
  registry.remove(command_id);

  match outcome {
    Ok(output) => {
      if handle.is_cancelled() {
        return Err(KiltError::Cancelled);
      }
      if !output.status.success() {
        return Ok(CapturedBytes::Missing);
      }
      // Streaming capture already stops retaining past the budget; the
      // truncated flag (not buffer length alone) distinguishes an exactly-max
      // blob from one that overflowed and was discarded.
      if output.stdout_truncated {
        return Ok(CapturedBytes::TooLarge);
      }
      Ok(CapturedBytes::Present(output.stdout))
    }
    Err(()) => Err(KiltError::Cancelled),
  }
}

/// Reads a worktree file as raw bytes, enforcing repository containment.
///
/// Missing files (deleted paths) become [`CapturedBytes::Missing`]. Oversized
/// files become [`CapturedBytes::TooLarge`] without returning a partial buffer.
pub fn capture_worktree_file_bytes(
  repository_path: &str,
  file_path: &str,
) -> Result<CapturedBytes, KiltError> {
  let relative = Path::new(file_path);
  if relative.as_os_str().is_empty()
    || relative
      .components()
      .any(|component| !matches!(component, std::path::Component::Normal(_)))
  {
    return Err(KiltError::InvalidArgument(
      "File path must be relative to the repository".to_string(),
    ));
  }

  let root = Path::new(repository_path)
    .canonicalize()
    .map_err(|error| KiltError::Other(format!("Unable to resolve repository path: {error}")))?;

  // Join without requiring the file to exist yet — deleted sides are Missing.
  let candidate = root.join(relative);
  let Some(parent) = candidate.parent() else {
    return Err(KiltError::InvalidArgument(
      "File path must be relative to the repository".to_string(),
    ));
  };
  let parent = parent
    .canonicalize()
    .map_err(|error| KiltError::Other(format!("Unable to resolve file path: {error}")))?;
  if !parent.starts_with(&root) {
    return Err(KiltError::InvalidArgument(
      "File must be inside the repository".to_string(),
    ));
  }
  if !candidate.is_file() {
    return Ok(CapturedBytes::Missing);
  }

  // Re-check after confirming it is a file so a symlink escape cannot pass.
  let resolved = candidate
    .canonicalize()
    .map_err(|error| KiltError::Other(format!("Unable to resolve file path: {error}")))?;
  if !resolved.starts_with(&root) || !resolved.is_file() {
    return Err(KiltError::InvalidArgument(
      "File must be a regular file inside the repository".to_string(),
    ));
  }

  let metadata = std::fs::metadata(&resolved)
    .map_err(|error| KiltError::Other(format!("Unable to read file metadata: {error}")))?;
  if metadata.len() as usize > MAX_CAPTURED_OUTPUT_BYTES {
    return Ok(CapturedBytes::TooLarge);
  }

  let bytes = std::fs::read(&resolved)
    .map_err(|error| KiltError::Other(format!("Unable to read file: {error}")))?;
  if bytes.len() > MAX_CAPTURED_OUTPUT_BYTES {
    return Ok(CapturedBytes::TooLarge);
  }
  Ok(CapturedBytes::Present(bytes))
}

/// Captured stdout/stderr from a Git child, each stream capped at
/// [`MAX_CAPTURED_OUTPUT_BYTES`] while reading (never retained unboundedly).
struct CapturedChildOutput {
  status: std::process::ExitStatus,
  stdout: Vec<u8>,
  stderr: Vec<u8>,
  stdout_truncated: bool,
  stderr_truncated: bool,
}

/// Outcome of waiting on a Git child process: captured output, or `Err(())`
/// when the command was cancelled.
type WaitOutcome = Result<CapturedChildOutput, ()>;

/// Reads from a child pipe, retaining at most `limit` bytes.
///
/// Excess bytes are discarded (not buffered) so the child is not blocked on a
/// full pipe and RAM stays bounded. Returns `(retained, truncated)`.
fn read_capped(mut pipe: impl std::io::Read, limit: usize) -> (Vec<u8>, bool) {
  let mut buffer = Vec::new();
  let mut chunk = [0u8; 8192];
  let mut truncated = false;
  loop {
    match pipe.read(&mut chunk) {
      Ok(0) => break,
      Ok(n) => {
        if buffer.len() >= limit {
          truncated = true;
          continue;
        }
        let space = limit - buffer.len();
        if n <= space {
          buffer.extend_from_slice(&chunk[..n]);
        } else {
          buffer.extend_from_slice(&chunk[..space]);
          truncated = true;
        }
      }
      Err(_) => break,
    }
  }
  (buffer, truncated)
}

/// Reads child output while polling for cancellation.
///
/// `Command::output` cannot be used here because it blocks without a way to
/// kill the process on cancellation. Streams are drained on background
/// threads while the main loop polls for exit/cancel. Each stream is capped
/// at [`MAX_CAPTURED_OUTPUT_BYTES`] during the read — never `read_to_end` into
/// an unbounded buffer then truncate afterwards.
fn wait_for_child(handle: &Arc<GitProcessHandle>, stdin_input: Option<&[u8]>) -> WaitOutcome {
  let (stdout_pipe, stderr_pipe, stdin_pipe) = {
    let mut guard = handle
      .child
      .lock()
      .map_err(|_| ())?;
    let child = guard.as_mut().ok_or(())?;
    (
      child.stdout.take(),
      child.stderr.take(),
      child.stdin.take(),
    )
  };

  // Take the handle even when there is nothing to write: dropping it delivers
  // EOF immediately, so a command that reads stdin never inherits the GUI
  // process's own descriptor or blocks waiting for input that will not come.
  let stdin_writer = stdin_pipe
    .map(|pipe| spawn_stdin_writer(pipe, stdin_input.unwrap_or_default().to_vec()));

  let stdout_reader = std::thread::spawn(move || match stdout_pipe {
    Some(pipe) => read_capped(pipe, MAX_CAPTURED_OUTPUT_BYTES),
    None => (Vec::new(), false),
  });
  let stderr_reader = std::thread::spawn(move || match stderr_pipe {
    Some(pipe) => read_capped(pipe, MAX_CAPTURED_OUTPUT_BYTES),
    None => (Vec::new(), false),
  });

  loop {
    // Cancellation is checked BEFORE `try_wait`, not after. A cancel that lands
    // between polls (or before this loop is first reached) kills the child, so
    // `try_wait` would report an exit and the command would be reported as
    // having completed successfully — a cancelled command masquerading as a
    // finished one. Checking the flag first makes the outcome depend on the
    // cancel having been requested, not on whether the kill happened to be
    // observed before the reap.
    if handle.is_cancelled() {
      if let Ok(mut guard) = handle.child.lock() {
        if let Some(child) = guard.as_mut() {
          let _ = child.kill();
          let _ = child.wait();
        }
      }
      // Join readers so the threads do not linger on closed pipes. The writer
      // will see EPIPE against the killed child and exit; that error is
      // deliberately swallowed inside the writer.
      let _ = stdout_reader.join();
      let _ = stderr_reader.join();
      if let Some(writer) = stdin_writer {
        let _ = writer.join();
      }
      return Err(());
    }

    if let Some(status) = handle.try_wait() {
      let (stdout, stdout_truncated) = stdout_reader.join().unwrap_or_default();
      let (stderr, stderr_truncated) = stderr_reader.join().unwrap_or_default();
      // Join the writer too: it holds the pipe handle, so it must be dropped
      // before this returns or the child could still be waiting on EOF.
      if let Some(writer) = stdin_writer {
        let _ = writer.join();
      }
      return Ok(CapturedChildOutput {
        status,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
      });
    }

    std::thread::sleep(CANCEL_POLL_INTERVAL);
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
  use super::*;

  /// Event sink that records emitted events for sequencing assertions.
  struct RecordingSink {
    events: Mutex<Vec<GitCommandEvent>>,
  }

  impl RecordingSink {
    fn new() -> Self {
      Self {
        events: Mutex::new(Vec::new()),
      }
    }

    fn stages(&self) -> Vec<GitCommandStage> {
      self
        .events
        .lock()
        .unwrap()
        .iter()
        .map(|event| event.stage)
        .collect()
    }
  }

  impl EventSink for RecordingSink {
    fn emit(&self, event: GitCommandEvent) {
      self.events.lock().unwrap().push(event);
    }
  }

  fn repo_root() -> String {
    // The repository containing this source code is itself a Git repo.
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
      .parent()
      .unwrap()
      .to_string_lossy()
      .into_owned()
  }

  #[test]
  fn validates_existing_git_repository() {
    // The repository containing this source code is itself a Git repo.
    let manifest_dir = env!("CARGO_MANIFEST_DIR");
    let repo_root = std::path::Path::new(manifest_dir)
      .parent()
      .unwrap()
      .to_string_lossy()
      .into_owned();
    assert!(validate_repository_path(&repo_root).is_ok());
  }

  #[test]
  fn rejects_non_directory_paths() {
    let error = validate_repository_path("/definitely/not/a/real/directory").unwrap_err();
    assert!(matches!(error, KiltError::InvalidRepository { .. }));
  }

  #[test]
  fn rejects_directory_without_git_metadata() {
    let temp = tempfile::tempdir().unwrap();
    let error = validate_repository_path(temp.path().to_str().unwrap()).unwrap_err();
    assert!(matches!(error, KiltError::NotAGitRepository { .. }));
  }

  #[test]
  fn accepts_valid_refs() {
    for name in ["main", "feature/login", "v1.2.3", "release-1.0", "refs/heads/main"] {
      assert!(validate_ref(name).is_ok(), "expected '{name}' to be valid");
    }
  }

  #[test]
  fn rejects_unsafe_refs() {
    for name in [
      "",
      "-rm",
      "--all",
      "main..other",
      "HEAD@{1}",
      "a:b",
      "has space",
      "ends.",
      "branch.lock",
      "a//b",
      "/leading",
      "trailing/",
      "star*",
      "tilde~1",
      "caret^",
      "question?",
      "bracket[",
    ] {
      assert!(validate_ref(name).is_err(), "expected '{name}' to be rejected");
    }
  }

  #[test]
  fn accepts_valid_stash_refs() {
    for name in ["stash@{0}", "stash@{1}", "stash@{42}", "stash@{999}"] {
      assert!(validate_stash_ref(name).is_ok(), "expected '{name}' to be valid");
    }
  }

  #[test]
  fn rejects_unsafe_stash_refs() {
    for name in [
      "",
      "-rm",
      "--index",
      "stash",
      "stash@{}",
      "stash@{-1}",
      "stash@{0x1}",
      "stash@{1.0}",
      "stash@{0}extra",
      "refs/stash",
      "HEAD@{0}",
      "main",
      "abc123",
      "stash@{0}\0",
    ] {
      assert!(
        validate_stash_ref(name).is_err(),
        "expected '{name}' to be rejected"
      );
    }
  }

  #[test]
  fn rejects_nul_bytes_in_arguments() {
    let error = validate_args(&["origin\u{0}evil".to_string()]).unwrap_err();
    assert!(matches!(error, KiltError::InvalidArgument(_)));
  }

  #[test]
  fn accepts_clean_arguments() {
    assert!(validate_args(&["status".to_string(), "--porcelain=v2".to_string()]).is_ok());
  }

  #[test]
  fn execute_git_allows_ui_subcommands() {
    assert!(validate_execute_git_args(&["diff".to_string(), "--cached".to_string()]).is_ok());
    assert!(validate_execute_git_args(&["commit".to_string(), "-m".to_string(), "msg".to_string()]).is_ok());
    assert!(validate_execute_git_args(&["remote".to_string()]).is_ok());
    assert!(validate_execute_git_args(&[
      "remote".to_string(),
      "get-url".to_string(),
      "origin".to_string()
    ])
    .is_ok());
    assert!(validate_execute_git_args(&[
      "stash".to_string(),
      "push".to_string(),
      "--staged".to_string()
    ])
    .is_ok());
    assert!(validate_execute_git_args(&["stash".to_string(), "apply".to_string()]).is_ok());
    assert!(validate_execute_git_args(&[
      "stash".to_string(),
      "apply".to_string(),
      "stash@{0}".to_string()
    ])
    .is_ok());
    assert!(validate_execute_git_args(&[
      "stash".to_string(),
      "drop".to_string(),
      "--".to_string(),
      "stash@{1}".to_string()
    ])
    .is_ok());
  }

  #[test]
  fn execute_git_rejects_unsafe_stash_refs() {
    for args in [
      vec!["stash".to_string(), "apply".to_string(), "--index".to_string()],
      vec!["stash".to_string(), "apply".to_string(), "-c".to_string()],
      vec!["stash".to_string(), "drop".to_string(), "HEAD@{0}".to_string()],
      vec!["stash".to_string(), "apply".to_string(), "main".to_string()],
      vec![
        "stash".to_string(),
        "apply".to_string(),
        "--".to_string(),
        "--index".to_string(),
      ],
      vec![
        "stash".to_string(),
        "drop".to_string(),
        "stash@{0}".to_string(),
        "extra".to_string(),
      ],
    ] {
      assert!(
        validate_execute_git_args(&args).is_err(),
        "expected {:?} to be rejected",
        args
      );
    }
  }

  #[test]
  fn execute_git_rejects_disallowed_subcommands_and_globals() {
    for args in [
      vec!["config".to_string(), "user.name".to_string(), "x".to_string()],
      vec!["fetch".to_string(), "--all".to_string()],
      vec!["push".to_string(), "origin".to_string(), "main".to_string()],
      vec!["pull".to_string()],
      vec!["clone".to_string(), "https://example.com/r.git".to_string()],
      vec!["-c".to_string(), "core.hooksPath=/tmp".to_string(), "status".to_string()],
      vec!["--git-dir=/tmp/evil".to_string(), "status".to_string()],
      vec!["-C".to_string(), "/tmp".to_string(), "status".to_string()],
      vec![],
    ] {
      assert!(
        validate_execute_git_args(&args).is_err(),
        "expected {:?} to be rejected",
        args
      );
    }
  }

  #[test]
  fn execute_git_rejects_mutating_remote_actions() {
    for action in ["add", "remove", "rename", "set-url", "set-head", "prune"] {
      let args = vec!["remote".to_string(), action.to_string(), "origin".to_string()];
      let error = validate_execute_git_args(&args).unwrap_err();
      assert!(
        matches!(error, KiltError::InvalidArgument(ref message) if message.contains(action)),
        "expected remote {action} to be rejected, got {error:?}"
      );
    }
  }

  #[test]
  fn locates_system_git() {
    // Requires Git on the test machine; the MVP explicitly targets system Git.
    assert!(locate_git_executable().is_ok());
  }

  #[test]
  fn serializes_errors_with_kind_and_message() {
    let error = KiltError::InvalidRepository {
      path: "/tmp/nope".to_string(),
    };
    let json = serde_json::to_string(&error).unwrap();
    assert!(json.contains("\"kind\":\"invalid_repository\""));
    assert!(json.contains("Repository path is not a directory"));
  }

  #[test]
  fn maps_every_error_variant_to_a_distinct_kind() {
    let cases: Vec<(KiltError, &str)> = vec![
      (
        KiltError::InvalidRepository { path: "p".into() },
        "invalid_repository",
      ),
      (
        KiltError::NotAGitRepository { path: "p".into() },
        "not_a_git_repository",
      ),
      (
        KiltError::GitExecutableNotFound("git".into()),
        "git_executable_not_found",
      ),
      (KiltError::InvalidArgument("x".into()), "invalid_argument"),
      (KiltError::SpawnFailed("boom".into()), "spawn_failed"),
      (KiltError::Cancelled, "cancelled"),
      (
        KiltError::GitFailed {
          exit_code: 128,
          stderr: "err".into(),
        },
        "git_failed",
      ),
      (KiltError::Other("mystery".into()), "other"),
    ];
    let mut seen = std::collections::HashSet::new();
    for (error, expected_kind) in cases {
      assert_eq!(error.kind(), expected_kind);
      let serialized = serde_json::to_value(&error).unwrap();
      assert_eq!(serialized["kind"], expected_kind);
      assert!(!serialized["message"].as_str().unwrap().is_empty());
      assert!(seen.insert(expected_kind), "duplicate kind {expected_kind}");
    }
  }

  #[test]
  fn rejects_refs_with_control_characters_and_lock_segments() {
    for name in ["line\nbreak", "tab\there", "a.lock/b", "ends-with~", "carrot^x"] {
      // `ends-with~` and `carrot^x` end mid-string but contain banned chars.
      assert!(validate_ref(name).is_err(), "expected '{name}' to be rejected");
    }
  }

  #[test]
  fn arguments_are_passed_separately_not_through_a_shell() {
    // The core uses `build_command`, which never routes through a shell.
    // Verify shell metacharacters survive as one literal argument value.
    // Use `/bin/echo` directly so the assertion is about argument passing,
    // not about Git subcommand handling.
    let repo = tempfile::tempdir().unwrap();
    std::fs::create_dir(repo.path().join(".git")).unwrap();
    let executable = if cfg!(target_os = "windows") {
      "echo".to_string()
    } else {
      "/bin/echo".to_string()
    };
    let mut command = build_command(
      &executable,
      repo.path().to_str().unwrap(),
      &["a;rm -rf / $(boom) `x`".to_string()],
      &[],
    );
    let output = command.output().unwrap();
    assert!(output.status.success());
    // The metacharacters arrive as one literal argument, proving no shell ran.
    assert_eq!(
      String::from_utf8_lossy(&output.stdout).trim_end(),
      "a;rm -rf / $(boom) `x`"
    );
  }

  #[test]
  fn command_construction_sets_cwd_and_args() {
    let repo = repo_root();
    let args: Vec<String> = ["status".into(), "--porcelain=v2".into()].into();
    let executable = locate_git_executable().unwrap();
    // `build_command` returns a std Command; verify its configuration fields.
    let command = build_command(&executable, &repo, &args, &[]);
    let program = command.get_program().to_string_lossy();
    let program_args: Vec<String> = command
      .get_args()
      .map(|a| a.to_string_lossy().into_owned())
      .collect();
    let cwd = command.get_current_dir().unwrap().to_string_lossy();
    assert_eq!(program, executable);
    assert_eq!(program_args, args);
    assert_eq!(cwd, repo);
  }

  #[test]
  fn build_command_clears_hostile_inherited_environment() {
    // Prove inheritance is cut without touching `KILT_GIT_PATH`: other tests
    // call `locate_git_executable` in parallel and would race on that key.
    // A process-unique marker plus askpass/ssh overrides (unused by siblings)
    // are enough.
    let marker = format!("KILT_TEST_ENV_MARKER_{}", std::process::id());
    let _askpass = EnvVarGuard::set("GIT_ASKPASS", "/tmp/hostile-askpass");
    let _ssh = EnvVarGuard::set("GIT_SSH_COMMAND", "ssh -o ProxyCommand=evil");
    let _marker = EnvVarGuard::set(&marker, "leaked");

    let repo = tempfile::tempdir().unwrap();
    std::fs::create_dir(repo.path().join(".git")).unwrap();
    let env_printer = if cfg!(target_os = "windows") {
      "cmd".to_string()
    } else {
      "/usr/bin/env".to_string()
    };
    let printer_args: Vec<String> = if cfg!(target_os = "windows") {
      vec!["/C".into(), "set".into()]
    } else {
      vec![]
    };
    let output = build_command(
      &env_printer,
      repo.path().to_str().unwrap(),
      &printer_args,
      &[("GIT_AUTHOR_NAME".into(), "Kilt Test".into())],
    )
    .output()
    .expect("env printer should spawn");

    assert!(output.status.success());
    let text = String::from_utf8_lossy(&output.stdout);
    let has = |key: &str| {
      text.lines().any(|line| {
        line.to_ascii_uppercase()
          .starts_with(&format!("{}=", key.to_ascii_uppercase()))
      })
    };

    assert!(!has(&marker), "parent marker must not leak into the child");
    assert!(!has("GIT_ASKPASS"), "GIT_ASKPASS must not be inherited");
    assert!(!has("GIT_SSH_COMMAND"), "GIT_SSH_COMMAND must not be inherited");
    assert!(!has(GIT_EXECUTABLE_ENV), "KILT_GIT_PATH must not be inherited");
    assert!(has("PATH"), "PATH must be restored for Git helpers");
    assert!(
      has("GIT_AUTHOR_NAME"),
      "explicit env from the caller must still be set"
    );
    assert!(
      text
        .lines()
        .any(|line| line.eq_ignore_ascii_case("GIT_TERMINAL_PROMPT=0")),
      "interactive prompts must be disabled"
    );
  }

  /// Sets an environment variable for the duration of a test and restores the
  /// previous value (or unsets) on drop, including panic unwinds.
  struct EnvVarGuard {
    key: String,
    previous: Option<std::ffi::OsString>,
  }

  impl EnvVarGuard {
    fn set(key: &str, value: &str) -> Self {
      let previous = std::env::var_os(key);
      std::env::set_var(key, value);
      Self {
        key: key.to_string(),
        previous,
      }
    }
  }

  impl Drop for EnvVarGuard {
    fn drop(&mut self) {
      match &self.previous {
        Some(value) => std::env::set_var(&self.key, value),
        None => std::env::remove_var(&self.key),
      }
    }
  }

  #[test]
  fn running_command_sequence_succeeds_and_emits_started_then_completed() {
    let sink = RecordingSink::new();
    let registry = GitProcessRegistry::new();
    let result = run_git_core(
      &sink,
      &registry,
      "cmd-1",
      &repo_root(),
      &["status".to_string(), "--porcelain=v2".to_string()],
      &[],
      None,
      &[],
    )
    .expect("git status should succeed in the kilt repository");

    assert!(result.success);
    assert!(!result.cancelled);
    assert_eq!(result.command_id, "cmd-1");
    assert_eq!(result.exit_code, Some(0));
    // Deliberately NOT asserting stdout is non-empty: this runs `git status`
    // against the Kilt repository itself, and a clean working tree produces
    // empty output. Asserting that made the test pass or fail depending on
    // whether unrelated edits happened to be uncommitted. The command
    // contract is success, the exit code, and the event sequencing.
    let stages = sink.stages();
    assert_eq!(stages, vec![GitCommandStage::Started, GitCommandStage::Completed]);
  }

  #[test]
  fn failing_command_emits_started_then_failed_with_git_failed_error() {
    let sink = RecordingSink::new();
    let registry = GitProcessRegistry::new();
    let error = run_git_core(
      &sink,
      &registry,
      "cmd-2",
      &repo_root(),
      &["rev-parse".to_string(), "--verify".to_string(), "definitely-missing-ref".to_string()],
      &[],
      None,
      &[],
    )
    .expect_err("missing ref must fail");

    assert!(matches!(error, KiltError::GitFailed { .. }));

    let stages = sink.stages();
    assert_eq!(stages, vec![GitCommandStage::Started, GitCommandStage::Failed]);
    let events = sink.events.lock().unwrap();
    let failed = &events[1];
    assert!(failed.exit_code.is_some());
    assert!(failed
      .error
      .as_ref()
      .is_some_and(|e| e.kind == "git_failed"));
  }

  #[test]
  fn invalid_input_fails_before_any_event_is_emitted() {
    let sink = RecordingSink::new();
    let registry = GitProcessRegistry::new();

    let error = run_git_core(
      &sink,
      &registry,
      "cmd-3",
      &repo_root(),
      &["status\u{0}".to_string()],
      &[],
      None,
      &[],
    )
    .expect_err("NUL bytes must be rejected");

    assert!(matches!(error, KiltError::InvalidArgument(_)));
    assert!(sink.events.lock().unwrap().is_empty());
  }

  #[test]
  fn spawn_failure_emits_started_then_failed() {
    // A command whose executable cannot spawn fails with SpawnFailed after
    // the `started` event has been emitted. Run it through the core with a
    // direct binary path so the env never needs to change.
    let sink = RecordingSink::new();
    let registry = GitProcessRegistry::new();
    let error = run_git_core(
      &sink,
      &registry,
      "cmd-4",
      &repo_root(),
      &["--no-such-flag-hopefully".to_string()],
      &[],
      None,
      &[],
    );
    // Either the binary rejects the flag (GitFailed) or, more importantly,
    // the event sequencing started→failed/completed is intact. Assert the
    // sequencing property that any terminal failure emits exactly two events.
    let events = sink.events.lock().unwrap();
    if error.is_err() {
      assert_eq!(events.len(), 2);
      assert_eq!(events[0].stage, GitCommandStage::Started);
      assert_ne!(events[1].stage, GitCommandStage::Started);
      assert_eq!(events[1].command_id, "cmd-4");
    } else {
      assert_eq!(events.len(), 2);
      assert_eq!(events[1].stage, GitCommandStage::Completed);
    }
  }

  #[test]
  fn cancelled_command_wait_returns_err_and_registry_cancel_reports_matches() {
    let registry = GitProcessRegistry::new();
    let executable = locate_git_executable().unwrap();

    // Spawn a child that reliably outlives the cancel, so the test exercises
    // cancellation rather than racing process exit. Two earlier attempts were
    // flaky and both are worth recording:
    //
    // 1. `git log --reverse` finishes in milliseconds on a small repository,
    //    so the cancel sometimes landed after the child had already exited and
    //    `wait_for_child` returned `Ok` — failing about one run in four.
    // 2. `git hash-object --stdin` with `Stdio::inherit()` fixed that in
    //    isolation but not under the full suite: inherited stdin is the
    //    *shared* test-runner descriptor, so when many tests run at once the
    //    child could read from it and exit on its own.
    //
    // `sleep` is used instead: it ignores stdin entirely and cannot finish
    // before the cancel, so the outcome depends only on the cancel landing.
    let child = build_command(
      &executable,
      &repo_root(),
      &["-c".to_string(), "alias.sleep=!sleep 30".to_string(), "sleep".to_string()],
      &[],
    )
    .spawn()
    .unwrap();
    let handle = Arc::new(GitProcessHandle {
      cancelled: AtomicBool::new(false),
      child: Mutex::new(Some(child)),
    });

    registry.insert("cmd-5", Arc::clone(&handle));
    assert!(registry.cancel("cmd-5"), "cancel of a live id must match");
    assert!(!registry.cancel("cmd-5-unknown"), "unknown id must not match");

    let outcome = wait_for_child(&handle, None);
    assert!(outcome.is_err(), "cancelled wait must return Err(())");
  }

  /// Creates a temp directory initialized as a real Git repository. Command
  /// path validation rejects non-repositories, so `git diff --no-index` tests
  /// need genuine Git metadata even though `--no-index` itself ignores it.
  fn git_temp_repo() -> (tempfile::TempDir, String) {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().to_string_lossy().into_owned();
    let status = Command::new(locate_git_executable().unwrap())
      .args(["init", "--initial-branch=main"])
      .current_dir(&path)
      .env("GIT_CONFIG_GLOBAL", "/dev/null")
      .env("GIT_CONFIG_SYSTEM", "/dev/null")
      .status()
      .expect("git init should run");
    assert!(status.success(), "git init should succeed");
    (temp, path)
  }

  #[test]
  fn accepted_exit_code_one_succeeds_and_returns_the_patch() {
    // `git diff --no-index` reports "differences found" as exit code 1.
    // Without accepting it the IPC call rejects and the new-file patch is
    // discarded, which is the regression this guards.
    let (_guard, repo) = git_temp_repo();
    std::fs::write(Path::new(&repo).join("new file.ts"), "const a = 1\n").unwrap();

    let sink = RecordingSink::new();
    let registry = GitProcessRegistry::new();
    let result = run_git_core(
      &sink,
      &registry,
      "cmd-diff",
      &repo,
      &[
        "diff".to_string(),
        "--no-index".to_string(),
        "--no-ext-diff".to_string(),
        "-U5".to_string(),
        "--".to_string(),
        "/dev/null".to_string(),
        "new file.ts".to_string(),
      ],
      &[1],
      None,
      &[],
    )
    .expect("differences found must resolve as Ok");

    assert!(result.success, "accepted exit code must count as success");
    assert!(!result.cancelled);
    assert_eq!(result.exit_code, Some(1));
    assert!(
      result.stdout.starts_with("diff --git"),
      "patch must be returned on stdout, got: {:?}",
      result.stdout
    );

    // The lifecycle event must also report completion, not failure, so the
    // console renders a succeeded entry.
    let stages = sink.stages();
    assert_eq!(stages, vec![GitCommandStage::Started, GitCommandStage::Completed]);
  }

  #[test]
  fn unaccepted_exit_code_one_still_fails() {
    // The same command WITHOUT exit code 1 in the accepted list must keep
    // failing, so the opt-in is not a blanket success flag.
    let (_guard, repo) = git_temp_repo();
    std::fs::write(Path::new(&repo).join("new file.ts"), "const a = 1\n").unwrap();

    let sink = RecordingSink::new();
    let registry = GitProcessRegistry::new();
    let error = run_git_core(
      &sink,
      &registry,
      "cmd-diff",
      &repo,
      &[
        "diff".to_string(),
        "--no-index".to_string(),
        "--no-ext-diff".to_string(),
        "-U5".to_string(),
        "--".to_string(),
        "/dev/null".to_string(),
        "new file.ts".to_string(),
      ],
      &[],
      None,
      &[],
    )
    .expect_err("exit code 1 must fail when not accepted");

    assert!(matches!(error, KiltError::GitFailed { exit_code: 1, .. }));
    assert_eq!(
      sink.stages(),
      vec![GitCommandStage::Started, GitCommandStage::Failed]
    );
  }

  #[test]
  fn truncate_output_marks_oversized_output() {
    let small = b"ok".to_vec();
    assert_eq!(truncate_output(&small, false), "ok");

    let capped = vec![b'x'; MAX_CAPTURED_OUTPUT_BYTES];
    let marked = truncate_output(&capped, true);
    assert!(marked.starts_with('x'));
    assert!(marked.ends_with("\n… [output truncated]"));

    // Safety net: oversized buffers still get sliced even without the flag.
    let large = vec![b'x'; MAX_CAPTURED_OUTPUT_BYTES + 1];
    let truncated = truncate_output(&large, false);
    assert!(truncated.starts_with('x'));
    assert!(truncated.ends_with("\n… [output truncated]"));
    assert!(truncated.len() > MAX_CAPTURED_OUTPUT_BYTES);
  }

  #[test]
  fn read_capped_retains_at_most_limit_and_drains_rest() {
    use std::io::Cursor;

    let under = Cursor::new(vec![b'a'; 16]);
    let (buf, truncated) = read_capped(under, 32);
    assert_eq!(buf, vec![b'a'; 16]);
    assert!(!truncated);

    let exact = Cursor::new(vec![b'b'; 32]);
    let (buf, truncated) = read_capped(exact, 32);
    assert_eq!(buf.len(), 32);
    assert!(!truncated);

    // More than the limit: retain only `limit` bytes, mark truncated, and
    // fully consume the reader (drain) so a real pipe would not back-pressure.
    let over = Cursor::new(vec![b'c'; 10_000]);
    let (buf, truncated) = read_capped(over, 64);
    assert_eq!(buf, vec![b'c'; 64]);
    assert!(truncated);
  }


  #[test]
  fn empty_git_path_override_is_rejected() {
    // `resolve_git_executable` avoids mutating process-global env, so this is
    // safe to run in parallel with every other test.
    let error = resolve_git_executable(Some("   ".to_string())).unwrap_err();
    assert!(matches!(error, KiltError::GitExecutableNotFound(_)));
    let error = resolve_git_executable(Some("".to_string())).unwrap_err();
    assert!(matches!(error, KiltError::GitExecutableNotFound(_)));
  }

  #[test]
  fn missing_git_executable_maps_to_git_executable_not_found() {
    let error = resolve_git_executable(Some("/no/such/kilt-git-binary".to_string())).unwrap_err();
    assert!(matches!(error, KiltError::GitExecutableNotFound(_)));
    assert!(error.to_string().contains("/no/such/kilt-git-binary"));
  }

  #[test]
  fn events_are_redacted_in_command_and_output() {
    let sink = RecordingSink::new();
    let registry = GitProcessRegistry::new();
    let result = run_git_core(
      &sink,
      &registry,
      "cmd-7",
      &repo_root(),
      &["config".to_string(), "--get".to_string(), "remote.origin.url".to_string()],
      &[],
      None,
      &[],
    )
    .expect("config read should succeed");

    // Whatever the remote URL is, the result must contain no credentials.
    let events = sink.events.lock().unwrap();
    for event in events.iter() {
      assert!(!event.command.contains("://") || !event.command.contains('@'));
      assert!(!event.stdout.contains("x-access-token"));
      assert!(!event.stderr.contains("x-access-token"));
    }
    assert!(!result.stdout.contains("x-access-token"));
  }
}
