pub mod git;
pub mod git_parse;
pub mod host;
pub mod repository;
pub mod workspace_store;

use std::sync::Arc;
use std::path::{Component, Path};
use std::process::Command;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use workspace_store::{JsonWorkspaceStore, WorkspaceState, WorkspaceStore};

use git::{
  amend_commit_message, capture_git_blob_bytes, capture_worktree_file_bytes,
  execute_git as run_git, execute_git_with_stdin, validate_execute_git_args, validate_ref,
  validate_repository_path, CapturedBytes, GitProcessRegistry, GitResult, KiltError,
};
use git_parse::{
  parse_base_branch, parse_branches, parse_log, parse_status_v2, BaseBranchDto, BranchDto,
  BASE_BRANCH_FORMAT, BRANCH_FORMAT, LOG_FORMAT, STATUS_ARGS,
};

/// Runs a blocking Git process on Tauri's blocking worker pool so the
/// webview/UI thread stays responsive while the child process is running.
async fn run_git_blocking(
  app: AppHandle,
  registry: Arc<GitProcessRegistry>,
  command_id: String,
  repository_path: String,
  args: Vec<String>,
) -> Result<GitResult, KiltError> {
  run_git_blocking_accepted(app, registry, command_id, repository_path, args, vec![]).await
}

/// Variant of [`run_git_blocking`] that treats the listed non-zero exit codes
/// as success. `git diff --no-index` reports "differences found" as exit code
/// 1, so without this the IPC call would reject and the new-file patch would
/// be discarded.
async fn run_git_blocking_accepted(
  app: AppHandle,
  registry: Arc<GitProcessRegistry>,
  command_id: String,
  repository_path: String,
  args: Vec<String>,
  accepted_exit_codes: Vec<i32>,
) -> Result<GitResult, KiltError> {
  tauri::async_runtime::spawn_blocking(move || {
    run_git(
      &app,
      &registry,
      &command_id,
      &repository_path,
      &args,
      &accepted_exit_codes,
    )
  })
  .await
  .map_err(|error| KiltError::Other(format!("Git worker failed: {error}")))?
}

/// Resolves the workspace state file inside the app data directory.
fn workspace_store(app: &tauri::AppHandle) -> Result<JsonWorkspaceStore, String> {
  let directory = app
    .path()
    .app_data_dir()
    .map_err(|error| format!("Unable to resolve app data directory: {error}"))?;
  Ok(JsonWorkspaceStore::new(directory.join("workspace.json")))
}

#[tauri::command]
fn load_workspace(app: tauri::AppHandle) -> Result<WorkspaceState, String> {
  let store = workspace_store(&app)?;
  let state = store.load().map_err(|error| error.to_string())?;
  log::info!(
    "workspace load path={} left_width={:?} right_width={:?} console_height={:?} left_collapsed={:?} right_collapsed={:?}",
    store.path().display(),
    state.ui.left_sidebar_width,
    state.ui.right_sidebar_width,
    state.ui.console_height,
    state.ui.left_sidebar_collapsed,
    state.ui.right_sidebar_collapsed,
  );
  Ok(state)
}

#[tauri::command]
fn save_workspace(app: tauri::AppHandle, state: WorkspaceState) -> Result<(), String> {
  let store = workspace_store(&app)?;
  log::info!(
    "workspace save requested path={} left_width={:?} right_width={:?} console_height={:?} left_collapsed={:?} right_collapsed={:?}",
    store.path().display(),
    state.ui.left_sidebar_width,
    state.ui.right_sidebar_width,
    state.ui.console_height,
    state.ui.left_sidebar_collapsed,
    state.ui.right_sidebar_collapsed,
  );
  // Renderer JSON is untrusted: re-check repository paths against picker policy
  // (absolute + live Git repo) before touching disk. Previously persisted paths
  // may still be missing/moved and remain allowed so Locate can recover them.
  let previous = store.load().map_err(|error| error.to_string())?;
  let candidate_paths: Vec<&str> = state.repositories.iter().map(|entry| entry.path.as_str()).collect();
  let previous_paths: Vec<&str> = previous
    .repositories
    .iter()
    .map(|entry| entry.path.as_str())
    .collect();
  repository::validate_paths_for_workspace_save(&candidate_paths, &previous_paths).map_err(
    |error| {
      log::error!(
        "workspace save rejected path={} error={error}",
        store.path().display()
      );
      error.to_string()
    },
  )?;
  store.save(&state).map_err(|error| {
    log::error!("workspace save failed path={} error={error}", store.path().display());
    error.to_string()
  })?;
  log::info!("workspace save completed path={}", store.path().display());
  Ok(())
}

/// Opens the native folder picker and returns repository metadata for the
/// selected directory, or `None` when the user cancels.
#[tauri::command]
fn pick_repository_folder(title: Option<String>) -> Result<Option<repository::PickedFolder>, KiltError> {
  repository::pick_folder(title)
}

/// Validates a candidate repository path without touching the picker.
#[tauri::command]
fn validate_repository(path: String) -> Result<repository::RepositoryValidation, KiltError> {
  repository::validate_candidate(&path)
}

/// Reports the Git executable availability so the UI can show an explicit
/// missing-Git error state instead of failing inside individual commands.
#[tauri::command]
fn git_executable_state() -> repository::GitExecutableState {
  repository::git_state()
}

/// Resolves host-provider metadata for a remote URL (Phase 7). This performs
/// no network access and no authentication: the URL is parsed, normalized,
/// and redacted locally, and provider capabilities are returned alongside.
#[tauri::command]
fn git_remote_info(url: String) -> Result<host::HostInfoDto, KiltError> {
  host::host_info_from_url(&url)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(Arc::new(GitProcessRegistry::new()))
    .invoke_handler(tauri::generate_handler![
      execute_git,
      open_file_with_default_app,
      show_in_finder,
      cancel_git,
      git_status,
      git_history,
      git_graph,
      git_file_history,
      git_branches,
      git_base_branch,
      git_switch,
      git_checkout,
      git_branch_create,
      git_fetch,
      git_pull,
      git_push,
      git_merge,
      git_rebase,
      git_amend_commit_message,
      git_merge_abort,
      git_branch_delete,
      git_branch_delete_remote,
      git_branch_untrack,
      git_branch_forget,
      git_operation_abort,
      git_ahead_behind,
      git_apply,
      git_resolve_conflict,
      git_three_way,
      git_file_image_sides,
      load_workspace,
      save_workspace,
      pick_repository_folder,
      validate_repository,
      git_executable_state,
      git_remote_info
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}

/// Opens a file from a registered repository using its OS-associated app.
/// Only repository-relative files that resolve inside the worktree are allowed.
#[tauri::command]
fn open_file_with_default_app(repository_path: String, file_path: String) -> Result<(), String> {
  let resolved = resolve_repository_file(&repository_path, &file_path)?;
  #[cfg(target_os = "macos")]
  let mut command = Command::new("open");
  #[cfg(target_os = "linux")]
  let mut command = Command::new("xdg-open");
  #[cfg(target_os = "windows")]
  let mut command = Command::new("explorer.exe");

  command.arg(resolved).spawn().map(|_| ()).map_err(|error| {
    format!("Unable to open file with the default application: {error}")
  })
}

/// Reveals a repository-relative file's parent folder in Finder (macOS only).
///
/// When the file still exists, `open -R` selects it in its parent folder.
/// When it does not (deleted working-tree entries), the parent folder alone
/// is opened so the menu item remains useful for every status row.
#[tauri::command]
fn show_in_finder(repository_path: String, file_path: String) -> Result<(), String> {
  #[cfg(not(target_os = "macos"))]
  {
    let _ = (repository_path, file_path);
    return Err("Show in Finder is only available on macOS".into());
  }

  #[cfg(target_os = "macos")]
  {
    let target = resolve_repository_finder_target(&repository_path, &file_path)?;
    let mut command = Command::new("open");
    match target {
      FinderTarget::Reveal(path) => {
        command.arg("-R").arg(path);
      }
      FinderTarget::Parent(path) => {
        command.arg(path);
      }
    }
    command.spawn().map(|_| ()).map_err(|error| {
      format!("Unable to show in Finder: {error}")
    })
  }
}

#[cfg(target_os = "macos")]
enum FinderTarget {
  Reveal(std::path::PathBuf),
  Parent(std::path::PathBuf),
}

#[cfg(target_os = "macos")]
fn resolve_repository_finder_target(
  repository_path: &str,
  file_path: &str,
) -> Result<FinderTarget, String> {
  let relative = Path::new(file_path);
  if relative.as_os_str().is_empty()
    || relative.components().any(|component| !matches!(component, Component::Normal(_)))
  {
    return Err("File path must be relative to the repository".into());
  }

  let root = Path::new(repository_path)
    .canonicalize()
    .map_err(|error| format!("Unable to resolve repository path: {error}"))?;
  let joined = root.join(relative);
  if let Ok(resolved) = joined.canonicalize() {
    if resolved.starts_with(&root) && resolved.is_file() {
      return Ok(FinderTarget::Reveal(resolved));
    }
  }

  let parent = joined
    .parent()
    .ok_or_else(|| "Unable to resolve parent folder".to_string())?
    .canonicalize()
    .map_err(|error| format!("Unable to resolve parent folder: {error}"))?;
  if !parent.starts_with(&root) {
    return Err("Parent folder must be inside the repository".into());
  }
  Ok(FinderTarget::Parent(parent))
}

fn resolve_repository_file(repository_path: &str, file_path: &str) -> Result<std::path::PathBuf, String> {
  let relative = Path::new(file_path);
  if relative.as_os_str().is_empty()
    || relative.components().any(|component| !matches!(component, Component::Normal(_)))
  {
    return Err("File path must be relative to the repository".into());
  }

  let root = Path::new(repository_path)
    .canonicalize()
    .map_err(|error| format!("Unable to resolve repository path: {error}"))?;
  let resolved = root
    .join(relative)
    .canonicalize()
    .map_err(|error| format!("Unable to resolve file path: {error}"))?;
  if !resolved.starts_with(&root) || !resolved.is_file() {
    return Err("File must be a regular file inside the repository".into());
  }
  Ok(resolved)
}

/// Executes an allowlisted Git command and emits lifecycle events on the
/// `git://command-event` channel (started, completed, failed, cancelled).
///
/// Only subcommands in the execute_git allowlist are accepted; `config`,
/// network ops, and leading global options (`-c`, `--git-dir`, …) are
/// rejected. Prefer typed commands for those.
///
/// `acceptedExitCodes` lists non-zero exit codes that still count as success,
/// letting the caller opt into Git conventions such as `git diff --no-index`
/// reporting "differences found" as exit code 1.
#[tauri::command]
async fn execute_git(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  args: Vec<String>,
  accepted_exit_codes: Option<Vec<i32>>,
) -> Result<GitResult, KiltError> {
  validate_execute_git_args(&args)?;
  run_git_blocking_accepted(
    app,
    Arc::clone(&registry),
    command_id,
    repository_path,
    args,
    accepted_exit_codes.unwrap_or_default(),
  )
  .await
}

/// Requests cancellation of a running Git command by id. Returns `true` when a
/// matching in-flight command was found and cancellation was requested.
#[tauri::command]
fn cancel_git(
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
) -> Result<bool, KiltError> {
  Ok(registry.cancel(&command_id))
}

/// Typed `git apply` command: applies a patch supplied on stdin.
///
/// The patch is piped rather than passed as an argument or written to a
/// temporary file, so patch content never touches the filesystem. Git reads a
/// patch to completion before acting on it, so the pipe must be closed after
/// the write — that EOF is what releases the command.
///
/// `cached` applies to the index rather than the working tree, which is how a
/// synthesized patch stages a change without also editing the file.
/// `reverse` inverts the patch, which is how a staged change is unstaged.
#[tauri::command]
async fn git_apply(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  patch: String,
  cached: Option<bool>,
  reverse: Option<bool>,
) -> Result<GitResult, KiltError> {
  let mut args: Vec<String> = vec!["apply".to_string()];
  if cached.unwrap_or(false) {
    args.push("--cached".to_string());
  }
  if reverse.unwrap_or(false) {
    args.push("--reverse".to_string());
  }
  // `--whitespace=nowarn` keeps Git from rewriting the patch for trailing
  // whitespace; the content came from the working tree, so its whitespace is
  // already what the user has.
  args.push("--whitespace=nowarn".to_string());

  let bytes = patch.into_bytes();
  // Clone the registry handle rather than borrowing `State`: a `State<'_, _>`
  // borrow cannot cross the `spawn_blocking` task boundary. Cancellation
  // registration still works because the clone shares the same registry.
  let registry = Arc::clone(&registry);
  tauri::async_runtime::spawn_blocking(move || {
    execute_git_with_stdin(
      &app,
      &registry,
      &command_id,
      &repository_path,
      &args,
      &[],
      &bytes,
    )
  })
  .await
  .map_err(|error| KiltError::Other(format!("Git worker failed: {error}")))?
}

/// Typed conflict-resolution command.
///
/// `action` is one of:
/// - `ours` / `theirs` — `git checkout --ours`/`--theirs`, then `git add`.
/// - `both` — write the caller-supplied resolved content, then `git add`.
/// - `keep` — `git add` alone, staging whatever the file now contains. This is
///   what "mark as resolved" means after a manual edit.
///
/// The `git add` is never optional. `git checkout --ours` updates the working
/// tree but leaves the path unmerged in the index — `git ls-files -u` still
/// reports three entries — so without it the merge cannot be completed. Both
/// steps run in one blocking task so the index is never observed in between.
///
/// Accepting both sides is a working-tree write, the same kind `checkout
/// --ours` performs. It happens here rather than in the renderer so path
/// validation and confinement to the named repository stay in the native layer.
#[tauri::command]
async fn git_resolve_conflict(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  file_path: String,
  action: String,
  resolved_content: Option<String>,
) -> Result<GitResult, KiltError> {
  validate_repository_file_path(&file_path)?;
  validate_repository_path(&repository_path)?;
  let registry = Arc::clone(&registry);

  // Step one, when the action chooses content: put it in the working tree.
  let content_write: Option<String> = match action.as_str() {
    "ours" | "theirs" => {
      let checkout = vec![
        "checkout".to_string(),
        format!("--{action}"),
        "--".to_string(),
        file_path.clone(),
      ];
      run_git_blocking(
        app.clone(),
        Arc::clone(&registry),
        command_id.clone(),
        repository_path.clone(),
        checkout,
      )
      .await?;
      None
    }
    "both" => Some(resolved_content.ok_or_else(|| {
      KiltError::InvalidArgument(
        "Resolving to both sides requires the resolved content".to_string(),
      )
    })?),
    "keep" => None,
    other => {
      return Err(KiltError::InvalidArgument(format!(
        "'{other}' is not a conflict resolution action"
      )))
    }
  };

  if let Some(content) = content_write {
    write_working_tree_file(&repository_path, &file_path, &content)?;
  }

  // Step two: record the resolution in the index. Skipping this leaves the path
  // unmerged and the operation unfinishable.
  run_git_blocking(
    app,
    registry,
    command_id,
    repository_path,
    vec!["add".to_string(), "--".to_string(), file_path],
  )
  .await
}

/// Writes `content` over a repository-relative path.
///
/// The path is re-validated, the parent is canonicalized beneath the repository
/// root, and any existing leaf (including a symlink) is re-checked after
/// canonicalize so a conflict-path symlink cannot redirect the write outside
/// the worktree — matching [`capture_worktree_file_bytes`].
fn write_working_tree_file(
  repository_path: &str,
  file_path: &str,
  content: &str,
) -> Result<(), KiltError> {
  validate_repository_file_path(file_path)?;
  let root = Path::new(repository_path)
    .canonicalize()
    .map_err(|error| KiltError::InvalidRepository {
      path: format!("{repository_path}: {error}"),
    })?;
  let relative = Path::new(file_path);
  let candidate = root.join(relative);
  let Some(parent) = candidate.parent() else {
    return Err(KiltError::InvalidArgument(
      "File path must resolve inside the repository".to_string(),
    ));
  };
  let parent = parent
    .canonicalize()
    .map_err(|error| KiltError::Other(format!("Unable to resolve file path: {error}")))?;
  if !parent.starts_with(&root) {
    return Err(KiltError::InvalidArgument(
      "File path must resolve inside the repository".to_string(),
    ));
  }

  let target = match std::fs::symlink_metadata(&candidate) {
    Ok(_) => {
      // Re-check after confirming the leaf exists so a symlink escape cannot pass.
      let resolved = candidate.canonicalize().map_err(|error| {
        KiltError::Other(format!("Unable to resolve file path: {error}"))
      })?;
      if !resolved.starts_with(&root) || !resolved.is_file() {
        return Err(KiltError::InvalidArgument(
          "File must be a regular file inside the repository".to_string(),
        ));
      }
      resolved
    }
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
      let Some(file_name) = relative.file_name() else {
        return Err(KiltError::InvalidArgument(
          "File path must resolve inside the repository".to_string(),
        ));
      };
      parent.join(file_name)
    }
    Err(error) => {
      return Err(KiltError::Other(format!(
        "Unable to resolve file path: {error}"
      )))
    }
  };

  std::fs::write(&target, content).map_err(|error| {
    KiltError::Other(format!("Unable to write {}: {error}", target.display()))
  })
}

/// The three index stages of an unmerged path, as raw file contents.
///
/// Read-only and cheap: each stage is a blob already in the object database, so
/// no write capability is involved. Stage 1 is the common ancestor, 2 is "ours"
/// and 3 is "theirs" — but see [`git_resolve_conflict`] for why those names
/// mean the opposite of what a merge user expects during a rebase.
#[derive(Debug, Clone, Serialize)]
pub struct ThreeWayDto {
  /// Stage 1: the common ancestor. `None` for an add/add conflict.
  pub base: Option<String>,
  /// Stage 2: our side.
  pub ours: Option<String>,
  /// Stage 3: their side.
  pub theirs: Option<String>,
}

/// Typed three-way command: reads the base/ours/theirs contents of an
/// unmerged path.
///
/// `git cat-file blob :<stage>:<path>` is used rather than `git show` because it
/// reads the blob directly and takes the path as a separate argument, never a
/// revision expression the renderer could influence. A stage that does not
/// exist (an add/add conflict has no base) is reported as `None` rather than
/// failing the whole read.
#[tauri::command]
async fn git_three_way(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  file_path: String,
) -> Result<ThreeWayDto, KiltError> {
  validate_repository_file_path(&file_path)?;
  // (stage number, resulting field), in the order they are read.
  let mut base = None;
  let mut ours = None;
  let mut theirs = None;

  for (stage, slot) in [
    (1u8, &mut base),
    (2, &mut ours),
    (3, &mut theirs),
  ] {
    let result = run_git_blocking(
      app.clone(),
      Arc::clone(&registry),
      command_id.clone(),
      repository_path.clone(),
      vec![
        "cat-file".to_string(),
        "blob".to_string(),
        format!(":{stage}:{file_path}"),
      ],
    )
    .await;

    match result {
      Ok(output) => *slot = Some(output.stdout),
      // A missing stage is a legitimate answer — an add/add conflict has no
      // ancestor — so it must not fail the whole read. Real failures (missing
      // repository, bad git) still surface.
      Err(KiltError::GitFailed { .. }) => *slot = None,
      Err(error) => return Err(error),
    }
  }

  Ok(ThreeWayDto { base, ours, theirs })
}

/// One side of an image Diff preview: base64 payload plus MIME type.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FileImageSideDto {
  pub base64: String,
  pub mime: String,
}

/// Old/new image sides for the Diff panel (#4).
///
/// A missing side is `None` (added or deleted). When a side exceeds the
/// capture budget, that side is `None` and the matching `*_truncated` flag is
/// `true` so the UI can show an explicit too-large message instead of a
/// broken partial image — without mis-labelling a genuinely missing add/delete
/// side.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FileImageSidesDto {
  pub old: Option<FileImageSideDto>,
  pub new: Option<FileImageSideDto>,
  pub old_truncated: bool,
  pub new_truncated: bool,
}

/// How to resolve old/new blobs for an image Diff.
///
/// Nested invoke payloads are not camelCased by Tauri the way top-level
/// command args are, so the tag and field names match the TypeScript shape
/// (`kind: 'commit' | 'workingTree'`, `commitHash`) exactly.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind")]
pub enum ImageDiffMode {
  #[serde(rename = "commit")]
  Commit {
    #[serde(rename = "commitHash")]
    commit_hash: String,
  },
  #[serde(rename = "workingTree")]
  WorkingTree { staged: bool, untracked: bool },
}

/// MIME type for Diff-panel previewable raster image extensions, or `None`.
///
/// SVG is excluded: untrusted `data:image/svg+xml` previews are a residual XSS
/// risk if a platform mishandles SVG-in-`<img>` (#13).
fn mime_for_image_path(file_path: &str) -> Option<&'static str> {
  let base = Path::new(file_path)
    .file_name()
    .and_then(|name| name.to_str())
    .unwrap_or("");
  let ext = base.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase())?;
  match ext.as_str() {
    "png" => Some("image/png"),
    "jpg" | "jpeg" => Some("image/jpeg"),
    "gif" => Some("image/gif"),
    "webp" => Some("image/webp"),
    "bmp" => Some("image/bmp"),
    "ico" => Some("image/x-icon"),
    "avif" => Some("image/avif"),
    _ => None,
  }
}

fn encode_image_side(captured: CapturedBytes, mime: &str) -> (Option<FileImageSideDto>, bool) {
  match captured {
    CapturedBytes::Present(bytes) => (
      Some(FileImageSideDto {
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        mime: mime.to_string(),
      }),
      false,
    ),
    CapturedBytes::Missing => (None, false),
    CapturedBytes::TooLarge => (None, true),
  }
}

/// Resolves old/new image bytes for a repository-relative image path.
///
/// Callers must already have validated the path shape. Non-image extensions
/// are rejected so the textual Diff path stays authoritative for other
/// binaries.
pub fn file_image_sides(
  registry: &GitProcessRegistry,
  command_id: &str,
  repository_path: &str,
  file_path: &str,
  mode: ImageDiffMode,
) -> Result<FileImageSidesDto, KiltError> {
  validate_repository_file_path(file_path)?;
  let mime = mime_for_image_path(file_path).ok_or_else(|| {
    KiltError::InvalidArgument(format!(
      "File is not a Diff-panel image preview path: {file_path}"
    ))
  })?;

  let (old_captured, new_captured) = match mode {
    ImageDiffMode::Commit { commit_hash } => {
      validate_ref(&commit_hash)?;
      let old_object = format!("{commit_hash}^:{file_path}");
      let new_object = format!("{commit_hash}:{file_path}");
      let old = capture_git_blob_bytes(registry, &format!("{command_id}-old"), repository_path, &old_object)?;
      let new = capture_git_blob_bytes(registry, &format!("{command_id}-new"), repository_path, &new_object)?;
      (old, new)
    }
    ImageDiffMode::WorkingTree {
      staged: true,
      untracked: _,
    } => {
      // Staged: old is HEAD (or missing for a new file), new is the index blob.
      let old = capture_git_blob_bytes(
        registry,
        &format!("{command_id}-old"),
        repository_path,
        &format!("HEAD:{file_path}"),
      )?;
      let new = capture_git_blob_bytes(
        registry,
        &format!("{command_id}-new"),
        repository_path,
        &format!(":0:{file_path}"),
      )?;
      (old, new)
    }
    ImageDiffMode::WorkingTree {
      staged: false,
      untracked: true,
    } => {
      let new = capture_worktree_file_bytes(repository_path, file_path)?;
      (CapturedBytes::Missing, new)
    }
    ImageDiffMode::WorkingTree {
      staged: false,
      untracked: false,
    } => {
      let old = capture_git_blob_bytes(
        registry,
        &format!("{command_id}-old"),
        repository_path,
        &format!("HEAD:{file_path}"),
      )?;
      let new = capture_worktree_file_bytes(repository_path, file_path)?;
      (old, new)
    }
  };

  let (old, old_truncated) = encode_image_side(old_captured, mime);
  let (new, new_truncated) = encode_image_side(new_captured, mime);
  Ok(FileImageSidesDto {
    old,
    new,
    old_truncated,
    new_truncated,
  })
}

/// Typed image Diff command: returns base64 old/new sides for a previewable
/// image path without routing bytes through UTF-8 stdout conversion.
#[tauri::command]
async fn git_file_image_sides(
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  file_path: String,
  mode: ImageDiffMode,
) -> Result<FileImageSidesDto, KiltError> {
  let registry = Arc::clone(&registry);
  tauri::async_runtime::spawn_blocking(move || {
    file_image_sides(&registry, &command_id, &repository_path, &file_path, mode)
  })
  .await
  .map_err(|error| KiltError::Other(format!("Git worker failed: {error}")))?
}

/// Typed status command: runs `git status --porcelain=v2 --branch
/// --untracked-files=all` and returns a parsed `GitStatusDto`. The raw
/// command still appears in the console via the regular `execute_git` event
/// stream.
///
/// `operation_in_progress` is resolved separately, because porcelain v2 emits
/// no header describing a merge, rebase, or cherry-pick in progress — it is
/// read from the state files Git leaves in the worktree's git directory.
#[tauri::command]
async fn git_status(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
) -> Result<git_parse::GitStatusDto, KiltError> {
  let args = STATUS_ARGS.iter().map(|arg| arg.to_string()).collect();
  // `run_git_blocking` takes ownership of the path, so the detector needs its
  // own copy afterwards.
  let detection_path = repository_path.clone();
  let result = run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await?;
  let mut status = parse_status_v2(&result.stdout)?;
  // The DTO carries the human-readable label the Details panel already
  // renders; the caller needs the operation name separately for the abort
  // command, and re-deriving it from this string would be brittle.
  status.operation_in_progress = git_parse::detect_operation_in_progress(&detection_path)
    .map(|operation| operation.label().to_string());
  Ok(status)
}

/// Typed history command: runs delimiter-safe `git log` and returns parsed
/// commits. `limit` is clamped to 1..=1000.
#[tauri::command]
async fn git_history(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  limit: Option<u32>,
) -> Result<Vec<git_parse::CommitDto>, KiltError> {
  let limit = limit.unwrap_or(100).clamp(1, 1000);
  const RECORD_SEP_CODE: u32 = git_parse::RECORD_SEP as u32;
  let format_arg = format!("--format={LOG_FORMAT}%x{RECORD_SEP_CODE:x}");
  let args = vec![
    "log".to_string(),
    format_arg,
    "-n".to_string(),
    limit.to_string(),
  ];
  let result = run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await?;
  parse_log(&result.stdout)
}

/// Typed graph command: returns complete ancestry from all refs in topology
/// order with parent
/// hashes. Do not cap this history: truncating a branch's ancestors makes its
/// first visible commit look like an orphan in the graph.
#[tauri::command]
async fn git_graph(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  _limit: Option<u32>,
) -> Result<Vec<git_parse::CommitDto>, KiltError> {
  const RECORD_SEP_CODE: u32 = git_parse::RECORD_SEP as u32;
  // `%s` keeps the graph payload compact; the list only displays subjects.
  let format_arg = format!("--format=%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%ae%x1f%cI%x1f%D%x{RECORD_SEP_CODE:x}");
  let args = vec![
    "log".to_string(),
    "--exclude=refs/agents/*".to_string(),
    "--all".to_string(),
    "--topo-order".to_string(),
    format_arg,
  ];
  let result = run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await?;
  parse_log(&result.stdout)
}

/// Typed file-history command: follows a repository-relative path through
/// renames and returns the same parsed commit DTOs as regular history.
#[tauri::command]
async fn git_file_history(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  file_path: String,
  limit: Option<u32>,
) -> Result<Vec<git_parse::CommitDto>, KiltError> {
  validate_repository_file_path(&file_path)?;
  let limit = limit.unwrap_or(100).clamp(1, 1000);
  const RECORD_SEP_CODE: u32 = git_parse::RECORD_SEP as u32;
  let format_arg = format!("--format={LOG_FORMAT}%x{RECORD_SEP_CODE:x}");
  let args = vec![
    "log".to_string(),
    "--follow".to_string(),
    format_arg,
    "-n".to_string(),
    limit.to_string(),
    "--".to_string(),
    file_path,
  ];
  let result = run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await?;
  parse_log(&result.stdout)
}

fn validate_repository_file_path(file_path: &str) -> Result<(), KiltError> {
  let path = Path::new(file_path);
  if path.as_os_str().is_empty()
    || path.components().any(|component| !matches!(component, Component::Normal(_)))
  {
    return Err(KiltError::InvalidArgument(
      "File path must be relative to the repository".to_string(),
    ));
  }
  Ok(())
}

/// Typed branch-list command: runs delimiter-safe `git for-each-ref` over
/// local and remote heads and returns parsed branches.
#[tauri::command]
async fn git_branches(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
) -> Result<Vec<BranchDto>, KiltError> {
  // `for-each-ref` does not expand `%xNN` hex escapes (unlike `git log`), so
  // the record separator uses the decimal escape `%1e`, matching the decimal
  // field separators inside BRANCH_FORMAT.
  let format_arg = format!("--format={BRANCH_FORMAT}%1e");
  let args = vec![
    "for-each-ref".to_string(),
    "refs/heads".to_string(),
    "refs/remotes".to_string(),
    format_arg,
    "--sort=refname".to_string(),
  ];
  let result = run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await?;
  parse_branches(&result.stdout)
}

/// Typed base-branch command: resolves which branch the current branch was
/// branched off from in a single `git for-each-ref` pass. Returns `None` when
/// no base can be determined (a root branch, a detached HEAD, or an empty
/// repository).
#[tauri::command]
async fn git_base_branch(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
) -> Result<Option<BaseBranchDto>, KiltError> {
  // `for-each-ref` does not expand `%xNN` hex escapes (unlike `git log`), so
  // the record separator uses the decimal escape `%1e`, matching the decimal
  // field separators inside BASE_BRANCH_FORMAT.
  let format_arg = format!("--format={BASE_BRANCH_FORMAT}%1e");
  let args = vec![
    "for-each-ref".to_string(),
    "--sort=-committerdate".to_string(),
    "refs/heads".to_string(),
    "refs/remotes".to_string(),
    format_arg,
  ];
  let result = run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await?;
  parse_base_branch(&result.stdout)
}

// ---------------------------------------------------------------------------
// Mutation operations (Phase 4 remainder)
// ---------------------------------------------------------------------------

/// Typed `git switch` command: switches to an existing local branch.
/// The branch name is validated before it is ever handed to Git.
#[tauri::command]
async fn git_switch(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  branch: String,
  track: Option<bool>,
) -> Result<GitResult, KiltError> {
  validate_ref(&branch)?;
  // `--track` creates a local branch from a remote-tracking ref and links the
  // two. It is opt-in: without it, `git switch <remote ref>` fails with
  // "invalid reference", so a ref that exists only on the server cannot be
  // checked out at all.
  let mut args = vec!["switch".to_string()];
  if track.unwrap_or(false) {
    args.push("--track".to_string());
  }
  args.push(branch);
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git checkout` command: checks out a commit, tag, or path.
/// When `create` is provided, `-b` creates the branch first.
#[tauri::command]
async fn git_checkout(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  target: String,
  create: Option<String>,
) -> Result<GitResult, KiltError> {
  validate_ref(&target)?;
  let mut args: Vec<String> = vec!["checkout".to_string()];
  if let Some(new_branch) = create {
    validate_ref(&new_branch)?;
    args.push("-b".to_string());
    args.push(new_branch);
  }
  args.push(target);
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed branch-creation command: creates a new branch without switching.
#[tauri::command]
async fn git_branch_create(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  name: String,
  start_point: Option<String>,
) -> Result<GitResult, KiltError> {
  validate_ref(&name)?;
  let mut args: Vec<String> = vec!["branch".to_string(), name];
  if let Some(start) = start_point {
    validate_ref(&start)?;
    args.push(start);
  }
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git merge` command: integrates `branch` into the checked-out branch.
///
/// Both a fast-forward and a true merge commit are allowed. The existing
/// `--ff-only` discipline on `pull` cannot express merging two diverged
/// branches, which is the primary case this command exists for.
///
/// `no_ff` forces a merge commit even when a fast-forward would be possible.
/// A merge that stops on a conflict exits non-zero with `MERGE_HEAD` written;
/// the caller is expected to report that failure and let the user resolve it
/// rather than treating it as a transport error.
#[tauri::command]
async fn git_merge(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  branch: String,
  no_ff: Option<bool>,
) -> Result<GitResult, KiltError> {
  validate_ref(&branch)?;
  let mut args: Vec<String> = vec!["merge".to_string()];
  if no_ff.unwrap_or(false) {
    args.push("--no-ff".to_string());
  }
  // `--no-edit` keeps the merge from opening an editor for the commit message,
  // which a GUI child process has no way to satisfy and would hang on.
  args.push("--no-edit".to_string());
  args.push(branch);
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git branch --delete` command.
///
/// `force` selects `-D` over `-d`. The distinction is not cosmetic: `-d`
/// refuses a branch whose commits are not reachable from HEAD or an upstream,
/// which is the guard that stops an unreviewed delete from discarding work.
/// `-D` removes it regardless, so the UI must ask for it explicitly rather
/// than picking a default.
///
/// Two failures are expected and surfaced to the caller rather than
/// swallowed: deleting the checked-out branch (`cannot delete branch 'x' used
/// by worktree`) and deleting an unmerged branch without `force` (`the branch
/// 'x' is not fully merged`).
#[tauri::command]
async fn git_branch_delete(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  branch: String,
  force: Option<bool>,
) -> Result<GitResult, KiltError> {
  let args = branch_delete_args(&branch, force.unwrap_or(false))?;
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Builds the argument list for a branch delete, validating the name first.
///
/// `-d` and `-D` are not interchangeable: `-d` refuses a branch whose commits
/// are unreachable from HEAD or an upstream, which is the guard against an
/// unreviewed delete discarding work. Separated out so the flag selection is
/// unit-testable without spawning a process.
fn branch_delete_args(branch: &str, force: bool) -> Result<Vec<String>, KiltError> {
  validate_ref(branch)?;
  Ok(vec![
    "branch".to_string(),
    if force { "-D" } else { "-d" }.to_string(),
    branch.to_string(),
  ])
}

/// Branch name for `git push <remote> --delete`.
///
/// UI remote rows are named `origin/feature/x`; Git wants `feature/x` after
/// the remote. Stripping a duplicated `<remote>/` prefix here stops a stale
/// tracking name from becoming `push origin --delete origin/feature/x`.
fn remote_delete_branch_name(remote: &str, branch: &str) -> String {
  let prefix = format!("{remote}/");
  match branch.strip_prefix(&prefix) {
    Some(rest) if !rest.is_empty() => rest.to_string(),
    _ => branch.to_string(),
  }
}

/// Typed `git push <remote> --delete <branch>` command.
///
/// Deletes the branch **on the remote**, which is a different act from
/// `git branch -d`: that one removes a local branch, this one removes the
/// server's and leaves no way to undo it. The remote name is split from the
/// branch so the caller cannot pass a single unvalidated string into either
/// position.
fn branch_delete_remote_args(remote: &str, branch: &str) -> Result<Vec<String>, KiltError> {
  validate_ref(remote)?;
  let short = remote_delete_branch_name(remote, branch);
  validate_ref(&short)?;
  Ok(vec![
    "push".to_string(),
    remote.to_string(),
    "--delete".to_string(),
    short,
  ])
}

#[tauri::command]
async fn git_branch_delete_remote(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  remote: String,
  branch: String,
) -> Result<GitResult, KiltError> {
  let args = branch_delete_remote_args(&remote, &branch)?;
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git branch --unset-upstream` command.
///
/// Removes only this machine's link between a local branch and its remote
/// counterpart. The branch itself stays, and the remote branch is untouched,
/// which is what makes this the right "stop tracking" action as distinct from
/// either delete.
#[tauri::command]
async fn git_branch_untrack(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  branch: String,
) -> Result<GitResult, KiltError> {
  validate_ref(&branch)?;
  let args = vec![
    "branch".to_string(),
    "--unset-upstream".to_string(),
    branch,
  ];
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git branch -r -d <ref>` command.
///
/// Forgets a remote-tracking ref. This deletes **only the local cache entry**;
/// the branch on the server is untouched and the ref reappears on the next
/// fetch. Kept as a separate command precisely because it is easy to mistake
/// for deleting the branch itself.
#[tauri::command]
async fn git_branch_forget(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  branch: String,
) -> Result<GitResult, KiltError> {
  validate_ref(&branch)?;
  let args = vec![
    "branch".to_string(),
    "-r".to_string(),
    "-d".to_string(),
    branch,
  ];
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git rebase` command: replays `branch` onto `onto`.
///
/// Note that ours/theirs are inverted during a rebase relative to a merge:
/// "theirs" is the commit being replayed, not the branch being integrated.
/// Any conflict-resolution UI must distinguish the two operations.
#[tauri::command]
async fn git_rebase(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  branch: String,
  onto: String,
) -> Result<GitResult, KiltError> {
  validate_ref(&branch)?;
  validate_ref(&onto)?;
  run_git_blocking(
    app,
    Arc::clone(&registry),
    command_id,
    repository_path,
    vec!["rebase".to_string(), onto, branch],
  )
  .await
}

/// Rewrites the message of an existing commit on the current branch.
///
/// Message-only: the commit's tree is unchanged. HEAD is soft-reset when the
/// target is the tip; older ancestors are rewritten via `rebase --onto`. The
/// worker stays off the UI thread because the sequence includes several Git
/// child processes.
#[tauri::command]
async fn git_amend_commit_message(
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  commit_hash: String,
  message: String,
) -> Result<GitResult, KiltError> {
  let registry = Arc::clone(&registry);
  tauri::async_runtime::spawn_blocking(move || {
    amend_commit_message(
      &registry,
      &command_id,
      &repository_path,
      &commit_hash,
      &message,
    )
  })
  .await
  .map_err(|error| KiltError::Other(format!("Git worker failed: {error}")))?
}

/// Typed `git merge --abort` command: abandons an in-progress merge and
/// restores the pre-merge state. This is what keeps a conflicted merge
/// escapable from the UI rather than stranding the user in it.
#[tauri::command]
async fn git_merge_abort(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
) -> Result<GitResult, KiltError> {
  run_git_blocking(
    app,
    Arc::clone(&registry),
    command_id,
    repository_path,
    vec!["merge".to_string(), "--abort".to_string()],
  )
  .await
}

/// Typed abort command for a non-merge in-progress operation.
///
/// `merge`, `rebase`, `cherry-pick`, and `revert` each need their own
/// `--abort`; the correct one depends on which operation actually stopped, so
/// the operation is validated rather than trusted from the renderer.
#[tauri::command]
async fn git_operation_abort(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  operation: String,
) -> Result<GitResult, KiltError> {
  let operation = match operation.as_str() {
    "rebase" => git_parse::OperationInProgress::Rebase,
    "cherry-pick" => git_parse::OperationInProgress::CherryPick,
    "revert" => git_parse::OperationInProgress::Revert,
    other => {
      return Err(KiltError::InvalidArgument(format!(
        "'{other}' is not an abortable operation"
      )))
    }
  };
  run_git_blocking(
    app,
    Arc::clone(&registry),
    command_id,
    repository_path,
    operation
      .abort_args()
      .iter()
      .map(|arg| arg.to_string())
      .collect(),
  )
  .await
}

/// Typed ahead/behind command: counts commits between the current HEAD and
/// `branch`, for the merge confirmation dialog.
///
/// This runs `git for-each-ref` over `refs/heads/<branch>` and deliberately
/// does not reuse `Branch::ahead`/`Branch::behind`. Those come from
/// `%(upstream:track)` and describe distance from the *remote tracking* branch,
/// so on two branches tracking different upstreams they answer a different
/// question than the one the dialog is asking.
#[tauri::command]
async fn git_ahead_behind(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  branch: String,
) -> Result<git_parse::AheadBehindDto, KiltError> {
  validate_ref(&branch)?;
  // `for-each-ref` does not expand `%xNN` hex escapes (unlike `git log`), so
  // the format uses the decimal escape `%1e` for the record separator.
  let format_arg = format!("--format={}%1e", git_parse::AHEAD_BEHIND_FORMAT);
  let args = vec![
    "for-each-ref".to_string(),
    format_arg,
    format!("refs/heads/{branch}"),
  ];
  let result = run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await?;
  // A branch name that matches no ref yields empty stdout. That is a
  // distinguishably "no such branch" answer, not a parse failure.
  if result.stdout.trim().is_empty() {
    return Err(KiltError::InvalidArgument(format!(
      "Branch '{branch}' was not found"
    )));
  }
  git_parse::parse_ahead_behind_target(&result.stdout)
}

/// Typed `git fetch` command: fetches all remotes by default, or a single
/// named remote.
#[tauri::command]
async fn git_fetch(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  remote: Option<String>,
) -> Result<GitResult, KiltError> {
  let mut args: Vec<String> = vec!["fetch".to_string(), "--all".to_string()];
  if let Some(name) = remote {
    args.clear();
    args.push("fetch".to_string());
    validate_remote_name(&name)?;
    args.push(name);
  }
  args.push("--prune".to_string());
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git pull` command: fetches and integrates a remote branch into the
/// current branch. Default is `--ff-only` so ordinary pulls stay predictable;
/// `rebase` switches to `--rebase` for the modifier+Pull recovery path when
/// histories have diverged.
#[tauri::command]
async fn git_pull(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  remote: Option<String>,
  branch: Option<String>,
  rebase: bool,
) -> Result<GitResult, KiltError> {
  let mut args: Vec<String> = if rebase {
    vec!["pull".to_string(), "--rebase".to_string()]
  } else {
    vec!["pull".to_string(), "--ff-only".to_string()]
  };
  if let Some(name) = remote {
    validate_remote_name(&name)?;
    args.push(name);
  }
  if let Some(name) = branch {
    validate_ref(&name)?;
    args.push(name);
  }
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Typed `git push` command: pushes the current branch to a remote.
/// When `set_upstream` is true, `-u` records the upstream for future pulls.
#[tauri::command]
async fn git_push(
  app: AppHandle,
  registry: State<'_, Arc<GitProcessRegistry>>,
  command_id: String,
  repository_path: String,
  remote: String,
  branch: String,
  set_upstream: bool,
  force: bool,
) -> Result<GitResult, KiltError> {
  validate_remote_name(&remote)?;
  validate_ref(&branch)?;
  let mut args: Vec<String> = vec!["push".to_string()];
  if force {
    // `--force-with-lease` refuses to clobber commits the remote gained after
    // the last fetch, so a force push cannot silently destroy a collaborator's
    // work the way a bare `--force` does.
    args.push("--force-with-lease".to_string());
  }
  if set_upstream {
    args.push("-u".to_string());
  }
  args.push(remote);
  args.push(branch);
  run_git_blocking(app, Arc::clone(&registry), command_id, repository_path, args).await
}

/// Validates a remote name to keep it from being interpreted as an option.
fn validate_remote_name(name: &str) -> Result<(), KiltError> {
  if name.is_empty()
    || name.starts_with('-')
    || name.contains(' ')
    || name.chars().any(|c| c.is_control())
  {
    return Err(KiltError::InvalidArgument(format!(
      "Invalid remote name '{name}'"
    )));
  }
  Ok(())
}

#[cfg(test)]
mod file_open_tests {
  use super::resolve_repository_file;
  use std::fs;

  #[test]
  fn resolves_only_regular_files_inside_repository() {
    let directory = tempfile::tempdir().expect("temporary directory");
    fs::write(directory.path().join("file.txt"), "content").expect("write file");

    let resolved = resolve_repository_file(
      directory.path().to_str().expect("utf-8 temp path"),
      "file.txt",
    ).expect("resolve repository file");
    assert!(resolved.ends_with("file.txt"));
  }

  #[test]
  fn rejects_absolute_and_parent_traversal_paths() {
    let directory = tempfile::tempdir().expect("temporary directory");
    for candidate in ["../outside.txt", "/etc/passwd", "nested/../../outside.txt"] {
      assert!(resolve_repository_file(
        directory.path().to_str().expect("utf-8 temp path"),
        candidate,
      ).is_err());
    }
  }

  #[cfg(unix)]
  #[test]
  fn rejects_symlink_escape_outside_repository() {
    use std::os::unix::fs::symlink;

    let repository = tempfile::tempdir().expect("repository directory");
    let outside = tempfile::tempdir().expect("outside directory");
    fs::write(outside.path().join("secret.txt"), "secret").expect("write outside file");
    symlink(outside.path().join("secret.txt"), repository.path().join("escape.txt"))
      .expect("create symlink");

    assert!(resolve_repository_file(
      repository.path().to_str().expect("utf-8 temp path"),
      "escape.txt",
    ).is_err());
  }
}

#[cfg(test)]
mod working_tree_write_tests {
  use super::write_working_tree_file;
  use std::fs;

  #[test]
  fn writes_regular_file_inside_repository() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("file.txt");
    fs::write(&path, "before").expect("seed file");

    write_working_tree_file(
      directory.path().to_str().expect("utf-8 temp path"),
      "file.txt",
      "after",
    )
    .expect("write working tree file");

    assert_eq!(fs::read_to_string(path).expect("read file"), "after");
  }

  #[test]
  fn creates_missing_file_inside_repository() {
    let directory = tempfile::tempdir().expect("temporary directory");

    write_working_tree_file(
      directory.path().to_str().expect("utf-8 temp path"),
      "new.txt",
      "created",
    )
    .expect("write new working tree file");

    assert_eq!(
      fs::read_to_string(directory.path().join("new.txt")).expect("read file"),
      "created"
    );
  }

  #[cfg(unix)]
  #[test]
  fn rejects_symlink_escape_outside_repository() {
    use std::os::unix::fs::symlink;

    let repository = tempfile::tempdir().expect("repository directory");
    let outside = tempfile::tempdir().expect("outside directory");
    let secret = outside.path().join("secret.txt");
    fs::write(&secret, "secret").expect("write outside file");
    symlink(&secret, repository.path().join("escape.txt")).expect("create symlink");

    let result = write_working_tree_file(
      repository.path().to_str().expect("utf-8 temp path"),
      "escape.txt",
      "pwned",
    );

    assert!(result.is_err());
    assert_eq!(fs::read_to_string(&secret).expect("read outside"), "secret");
  }

  #[cfg(unix)]
  #[test]
  fn rejects_dangling_symlink_escape_outside_repository() {
    use std::os::unix::fs::symlink;

    let repository = tempfile::tempdir().expect("repository directory");
    let outside = tempfile::tempdir().expect("outside directory");
    let secret = outside.path().join("secret.txt");
    symlink(&secret, repository.path().join("escape.txt")).expect("create dangling symlink");

    let result = write_working_tree_file(
      repository.path().to_str().expect("utf-8 temp path"),
      "escape.txt",
      "pwned",
    );

    assert!(result.is_err());
    assert!(!secret.exists());
  }
}

#[cfg(all(test, target_os = "macos"))]
mod show_in_finder_tests {
  use super::{resolve_repository_finder_target, FinderTarget};
  use std::fs;

  #[test]
  fn reveals_existing_files() {
    let directory = tempfile::tempdir().expect("temporary directory");
    fs::create_dir(directory.path().join("src")).expect("create nested directory");
    fs::write(directory.path().join("src/app.ts"), "content").expect("write file");

    match resolve_repository_finder_target(
      directory.path().to_str().expect("utf-8 temp path"),
      "src/app.ts",
    ).expect("resolve finder target") {
      FinderTarget::Reveal(path) => assert!(path.ends_with("app.ts")),
      FinderTarget::Parent(_) => panic!("expected reveal for an existing file"),
    }
  }

  #[test]
  fn opens_parent_when_file_is_missing() {
    let directory = tempfile::tempdir().expect("temporary directory");
    fs::create_dir(directory.path().join("src")).expect("create nested directory");

    match resolve_repository_finder_target(
      directory.path().to_str().expect("utf-8 temp path"),
      "src/missing.ts",
    ).expect("resolve finder target") {
      FinderTarget::Parent(path) => assert!(path.ends_with("src")),
      FinderTarget::Reveal(_) => panic!("expected parent for a missing file"),
    }
  }

  #[test]
  fn rejects_absolute_and_parent_traversal_paths() {
    let directory = tempfile::tempdir().expect("temporary directory");
    for candidate in ["../outside.txt", "/etc/passwd", "nested/../../outside.txt"] {
      assert!(resolve_repository_finder_target(
        directory.path().to_str().expect("utf-8 temp path"),
        candidate,
      ).is_err());
    }
  }
}

#[cfg(test)]
mod branch_delete_tests {
  use super::{branch_delete_args, branch_delete_remote_args};

  #[test]
  fn uses_safe_delete_by_default() {
    // `-d` refuses a branch whose commits are not reachable from HEAD or an
    // upstream. That refusal is the guard against an unreviewed delete
    // discarding work, so it is the default rather than a caller preference.
    assert_eq!(
      branch_delete_args("feature/ui", false).expect("valid branch"),
      vec!["branch", "-d", "feature/ui"]
    );
  }

  #[test]
  fn uses_force_only_when_asked() {
    assert_eq!(
      branch_delete_args("feature/ui", true).expect("valid branch"),
      vec!["branch", "-D", "feature/ui"]
    );
  }

  #[test]
  fn rejects_untrusted_branch_names() {
    // The renderer is untrusted; `validate_ref` is what stops a name from
    // being read as an option or reaching Git as a path.
    for candidate in ["", "-rf", "--force", "a..b", "refs@{1}", "x:y", "a//b"] {
      assert!(
        branch_delete_args(candidate, false).is_err(),
        "'{candidate}' must be rejected"
      );
    }
  }

  #[test]
  fn rejects_traversal_in_a_branch_name() {
    assert!(branch_delete_args("../../etc", false).is_err());
    assert!(branch_delete_args("/absolute", false).is_err());
  }

  #[test]
  fn remote_delete_strips_tracking_prefix() {
    // A Branches-tab row is named `origin/feature/x`. Deleting must push
    // `--delete feature/x`, not `--delete origin/feature/x`.
    assert_eq!(
      branch_delete_remote_args("origin", "origin/feature/x").expect("valid"),
      vec!["push", "origin", "--delete", "feature/x"]
    );
    assert_eq!(
      branch_delete_remote_args("origin", "feature/x").expect("valid"),
      vec!["push", "origin", "--delete", "feature/x"]
    );
  }
}

#[cfg(test)]
mod image_diff_tests {
  use super::{encode_image_side, mime_for_image_path};
  use crate::git::CapturedBytes;

  #[test]
  fn mime_for_image_path_accepts_common_extensions() {
    assert_eq!(mime_for_image_path("logo.png"), Some("image/png"));
    assert_eq!(mime_for_image_path("assets/Photo.JPG"), Some("image/jpeg"));
    assert_eq!(mime_for_image_path("a.jpeg"), Some("image/jpeg"));
    assert_eq!(mime_for_image_path("a.gif"), Some("image/gif"));
    assert_eq!(mime_for_image_path("a.webp"), Some("image/webp"));
    assert_eq!(mime_for_image_path("a.bmp"), Some("image/bmp"));
    assert_eq!(mime_for_image_path("a.ico"), Some("image/x-icon"));
    assert_eq!(mime_for_image_path("a.avif"), Some("image/avif"));
  }

  #[test]
  fn mime_for_image_path_rejects_non_images() {
    assert_eq!(mime_for_image_path("src/App.svelte"), None);
    assert_eq!(mime_for_image_path("logo.png.txt"), None);
    assert_eq!(mime_for_image_path("a.svg"), None);
    assert_eq!(mime_for_image_path(""), None);
  }

  #[test]
  fn encode_image_side_marks_too_large_without_partial_bytes() {
    let (side, truncated) = encode_image_side(CapturedBytes::TooLarge, "image/png");
    assert!(side.is_none());
    assert!(truncated);

    let (missing, missing_truncated) = encode_image_side(CapturedBytes::Missing, "image/png");
    assert!(missing.is_none());
    assert!(!missing_truncated);

    let (present, present_truncated) =
      encode_image_side(CapturedBytes::Present(b"abc".to_vec()), "image/png");
    let present = present.expect("present side");
    assert_eq!(present.mime, "image/png");
    assert!(!present.base64.is_empty());
    assert!(!present_truncated);
  }
}
