//! Host-provider boundary (Phase 7).
//!
//! Providers describe what a remote *host* supports. This is deliberately
//! separate from local Git operations: fetching and pushing work through the
//! Git layer for any provider, while provider capabilities only advertise
//! extra features (pull requests, issues, `gh`/MCP integrations) that stay
//! deferred beyond the MVP.

use serde::{Deserialize, Serialize};

use crate::git::KiltError;
use crate::git_parse::normalize_remote_url;

/// Identifier for a supported remote host provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HostProviderId {
  Github,
  Gitlab,
  Bitbucket,
  Unknown,
}

impl HostProviderId {
  pub fn as_str(&self) -> &'static str {
    match self {
      HostProviderId::Github => "github",
      HostProviderId::Gitlab => "gitlab",
      HostProviderId::Bitbucket => "bitbucket",
      HostProviderId::Unknown => "unknown",
    }
  }

  /// Maps the free-form provider string emitted by `normalize_remote_url`.
  pub fn from_provider_str(raw: &str) -> Self {
    match raw {
      "github" => HostProviderId::Github,
      "gitlab" => HostProviderId::Gitlab,
      "bitbucket" => HostProviderId::Bitbucket,
      _ => HostProviderId::Unknown,
    }
  }
}

/// What Kilt supports for a provider. Capabilities are separate from local
/// Git operations and stay conservative until a feature actually ships.
#[derive(Debug, Clone, Serialize)]
pub struct HostCapabilitiesDto {
  pub id: HostProviderId,
  pub supports_fetch: bool,
  pub supports_push: bool,
  /// Pull requests are deferred beyond the MVP.
  pub supports_pull_requests: bool,
  /// Issues are deferred beyond the MVP.
  pub supports_issues: bool,
}

/// Capabilities per provider. Every provider supports plain Git fetch/push;
/// anything host-specific stays off until implemented.
pub fn capabilities_for(provider: HostProviderId) -> HostCapabilitiesDto {
  HostCapabilitiesDto {
    id: provider,
    supports_fetch: true,
    supports_push: true,
    supports_pull_requests: false,
    supports_issues: false,
  }
}

/// Resolved host metadata for one remote. The URL is always the redacted
/// form; credentials are never included in the DTO or persisted state.
#[derive(Debug, Clone, Serialize)]
pub struct HostInfoDto {
  pub provider: HostProviderId,
  pub host: String,
  pub owner_repo: Option<String>,
  /// Redacted remote URL (no credentials).
  pub url: String,
  pub capabilities: HostCapabilitiesDto,
}

/// Parses a remote URL into host metadata without any network access or
/// authentication. Delegates URL parsing and redaction to `git_parse`.
pub fn host_info_from_url(raw: &str) -> Result<HostInfoDto, KiltError> {
  let info = normalize_remote_url(raw)?;
  let provider = HostProviderId::from_provider_str(&info.provider);
  Ok(HostInfoDto {
    provider,
    host: info.host,
    owner_repo: info.owner_repo,
    url: info.url,
    capabilities: capabilities_for(provider),
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn detects_github_from_https_url() {
    let info = host_info_from_url("https://github.com/owner/repo.git").expect("parse");
    assert_eq!(info.provider, HostProviderId::Github);
    assert_eq!(info.host, "github.com");
    assert_eq!(info.owner_repo.as_deref(), Some("owner/repo"));
    assert!(info.capabilities.supports_fetch);
    assert!(info.capabilities.supports_push);
  }

  #[test]
  fn detects_github_from_scp_style_url() {
    let info = host_info_from_url("git@github.com:owner/repo.git").expect("parse");
    assert_eq!(info.provider, HostProviderId::Github);
    assert_eq!(info.owner_repo.as_deref(), Some("owner/repo"));
  }

  #[test]
  fn detects_gitlab_and_bitbucket() {
    let gitlab = host_info_from_url("https://gitlab.example.com/group/proj.git").expect("parse");
    assert_eq!(gitlab.provider, HostProviderId::Gitlab);
    let bitbucket = host_info_from_url("git@bitbucket.org:team/repo.git").expect("parse");
    assert_eq!(bitbucket.provider, HostProviderId::Bitbucket);
  }

  #[test]
  fn unknown_hosts_are_normalized_without_error() {
    let info = host_info_from_url("https://git.example.acme/team/repo").expect("parse");
    assert_eq!(info.provider, HostProviderId::Unknown);
    assert_eq!(info.host, "git.example.acme");
    assert_eq!(info.owner_repo.as_deref(), Some("team/repo"));
  }

  #[test]
  fn capabilities_stay_conservative_for_every_provider() {
    for provider in [
      HostProviderId::Github,
      HostProviderId::Gitlab,
      HostProviderId::Bitbucket,
      HostProviderId::Unknown,
    ] {
      let caps = capabilities_for(provider);
      assert!(!caps.supports_pull_requests, "{provider:?}");
      assert!(!caps.supports_issues, "{provider:?}");
    }
  }

  #[test]
  fn credentials_never_reach_host_info() {
    let info = host_info_from_url("https://user:s3cret@github.com/owner/repo.git").expect("parse");
    assert!(!info.url.contains("s3cret"));
    assert!(info.url.contains("***"));
  }

  #[test]
  fn empty_url_is_rejected() {
    let error = host_info_from_url("   ").expect_err("must reject empty url");
    assert!(matches!(error, KiltError::Other(_)));
  }

  #[test]
  fn provider_id_round_trips_through_strings() {
    for provider in [
      HostProviderId::Github,
      HostProviderId::Gitlab,
      HostProviderId::Bitbucket,
      HostProviderId::Unknown,
    ] {
      assert_eq!(
        HostProviderId::from_provider_str(provider.as_str()),
        provider
      );
    }
  }
}
