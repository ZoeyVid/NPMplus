#!/usr/bin/env bash
set -euo pipefail

# Resolve the latest stable CrowdSec release and keep the fork's security
# Dockerfile pinned to it. Fail closed: any resolution problem exits 2 and
# never proposes a bump.
#
# Modes:
#   check <dockerfile>
#       Exit 0 when the pin is current with or newer than the latest stable
#       release, 1 when a newer stable release exists, 2 on any failure.
#       Appends pinned=, latest= and available= to $GITHUB_OUTPUT when set.
#   bump <dockerfile> <new-tag>
#       Apply the mechanical pin bump (source commit, tag refs, version
#       stamps, runtime base digest, dependency floors at the maximum of
#       fork floor and upstream requirement) and write the pull-request body
#       checklist to $PR_BODY_FILE. Exit 0 on success, 2 on failure; the
#       Dockerfile is restored byte-for-byte when any edit or assertion
#       fails. Appends new_tag=, new_commit=, new_digest= and build_tag= to
#       $GITHUB_OUTPUT when set.

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mode="${1:?usage: crowdsec-version-check.sh check|bump <dockerfile> [new-tag]}"
dockerfile="${2:?usage: crowdsec-version-check.sh check|bump <dockerfile> [new-tag]}"
new_tag="${3:-}"
repository="crowdsecurity/crowdsec"

fail() {
  echo "crowdsec-version-check: $*" >&2
  exit 2
}

[ -f "$dockerfile" ] || fail "Dockerfile not found: $dockerfile"

pinned_version="$(sed -n 's/.*BUILD_VERSION=\(v[0-9][0-9.]*\).*/\1/p' "$dockerfile")"
pinned_count="$(grep -c 'BUILD_VERSION=v' "$dockerfile" || true)"
if [ "$pinned_count" != 1 ]; then
  fail "expected exactly one BUILD_VERSION pin, found $pinned_count"
fi
[[ "$pinned_version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
  fail "unparsable BUILD_VERSION pin: '$pinned_version'"

pinned_commit="$(sed -n 's/^ARG CROWDSEC_COMMIT=\([0-9a-f]\{40\}\).*/\1/p' "$dockerfile")"
[[ "$pinned_commit" =~ ^[0-9a-f]{40}$ ]] || fail "unparsable CROWDSEC_COMMIT pin"

version_newer() {
  # Return 0 when $1 is strictly newer than $2 (both vMAJOR.MINOR.PATCH or
  # bare MAJOR.MINOR.PATCH); numeric order, never lexicographic.
  local a="${1#v}" b="${2#v}"
  local a_major a_minor a_patch b_major b_minor b_patch
  IFS='.' read -r a_major a_minor a_patch <<< "$a"
  IFS='.' read -r b_major b_minor b_patch <<< "$b"
  if [ "$a_major" -gt "$b_major" ]; then return 0; fi
  if [ "$a_major" -lt "$b_major" ]; then return 1; fi
  if [ "$a_minor" -gt "$b_minor" ]; then return 0; fi
  if [ "$a_minor" -lt "$b_minor" ]; then return 1; fi
  [ "$a_patch" -gt "$b_patch" ]
}

resolve_commit() {
  local object type sha
  object="$(gh api "repos/$repository/git/ref/tags/$1" --jq '.object | "\(.type) \(.sha)"')" || {
    echo "crowdsec-version-check: unable to resolve tag $1" >&2
    return 2
  }
  type="${object%% *}"
  sha="${object##* }"
  if [ "$type" = "tag" ]; then
    sha="$(gh api "repos/$repository/git/tags/$sha" --jq .object.sha)" || {
      echo "crowdsec-version-check: unable to dereference the tag object for $1" >&2
      return 2
    }
  fi
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || {
    echo "crowdsec-version-check: resolved a non-commit object for $1" >&2
    return 2
  }
  echo "$sha"
}

runtime_digest() {
  local token headers digest
  token="$(curl -fsSL "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$repository:pull" |
    sed -n 's/.*"token":"\([^"]*\)".*/\1/p')" || return 2
  [ -n "$token" ] || return 2
  headers="$(curl -fsSLI \
    -H "Authorization: Bearer ${token}" \
    -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json" \
    "https://registry-1.docker.io/v2/$repository/manifests/$1")" || return 2
  digest="$(printf '%s\n' "$headers" |
    sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p' | tr -d '\r')"
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 2
  echo "$digest"
}

case "$mode" in
  check)
    latest="$(gh api "repos/$repository/releases/latest" --jq .tag_name)" ||
      fail "unable to resolve the latest stable release"
    [[ "$latest" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
      fail "refusing to propose the non-stable tag '$latest'"
    available=false
    if version_newer "$latest" "$pinned_version"; then
      candidate="$(resolve_commit "$latest")" || exit 2
      if bash "$script_dir/check-forward-update.sh" "$repository" "$pinned_commit" "$candidate"; then
        available=true
        echo "Newer stable CrowdSec release ${latest} (pinned ${pinned_version})."
      else
        status=$?
        if [ "$status" -eq 1 ]; then
          echo "Latest stable ${latest} is already included in the pin ${pinned_version}."
        else
          fail "forward-update guard failed with status ${status}"
        fi
      fi
    else
      echo "Pinned ${pinned_version} is current with the latest stable release (${latest})."
    fi
    if [ -n "${GITHUB_OUTPUT:-}" ]; then
      printf 'pinned=%s\nlatest=%s\navailable=%s\n' \
        "$pinned_version" "$latest" "$available" >> "$GITHUB_OUTPUT"
    fi
    if [ "$available" = true ]; then
      exit 1
    fi
    exit 0
    ;;
  bump)
    [ -n "$new_tag" ] || fail "bump requires the new tag as its third argument"
    [[ "$new_tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
      fail "refusing the non-stable tag '$new_tag'"
    if ! version_newer "$new_tag" "$pinned_version"; then
      fail "refusing to move the pin from ${pinned_version} to ${new_tag} (not a forward update)"
    fi
    body_file="${PR_BODY_FILE:?PR_BODY_FILE must name the pull-request body file}"

    # Every edit below keys on a line that must exist exactly once; a shape
    # change fails the bump instead of silently editing the wrong line.
    expect_anchor() {
      local pattern="$1" label="$2" hits
      hits="$(grep -c "$pattern" "$dockerfile" || true)"
      if [ "$hits" != 1 ]; then
        fail "Dockerfile shape changed: $label matched $hits lines (expected 1)"
      fi
    }
    expect_anchor '^ARG CROWDSEC_COMMIT=' 'the CROWDSEC_COMMIT arg'
    expect_anchor 'refs/tags/v' 'the tag fetch refs'
    expect_anchor "rev-parse 'v" 'the tag commit test'
    expect_anchor 'BUILD_VERSION=v' 'the BUILD_VERSION stamp'
    expect_anchor 'BUILD_TIMESTAMP=' 'the BUILD_TIMESTAMP stamp'
    expect_anchor '^FROM golang:' 'the golang builder base'
    expect_anchor '^FROM docker\.io/crowdsecurity/crowdsec:' 'the runtime base'
    expect_anchor 'org\.opencontainers\.image\.version=' 'the image version label'
    expect_anchor 'io\.npmplus\.upstream\.revision=' 'the upstream revision label'

    old_digest="$(sed -n 's|^FROM docker\.io/crowdsecurity/crowdsec:[^@ ]*@\([0-9a-zA-Z:]*\).*$|\1|p' "$dockerfile")"
    [[ "$old_digest" =~ ^sha256:[0-9a-f]{64}$ ]] ||
      fail "unparsable runtime base digest"
    sequence="$(sed -n 's/.*BUILD_TAG=[0-9a-f]*-mangyan1\.security\.\([0-9]*\).*/\1/p' "$dockerfile")"
    [[ "$sequence" =~ ^[0-9]+$ ]] || fail "unparsable BUILD_TAG security sequence"
    builder_go="$(sed -n 's|^FROM golang:\([0-9.]*\)-alpine.*|\1|p' "$dockerfile")"
    [[ "$builder_go" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "unparsable builder Go version"

    new_commit="$(resolve_commit "$new_tag")" || exit 2
    if ! bash "$script_dir/check-forward-update.sh" "$repository" "$pinned_commit" "$new_commit"; then
      fail "forward-update guard rejected ${new_tag}"
    fi
    new_digest="$(runtime_digest "$new_tag")" ||
      fail "unable to resolve the runtime base digest for ${new_tag}"
    gomod="$(curl -fsSL "https://raw.githubusercontent.com/$repository/$new_tag/go.mod")" ||
      fail "unable to fetch the ${new_tag} go.mod"
    go_directive="$(awk '$1 == "go" { print $2; exit }' <<< "$gomod")"
    [ -n "$go_directive" ] || fail "the ${new_tag} go.mod declares no go directive"

    new_short="${new_commit:0:7}"
    next_sequence=$((sequence + 1))
    build_timestamp="$(date -u +%Y-%m-%dT00:00:00Z)"
    builder_needed=false
    if version_newer "$go_directive" "$builder_go"; then
      builder_needed=true
    fi

    # Floors move to the maximum of the fork floor and the new upstream
    # requirement; modules without a fork pin are left to upstream.
    floor_plan=()
    raised_floors=""
    for pair in \
      "GRPC_VERSION:google.golang.org/grpc" \
      "X_CRYPTO_VERSION:golang.org/x/crypto" \
      "X_NET_VERSION:golang.org/x/net" \
      "COMPRESS_VERSION:github.com/klauspost/compress" \
      "KIN_OPENAPI_VERSION:github.com/getkin/kin-openapi" \
      "OTEL_VERSION:go.opentelemetry.io/otel" \
      "X_TEXT_VERSION:golang.org/x/text"
    do
      arg="${pair%%:*}"
      module="${pair#*:}"
      current="$(sed -n "s/^ARG ${arg}=\\(v[0-9.]*\\).*/\\1/p" "$dockerfile")"
      [ -n "$current" ] || continue
      required="$(awk -v module="$module" '$1 == module { print $2; exit }' <<< "$gomod")"
      [ -n "$required" ] || continue
      if version_newer "$required" "$current"; then
        floor_plan+=("${arg}=${required}")
        raised_floors="${raised_floors}- ${module} ${current}->${required}"$'\n'
      fi
    done

    backup="$(mktemp)"
    cp "$dockerfile" "$backup"
    apply_bump_edits() {
      local entry arg version
      sed -i "s|^ARG CROWDSEC_COMMIT=.*$|ARG CROWDSEC_COMMIT=${new_commit}|" "$dockerfile" || return 1
      sed -i "s|refs/tags/v[0-9.]*:refs/tags/v[0-9.]*|refs/tags/${new_tag}:refs/tags/${new_tag}|" "$dockerfile" || return 1
      sed -i "s|rev-parse 'v[0-9.]*|rev-parse '${new_tag}|" "$dockerfile" || return 1
      sed -i "s|BUILD_VERSION=v[0-9.]* BUILD_TAG=[0-9a-f]*-mangyan1[.]security[.][0-9]*|BUILD_VERSION=${new_tag} BUILD_TAG=${new_short}-mangyan1.security.${next_sequence}|" "$dockerfile" || return 1
      sed -i "s|BUILD_TIMESTAMP=[^ ]*|BUILD_TIMESTAMP=${build_timestamp}|" "$dockerfile" || return 1
      sed -i "s|^FROM docker[.]io/crowdsecurity/crowdsec:.*$|FROM docker.io/crowdsecurity/crowdsec:${new_tag}@${new_digest}|" "$dockerfile" || return 1
      sed -i "s|org[.]opencontainers[.]image[.]version=.v[0-9.]*-mangyan1[.]security[.][0-9]*|org.opencontainers.image.version=\"${new_tag}-mangyan1.security.${next_sequence}\"|" "$dockerfile" || return 1
      sed -i "s|io[.]npmplus[.]upstream[.]revision=.[0-9a-f]*|io.npmplus.upstream.revision=\"${new_commit}\"|" "$dockerfile" || return 1
      for entry in "${floor_plan[@]}"; do
        arg="${entry%%=*}"
        version="${entry#*=}"
        sed -i "s|^ARG ${arg}=.*$|ARG ${arg}=${version}|" "$dockerfile" || return 1
      done
      grep -q "ARG CROWDSEC_COMMIT=${new_commit}" "$dockerfile" || return 1
      grep -qF "refs/tags/${new_tag}:refs/tags/${new_tag}" "$dockerfile" || return 1
      grep -qF "rev-parse '${new_tag}^{commit}'" "$dockerfile" || return 1
      grep -qF "BUILD_VERSION=${new_tag} BUILD_TAG=${new_short}-mangyan1.security.${next_sequence}" "$dockerfile" || return 1
      grep -qF "FROM docker.io/crowdsecurity/crowdsec:${new_tag}@${new_digest}" "$dockerfile" || return 1
      grep -qF "image.version=\"${new_tag}-mangyan1.security.${next_sequence}\"" "$dockerfile" || return 1
      grep -qF "io.npmplus.upstream.revision=\"${new_commit}\"" "$dockerfile" || return 1
      ! grep -q "${pinned_commit}" "$dockerfile" || return 1
      ! grep -q "${old_digest}" "$dockerfile" || return 1
      for entry in "${floor_plan[@]}"; do
        arg="${entry%%=*}"
        version="${entry#*=}"
        grep -q "^ARG ${arg}=${version}$" "$dockerfile" || return 1
      done
    }
    if ! apply_bump_edits; then
      cp "$backup" "$dockerfile"
      rm -f "$backup"
      fail "the bump edits or assertions failed; the Dockerfile was restored"
    fi
    rm -f "$backup"

    {
      echo "CrowdSec upstream ${new_tag} is newer than the pinned ${pinned_version}. This pull request carries the mechanical pin bump from the crowdsec-version-check workflow."
      echo
      echo "- source commit: ${pinned_commit} -> ${new_commit} (tag ${new_tag})"
      echo "- runtime base: docker.io/crowdsecurity/crowdsec:${new_tag}@${new_digest}"
      echo "- BUILD_TAG: ${new_short}-mangyan1.security.${next_sequence}"
      if [ -n "$raised_floors" ]; then
        echo "- dependency floors raised to the maximum of fork floor and upstream requirement:"
        printf '%s' "$raised_floors"
      else
        echo "- dependency floors: unchanged (every fork floor is at or above the new upstream requirement)"
      fi
      if [ "$builder_needed" = true ]; then
        echo "- BUILDER ACTION REQUIRED: the new go.mod declares 'go ${go_directive}'; the builder golang:${builder_go}-alpine is older. Bump the builder image (probe the exact Alpine tag and manifest-list digest first)."
      else
        echo "- builder: golang:${builder_go}-alpine satisfies the new go directive (${go_directive})."
      fi
      echo
      echo "Before merging, complete the manual re-evaluation:"
      echo "- [ ] Re-assess every fork floor against ${new_tag}'s full go.mod require set; run the MVS cascade check across all pins in the single go get (a raised module can require another pin higher)."
      echo "- [ ] Update security-images/crowdsec/README.md version references and add the CHANGELOG Unreleased entry."
      echo "- [ ] Verify parser-security_test.go and postgres-smoke.py still match the new source layout."
      echo "- [ ] Candidate CI (both architectures, no-exceptions trivy at MEDIUM+) must be green. A GITHUB_TOKEN pull request does not trigger pull_request workflows: re-push a commit to the branch or dispatch the Security Images workflow on it."
      echo "- [ ] FORK.md note for the rebuild decision."
      echo
      echo "Compare: https://github.com/${repository}/compare/${pinned_commit}...${new_commit}"
    } > "$body_file" || {
      fail "unable to write the pull-request body"
    }

    if [ -n "${GITHUB_OUTPUT:-}" ]; then
      {
        printf 'new_tag=%s\n' "$new_tag"
        printf 'new_commit=%s\n' "$new_commit"
        printf 'new_digest=%s\n' "$new_digest"
        printf 'build_tag=%s\n' "${new_short}-mangyan1.security.${next_sequence}"
      } >> "$GITHUB_OUTPUT"
    fi
    echo "Bumped the CrowdSec security image pin to ${new_tag} (${new_short}-mangyan1.security.${next_sequence})."
    ;;
  *)
    fail "unknown mode '$mode' (expected check or bump)"
    ;;
esac