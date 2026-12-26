"""Exercise the installer's bot-challenge enablement fragment on disposable paths.

The posture follows docs.crowdsec.net/docs/next/appsec/bot_detection/{enable,configuration}:
the crowdsecurity/appsec-bot-challenge collection, scoring + ONE threshold config,
good-bot and path exclusions, and a persistent master_secret overlay so restarts
do not invalidate issued challenge cookies.
"""
from pathlib import Path
import os
import re
import subprocess
import tempfile
import unittest

SOURCE = (Path(__file__).resolve().parents[1] / "setup-npmplus.sh").read_text()
FUNCTION = re.search(r"^enable_crowdsec_bot_challenge\(\).*?^}\n", SOURCE, re.M | re.S).group()
NORMALIZE = re.search(r"^normalize_crowdsec_appsec_acquisition\(\).*?^}\n", SOURCE, re.M | re.S).group()
CONFIGURED = re.search(r"^crowdsec_bot_challenge_configured\(\).*?^}\n", SOURCE, re.M | re.S).group()


def run_bash_script(code, env):
    # The installer always executes as a file; git-bash on Windows also
    # mis-parses multi-line heredoc-bearing strings handed to `bash -c`,
    # so the harness runs the generated code the same way production does.
    handle, path = tempfile.mkstemp(prefix="npmplus-fixture-", suffix=".sh")
    try:
        with os.fdopen(handle, "w") as script:
            script.write(code)
        return subprocess.run(["bash", path], capture_output=True, text=True, env=env)
    finally:
        os.unlink(path)

POSTURE = (
    "  - crowdsecurity/appsec-bot-challenge-scoring\n"
    "  - crowdsecurity/appsec-bot-challenge-scoring-balanced\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-search-engines\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-ai-crawlers\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-google-ads\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-wikimedia-citation\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-social\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-monitoring\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-crawler-files\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-static\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-feeds\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-webhooks\n"
    "  - crowdsecurity/appsec-bot-challenge-exclude-api\n"
    "  - npmplus/bot-challenge-policy\n"
)


class BotChallengeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="npmplus-bot-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.conf = self.root / "conf"
        (self.conf / "acquis.d").mkdir(parents=True)
        (self.root / "data/crowdsec").mkdir(parents=True)
        self.acquisition = self.conf / "acquis.d/npmplus.yaml"
        self.acquisition.write_text(
            "filenames:\n  - /logs/*.log\nlabels:\n  type: npmplus\n---\n"
            "appsec_configs:\n  - crowdsecurity/appsec-default\nname: appsec\nsource: appsec\n"
        )
        self.bouncer = self.root / "data/crowdsec/crowdsec.conf"
        self.bouncer.write_text("APPSEC_FAILURE_ACTION=deny\nAPI_URL=http://crowdsec:8080/\nAPI_KEY=fixture-key\n")

    def enable(self, fail_install=False, no_runtime_line=False):
        code = '''set -euo pipefail
say() { :; }
sleep() { :; }
write_root_file() { mkdir -p "$(dirname "$1")"; cat >"$1"; chmod "$2" "$1"; }
docker() {
  printf '%s\\n' "$*" >>"$FIXTURE_ROOT/calls"
  case "$*" in
    *"test -f"*) return 1 ;;
    *"logs crowdsec"*) [[ "${STUB_NO_RUNTIME_LINE:-false}" == true ]] || echo 'level=info msg="WAF challenge runtime initialized" module=challenge'; return 0 ;;
    *"inspect"*"State.Health"*) echo healthy; return 0 ;;
    *"collections install"*) [[ "${FAIL_INSTALL:-false}" == true ]] && return 1; return 0 ;;
    *) return 0 ;;
  esac
}
CROWDSEC_DIR="$FIXTURE_ROOT"
DATA_DIR="$FIXTURE_ROOT/data"
COMPOSE_FILE="$DATA_DIR/compose.yaml"
''' + NORMALIZE + CONFIGURED + FUNCTION + "\nenable_crowdsec_bot_challenge\n"
        return run_bash_script(code, dict(os.environ, FIXTURE_ROOT=str(self.root),
                                          FAIL_INSTALL=str(fail_install).lower(),
                                          STUB_NO_RUNTIME_LINE=str(no_runtime_line).lower()))

    def test_posture_enabled_once_and_idempotent(self):
        for _ in range(2):
            result = self.enable()
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        lines = self.acquisition.read_text().splitlines()
        self.assertEqual(lines[0], "filenames:")
        self.assertIn("filenames:\n  - /logs/*.log", self.acquisition.read_text())
        for item in POSTURE.splitlines():
            self.assertEqual(lines.count(item), 1, item)
        self.assertEqual(lines.count("  - crowdsecurity/appsec-default"), 1)

    def test_secret_overlay_written_with_safe_perm_and_stable_across_runs(self):
        self.assertEqual(self.enable().returncode, 0)
        policy = self.conf / "appsec-configs/npmplus-bot-challenge-policy.yaml"
        first = policy.read_text()
        self.assertIn("# NPMPLUS_BOT_CHALLENGE_VERSION=2", first)
        self.assertIn("name: npmplus/bot-challenge-policy", first)
        self.assertIn("default_remediation: ban", first)
        secret = re.search(r'(?m)^  master_secret: "([0-9a-f]{64})"$', first)
        self.assertIsNotNone(secret, first)
        if os.name == "posix":  # NTFS has no chmod; the Linux CI runner enforces this
            self.assertEqual(oct(policy.stat().st_mode & 0o777), "0o600")
        self.assertEqual(self.enable().returncode, 0)
        self.assertIn(secret.group(1), policy.read_text())

    def test_collection_installed_before_restart_and_validated_before_restart(self):
        self.assertEqual(self.enable().returncode, 0)
        calls = (self.root / "calls").read_text()
        self.assertIn("collections install crowdsecurity/appsec-bot-challenge", calls)
        self.assertLess(calls.index("collections install"), calls.index("restart crowdsec"))
        self.assertLess(calls.index("crowdsec -t"), calls.index("restart crowdsec"))

    def test_missing_runtime_line_is_a_loud_failure(self):
        result = self.enable(no_runtime_line=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("challenge runtime initialized", result.stderr)

    def test_collection_install_failure_changes_nothing(self):
        before = self.acquisition.read_text()
        result = self.enable(fail_install=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("hub unreachable", result.stderr)
        self.assertEqual(self.acquisition.read_text(), before)
        self.assertFalse((self.conf / "appsec-configs/npmplus-bot-challenge-policy.yaml").exists())

    def test_custom_acquisition_items_are_refused_without_rewriting(self):
        self.acquisition.write_text(self.acquisition.read_text().replace(
            "  - crowdsecurity/appsec-default\n",
            "  - crowdsecurity/appsec-default\n  - operator/custom\n"))
        before = self.acquisition.read_text()
        result = self.enable()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("custom AppSec configuration", result.stderr)
        self.assertEqual(self.acquisition.read_text(), before)

    def test_guarded_callers_do_not_report_success_on_refusal(self):
        # Both real call sites invoke `enable ... || warn`. bash disables
        # set -e inside a function called on the left of ||, so the enable
        # function itself must fail fast on a refused merge - otherwise the
        # caller only ever sees a false "enabled" banner.
        self.acquisition.write_text(self.acquisition.read_text().replace(
            "  - crowdsecurity/appsec-default\n",
            "  - crowdsecurity/appsec-default\n  - operator/custom\n"))
        before = self.acquisition.read_text()
        code = '''set -euo pipefail
say() { echo "== $*"; }
sleep() { :; }
write_root_file() { mkdir -p "$(dirname "$1")"; cat >"$1"; chmod "$2" "$1"; }
docker() {
  printf '%s\\n' "$*" >>"$FIXTURE_ROOT/calls"
  case "$*" in
    *"test -f"*) return 1 ;;
    *"logs crowdsec"*) echo 'level=info msg="WAF challenge runtime initialized" module=challenge'; return 0 ;;
    *"inspect"*"State.Health"*) echo healthy; return 0 ;;
    *) return 0 ;;
  esac
}
CROWDSEC_DIR="$FIXTURE_ROOT"
DATA_DIR="$FIXTURE_ROOT/data"
COMPOSE_FILE="$DATA_DIR/compose.yaml"
''' + NORMALIZE + CONFIGURED + FUNCTION + '''
enable_crowdsec_bot_challenge || echo "warning: bot challenge incomplete - run: setup-npmplus.sh --update" >&2
echo UPDATE-CONTINUES
'''
        result = run_bash_script(code, dict(os.environ, FIXTURE_ROOT=str(self.root)))
        self.assertEqual(result.returncode, 0)
        self.assertIn("UPDATE-CONTINUES", result.stdout)
        self.assertIn("warning: bot challenge incomplete", result.stderr)
        self.assertNotIn("crowdsec bot challenge enabled", result.stdout)
        self.assertIn("custom AppSec configuration", result.stderr)
        calls = (self.root / "calls").read_text() if (self.root / "calls").exists() else ""
        self.assertNotIn("restart crowdsec", calls)
        self.assertNotIn("crowdsec -t", calls)
        self.assertEqual(self.acquisition.read_text(), before)

    def test_operator_threshold_choice_survives_merge(self):
        # The docs ship balanced/strict/permissive as a pick-one set; --update
        # must not re-add balanced after an operator switched to strict, and
        # the chosen bundle must be hub-installed before its config is
        # referenced (an uninstalled entry is a fatal agent error).
        self.acquisition.write_text(self.acquisition.read_text().replace(
            "  - crowdsecurity/appsec-default\n",
            "  - crowdsecurity/appsec-default\n  - crowdsecurity/appsec-bot-challenge-scoring-strict\n"))
        result = self.enable()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        after = self.acquisition.read_text()
        self.assertIn("  - crowdsecurity/appsec-bot-challenge-scoring-strict", after)
        self.assertNotIn("appsec-bot-challenge-scoring-balanced", after)
        calls = (self.root / "calls").read_text()
        self.assertIn("cscli collections install crowdsecurity/appsec-bot-challenge-strict", calls)
        self.assertNotIn("appsec-bot-challenge-permissive", calls)
        # Idempotent: strict counts as converged, so the second run is silent.
        calls_before = len(calls.splitlines())
        result = self.enable()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(len((self.root / "calls").read_text().splitlines()), calls_before)

    def test_marker_v1_machine_upgrades_in_place_secret_intact(self):
        # A v1-converged machine (short posture, marker 1) must upgrade on the
        # next run: marker bumped, master_secret byte-identical (rewriting it
        # would invalidate every issued cookie), missing exclusion configs
        # merged in - and then stay silent forever.
        policy_dir = self.conf / "appsec-configs"
        policy_dir.mkdir(exist_ok=True)
        policy = policy_dir / "npmplus-bot-challenge-policy.yaml"
        policy.write_text("# NPMPLUS_BOT_CHALLENGE_VERSION=1\nname: npmplus/bot-challenge-policy\n"
                          "default_remediation: ban\nchallenge:\n  master_secret: \"aaaa\"\n")
        self.acquisition.write_text(
            "filenames:\n  - /logs/*.log\n---\nappsec_configs:\n  - crowdsecurity/appsec-default\n"
            "  - crowdsecurity/appsec-bot-challenge-scoring\n"
            "  - crowdsecurity/appsec-bot-challenge-scoring-balanced\n"
            "  - npmplus/bot-challenge-policy\nname: appsec\nsource: appsec\n")
        result = self.enable()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        after = policy.read_text()
        self.assertIn("# NPMPLUS_BOT_CHALLENGE_VERSION=2", after)
        self.assertIn('master_secret: "aaaa"', after)
        acquisition = self.acquisition.read_text()
        for item in POSTURE.splitlines():
            self.assertIn(item, acquisition)
        calls_before = len((self.root / "calls").read_text().splitlines())
        result = self.enable()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(len((self.root / "calls").read_text().splitlines()), calls_before)

    def test_foreign_npmplus_policy_is_refused(self):
        self.acquisition.write_text(self.acquisition.read_text().replace(
            "name: appsec", "  - npmplus/operator-posture\nname: appsec"))
        before = self.acquisition.read_text()
        result = self.enable()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.acquisition.read_text(), before)

    def test_operator_owned_policy_file_is_never_clobbered(self):
        policy = self.conf / "appsec-configs/npmplus-bot-challenge-policy.yaml"
        policy.parent.mkdir(parents=True, exist_ok=True)
        policy.write_text("name: npmplus/bot-challenge-policy\nchallenge:\n  cookie_ttl: 999h\n")
        result = self.enable()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("operator-owned", result.stderr)
        self.assertIn("cookie_ttl: 999h", policy.read_text())

    def test_crs_observation_line_stays_directly_after_the_baseline(self):
        self.acquisition.write_text(self.acquisition.read_text().replace(
            "  - crowdsecurity/appsec-default\n",
            "  - crowdsecurity/appsec-default\n  - npmplus/crs-observe\n"))
        self.assertEqual(self.enable().returncode, 0)
        lines = self.acquisition.read_text().splitlines()
        self.assertEqual(lines[lines.index("  - crowdsecurity/appsec-default") + 1], "  - npmplus/crs-observe")
        for item in POSTURE.splitlines():
            self.assertIn(item, lines)

    def test_merge_block_invocations_stay_distinct(self):
        # installer-recovery extracts the CRS merge block by the exact bare
        # literal below; a second identical invocation would silently retarget
        # that test onto this feature's block instead.
        self.assertEqual(SOURCE.count('python3 - "$acquisition" <<\'PYTHON\''), 1)
        self.assertEqual(SOURCE.count('python3 - "${acquisition}" <<\'PYTHON\''), 1)

    def test_wired_into_both_install_and_update_paths(self):
        # one definition plus exactly two call sites (fresh deploy, safe update)
        self.assertEqual(len(re.findall(r"enable_crowdsec_bot_challenge\b", SOURCE)), 3)
        self.assertIn('if [[ "$USE_CROWDSEC" == "y" && "$USE_APPSEC" == "y" ]] && ! crowdsec_bot_challenge_configured; then', SOURCE)
        self.assertIn("appsec acquisition is present", SOURCE)


if __name__ == "__main__":
    unittest.main(verbosity=2)
