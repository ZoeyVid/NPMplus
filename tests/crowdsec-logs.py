"""Log-tail verbs: fixed sources, host-side masking, bounded tails."""
from pathlib import Path
import json
import os
import re
import subprocess
import tempfile
import types
import unittest

SOURCE = (Path(__file__).resolve().parents[1] / 'setup-npmplus.sh').read_text()
HELPER = re.search(r"write_root_file /usr/local/lib/npmplus-crs-control.py 0700 <<'PYTHON'\n(.*?)\nPYTHON", SOURCE, re.S).group(1)

AGENT_ID = 'a9cf276be3688ff4f619b7d8bbb77980182f8158c2cded75dbee729fa77294ae'
NPMPLUS_ID = 'd9ae26441bbd7fcf82f01abaf1122948cdcbfd86deb11e79d762512e07509ad8'


def json_line(text):
    return json.dumps({'log': text + '\n', 'stream': 'stderr', 'time': '2026-12-26T15:58:06.460560631Z'})


class LogsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='npmplus-logs-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.module = types.ModuleType('crowdsec_logs_fixture')
        exec(compile(HELPER, 'crowdsec-logs.py', 'exec'), self.module.__dict__)
        m = self.module
        m.LOG_ROOT = self.root / 'containers'
        # agent stream fixture
        agent = m.LOG_ROOT / AGENT_ID / (AGENT_ID + '-json.log')
        agent.parent.mkdir(parents=True)
        self.agent_file = agent
        # npmplus (bouncer) stream fixture
        app = m.LOG_ROOT / NPMPLUS_ID / (NPMPLUS_ID + '-json.log')
        app.parent.mkdir(parents=True)
        self.app_file = app
        def container_id(name):
            return AGENT_ID if name == 'crowdsec' else NPMPLUS_ID
        m.container_id = container_id
        self.control = m.Control()

    def seed_agent(self, texts, raw_extra=()):
        lines = [json_line(t) for t in texts]
        self.agent_file.write_text('\n'.join(list(raw_extra) + lines) + '\n')

    def test_redaction_covers_credential_shapes(self):
        cases = {
            'msg="login failed password=Sup3rS3cret user=root"': 'Sup3rS3cret',
            'msg="body {\\"api_key\\": \\"AKIAEXAMPLE123\\"}"': 'AKIAEXAMPLE123',
            'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123': 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
            'cookie: session_id=AbCdEf123456; theme=dark': 'AbCdEf123456',
            'reset with token=9f8e7d6c5b4a to continue': '9f8e7d6c5b4a',
            'card 4111 1111 1111 1111 denied': '4111 1111 1111 1111',
            "POST https://" + "user:" + "hunter" + "2@api.example/v1": "hunter" + "2",
        }
        for raw, secret in cases.items():
            masked = self.module.redact(raw)
            self.assertNotIn(secret, masked, raw)
            self.assertIn('[REDACTED]', masked, raw)

    def test_bearer_redaction_stops_at_the_token(self):
        # The bearer value class must not absorb whitespace, or it swallows
        # every following token and can destroy the scheme the URL rule needs.
        token = "eyJzdWJqa2V5In0" + "." + "sig"
        session = "PLANT" + "SESSION"
        userinfo = "user:" + "PLAIN" + "PASS"
        raw = ("authorization: " + "Bearer " + token + " cookie=" + session +
               " url=https://" + userinfo + "@lapi.internal:8080/v1")
        masked = self.module.redact(raw)
        self.assertNotIn(session, masked)
        self.assertNotIn("PLAIN" + "PASS", masked)
        self.assertIn("cookie=[REDACTED]", masked)
        self.assertIn("https://" + "user:[REDACTED]" + "@lapi.internal", masked)

    def test_redaction_is_idempotent(self):
        raw = ("password=" + "Sup3r" + "S3cret api_key: " + "KEY" + "-2 " +
               "authorization: " + "Bearer " + "abcdef" + "123456 " +
               "url=https://" + "user:" + "plain" + "pw" + "@host/v1")
        once = self.module.redact(raw)
        self.assertEqual(self.module.redact(once), once)


    def test_redaction_keeps_innocent_lines(self):
        for raw in [
            'module=lapi msg="127.0.0.1 - \\"GET /v1/decisions/stream HTTP/1.1 200 1.2ms\\"" ',
            'time="2026-12-26T09:58:06-06:00" level=info msg="hub appsec-configs updated (0 new, 3 unchanged)" type=agent',
        ]:
            self.assertEqual(self.module.redact(raw), raw)

    def test_log_lines_source_filter_and_shape(self):
        self.seed_agent([
            'level=info msg="agent line" module=agent',
            'level=info msg="127.0.0.1 lapi line" module=lapi',
            'level=warning msg="login password=hunter2 from 10.0.0.5" module=lapi',
            'not json at all',
        ], raw_extra=['garbage without envelope'])
        agent = self.control.log_lines('agent')
        self.assertEqual(agent['version'], 1)
        self.assertTrue(agent['available'])
        self.assertEqual(agent['source'], 'agent')
        self.assertEqual(len(agent['lines']), 1)
        lapi = self.control.log_lines('lapi')
        self.assertEqual(len(lapi['lines']), 2)
        self.assertIn('[REDACTED]', lapi['lines'][1])
        self.assertNotIn('hunter2', json.dumps(lapi))

    def test_log_lines_tail_is_bounded_and_drops_partial_head(self):
        texts = ['level=info msg="line %04d" module=agent' % i for i in range(1200)]
        self.seed_agent(texts)
        # Simulate a partial first line inside the read window by making the file large.
        result = self.control.log_lines('agent')
        self.assertTrue(result['truncated'])
        self.assertEqual(len(result['lines']), 500)
        self.assertEqual(result['lines'][0], 'level=info msg="line 0700" module=agent')

    def test_log_lines_unavailable_when_container_missing(self):
        import subprocess as sp
        def container_id(name):
            raise sp.CalledProcessError(1, ['docker'])
        self.module.container_id = container_id
        result = self.control.log_lines('agent')
        self.assertEqual(result, {'version': 1, 'available': False, 'source': 'agent', 'lines': [], 'truncated': False})

    def test_log_lines_rejects_non_hex_container_id(self):
        def container_id(name):
            return '../../../../etc/passwd'
        self.module.container_id = container_id
        result = self.control.log_lines('agent')
        self.assertFalse(result['available'])

    def test_verb_table_is_closed_literals(self):
        self.assertEqual(self.module.LOG_VERBS, {b'LOG:AGN\n': 'agent', b'LOG:LAP\n': 'lapi', b'LOG:BON\n': 'bouncer'})

    def test_respond_maps_log_verbs_without_touching_state(self):
        self.seed_agent(['level=info msg="agent line" module=agent'])
        sent = []

        class Conn:
            def settimeout(self, _): pass
            def getsockopt(self, *a):
                return b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
            def recv(self, n):
                return b'LOG:AGN\n'[:n] if not sent else b''
            def sendall(self, data):
                sent.append(json.loads(data))
        self.module.respond(Conn(), self.control)
        self.assertEqual(sent[0]['source'], 'agent')
        self.assertEqual(sent[0]['lines'], ['level=info msg="agent line" module=agent'])


if __name__ == '__main__':
    unittest.main()
