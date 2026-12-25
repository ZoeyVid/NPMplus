"""Exercise installer recovery code in a temporary host layout with fake Docker.

Run with Python 3 on Linux (bash, tar and flock required). No daemon, root access,
network, or real /opt data is used. The shell fragments come from the installer.
"""

import os
from contextlib import closing
from pathlib import Path
import re
import sqlite3
import socket
import subprocess
import sys
import tarfile
import tempfile
import unittest


INSTALLER = (Path(__file__).resolve().parents[1] / "setup-npmplus.sh").read_text()
RESTORE = re.search(r"^run_restore\(\) \(\n.*?^\)\n", INSTALLER, re.M | re.S).group()
BACKUP = re.search(r"write_root_file /usr/local/bin/npmplus-backup 755 <<'EOF'\n(.*?)\nEOF", INSTALLER, re.S).group(1)
ENFORCEMENT = re.search(r"write_root_file /usr/local/bin/npmplus-collect-enforcement 755 <<'EOF'\n(.*?)\nEOF", INSTALLER, re.S).group(1)
HONEYPOT = re.search(r"write_root_file /usr/local/bin/anubis-honeypot-ban 755 <<'EOF'\n(.*?)\nEOF", INSTALLER, re.S).group(1)
ANUBIS = re.search(r"write_root_file /usr/local/bin/npmplus-collect-anubis 755 <<'EOF'\n(.*?)\nEOF", INSTALLER, re.S).group(1)


class RecoveryTests(unittest.TestCase):
    def test_anubis_policy_uses_the_pinned_images_validated_source(self):
        metadata = re.search(r"^read_anubis_image_metadata\(\).*?^}\n", INSTALLER, re.M | re.S).group()
        policy = re.search(r"^anubis_policy\(\).*?^}\n", INSTALLER, re.M | re.S).group()
        stub = '''
docker() {
 case "$*" in
  *org.opencontainers.image.version*) printf '%s\\n' "$FIXTURE_VERSION" ;;
  *io.npmplus.upstream.revision*) printf '%s\\n' "$FIXTURE_REVISION" ;;
  *) return 1 ;;
 esac
}
fetch() {
 printf '%s\\n' "$1" >"$FIXTURE_ROOT/policy-url"
 printf 'bots: []\\nstatus_codes:\\n  CHALLENGE: 200\\n  DENY: 200\\nstore:\\n  backend: memory\\n  parameters: {}\\nhoneypot:\\n  implementation: naive\\n' >"$3"
}
'''
        code = stub + metadata + policy + '\nread_anubis_image_metadata fake@sha256:fixed\nanubis_policy "$ANUBIS_VERSION" n "$ANUBIS_SOURCE_REVISION"\n'
        valid = {"FIXTURE_VERSION": "v1.27.0-mangyan1.security.1", "FIXTURE_REVISION": "d39e26cedcc96bea5e4915297c756e7eec74aaf7"}
        result = self.shell(code, **valid)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "policy-url").read_text().strip(), "https://raw.githubusercontent.com/TecharoHQ/anubis/" + valid["FIXTURE_REVISION"] + "/data/botPolicies.yaml")
        self.assertIn("CHALLENGE: 401", (self.root / "opt/anubis.yaml").read_text())
        self.assertIn("backend: bbolt", (self.root / "opt/anubis.yaml").read_text())
        for version, revision in [("v1.27.0", valid["FIXTURE_REVISION"]), ("v1.27.0-mangyan1.security.1", "main")]:
            with self.subTest(version=version, revision=revision):
                (self.root / "policy-url").unlink(missing_ok=True)
                result = self.shell(code, FIXTURE_VERSION=version, FIXTURE_REVISION=revision)
                self.assertNotEqual(result.returncode, 0, result.stderr)
                self.assertFalse((self.root / "policy-url").exists())

    def test_honeypot_bridge_detects_reset_and_regrowth_beyond_old_cursor(self):
        directory = self.root / "opt/anubis-data/anubis"
        directory.mkdir(parents=True)
        log = directory / "honeypot.addrs"
        stub = 'docker() { echo "$*" >>"$FIXTURE_ROOT/ban.calls"; }\n'
        log.write_text("203.0.113.1\n")
        self.assertEqual(self.shell(stub + HONEYPOT).returncode, 0)
        log.write_text("2001:db8::1234\n")
        result = self.shell(stub + HONEYPOT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("2001:db8::1234", (self.root / "ban.calls").read_text())

    def test_anubis_metrics_are_bounded_private_and_preserved_after_failed_fetch(self):
        directory = self.root / "opt/anubis-data/anubis"
        directory.mkdir(parents=True)
        stub = '''
docker() { printf '172.21.0.8\\n'; }
curl() {
 printf '%s\\n' "$*" >"$FIXTURE_ROOT/curl.args"
 [[ "${FAIL_METRICS:-0}" == 0 ]] || return 22
 printf 'process_start_time_seconds 1000\\n'
}
'''
        result = self.shell(stub + ANUBIS)
        self.assertEqual(result.returncode, 0, result.stderr)
        output = directory / "anubis-metrics.prom"
        self.assertIn("process_start_time_seconds", output.read_text())
        arguments = (self.root / "curl.args").read_text()
        self.assertIn("--max-filesize 524288", arguments)
        self.assertIn("http://172.21.0.8:9090/metrics", arguments)
        self.assertNotIn("127.0.0.1:9090:9090", INSTALLER)
        result = self.shell(stub + ANUBIS, FAIL_METRICS="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("process_start_time_seconds", output.read_text())
        self.assertEqual(list(directory.glob("anubis-metrics.*")), [output])

    def test_honeypot_failures_retry_without_replaying_successful_prefix(self):
        import json
        directory = self.root / "opt/anubis-data/anubis"
        directory.mkdir(parents=True)
        log = directory / "honeypot.addrs"
        first = "203.0.113.1\n"
        log.write_text(first + "2001:db8::1\n")
        stub = '''
docker() {
 echo "$*" >>"$FIXTURE_ROOT/ban.calls"
 [[ "$*" != *2001:db8* || "${FAIL_BAN:-0}" == 0 ]]
}
'''
        failed = self.shell(stub + HONEYPOT, FAIL_BAN="1")
        self.assertNotEqual(failed.returncode, 0, failed.stderr)
        cursor = self.root / "opt/anubis-data/anubis-honeypot.pos"
        self.assertEqual(int(cursor.read_text()), len(first))
        status = json.loads((directory / "honeypot-bridge.json").read_text())
        self.assertEqual(status["status"], "failed")
        self.assertEqual(status["applied"], 1)
        self.assertEqual(status["failed"], 1)
        retried = self.shell(stub + HONEYPOT)
        self.assertEqual(retried.returncode, 0, retried.stderr)
        self.assertEqual(int(cursor.read_text()), log.stat().st_size)
        calls = (self.root / "ban.calls").read_text()
        self.assertEqual(calls.count("203.0.113.1"), 1)
        self.assertEqual(calls.count("2001:db8::1"), 2)
        journal = (directory / "honeypot-attempts.log").read_text()
        self.assertEqual(len(journal.splitlines()), 3)
        self.assertIn("failed 2001:db8::1", journal)
        self.assertIn("accepted 2001:db8::1", journal)

    def test_honeypot_keeps_partial_lines_pending_and_refuses_a_held_lock(self):
        directory = self.root / "opt/anubis-data/anubis"
        directory.mkdir(parents=True)
        log = directory / "honeypot.addrs"
        log.write_text("203.0.113.1")
        result = self.shell(HONEYPOT)
        self.assertEqual(result.returncode, 0, result.stderr)
        cursor = self.root / "opt/anubis-data/anubis-honeypot.pos"
        self.assertEqual(int(cursor.read_text()), 0)
        log.write_text("203.0.113.1\n")
        locked = self.shell('exec 7>/run/lock/anubis-honeypot-ban.lock\nflock -n 7\n' + HONEYPOT)
        self.assertEqual(locked.returncode, 0, locked.stderr)
        self.assertEqual(int(cursor.read_text()), 0)

    def test_acquisition_guarded_merge_converges_and_refuses_custom(self):
        # The guarded merge converges an installer-managed AppSec list onto the
        # canonical set (crowdsecurity/appsec-default + npmplus/crs-observe) and
        # still refuses operator-custom layouts for manual review instead of
        # rewriting them.
        merge = re.search(
            r"""python3 - "\$acquisition" <<'PYTHON'\n(.*?)\nPYTHON""",
            INSTALLER,
            re.S,
        ).group(1)

        def run_merge(text):
            acquisition = self.root / "acquisition.yaml"
            acquisition.write_text(text)
            return subprocess.run(
                [sys.executable, "-c", merge, str(acquisition)],
                capture_output=True,
                text=True,
            )

        result = run_merge(
            "---\nlisten_addr: 0.0.0.0:7422\nappsec_configs:\n"
            "  - crowdsecurity/appsec-default\nname: appsec\nsource: appsec\n"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        merged = (self.root / "acquisition.yaml").read_text()
        for collection in (
            "crowdsecurity/appsec-default",
            "npmplus/crs-observe",
        ):
            self.assertIn("  - " + collection, merged)

        result = run_merge("appsec_configs:\n  - some/custom-collection\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("custom AppSec configuration", result.stderr)

    def test_appsec_drop_unreadable_body_fails_closed(self):
        # The fresh-install bouncer conf must drop unreadable bodies (fail closed),
        # matching rootfs/etc/crowdsec.conf.example, not pass them through.
        self.assertIn("APPSEC_DROP_UNREADABLE_BODY=true", INSTALLER)
        # Tolerate the convergence helpers' own pattern strings (sed + guard);
        # the assertion is that no *seeded default* passes bodies through.
        scrubbed = INSTALLER.replace(
            "s|^APPSEC_DROP_UNREADABLE_BODY=false|APPSEC_DROP_UNREADABLE_BODY=true|", "")
        scrubbed = scrubbed.replace("'^APPSEC_DROP_UNREADABLE_BODY=false'", "")
        self.assertNotIn("APPSEC_DROP_UNREADABLE_BODY=false", scrubbed)

    def test_appsec_drop_unreadable_body_converges_on_upgrade(self):
        # rc.1 shipped the pass-through default for unreadable bodies; upgrades
        # must converge it to true (rigid fail-closed default, 2026-12-24
        # boundary reversal). Two wiring points, both measured on the eval VM
        # 2026-12-25: the safe-update wrapper only ever executes the --update
        # branch, so the update flow itself must call the convergence; the
        # deploy section's existing-conf branch additionally covers manual
        # reconfigure runs.
        m = re.search(
            r"converge_bouncer_fail_closed_defaults\(\) \{(.*?)\n\}", INSTALLER, re.S,
        )
        self.assertIsNotNone(m, "update-flow convergence helper is not defined")
        body = m.group(1)
        self.assertIn(
            "s|^APPSEC_DROP_UNREADABLE_BODY=false|APPSEC_DROP_UNREADABLE_BODY=true|",
            body, "convergence helper must flip the legacy pass-through default",
        )
        self.assertIn("APPSEC_DROP_UNREADABLE_BODY=true", body)
        start = INSTALLER.index('say "updating"')
        end = INSTALLER.index('container_name: npmplus-caddy', start)
        update_flow = INSTALLER[start:end]
        self.assertIn(
            "converge_bouncer_fail_closed_defaults", update_flow,
            "--update flow must run the convergence (wrapper never reaches the deploy section)",
        )

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="npmplus-recovery-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.data = self.root / "opt/npmplus"
        for item in ("npmplus", "access", "html", "tls", "nginx"):
            (self.data / item).mkdir(parents=True, exist_ok=True)
        for item in ("run/lock", "var/log", "var/backups/npmplus"):
            (self.root / item).mkdir(parents=True, exist_ok=True)
        (self.data / "compose.yaml").write_text("services:\n  npmplus:\n    image: test\n")
        self.database(self.data / "npmplus/database.sqlite", "original")
        (self.data / "access/1").write_text("original-auth")
        (self.data / "html/index.html").write_text("original-html")
        (self.data / "tls/certificate").write_text("original-cert")
        incoming = self.root / "incoming/opt/npmplus"
        for item in ("npmplus", "access", "html", "tls"):
            (incoming / item).mkdir(parents=True, exist_ok=True)
        self.database(incoming / "npmplus/database.backup.sqlite", "restored")
        (incoming / "access/1").write_text("restored-auth")
        (incoming / "html/index.html").write_text("restored-html")
        (incoming / "tls/certificate").write_text("restored-cert")
        self.archive = self.root / "backup.tar.gz"
        with tarfile.open(self.archive, "w:gz") as archive:
            archive.add(incoming, arcname="opt/npmplus")

    @staticmethod
    def database(filename, value):
        with closing(sqlite3.connect(filename)) as db:
            db.execute("create table records (value text)")
            db.execute("insert into records values (?)", (value,))
            db.commit()

    def rows(self, filename=None):
        with closing(sqlite3.connect(filename or self.data / "npmplus/database.sqlite")) as db:
            return [row[0] for row in db.execute("select value from records")]

    def shell(self, code, **env):
        # Validator paths describe the archive/container, not the disposable
        # host filesystem. Keep that Python body byte-for-byte unchanged.
        validator = re.search(r"<<'PYTHON'\n(import posixpath\n.*?)\nPYTHON", code, re.S)
        if validator:
            code = code.replace(validator.group(1), "ARCHIVE_VALIDATOR_BODY")
        # Rewrite only absolute host paths; archive members remain opt/...
        code = re.sub(r"(?<![\w}$])/(opt|var|run|etc)/", lambda match: str(self.root) + match.group(), code)
        code = code.replace("-C / ", f"-C '{self.root}' ")
        if validator:
            code = code.replace("ARCHIVE_VALIDATOR_BODY", validator.group(1))
        stub = r'''
set -euo pipefail
say() { printf '%s\n' "$*"; }
ask() { echo restore; }
sleep() { :; }
docker() {
  echo "$*" >>"$FIXTURE_ROOT/docker.calls"
  case "$*" in
    *'config --services'*) echo npmplus ;;
    *'port npmplus 443'*) return 1 ;;
    *' stop'*) touch "$FIXTURE_ROOT/stopped" ;;
    *' up -d'*)
      if [[ -f "$FIXTURE_ROOT/fail-up-once" ]]; then
        rm "$FIXTURE_ROOT/fail-up-once"; return 1
      fi ;;
    inspect*)
      if [[ "$*" == *'.Image'* ]]; then printf 'sha256:%064d\n' 0
      else echo "${CONTAINER_HEALTH:-healthy}"; fi ;;
    'exec npmplus curl'*) echo '{"status":"OK"}' ;;
    'exec npmplus node'*)
      [[ "${FAIL_ONLINE_BACKUP:-0}" == 0 ]] || return 1
      command cp "$FIXTURE_ROOT/opt/npmplus/npmplus/database.sqlite" "$FIXTURE_ROOT/opt/npmplus/npmplus/database.backup.sqlite" ;;
    run*)
      if [[ "$*" == *'--entrypoint python3'* ]]; then
        local validator="" argument previous=""
        for argument in "$@"; do
          [[ "$previous" != -c ]] || validator="$argument"
          previous="$argument"
        done
        python3 -c "$validator"
        return
      fi
      [[ "${FAIL_CROWDSEC_BACKUP:-0}" == 0 ]] || return 1
      local snapshot="" arg
      for arg in "$@"; do
        if [[ "$arg" == *'dst=/snapshot' ]]; then snapshot="${arg#type=bind,src=}"; snapshot="${snapshot%,dst=/snapshot}"; fi
      done
      [[ -n "$snapshot" ]] || return 1
      python3 - "$FIXTURE_ROOT/opt/crowdsec/data/crowdsec.db" "$snapshot/crowdsec.backup.db" <<'PYTHON'
import sqlite3, sys
from contextlib import closing
with closing(sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True)) as source:
    with closing(sqlite3.connect(sys.argv[2])) as destination:
        source.backup(destination)
        destination.execute('pragma journal_mode=delete')
PYTHON
      ;;
    *) return 1 ;;
  esac
}
cp() {
  if [[ "${FAIL_AVATAR_APPLY:-0}" == 1 && "$*" == *extract*'/npmplus/gravatar '* ]]; then return 1; fi
  if [[ "${FAIL_SNAPSHOT:-0}" == 1 && "$*" == *pre-restore-*/data/npmplus ]]; then return 1; fi
  if [[ "${FAIL_APPLY:-0}" == 1 && "$*" == *extract*database.backup.sqlite* ]]; then
    printf broken >"$FIXTURE_ROOT/opt/npmplus/npmplus/database.sqlite"; return 1
  fi
  # Quiescence must precede every pre-restore copy.
  if [[ "$*" == *pre-restore-* && "$*" != *extract* && "$*" != *archive.tar.gz* && ! -f "$FIXTURE_ROOT/stopped" ]]; then return 1; fi
  command cp "$@"
}
'''
        full = stub + code
        return subprocess.run(["bash", "-c", full], env={**os.environ, "FIXTURE_ROOT": str(self.root), **env}, text=True, capture_output=True, timeout=20)

    def restore(self, **env):
        return self.shell(RESTORE + '\nDATA_DIR="/opt/npmplus"\nCROWDSEC_DIR="/opt/crowdsec"\nCOMPOSE_FILE="$DATA_DIR/compose.yaml"\nrun_restore "$FIXTURE_ROOT/backup.tar.gz"\n', **env)

    def test_restore_recovers_database_access_files_html_and_certificates(self):
        result = self.restore()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.rows(), ["restored"])
        self.assertEqual((self.data / "access/1").read_text(), "restored-auth")
        self.assertEqual((self.data / "html/index.html").read_text(), "restored-html")
        self.assertEqual((self.data / "tls/certificate").read_text(), "restored-cert")
        snapshot = next((self.root / "var/backups/npmplus").glob("pre-restore-*/data/npmplus/database.sqlite"))
        self.assertEqual(self.rows(snapshot), ["original"])

    def avatar_fixture(self, include_incoming=True):
        for kind in ("avatar", "gravatar"):
            original = self.data / f"npmplus/{kind}"
            original.mkdir(parents=True)
            (original / "1.png").write_text(f"original-{kind}")
            if include_incoming:
                incoming = self.root / f"incoming/opt/npmplus/npmplus/{kind}"
                incoming.mkdir(parents=True)
                (incoming / "2.png").write_text(f"restored-{kind}")
        with tarfile.open(self.archive, "w:gz", dereference=False) as archive:
            archive.add(self.root / "incoming/opt/npmplus", arcname="opt/npmplus")

    def test_restore_recovers_uploaded_and_downloaded_avatar_files(self):
        self.avatar_fixture()
        result = self.restore()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for kind in ("avatar", "gravatar"):
            cache = self.data / f"npmplus/{kind}"
            self.assertEqual((cache / "2.png").read_text(), f"restored-{kind}")
            self.assertFalse((cache / "1.png").exists())

    def test_restore_without_avatars_does_not_keep_the_new_machine_user_images(self):
        self.avatar_fixture(include_incoming=False)
        result = self.restore()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for kind in ("avatar", "gravatar"):
            self.assertFalse((self.data / f"npmplus/{kind}/1.png").exists())

    def test_avatar_copy_failure_recovers_the_original_database_and_both_image_caches(self):
        self.avatar_fixture()
        result = self.restore(FAIL_AVATAR_APPLY="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.rows(), ["original"])
        for kind in ("avatar", "gravatar"):
            cache = self.data / f"npmplus/{kind}"
            self.assertEqual((cache / "1.png").read_text(), f"original-{kind}")
            self.assertFalse((cache / "2.png").exists())

    def test_restore_rejects_database_symlinks_before_stopping_or_chmod(self):
        external = self.root / "external.sqlite"
        self.database(external, "external")
        external.chmod(0o644)
        incoming = self.root / "incoming/opt/npmplus"
        database = incoming / "npmplus/database.backup.sqlite"
        database.unlink()
        database.symlink_to(external)
        with tarfile.open(self.archive, "w:gz", dereference=False) as archive:
            archive.add(incoming, arcname="opt/npmplus")
        result = self.restore()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((self.root / "stopped").exists())
        self.assertEqual(external.stat().st_mode & 0o777, 0o644)
        self.assertEqual(self.rows(), ["original"])

    def test_restore_preserves_relative_certbot_links_with_regular_archive_targets(self):
        incoming = self.root / "incoming/opt/npmplus"
        archive_dir = incoming / "tls/certbot/archive/example.test"
        live_dir = incoming / "tls/certbot/live/example.test"
        archive_dir.mkdir(parents=True)
        live_dir.mkdir(parents=True)
        (archive_dir / "fullchain1.pem").write_text("certificate fixture")
        (live_dir / "fullchain.pem").symlink_to("../../archive/example.test/fullchain1.pem")
        with tarfile.open(self.archive, "w:gz", dereference=False) as archive:
            archive.add(incoming, arcname="opt/npmplus")
        result = self.restore()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        restored = self.data / "tls/certbot/live/example.test/fullchain.pem"
        self.assertTrue(restored.is_symlink())
        self.assertEqual(restored.read_text(), "certificate fixture")

    def test_snapshot_failure_does_not_replace_the_original_state(self):
        result = self.restore(FAIL_SNAPSHOT="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.rows(), ["original"])
        self.assertEqual((self.data / "access/1").read_text(), "original-auth")
        self.assertIn("up -d", (self.root / "docker.calls").read_text())

    def test_restore_accepts_absolute_crowdsec_hub_links_in_the_managed_conf_directory(self):
        incoming = self.root / "incoming/opt/crowdsec/conf"
        hub = incoming / "hub/collections/crowdsecurity"
        enabled = incoming / "collections"
        hub.mkdir(parents=True)
        enabled.mkdir(parents=True)
        (hub / "linux.yaml").write_text("collection fixture")
        (enabled / "linux.yaml").symlink_to("/etc/crowdsec/hub/collections/crowdsecurity/linux.yaml")
        with tarfile.open(self.archive, "w:gz", dereference=False) as archive:
            archive.add(self.root / "incoming/opt/npmplus", arcname="opt/npmplus")
            archive.add(incoming.parent, arcname="opt/crowdsec")
        result = self.restore()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.rows(), ["restored"])

    def test_missing_installation_is_reported_before_trying_to_inspect_an_image(self):
        (self.root / "opt/npmplus/compose.yaml").unlink()
        result = self.restore()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no installation found", result.stderr)
        self.assertFalse((self.root / "docker.calls").exists())

    def test_snapshot_preserves_commits_only_present_in_wal(self):
        # Simulate an uncleanly stopped SQLite writer: committed pages remain
        # in WAL rather than the main file. The snapshot must retain them.
        subprocess.run(["python3", "-c", "import os, sqlite3, sys; db=sqlite3.connect(sys.argv[1]); db.execute('pragma journal_mode=wal'); db.execute(\"insert into records values ('wal-commit')\"); db.commit(); os._exit(0)", str(self.data / "npmplus/database.sqlite")], check=True)
        self.assertTrue((self.data / "npmplus/database.sqlite-wal").exists())
        result = self.restore()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        snapshot = next((self.root / "var/backups/npmplus").glob("pre-restore-*/data/npmplus/database.sqlite"))
        self.assertEqual(self.rows(snapshot), ["original", "wal-commit"])

    def test_public_health_accepts_a_denying_listener_but_rejects_no_listener(self):
        probe = "timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/443'"
        self.assertEqual(INSTALLER.count(probe), 4)
        # A listener that never sends an HTTP success is a supported default
        # vhost policy. Admin API and packet-enforcement checks remain separate.
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            code = probe.replace("/443", f"/{port}")
            self.assertEqual(self.shell(code).returncode, 0)
        self.assertNotEqual(self.shell(code).returncode, 0)

    def test_copy_failure_recovers_the_original_database(self):
        result = self.restore(FAIL_APPLY="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.rows(), ["original"])

    def test_start_failure_recovers_all_replaced_payloads(self):
        (self.root / "fail-up-once").touch()
        result = self.restore()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.rows(), ["original"])
        self.assertEqual((self.data / "access/1").read_text(), "original-auth")
        self.assertEqual((self.data / "tls/certificate").read_text(), "original-cert")

    def test_running_but_unhealthy_container_does_not_complete_restore(self):
        result = self.restore(CONTAINER_HEALTH="unhealthy")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.rows(), ["original"])

    def test_restore_refuses_an_existing_maintenance_lock(self):
        import fcntl
        with (self.root / "run/lock/npmplus-maintenance.lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = self.restore()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("another NPMplus maintenance job", result.stderr)
        self.assertFalse((self.root / "stopped").exists())

    def test_restore_rejects_archive_members_outside_the_backup_layout(self):
        # A planted archive that carries valid-looking backup members plus a
        # traversal member must be refused BEFORE extraction: plain GNU tar
        # writes `..` paths outside the staging tree, and the restore runs as
        # root. The staging tree sits five levels below the fixture root.
        evil = self.root / "evil.tar.gz"
        database = self.root / "incoming/opt/npmplus/npmplus/database.backup.sqlite"
        with tarfile.open(evil, "w:gz") as archive:
            directory = tarfile.TarInfo("opt/npmplus")
            directory.type = tarfile.DIRTYPE
            archive.addfile(directory)
            member = tarfile.TarInfo("opt/npmplus/npmplus/database.backup.sqlite")
            member.size = database.stat().st_size
            with database.open("rb") as payload:
                archive.addfile(member, payload)
            escape = tarfile.TarInfo("../../../../../pwned-marker")
            escape.size = 0
            archive.addfile(escape)
        result = self.shell(
            RESTORE
            + '\nDATA_DIR="/opt/npmplus"\nCROWDSEC_DIR="/opt/crowdsec"\nCOMPOSE_FILE="$DATA_DIR/compose.yaml"\n'
            + 'run_restore "$FIXTURE_ROOT/evil.tar.gz"\n'
        )
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("refusing to extract", result.stderr)
        self.assertFalse((self.root / "pwned-marker").exists())

    def test_backup_succeeds_without_crowdsec(self):
        result = self.shell(BACKUP)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr + (self.root / "var/log/npmplus-backup.log").read_text())
        archive = next((self.root / "var/backups/npmplus").glob("npmplus-*.tar.gz"))
        with tarfile.open(archive) as archive_file:
            self.assertIn("opt/npmplus/npmplus/database.backup.sqlite", archive_file.getnames())

    def test_firewall_helper_publishes_only_matching_ipv4_drop_counters(self):
        import json
        marker = self.root / "var/lib/npmplus/installed-firewall-bouncer"
        marker.parent.mkdir(parents=True)
        marker.touch()
        (self.data / "crowdsec").mkdir()
        stubs = '''
systemctl() { [[ "$1" != show ]] || echo abcdef; }
iptables-save() { cat <<'RULES'
[12:600] -A INPUT -m set --match-set crowdsec-blacklists src -j DROP
[23:1200] -A FORWARD -m set --match-set crowdsec-blacklists src -j DROP
[99:9999] -A INPUT -m set --match-set unrelated src -j DROP
[55:5500] -A INPUT -m set --match-set crowdsec-blacklists src -j ACCEPT
RULES
}
'''
        result = self.shell(stubs + ENFORCEMENT)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        data = json.loads((self.data / "crowdsec/firewall-telemetry.json").read_text())
        self.assertEqual(data["counters"], {"input_packets": 12, "forward_packets": 23, "input_bytes": 600, "forward_bytes": 1200})
        self.assertTrue(data["input_rule"] and data["forward_rule"] and data["service_active"])

    def test_failed_online_backup_never_archives_a_stale_copy(self):
        (self.data / "npmplus/database.backup.sqlite").write_text("stale")
        result = self.shell(BACKUP, FAIL_ONLINE_BACKUP="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.data / "npmplus/database.backup.sqlite").exists())
        self.assertFalse(list((self.root / "var/backups/npmplus").glob("npmplus-*.tar.gz")))

    def test_daily_backup_contains_a_consistent_crowdsec_snapshot_without_stopping_protection(self):
        directory = self.root / "opt/crowdsec/data"
        directory.mkdir(parents=True)
        self.database(directory / "crowdsec.db", "crowdsec-original")
        with closing(sqlite3.connect(directory / "crowdsec.db")) as writer:
            writer.execute("pragma journal_mode=wal")
            writer.execute("pragma wal_autocheckpoint=0")
            writer.execute("insert into records values ('committed-in-wal')")
            writer.commit()
            result = self.shell(BACKUP)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr + (self.root / "var/log/npmplus-backup.log").read_text())
            archive_path = next((self.root / "var/backups/npmplus").glob("npmplus-*.tar.gz"))
            with tarfile.open(archive_path) as archive:
                names = archive.getnames()
                self.assertIn("opt/crowdsec/data/crowdsec.backup.db", names)
                self.assertNotIn("opt/crowdsec/data/crowdsec.db", names)
                self.assertNotIn("opt/crowdsec/data/crowdsec.db-wal", names)
                self.assertNotIn("opt/crowdsec/data/crowdsec.db-shm", names)
                self.assertNotIn("opt/npmplus/npmplus/database.sqlite", names)
                self.assertIn("opt/npmplus/npmplus/database.backup.sqlite", names)
                destination = self.root / "copied-crowdsec.db"
                destination.write_bytes(archive.extractfile("opt/crowdsec/data/crowdsec.backup.db").read())
            self.assertEqual(self.rows(destination), ["crowdsec-original", "committed-in-wal"])
        calls = (self.root / "docker.calls").read_text()
        self.assertNotIn(" stop", calls)
        self.assertIn("--network none --read-only --cap-drop ALL", calls)
        self.assertIn("dst=/source,readonly", calls)
        self.assertEqual(archive_path.stat().st_mode & 0o777, 0o600)

    def test_failed_crowdsec_snapshot_preserves_previous_archives_and_cleans_staging(self):
        directory = self.root / "opt/crowdsec/data"
        directory.mkdir(parents=True)
        self.database(directory / "crowdsec.db", "original")
        previous = self.root / "var/backups/npmplus/npmplus-2000-01-01-000000.tar.gz"
        previous.write_bytes(b"previous archive")
        result = self.shell(BACKUP, FAIL_CROWDSEC_BACKUP="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(previous.read_bytes(), b"previous archive")
        self.assertEqual(list(previous.parent.glob("npmplus-*.tar.gz")), [previous])
        self.assertFalse(list(previous.parent.glob(".npmplus-backup-*")))
        self.assertFalse((self.data / "npmplus/database.backup.sqlite").exists())

    def test_failed_archive_creation_never_publishes_a_partial_backup(self):
        fail_tar = '''tar() { if [[ "$1" == -czf ]]; then printf partial >"$2"; return 1; fi; command tar "$@"; }\n'''
        result = self.shell(fail_tar + BACKUP)
        self.assertNotEqual(result.returncode, 0)
        directory = self.root / "var/backups/npmplus"
        self.assertFalse(list(directory.glob("npmplus-*.tar.gz")))
        self.assertFalse(list(directory.glob(".npmplus-backup-*")))

    def test_restore_prefers_consistent_crowdsec_snapshot_and_removes_stale_wal(self):
        incoming = self.root / "incoming/opt/crowdsec/data"
        incoming.mkdir(parents=True)
        self.database(incoming / "crowdsec.backup.db", "consistent-snapshot")
        self.database(incoming / "crowdsec.db", "stale-main")
        (incoming / "crowdsec.db-wal").write_bytes(b"stale-wal")
        (incoming / "crowdsec.db-shm").write_bytes(b"stale-shm")
        with tarfile.open(self.archive, "w:gz") as archive:
            archive.add(self.root / "incoming/opt/npmplus", arcname="opt/npmplus")
            archive.add(incoming.parent, arcname="opt/crowdsec")
        services = '''docker() { if [[ "$*" == *'config --services'* ]]; then printf 'npmplus\\ncrowdsec\\n'; else fixture_docker "$@"; fi; }\n'''
        # Rename the fixture function while keeping all ordinary restore behavior.
        code = RESTORE + '\nDATA_DIR="/opt/npmplus"\nCROWDSEC_DIR="/opt/crowdsec"\nCOMPOSE_FILE="$DATA_DIR/compose.yaml"\neval "$(declare -f docker | sed \'1s/docker/fixture_docker/\')"\n' + services + 'run_restore "$FIXTURE_ROOT/backup.tar.gz"\n'
        result = self.shell(code)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        restored = self.root / "opt/crowdsec/data/crowdsec.db"
        self.assertEqual(self.rows(restored), ["consistent-snapshot"])
        self.assertFalse(Path(str(restored) + "-wal").exists())
        self.assertFalse(Path(str(restored) + "-shm").exists())


    def test_detection_pass_classifies_hosts(self):
        # The upgrade-time detection pass classifies active proxy hosts from the
        # last 7 days of alog-format access logs and exempts only clearly-API
        # hosts from the AppSec challenge; a pre-migration database without the
        # flag column must degrade to report-only instead of crashing (Review
        # Focus #4), and stale browser traffic outside the window must not
        # change the classification.
        import shutil
        from datetime import datetime, timedelta, timezone

        node = shutil.which("node")
        if node is None:
            self.skipTest("node is required for the host detection pass")
        script = Path(__file__).resolve().parents[1] / "rootfs" / "usr" / "local" / "bin" / "npmplus-host-detection.mjs"
        self.assertTrue(script.is_file(), "the detection pass script must ship in the image rootfs")

        def stamp(days_ago):
            when = datetime.now(timezone.utc) - timedelta(days=days_ago)
            months = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
            return f"[{when.day:02d}/{months[when.month - 1]}/{when.year}:{when.hour:02d}:{when.minute:02d}:{when.second:02d} +0000]"

        def alog(host, ua, content_type, request="GET / HTTP/2.0", when=None):
            return (f"{stamp(1) if when is None else when} {host}:443 10.0.0.5 0.123 \"{request}\" "
                    f"200 2048 \"-\" \"{ua}\" \"-\" \"{content_type}\" "
                    f"TLSv1.3 TLS_AES_256_GCM_SHA384 X25519 MISS 10.0.0.5 51234\n")

        database = self.root / "database.sqlite"
        connection = sqlite3.connect(database)
        # Schema mirrors the shipped proxy_host table (2026-12): domain_names is a
        # JSON-array TEXT column, hosts are soft-deleted via is_deleted.
        connection.executescript(
            "CREATE TABLE proxy_host (id INTEGER PRIMARY KEY, domain_names TEXT NOT NULL,"
            " forward_host TEXT, enabled INTEGER NOT NULL DEFAULT 1,"
            " is_deleted INTEGER NOT NULL DEFAULT 0,"
            " npmplus_disable_crowdsec_appsec INTEGER NOT NULL DEFAULT 0);"
            "INSERT INTO proxy_host (id, domain_names, enabled, is_deleted) VALUES"
            " (1, '[\"app.example.com\"]', 1, 0), (2, '[\"api.example.com\"]', 1, 0),"
            " (3, '[\"mixed.example.com\", \"www.mixed.example.com\"]', 1, 0),"
            " (4, '[\"idle.example.com\"]', 1, 0), (5, '[\"gone.example.com\"]', 1, 1);"
        )
        connection.commit()
        connection.close()

        logs = self.root / "logs"
        logs.mkdir()
        browser_ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
        with (logs / "access.log").open("w", newline="") as handle:
            handle.write(alog("app.example.com", browser_ua, "text/html; charset=utf-8"))
            handle.write(alog("api.example.com", "curl/8.4.0", "application/json", "POST /v1/items HTTP/1.1"))
            handle.write(alog("api.example.com", "python-requests/2.32", "application/json", "GET /v1/items HTTP/1.1"))
            handle.write(alog("api.example.com", browser_ua, "text/html", "GET / HTTP/1.1", when=stamp(30)))
            handle.write(alog("mixed.example.com", browser_ua, "text/html"))
            handle.write(alog("www.mixed.example.com", browser_ua, "text/html"))
            handle.write(alog("mixed.example.com", "curl/8.4.0", "application/json", "GET /api/health HTTP/1.1"))
            handle.write(alog("gone.example.com", browser_ua, "text/html"))

        def run_pass(*extra):
            return subprocess.run(
                [node, str(script), "--db", str(database), "--logs", str(logs), *extra],
                capture_output=True, text=True,
            )

        report = run_pass("--apply")
        self.assertEqual(report.returncode, 0, report.stdout + report.stderr)
        rows = {}
        for line in report.stdout.splitlines():
            fields = line.split("\t")
            if len(fields) >= 4:
                rows[fields[0]] = fields
        multi = "mixed.example.com,www.mixed.example.com"
        self.assertEqual(
            [rows[host][1] for host in ("app.example.com", "api.example.com", multi, "idle.example.com")],
            ["browser", "api-only", "mixed", "browser"],
            report.stdout,
        )
        self.assertEqual(rows[api := "api.example.com"][2], "exempt-challenge")
        self.assertIn("--host-id", rows[api][3])
        self.assertIn("inactive", rows["idle.example.com"][2])
        self.assertNotIn("gone.example.com", rows, "soft-deleted hosts must not be reported or flagged")
        self.assertNotIn("gone.example.com", report.stdout)

        connection = sqlite3.connect(database)
        flags = dict(connection.execute("SELECT id, npmplus_disable_crowdsec_appsec FROM proxy_host"))
        connection.close()
        self.assertEqual(flags, {1: 0, 2: 1, 3: 0, 4: 0, 5: 0})

        legacy = self.root / "legacy.sqlite"
        connection = sqlite3.connect(legacy)
        connection.executescript(
            "CREATE TABLE proxy_host (id INTEGER PRIMARY KEY, domain_names TEXT NOT NULL,"
            " forward_host TEXT, enabled INTEGER NOT NULL DEFAULT 1,"
            " is_deleted INTEGER NOT NULL DEFAULT 0);"
            "INSERT INTO proxy_host (id, domain_names, enabled, is_deleted) VALUES (1, '[\"api.example.com\"]', 1, 0);")
        connection.commit()
        connection.close()
        degraded = subprocess.run(
            [node, str(script), "--db", str(legacy), "--logs", str(logs), "--apply"],
            capture_output=True, text=True)
        self.assertEqual(degraded.returncode, 0, degraded.stdout + degraded.stderr)
        self.assertIn("report-only", degraded.stdout + degraded.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
