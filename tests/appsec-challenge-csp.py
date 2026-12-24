#!/usr/bin/env python3
"""The CrowdSec AppSec bot-detection challenge must keep its own CSP.

CrowdSec's bot-detection challenge ships a permissive Content-Security-Policy
(inline solve script, blob: proof-of-work worker, 'wasm-unsafe-eval' detection
scripts). When the web server stamps a site policy on top, the browser enforces
BOTH and the hardened admin policy blocks the solve scripts - every visitor
sticks on "Consulting the crowd..." and no submission ever reaches CrowdSec.
The documented fix
(https://docs.crowdsec.net/docs/appsec/bot_detection/enable/#content-security-policy)
is to stamp the site policy only when the response does not already carry one:
a `map $sent_http_content_security_policy` with no `default` entry (an existing
policy maps to "", and nginx adds nothing for an empty value) feeding
`add_header Content-Security-Policy $var always`.

Layer 1 - static contract (any host): npmplus.conf keeps every hardened admin
policy but stamps it conditionally. No literal CSP more_set_headers may remain;
each policy surface gets a no-default map and an `add_header ... always` in its
locations.

Layer 2 - behavior (needs nginx, e.g. inside the NPMplus image): real nginx
serves the real maps from npmplus.conf. A Lua access hook plays the AppSec
component setting the challenge CSP; the site policy must not land on top of
it, an ordinary response must still receive the hardened policy, and error
responses must receive it too (the `always` flag).

Run: python3 tests/appsec-challenge-csp.py
Inside the image (adds layer 2):
  docker run --rm --network none --entrypoint python3 -v REPO:/repo:ro \
      ghcr.io/mangyan1/npmplus:develop /repo/tests/appsec-challenge-csp.py
"""
import http.client
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
CONF = ROOT / "rootfs/usr/local/nginx/conf/conf.d/npmplus.conf"

# The conditional-policy variables npmplus.conf must define, one per admin
# surface that stamps a Content-Security-Policy.
EXPECTED_VARS = {
    "npmplus_spa_csp",
    "npmplus_assets_csp",
    "npmplus_images_csp",
    "npmplus_goaccess_csp",
    "npmplus_goaccess_assets_csp",
    "npmplus_api_csp",
}
# add_header lines expected per variable across the file (nine CSP locations).
EXPECTED_USES = {
    "npmplus_spa_csp": 3,
    "npmplus_assets_csp": 1,
    "npmplus_images_csp": 2,
    "npmplus_goaccess_csp": 1,
    "npmplus_goaccess_assets_csp": 1,
    "npmplus_api_csp": 1,
}

# Stand-in for the policy the AppSec component puts on its challenge response.
APPSEC_FIXTURE_CSP = (
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self' blob:;"
)

MAP_RE = r'map \$sent_http_content_security_policy \$(\w+) \{(.*?)\}'


def conf_text():
    return CONF.read_text(encoding="utf-8")


def policy_maps(text):
    """Return {variable: policy} for every conditional CSP map in the config."""
    maps = {}
    for var, body in re.findall(MAP_RE, text, re.S):
        value = re.search(r'""\s+"([^"]*)"', body)
        assert value, f"map ${var} has no empty-key policy entry"
        maps[var] = value.group(1)
    return maps


class StaticContractTests(unittest.TestCase):
    """Layer 1: the config surface - runs on any host, no nginx needed."""

    def setUp(self):
        self.text = conf_text()

    def test_no_literal_csp_stampings_remain(self):
        # more_set_headers REPLACES the header it names; on the challenge
        # response it silently overwrote the AppSec CSP (the stuck-challenge
        # bug). CSP stamping must be response-conditional only.
        self.assertNotIn('more_set_headers "Content-Security-Policy', self.text)

    def test_maps_exist_without_default_key(self):
        self.assertEqual(set(policy_maps(self.text)), EXPECTED_VARS)
        for var, body in re.findall(MAP_RE, self.text, re.S):
            # A `default` entry would re-add the site policy on top of any
            # existing CSP - exactly what the challenge cannot survive.
            self.assertNotRegex(body, r"^\s*default\s", msg=var)

    def test_every_location_uses_add_header_always(self):
        for var, count in EXPECTED_USES.items():
            uses = len(re.findall(
                rf'add_header Content-Security-Policy \${var} always;', self.text
            ))
            self.assertEqual(uses, count, var)

    def test_hardened_policies_unchanged(self):
        maps = policy_maps(self.text)
        for var, policy in maps.items():
            self.assertTrue(policy.startswith("default-src 'none';"), var)
        # The fix must not relax the admin surface: no inline script sources,
        # no eval, no wasm, no blob workers in the SPA policy.
        spa = maps["npmplus_spa_csp"]
        for banned in ("'unsafe-inline'", "'unsafe-eval'", "'wasm-unsafe-eval'", "blob:"):
            self.assertNotIn(banned, spa)
        self.assertIn("script-src-elem 'self'", spa)
        assets = maps["npmplus_assets_csp"]
        self.assertIn("script-src-elem 'self'", assets)
        self.assertNotIn("'unsafe-inline'", assets)


CONFIG_TEMPLATE = """worker_processes 1;
error_log @DIR@/error.log info;
pid @DIR@/nginx.pid;
events { worker_connections 64; }
http {
  default_type text/plain;
@MAPS@
  server {
    listen 127.0.0.1:18096;
    location = /normal {
      add_header Content-Security-Policy $npmplus_spa_csp always;
      return 200 "ok";
    }
    location = /missing {
      add_header Content-Security-Policy $npmplus_spa_csp always;
      return 404 "gone";
    }
    location = /challenge {
      add_header Content-Security-Policy $npmplus_spa_csp always;
      access_by_lua_block {
        ngx.status = 403
        ngx.header["Content-Type"] = "text/html"
        ngx.header["Content-Security-Policy"] = "@APPSEC_CSP@"
        ngx.say("<!doctype html><title>CrowdSec Challenge</title>")
        return ngx.exit(403)
      }
    }
  }
}
"""


@unittest.skipIf(shutil.which("nginx") is None,
                 "nginx not on PATH - layer 2 runs inside the NPMplus image")
class ChallengeCspBehaviorTests(unittest.TestCase):
    """Layer 2: real nginx + the real maps; a Lua hook plays the AppSec side."""

    @classmethod
    def setUpClass(cls):
        text = conf_text()
        cls.spa_policy = policy_maps(text)["npmplus_spa_csp"]
        map_blocks = [m.group(0) for m in re.finditer(
            r'map \$sent_http_content_security_policy \$\w+ \{.*?\}', text, re.S
        )]
        cls.folder = tempfile.TemporaryDirectory(prefix="npmplus-csp-")
        directory = Path(cls.folder.name)
        (directory / "logs").mkdir()  # nginx opens <prefix>/logs/*.log at startup
        config = (CONFIG_TEMPLATE
                  .replace("@DIR@", str(directory))
                  .replace("@MAPS@", "\n".join("  " + b for b in map_blocks))
                  .replace("@APPSEC_CSP@", APPSEC_FIXTURE_CSP))
        (directory / "nginx.conf").write_text(config)
        cls.process = subprocess.Popen(
            ["nginx", "-p", str(directory), "-c", str(directory / "nginx.conf"),
             "-g", "daemon off;"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        for _ in range(50):
            if cls.process.poll() is not None:
                raise RuntimeError(cls.process.stderr.read().decode())
            try:
                cls.request("/normal")
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("nginx never came up:\n"
                               + cls.process.stderr.read().decode())

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=10)
        cls.process.stdout.close()
        cls.process.stderr.close()
        cls.folder.cleanup()

    @staticmethod
    def request(route):
        connection = http.client.HTTPConnection("127.0.0.1", 18096, timeout=3)
        connection.request("GET", route)
        response = connection.getresponse()
        policies = response.msg.get_all("Content-Security-Policy") or []
        body = response.read()
        connection.close()
        return response.status, policies, body

    def test_ordinary_response_gets_the_hardened_policy(self):
        status, policies, _ = self.request("/normal")
        self.assertEqual(status, 200)
        self.assertEqual(policies, [self.spa_policy])

    def test_challenge_keeps_its_own_policy(self):
        status, policies, body = self.request("/challenge")
        self.assertEqual(status, 403)
        self.assertIn(b"CrowdSec Challenge", body)
        # Exactly one policy, and it is the AppSec one - the site policy must
        # not stack on top; that is what stranded real browsers on the solve.
        self.assertEqual(policies, [APPSEC_FIXTURE_CSP])

    def test_error_responses_still_get_the_policy(self):
        status, policies, _ = self.request("/missing")
        self.assertEqual(status, 404)
        # The `always` flag: the old more_set_headers stamped every status;
        # add_header needs `always` to keep covering 4xx responses.
        self.assertEqual(policies, [self.spa_policy])


if __name__ == "__main__":
    unittest.main(verbosity=2)