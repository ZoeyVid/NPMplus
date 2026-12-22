"""Keep the CrowdSec security image pin current without losing fork fixes."""

import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest


REPO_ROOT = Path(__file__).resolve().parents[1]
SCRIPT = REPO_ROOT / ".github" / "scripts" / "crowdsec-version-check.sh"
REAL_DOCKERFILE = REPO_ROOT / "security-images" / "crowdsec" / "Dockerfile"

FAKE_GH = """#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_CALLS"
case "$*" in
  *releases/latest*)
    if [ -n "$TEST_GH_EXIT" ]; then
      exit "$TEST_GH_EXIT"
    fi
    printf '%s\\n' "$TEST_LATEST_TAG"
    ;;
  *"git/ref/tags/"*)
    printf 'commit %s\\n' "$TEST_TAG_SHA"
    ;;
  *"git/tags/"*)
    printf '%s\\n' "$TEST_DEREF_SHA"
    ;;
  *compare/*)
    printf '%s\\n' "$TEST_COMPARE_STATUS"
    ;;
  *)
    exit 9
    ;;
esac
"""

FAKE_CURL = """#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_CALLS"
url=""
for argument in "$@"; do
  case "$argument" in
    http*) url="$argument" ;;
  esac
done
case "$url" in
  *auth.docker.io/token*)
    printf '{"token":"faketoken"}\\n'
    ;;
  *registry-1.docker.io/v2/crowdsecurity/crowdsec/manifests/*)
    printf 'HTTP/2 200\\r\\nDocker-Content-Digest: %s\\r\\n' "$TEST_DIGEST"
    ;;
  *raw.githubusercontent.com/crowdsecurity/crowdsec/*/go.mod*)
    cat "$TEST_GOMOD"
    ;;
  *)
    exit 9
    ;;
esac
"""

DEFAULT_GOMOD = """module github.com/crowdsecurity/crowdsec

go 1.27.3

require (
\tgithub.com/getkin/kin-openapi v0.153.0
\tgithub.com/jackc/pgx/v5 v5.13.0
\tgolang.org/x/crypto v0.59.0
\tgolang.org/x/net v0.63.0
\tgolang.org/x/text v0.44.0
\tgoogle.golang.org/grpc v1.85.0
)
"""

SYNTHETIC_DOCKERFILE = """# syntax=docker/dockerfile:1.27.1@sha256:{syntax}
FROM golang:1.27.3-alpine3.24@sha256:{builder} AS builder

ARG CROWDSEC_COMMIT={commit}
ARG RE2_COMMIT={re2}
ARG GRPC_VERSION=v1.85.0
ARG X_CRYPTO_VERSION=v0.60.0
ARG YQ_VERSION=v4.50.1
ARG X_NET_VERSION=v0.64.0
ARG OTEL_VERSION=v1.47.0
ARG KIN_OPENAPI_VERSION=v0.153.0
ARG X_TEXT_VERSION=v0.44.0
ARG COMPRESS_VERSION=v1.20.2
ENV CGO_CFLAGS=-D_LARGEFILE64_SOURCE

WORKDIR /src
RUN git init && git remote add origin https://github.com/crowdsecurity/crowdsec.git && \\
\tgit fetch --depth 1 origin "$CROWDSEC_COMMIT" && git checkout --detach FETCH_HEAD && \\
\tgit fetch --depth 1 origin refs/tags/{tag}:refs/tags/{tag} && \\
\ttest "$(git rev-parse HEAD)" = "$CROWDSEC_COMMIT" && \\
\ttest "$(git rev-parse '{tag}^{{commit}}')" = "$CROWDSEC_COMMIT"
COPY parser-security_test.go pkg/database/parser_security_test.go
RUN go get "google.golang.org/grpc@$GRPC_VERSION" "golang.org/x/crypto@$X_CRYPTO_VERSION" && \\
\tgo mod tidy && go mod verify
WORKDIR /src
RUN make -j2 build BUILD_VERSION={tag} BUILD_TAG={short}-mangyan1.security.4 \\
\tBUILD_TIMESTAMP=2026-12-22T00:00:00Z DOCKER_BUILD=1 BUILD_STATIC=1

FROM docker.io/crowdsecurity/crowdsec:{tag}@sha256:{runtime}
RUN apk upgrade --no-cache -a
COPY --from=builder /out/crowdsec /usr/local/bin/
LABEL org.opencontainers.image.source="https://github.com/mangyan1/NPMplus" \\
\torg.opencontainers.image.version="{tag}-mangyan1.security.4" \\
\tio.npmplus.upstream.revision="{commit}"
"""


def synthetic_dockerfile(tag="v1.8.3", commit="a" * 40, runtime="d" * 64,
                         builder="e" * 64):
    return SYNTHETIC_DOCKERFILE.format(
        syntax="f" * 64, builder=builder, commit=commit, re2="0" * 40,
        tag=tag, short=commit[:7], runtime=runtime,
    )


@unittest.skipUnless(os.name == "posix", "workflow shell contracts run on Linux")
class CrowdSecVersionCheckTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bindir = self.root / "bin"
        self.bindir.mkdir()
        for name, body in (("gh", FAKE_GH), ("curl", FAKE_CURL)):
            shim = self.bindir / name
            shim.write_text(body)
            shim.chmod(0o755)
        self.calls = self.root / "calls"
        self.calls.write_text("")
        self.output = self.root / "github_output"
        self.output.write_text("")
        self.body = self.root / "pr_body.md"
        self.gomod = self.root / "go.mod"
        self.write(self.gomod, DEFAULT_GOMOD)
        self.dockerfile = self.root / "Dockerfile"
        self.env = {
            **os.environ,
            "PATH": f"{self.bindir}{os.pathsep}{os.environ['PATH']}",
            "TEST_CALLS": str(self.calls),
            "TEST_LATEST_TAG": "v1.8.4",
            "TEST_TAG_SHA": "b" * 40,
            "TEST_DEREF_SHA": "b" * 40,
            "TEST_COMPARE_STATUS": "ahead",
            "TEST_GH_EXIT": "",
            "TEST_DIGEST": "sha256:" + "c" * 64,
            "TEST_GOMOD": str(self.gomod),
            "GITHUB_OUTPUT": str(self.output),
            "PR_BODY_FILE": str(self.body),
        }

    @staticmethod
    def write(path, text):
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)

    @staticmethod
    def read(path):
        with open(path, "r", encoding="utf-8", newline="") as handle:
            return handle.read()

    def run_script(self, *args):
        return subprocess.run(
            ["bash", str(SCRIPT), *args],
            cwd=str(self.root),
            env=self.env,
            capture_output=True,
            text=True,
        )

    def outputs(self):
        parsed = {}
        for line in self.read(self.output).splitlines():
            if "=" in line:
                key, _, value = line.partition("=")
                parsed[key] = value
        return parsed

    def use_real_dockerfile(self):
        self.write(self.dockerfile, REAL_DOCKERFILE.read_text(encoding="utf-8"))

    def pinned_tag(self):
        match = re.search(r"BUILD_VERSION=(v[0-9][0-9.]*)", self.read(self.dockerfile))
        self.assertIsNotNone(match, "Dockerfile carries no BUILD_VERSION pin")
        return match.group(1)

    @staticmethod
    def bump_patch(tag):
        major, minor, patch = tag.lstrip("v").split(".")
        return f"v{major}.{minor}.{int(patch) + 1}"

    def test_current_pin_is_not_proposed(self):
        self.use_real_dockerfile()
        self.env["TEST_LATEST_TAG"] = self.pinned_tag()
        before = self.dockerfile.read_bytes()
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.outputs().get("available"), "false")
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_newer_stable_release_is_proposed(self):
        self.use_real_dockerfile()
        latest = self.bump_patch(self.pinned_tag())
        self.env["TEST_LATEST_TAG"] = latest
        before = self.dockerfile.read_bytes()
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.outputs().get("available"), "true")
        self.assertEqual(self.outputs().get("latest"), latest)
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_numeric_version_order_wins_over_lexicographic(self):
        self.write(self.dockerfile, synthetic_dockerfile(tag="v1.8.3"))
        self.env["TEST_LATEST_TAG"] = "v1.8.10"
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.outputs().get("available"), "true")

    def test_older_release_never_downgrades(self):
        self.write(self.dockerfile, synthetic_dockerfile(tag="v1.8.3"))
        self.env["TEST_LATEST_TAG"] = "v1.8.2"
        before = self.dockerfile.read_bytes()
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.outputs().get("available"), "false")
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_prerelease_tag_fails_closed(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.env["TEST_LATEST_TAG"] = "v1.9.0-rc1"
        before = self.dockerfile.read_bytes()
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("available", self.outputs())
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_malformed_tag_fails_closed(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.env["TEST_LATEST_TAG"] = "1.9.0"
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 2)

    def test_release_api_failure_fails_closed(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.env["TEST_GH_EXIT"] = "1"
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 2)

    def test_non_forward_candidate_is_not_proposed(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.env["TEST_COMPARE_STATUS"] = "behind"
        before = self.dockerfile.read_bytes()
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.outputs().get("available"), "false")
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_diverged_history_fails_closed(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.env["TEST_COMPARE_STATUS"] = "diverged"
        result = self.run_script("check", str(self.dockerfile))
        self.assertEqual(result.returncode, 2)

    def test_bump_applies_mechanical_pins(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        result = self.run_script(
            "bump", str(self.dockerfile), "v1.8.4")
        self.assertEqual(result.returncode, 0, result.stderr)
        bumped = self.read(self.dockerfile)
        self.assertIn("ARG CROWDSEC_COMMIT=" + "b" * 40, bumped)
        self.assertNotIn("a" * 40, bumped)
        self.assertIn("refs/tags/v1.8.4:refs/tags/v1.8.4", bumped)
        self.assertIn("'v1.8.4^{commit}'", bumped)
        self.assertNotIn("v1.8.3", bumped)
        self.assertIn(
            "BUILD_VERSION=v1.8.4 BUILD_TAG=bbbbbbb-mangyan1.security.5", bumped)
        self.assertIn(
            "FROM docker.io/crowdsecurity/crowdsec:v1.8.4@sha256:" + "c" * 64,
            bumped)
        self.assertIn('image.version="v1.8.4-mangyan1.security.5"', bumped)
        self.assertIn('io.npmplus.upstream.revision="' + "b" * 40 + '"', bumped)
        self.assertNotIn("d" * 64, bumped)
        self.assertEqual(self.outputs().get("new_tag"), "v1.8.4")
        self.assertEqual(self.outputs().get("new_commit"), "b" * 40)
        self.assertEqual(self.outputs().get("build_tag"),
                         "bbbbbbb-mangyan1.security.5")
        body = self.read(self.body)
        self.assertIn("compare/", body)
        self.assertIn("- [ ]", body)

    def test_bump_refuses_downgrade(self):
        self.write(self.dockerfile, synthetic_dockerfile(tag="v1.8.3"))
        before = self.dockerfile.read_bytes()
        result = self.run_script("bump", str(self.dockerfile), "v1.8.2")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_bump_raises_only_conflicting_floors(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.write(self.gomod, DEFAULT_GOMOD.replace(
            "google.golang.org/grpc v1.85.0", "google.golang.org/grpc v1.86.0"))
        result = self.run_script("bump", str(self.dockerfile), "v1.8.4")
        self.assertEqual(result.returncode, 0, result.stderr)
        bumped = self.read(self.dockerfile)
        self.assertIn("ARG GRPC_VERSION=v1.86.0", bumped)
        self.assertIn("ARG X_CRYPTO_VERSION=v0.60.0", bumped)
        self.assertIn("ARG X_NET_VERSION=v0.64.0", bumped)
        self.assertIn("grpc v1.85.0->v1.86.0", self.read(self.body))

    def test_bump_flags_builder_jump_in_body(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.write(self.gomod, DEFAULT_GOMOD.replace("go 1.27.3", "go 1.28.0"))
        result = self.run_script("bump", str(self.dockerfile), "v1.8.4")
        self.assertEqual(result.returncode, 0, result.stderr)
        body = self.read(self.body)
        self.assertIn("BUILDER ACTION REQUIRED", body)
        self.assertIn("1.28.0", body)

    def test_bump_notes_sufficient_builder(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        result = self.run_script("bump", str(self.dockerfile), "v1.8.4")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("satisfies the new go directive", self.read(self.body))

    def test_bump_failure_leaves_dockerfile_intact(self):
        self.write(self.dockerfile, synthetic_dockerfile())
        self.env["TEST_DIGEST"] = "not-a-digest"
        before = self.dockerfile.read_bytes()
        result = self.run_script("bump", str(self.dockerfile), "v1.8.4")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_bump_rejects_changed_dockerfile_shape(self):
        self.write(self.dockerfile, synthetic_dockerfile().replace(
            "FROM docker.io/crowdsecurity/crowdsec:v1.8.3@sha256:" + "d" * 64,
            "# runtime base line removed"))
        before = self.dockerfile.read_bytes()
        result = self.run_script("bump", str(self.dockerfile), "v1.8.4")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.dockerfile.read_bytes(), before)

    def test_real_dockerfile_bump_shape(self):
        self.use_real_dockerfile()
        pinned = self.pinned_tag()
        latest = self.bump_patch(pinned)
        self.env["TEST_LATEST_TAG"] = latest
        result = self.run_script("bump", str(self.dockerfile), latest)
        self.assertEqual(result.returncode, 0, result.stderr)
        bumped = self.read(self.dockerfile)
        self.assertIn("ARG CROWDSEC_COMMIT=" + "b" * 40, bumped)
        self.assertIn(f"refs/tags/{latest}:refs/tags/{latest}", bumped)
        self.assertIn(f"'{latest}^{{commit}}'", bumped)
        self.assertIn(
            f"FROM docker.io/crowdsecurity/crowdsec:{latest}@sha256:" + "c" * 64,
            bumped)
        self.assertNotIn(pinned, bumped)


if __name__ == "__main__":
    unittest.main()