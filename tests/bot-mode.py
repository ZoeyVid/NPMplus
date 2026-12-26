"""Exercise the bot-challenge mode verbs of the CRS control daemon with
isolated paths and a fake Docker command. Runs on the Linux verification
host (the daemon imports fcntl; the module under test ships via the installer
heredoc, so this file reads setup-npmplus.sh as the source of truth)."""
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import types
import unittest

SOURCE = (Path(__file__).resolve().parents[1] / 'setup-npmplus.sh').read_text()
HELPER = re.search(r"write_root_file /usr/local/lib/npmplus-crs-control.py 0700 <<'PYTHON'\n(.*?)\nPYTHON", SOURCE, re.S).group(1)

ACQUISITION = """filenames:
  - /opt/npmplus/nginx/logs/*.log
labels:
  type: npmplus
---
listen_addr: 0.0.0.0:7422
appsec_configs:
  - crowdsecurity/appsec-default
  - npmplus/bot-challenge-policy
  - crowdsecurity/appsec-bot-challenge-scoring
  - crowdsecurity/appsec-bot-challenge-scoring-balanced
  - crowdsecurity/appsec-bot-challenge-exclude-api
name: appsec
source: appsec
labels:
  type: appsec
"""


def acquisition_with(mode):
    return ACQUISITION.replace(
        '  - crowdsecurity/appsec-bot-challenge-scoring-balanced\n',
        f'  - crowdsecurity/appsec-bot-challenge-scoring-{mode}\n' if mode else '',
    )


class BotModeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='npmplus-bot-mode-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.module = types.ModuleType('bot_mode_fixture')
        exec(compile(HELPER, 'crs-control.py', 'exec'), self.module.__dict__)
        m = self.module
        m.CONF = self.root / 'crowdsec/conf'
        m.BOUNCER_DIR = self.root / 'npmplus/crowdsec'
        m.STATE = self.root / 'state/state.json'
        m.LOCK = self.root / 'maintenance.lock'
        m.SNAPSHOT = self.root / 'state/snapshot'
        for directory in [m.CONF / 'acquis.d', m.CONF / 'appsec-configs', m.BOUNCER_DIR, m.STATE.parent]:
            directory.mkdir(parents=True)
        self.acquisition = m.CONF / 'acquis.d/npmplus.yaml'
        self.acquisition.write_text(ACQUISITION)
        configs = m.CONF / 'appsec-configs'
        (configs / 'appsec-bot-challenge-scoring.yaml').write_text('name: crowdsecurity/appsec-bot-challenge-scoring\n')
        (configs / 'appsec-bot-challenge-scoring-balanced.yaml').write_text('name: crowdsecurity/appsec-bot-challenge-scoring-balanced\n')
        self.bouncer = m.BOUNCER_DIR / 'crowdsec.conf'
        self.bouncer.write_text('APPSEC_URL=http://private:7422\nAPI_KEY=fixture-key\n')
        m.healthy = lambda: None
        self.calls = []
        self.fail_verify = False

        def command(*args):
            self.calls.append(args)
            if self.fail_verify and '-t' in args:
                raise subprocess.CalledProcessError(1, args)
            if 'cscli' in args:  # hub install drops the config file
                name = args[-1].rsplit('/', 1)[-1]
                (configs / f'{name}.yaml').write_text(f'name: {args[-1]}\n')
            if args[0] == '/bin/cp':
                subprocess.run(args, check=True)
        m.command = command

    def control(self):
        return self.module.Control()

    # ---- status ----

    def test_status_reports_active_mode_and_installed_bundles(self):
        status = self.control().bot_status()
        self.assertEqual(status['available'], True)
        self.assertEqual(status['eligible'], True)
        self.assertEqual(status['mode'], 'balanced')
        self.assertEqual(status['installed'], {'balanced': True, 'strict': False, 'permissive': False})

    def test_status_ineligible_when_shape_is_hand_edited(self):
        # two thresholds referenced at once inside the block: operator-owned
        # layout, never touched
        self.acquisition.write_text(ACQUISITION.replace(
            '  - crowdsecurity/appsec-bot-challenge-scoring-balanced\n',
            '  - crowdsecurity/appsec-bot-challenge-scoring-balanced\n'
            '  - crowdsecurity/appsec-bot-challenge-scoring-strict\n'))
        status = self.control().bot_status()
        self.assertEqual(status['eligible'], False)
        self.assertIsNone(status['mode'])

    def test_status_ineligible_without_the_scoring_engine(self):
        self.acquisition.write_text(ACQUISITION.replace('  - crowdsecurity/appsec-bot-challenge-scoring\n', ''))
        self.assertEqual(self.control().bot_status()['eligible'], False)

    def test_installed_flags_survive_hub_symlink_layout(self):
        # production reality: hub configs are symlinks into /etc/crowdsec/hub,
        # a container-side path that dangles on the host; installed must still
        # report True and switching must stay eligible
        import os
        configs = self.root / 'crowdsec/conf/appsec-configs'
        for name in ['appsec-bot-challenge-scoring', 'appsec-bot-challenge-scoring-balanced']:
            target = configs / f'{name}.yaml'
            target.unlink()
            os.symlink(f'/etc/crowdsec/hub/appsec-configs/crowdsecurity/{name}.yaml', target)
        status = self.control().bot_status()
        self.assertEqual(status['installed']['balanced'], True)
        self.assertEqual(status['eligible'], True)
        self.assertEqual(status['mode'], 'balanced')

    def test_status_ineligible_when_referenced_files_are_missing(self):
        (self.root / 'crowdsec/conf/appsec-configs/appsec-bot-challenge-scoring-balanced.yaml').unlink()
        status = self.control().bot_status()
        self.assertEqual(status['eligible'], False)
        self.assertEqual(status['installed']['balanced'], False)

    # ---- switching ----

    def test_switch_installs_before_referencing_and_swaps_exactly_one_line(self):
        control = self.control()
        self.assertEqual(control.bot_set('strict'), {'accepted': True, 'state': 'running'})
        control.worker.join(10)
        self.assertEqual(control.state, 'idle')
        text = self.acquisition.read_text()
        self.assertIn('  - crowdsecurity/appsec-bot-challenge-scoring-strict\n', text)
        self.assertNotIn('  - crowdsecurity/appsec-bot-challenge-scoring-balanced\n', text)
        self.assertIn('  - crowdsecurity/appsec-bot-challenge-scoring\n', text)  # engine untouched
        self.assertIn('  - crowdsecurity/appsec-bot-challenge-exclude-api\n', text)  # exclusions untouched
        self.assertEqual(text.count('appsec_configs:'), 1)
        install = ('/usr/bin/docker', 'exec', 'crowdsec', 'timeout', '-s', 'KILL', '60',
                   'cscli', 'appsec-configs', 'install', 'crowdsecurity/appsec-bot-challenge-scoring-strict')
        verify = ('/usr/bin/docker', 'exec', 'crowdsec', 'timeout', '-s', 'KILL', '30',
                  'crowdsec', '-t', '-c', '/etc/crowdsec/config.yaml')
        joined = [tuple(c) for c in self.calls]
        self.assertIn(install, joined)
        self.assertLess(joined.index(install), joined.index(verify))  # install before reference-verify
        self.assertLess(joined.index(verify), joined.index(('/usr/bin/docker', 'restart', 'crowdsec')))

    def test_switch_to_installed_bundle_skips_the_hub(self):
        control = self.control()
        control.bot_set('balanced')  # current mode: no-ops
        control.worker.join(10) if control.worker else None
        joined = [tuple(c) for c in self.calls]
        self.assertNotIn(('/usr/bin/docker', 'restart', 'crowdsec'), joined)  # already applied: nothing to do
        self.assertEqual(control.state, 'idle')

    def test_switch_refuses_unsupported_shape_without_touching_files(self):
        self.acquisition.write_text(ACQUISITION.replace('  - crowdsecurity/appsec-bot-challenge-scoring\n', ''))
        before = self.acquisition.read_text()
        self.assertEqual(self.control().bot_set('strict'), {'accepted': False, 'reason': 'unsupported'})
        self.assertEqual(self.acquisition.read_text(), before)
        self.assertEqual(self.calls, [])

    def test_switch_rolls_back_when_validation_fails(self):
        self.fail_verify = True
        control = self.control()
        control.bot_set('strict')
        control.worker.join(10)
        self.assertEqual(control.state, 'failed')
        self.assertEqual(self.acquisition.read_text(), ACQUISITION)  # snapshot restored
        self.assertIn(('/usr/bin/docker', 'restart', 'crowdsec'), [tuple(c) for c in self.calls])

    def test_switch_respects_busy_and_cooldown(self):
        control = self.control()
        self.assertEqual(control.bot_set('strict'), {'accepted': True, 'state': 'running'})
        self.assertEqual(control.bot_set('permissive'), {'accepted': False, 'reason': 'busy'})
        control.worker.join(10)
        self.assertEqual(control.bot_set('permissive'), {'accepted': False, 'reason': 'cooldown'})

    def test_unknown_mode_key_is_rejected_client_side_of_the_state_machine(self):
        self.assertEqual(self.control().bot_set('nonsense'), {'accepted': False, 'reason': 'invalid'})
        self.assertEqual(self.control().bot_set(None), {'accepted': False, 'reason': 'invalid'})

    # ---- wire protocol ----

    class FakeSocket:
        def __init__(self, request, uid=0):
            self.request = request
            self.uid = uid
            self.sent = b''
            self.timeout = None

        def settimeout(self, value):
            self.timeout = value

        def getsockopt(self, level, option, length):
            return struct.pack('3i', 4321, self.uid, 1000)

        def recv(self, size):
            data, self.request = self.request[:size], b''
            return data

        def sendall(self, data):
            self.sent += data

    def dispatch(self, request, uid=0):
        control = self.control()
        socket = BotModeTests.FakeSocket(request, uid)
        self.module.respond(socket, control)
        if control.worker:
            control.worker.join(10)  # never let a mutation thread outlive the temp tree
        import json
        return json.loads(socket.sent.decode()) if socket.sent else None

    def test_only_fixed_mode_verbs_are_understood(self):
        self.assertTrue(self.dispatch(b'BOTSTAT\n')['available'])
        self.assertEqual(self.dispatch(b'BOTMODE:STR\n'), {'accepted': True, 'state': 'running'})
        for forged in [b'BOTMODE:zzz\n', b'BOTMODE:rm -rf\n', b'STATUS extra\n', b'BOTMODE:\n']:
            self.assertEqual(self.dispatch(forged), {'accepted': False, 'reason': 'invalid'})

    def test_non_root_peers_are_ignored_entirely(self):
        self.assertIsNone(self.dispatch(b'BOTSTAT\n', uid=1001))


if __name__ == '__main__':
    unittest.main()
