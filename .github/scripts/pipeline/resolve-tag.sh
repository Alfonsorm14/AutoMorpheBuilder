#!/usr/bin/env bash
# resolve-tag.sh — resolve the latest release tag for a GitHub repo given a branch
#
# Usage:
#   source .github/scripts/pipeline/resolve-tag.sh
#   tag="$(resolve_release_tag "owner/repo" "branch")"
#
# Build callers use gh. PUBLIC_RELEASE_LOOKUP=1 uses the public API anonymously.

public_release_tag() {
  local repo="$1" branch="$2" base response status stable='' releases selected=''
  base="https://api.github.com/repos/$repo/releases"
  response="$(curl -sS --retry 2 --max-time 30 --write-out '\n%{http_code}' -- "$base/latest")" || return 1
  status="${response##*$'\n'}"
  case "$status" in
    200) stable="$(jq -er '.tag_name | strings | select(length > 0)' <<< "${response%$'\n'*}")" || return 1 ;;
    404) ;;
    *) log_error "GitHub release lookup for $repo returned HTTP $status"; return 1 ;;
  esac

  if [ "$branch" != main ] || [ -z "$stable" ]; then
    releases="$(curl -fsS --retry 2 --max-time 30 -- "$base?per_page=100")" || return 1
    if [ "$branch" != main ]; then
      selected="$(jq -r '[.[] | select(.draft != true and (
        ((.target_commitish // "") | ascii_downcase) == "dev" or .prerelease == true
        or ((.tag_name // "") | ascii_downcase | test("(^|[-_.])(dev|beta|alpha|rc)"))
      ))][0].tag_name // empty' <<< "$releases")" || return 1
    fi
    if [ -z "$stable" ]; then
      stable="$(jq -r 'map(select(.draft != true)) | (map(select(.prerelease != true))[0] // .[0]).tag_name // empty' <<< "$releases")" || return 1
    fi
  fi

  local tag="${selected:-$stable}"
  if [ -z "$tag" ]; then
    log_error "Could not resolve a public release for $repo (branch=$branch)."
    return 1
  fi
  printf '%s\n' "$tag" | tr -d '\r'
}

resolve_release_tag() {
  local repo="$1"
  local branch="$2"
  local stable_tag selected_tag

  # Non-GitHub patch sources (e.g. "gitlab:owner/project") resolve through
  # patch-source-runtime.js, which reads the forge's own registry and is unit
  # tested without network. `gh` cannot address them at all.
  if [ "$(node "$(dirname "${BASH_SOURCE[0]}")/../patch-source-runtime.js" host "$repo")" != "github" ]; then
    selected_tag="$(node "$(dirname "${BASH_SOURCE[0]}")/../patch-source-runtime.js" tag "$repo" "$branch" | tr -d '\r\n')" || {
      log_error "Could not resolve patches tag for ${repo} (branch=${branch})."
      exit 1
    }
    if [ -z "$selected_tag" ]; then
      log_error "Could not resolve patches tag for ${repo} (branch=${branch})."
      exit 1
    fi
    echo "$selected_tag"
    return 0
  fi

  if [ "${PUBLIC_RELEASE_LOOKUP:-0}" = 1 ]; then
    public_release_tag "$repo" "$branch"
    return
  fi

  # Prefer the latest non-prerelease release (gh release view's default).
  # Fall back to the latest release of any kind if the repo only ships
  # pre-releases/drafts (e.g. an in-progress dev tag) so the build can
  # still proceed. Redirect 2>/dev/null so "release not found" can't
  # leak into the captured stdout on older gh versions.
  stable_tag="$(gh release view --repo "$repo" --json tagName -q .tagName 2>/dev/null || true)"
  if [ -z "$stable_tag" ]; then
    log_warn "No stable release found for ${repo}; falling back to latest release (pre-release/draft)."
    stable_tag="$(gh release list --repo "$repo" --limit 1 --exclude-drafts --exclude-pre-releases --json tagName -q '.[0].tagName // empty' 2>/dev/null || true)"
    if [ -z "$stable_tag" ]; then
      stable_tag="$(gh release list --repo "$repo" --limit 1 --exclude-drafts --json tagName -q '.[0].tagName // empty' 2>/dev/null || true)"
    fi
  fi

  if [ "$branch" = "main" ]; then
    selected_tag="$stable_tag"
  else
    # An API error must not look like "no releases": that would quietly build
    # the wrong patches. Retry, then stop.
    local attempt listed=false
    for attempt in 1 2 3; do
      if selected_tag="$(
      gh api "repos/${repo}/releases?per_page=100" --jq '
        [ .[]
          | select(
              (.draft != true)
              and (
              ((.target_commitish // "" | ascii_downcase) == "dev")
              or (.prerelease == true)
              or ((.tag_name // "" | ascii_downcase | test("(^|[-_.])(dev|beta|alpha|rc)")))
              )
            )
        ][0].tag_name // empty
      '
      )"; then
        listed=true
        break
      fi
      log_warn "Listing releases for ${repo} failed (attempt ${attempt}/3)."
      sleep 3
    done
    if [ "$listed" != "true" ]; then
      log_error "Could not list releases for ${repo}; not falling back to another tag."
      exit 1
    fi
    if [ -z "$selected_tag" ]; then
      log_warn "No dev-style release found for ${repo}; falling back to latest."
      selected_tag="$stable_tag"
    fi
  fi

  if [ -z "$selected_tag" ]; then
    log_error "Could not resolve release tag for ${repo} (branch=${branch})."
    exit 1
  fi

  # Strip any CR/LF the upstream release API might have returned.
  # resolve_release_tag's output is written to $GITHUB_OUTPUT via
  # KEY=VALUE lines; a newline in the tag would inject extra keys.
  selected_tag="${selected_tag//$'\r'/}"
  selected_tag="${selected_tag//$'\n'/}"
  echo "$selected_tag"
}
