# Patched CrowdSec build

This build retains CrowdSec v1.8.3 at its immutable release commit and the official
image's entrypoint, staged configuration, detection agent, LAPI, AppSec and every
notification plugin. It rebuilds with Go 1.27.3, gRPC 1.85.0 and x/crypto 0.60.0,
updates Alpine packages, and separately rebuilds yq 4.50.1 against the same
x/net 0.64.0 and x/text 0.44.0 floors that clear CVE-2026-97044, CVE-2026-97047
and the Go 1.26.11 standard-library advisories; a klauspost/compress v1.20.2
floor clears CVE-2026-116591. Native RE2 and upstream's static SQLite
implementation stay enabled.
The MIT license is included in the image.

v1.8.3 ships the maintained pgx/v5 standard-library driver natively, so the
fork's two-import pgx/v4 driver patch is retired and the end-of-life
pgproto3/v2 protocol no longer enters the build. The parser regression still
checks invalid server-controlled field lengths without panics and preserves
valid NULL, empty and populated fields. Upstream database, LAPI, AppSec,
expression, config and hub tests run during the build. CI also exercises
upstream's concurrent PostgreSQL alert-ingestion/cleanup test against a real
PostgreSQL database.

The runtime smoke starts the actual entrypoint with a read-only root filesystem,
dropped capabilities and private loopback ports. It verifies authenticated LAPI
access, read-only bouncer permissions, machine decision writes, AppSec allow/block,
metrics, decision deletion, and key/database persistence through restart. Synthetic
test decisions remain local; production CAPI enrollment and enforcement are unchanged.

Both architectures must pass the Security Images gate without exceptions at
MEDIUM/HIGH/CRITICAL before their exact contents are published as
`ghcr.io/mangyan1/npmplus:crowdsec`. The raw reports retain unclassified findings.
GO-2026-5932 applies to deprecated x/crypto/openpgp; the build explicitly verifies
that no CrowdSec command imports that package. It is not suppressed.

```sh
docker build -t npmplus-crowdsec:check security-images/crowdsec
python3 security-images/crowdsec/smoke.py npmplus-crowdsec:check
```

The fork owns these pins; the gRPC and kin-openapi floors follow each upstream
graph at the maximum of floor and upstream requirement. A daily version check
opens a pull request when a newer stable CrowdSec release appears; dependency
re-evaluation, builder jumps and documentation stay human-reviewed before merge.
Reassess against each upstream stable release. This image does not move CrowdSec's
upstream tags.
