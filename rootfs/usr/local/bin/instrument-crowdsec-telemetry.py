"""Post-build patch for the pinned lua-cs-bouncer, fail-loud on drift.

One observation insertion after the pinned bouncer's HTTP response (telemetry
only). The AppSec failure status fix previously carried ahead of the pin
(upstream PR https://github.com/crowdsecurity/lua-cs-bouncer/pull/159) is
dropped now that the pin carries it upstream: the deny branch sets
status_code = nil so each remediation serves its own return code.
"""
from pathlib import Path

filename = Path("/usr/local/share/lua/5.1/crowdsec.lua")
source = filename.read_text()
anchor = '  if err ~= nil then\n    -- the appsec stops reading at max_body_size'
if source.count(anchor) != 1:
    raise SystemExit("CrowdSec AppSec observation anchor changed; review telemetry before upgrading")
source = source.replace(anchor, '  require("npmplus_telemetry").response(res and res.status, err)\n\n' + anchor)
filename.write_text(source)