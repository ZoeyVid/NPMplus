# NPMplus host setup and operations

`setup-npmplus.sh` is the single interactive entry point for installing and operating this fork on a Debian or Ubuntu host. Run it as root, normally through `sudo`. It manages files under `/opt/npmplus`, optional CrowdSec and Anubis state, and only the host helpers described below.

The installer intentionally does not deploy PHP-FPM. This fork treats NPMplus as a reverse proxy and security boundary; every proxied application remains responsible for its own runtime, application files, updates, and health checks. Keep the `PHP83`, `PHP84`, and `PHP85` options disabled unless you deliberately leave this recommended deployment model and accept the advanced compatibility tradeoffs documented in `ADVANCED.md`.

The recommended installer is the pinned **v2.17.1-mangyan1.rc.4** release candidate, which is SHA-256-verified and resolves its images to immutable digests; it does not move the stable `latest` channel. The maintained `develop` channel contains the newest fixes between releases and remains available for rolling test deployments.

## Fresh installation

Download the current release-candidate script and checksum, verify them, review the script, and run it on a test server:

```bash
wget -qO setup-npmplus.sh https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh &&
wget -qO setup-npmplus.sh.sha256 https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh.sha256 &&
sha256sum -c setup-npmplus.sh.sha256 &&
less setup-npmplus.sh &&
sudo bash setup-npmplus.sh
```

The version-pinned installer is verified against its checksum file before it is read or run. Rolling `develop` builds remain available for maintainers directly from the [branch](https://raw.githubusercontent.com/mangyan1/NPMplus/develop/setup-npmplus.sh).

On a new server, select **Install NPMplus**. On an existing installation, the same command offers safe update, CrowdSec doctor, startup/reboot diagnostics, advanced reconfiguration, and uninstall. The interactive installation prompts cover the initial administrator, CrowdSec and AppSec, the firewall bouncer, Anubis, Caddy, Cloudflare trust, UFW, and unattended security upgrades. The recommended defaults enable CrowdSec, AppSec, the firewall bouncer, and Anubis. Existing UFW rules are preserved unless a reset is explicitly approved. Before a reset, the script detects the active SSH port and asks for confirmation so it does not assume port 22.

RC1 is the first candidate of the new 2.17.1 base. It contains everything in RC9 plus the two November upstream reconciliations: nginx 1.31.10, Caddy 2.11.9, the admin permission model with automatically migrated per-host disable flags, login session gating fixes, startup regeneration of existing hosts, and installer recovery hardening through v1.72. It is being tested against real traffic before promotion.

The generated Compose file is `/opt/npmplus/compose.yaml`. Registry channels are pulled and resolved to immutable `sha256` image digests before that file is written. An explicitly supplied initial administrator password is passed through a root-only, one-time Docker secret under `/run`, never embedded in Compose. After the API confirms that the account exists, the script removes its Compose references, recreates NPMplus without the secret mount, confirms health, and only then erases the file. Setup script v1.16 also scrubs legacy inline `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` entries before an update snapshot is created.

Fresh v1.19 and later installations use a Compose bridge network, publish the admin listener on host loopback only, and run NPMplus services under UID/GID 1000 after privileged startup. Choose host networking only when an existing proxy target depends on host `127.0.0.1`; with bridge networking, use `host.docker.internal` for a service running directly on the Docker host. Port 81 should remain loopback-only and be reached through an SSH tunnel when remote administration is needed.

If you leave the initial administrator email and password empty, the browser setup wizard is protected by a generated 256-bit one-time token. Retrieve it locally after startup:

```bash
sudo docker exec npmplus cat /data/npmplus/setup-token
```

Enter that token in the setup form. The token file is mode `0600` and is removed after the first administrator account is created.

The script installs these root-owned helpers:

- `/usr/local/bin/npmplus-safe-update`: transactional monthly update.
- `/usr/local/bin/npmplus-backup`: daily data backup, retaining seven archives. NPMplus and CrowdSec SQLite databases use consistent online snapshots; CrowdSec, AppSec, Anubis, and the firewall bouncer stay active. Completed root-only archives are published atomically, and failed snapshots or archive creation leave previous backups intact.
- `/usr/local/bin/npmplus-crowdsec-heal`: daily validation and repair of CrowdSec credentials.
- `/usr/local/bin/anubis-honeypot-ban`: optional five-minute Anubis-to-CrowdSec bridge.
- `/usr/local/sbin/npmplus-start-protected`: optional fail-closed startup gate for the public containers.
- `/usr/local/sbin/npmplus-boot-guard`: pre-Docker packet guard used by protected startup.
- `/usr/local/sbin/npmplus-cloudflare-origin-lock`: optional Cloudflare address-list refresh and host/Docker packet filter.

## GitHub and download integrity

At startup, the local script compares its version and content with the download URL it was pinned to: the release asset for a versioned installer, or the `develop` branch for a rolling script. A newer remote script, or different content carrying the same version, blocks `--update`. The remote script is inspected but is never executed by that check.

`NPMPLUS_ALLOW_STALE_SCRIPT=true` bypasses the block for an intentional emergency update. Review the difference first; this override accepts older host-management logic.

The Docker and CrowdSec PackageCloud bootstrap scripts are downloaded to temporary files and checked against the SHA-256 values embedded in `setup-npmplus.sh` before execution. If either publisher changes its installer, maintainers must review the new file and deliberately update the corresponding hash. The Docker checksum workflow follows this controlled path: **detect automatically -> open a PR automatically -> test automatically -> Copilot agent review -> human review -> merge**. Copilot's review is advisory; it never replaces human approval, and the workflow never changes deployed machines automatically.

## Updating

For routine maintenance on the installed release, open its menu and select **Safe update**:

```bash
sudo /opt/npmplus/setup-npmplus.sh
```

Download the new versioned installer and checksum first when moving to a newer release. Rolling `develop` users should similarly download the latest raw script before maintenance. The explicit `sudo bash setup-npmplus.sh --update` form remains available for automation.


### October 16 develop upgrade

The next develop update moves custom proxy-host locations and their ordered access
lists into database tables and removes previously soft-deleted records. Active
proxy destinations, access-list selections, and Anubis inheritance are preserved.
Use the safe updater so the database and files are snapshotted before migration.
These migrations cannot be undone by selecting an older container image: restore
the matching pre-update snapshot together with its image when rolling back.

This update also includes the security image refresh and regenerates existing
nginx configurations. It does not create a new release or change the pinned
release installer. Certificate DNS-plugin installation and existing renewal behavior stay
under the fork's reviewed pipeline.

### September 12 develop upgrade

The security fixes, richer attack evidence, and upstream Argon2id integration landed
in `develop` through merge commit `c891f43f` and are included in
`v2.15.1-mangyan1.rc.7`. A release-pinned installer stays on its release channel;
it does not automatically acquire later `develop` code.

To stay on rolling `develop`, or deliberately move an installer-managed release
installation to that channel, download the current branch installer, inspect it,
and run its update action:

```bash
wget -qO setup-npmplus.sh https://raw.githubusercontent.com/mangyan1/NPMplus/develop/setup-npmplus.sh
less setup-npmplus.sh
sudo bash setup-npmplus.sh --update
```

Proceed only after a successful download. The updater resolves the published
image channels to immutable digests, updates Compose, and recreates services with
persistent data. A plain `docker compose pull` can retain the old pinned digest.
Git source conflicts are resolved before image publication and do not occur on
an installed instance. Local configuration, networking, or service-health issues
can still prevent an update; use the safe updater's snapshot and rollback flow.
This procedure assumes an installer-managed stack, not an unrelated manual deployment.

After updating:

- When upgrading from before `8639e5a7`, sign in once again: old session cookies
  lack the new database-backed session
  identity. Logout invalidates that session, including refreshed copies; other
  device sessions remain active unless you revoke all sessions.
- Existing login passwords remain valid. A successful legacy bcrypt login migrates
  its stored hash to Argon2id; new passwords and CLI password resets use Argon2id.
  Both legacy bcrypt and new Argon2 recovery codes remain usable once. Nginx
  basic-auth access lists continue to use bcrypt.
- A login or token replacement in the revocation second may wait up to about one
  second. Tokens are not future-dated to bypass revocation.
- Check container health, sign-in, a proxied application, and the Security page.
  Missing telemetry is unknown, not proof of zero attacks or successful blocking.

Do not downgrade only the image after hashes have migrated: an older bcrypt-only
image cannot verify Argon2 passwords. Use the matching pre-update data snapshot
with the rollback/recovery procedure. No release tag is moved by this upgrade.

### September 22 develop upgrade

Three same-day upstream reconciliations (`03688155`–`a2b765f8`) are queued for
`develop` through [PR #33](https://github.com/mangyan1/NPMplus/pull/33), with
the full container smoke (171 checks) green against an image built from that
branch. The installer is untouched by them; no release tag is moved.

The headline is upstream's locale simplification: switching languages now
persists the choice and reloads the page instead of swapping translations in
place, and the document `lang`/`dir` attributes are applied at module load —
the same pass brings right-to-left support with Persian and Turkish
translations. Existing sessions stay valid across this upgrade: no fresh
sign-in is required, there are no new environment keys or Compose changes, and
no data migration runs. The download, inspect, and `--update` flow documented
above applies unchanged, with the safe updater's snapshot and rollback.

### Protection opt-ins

The version-pinned commands below target the first 2.17.1 candidate (RC1). Rolling `develop` users should use
the branch installer above with the same update flags instead of downloading an
older release installer.

An ordinary update preserves the existing AppSec setting. To opt an existing installer-managed CrowdSec deployment into AppSec, run the safe update once with the explicit flag:

```bash
wget -qO setup-npmplus.sh https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh &&
wget -qO setup-npmplus.sh.sha256 https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh.sha256 &&
sha256sum -c setup-npmplus.sh.sha256 &&
sudo bash setup-npmplus.sh --update --enable-appsec
```

The opt-in is included in the same snapshot, health-check, and automatic-rollback transaction as a normal update. It does not disable CrowdSec decisions or the firewall bouncer.

Fresh installs default protected startup to on when the installer-managed firewall bouncer is selected. Existing installations preserve their current behavior unless this explicit opt-in is used:

```bash
wget -qO setup-npmplus.sh https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh &&
wget -qO setup-npmplus.sh.sha256 https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh.sha256 &&
sha256sum -c setup-npmplus.sh.sha256 &&
sudo bash setup-npmplus.sh --update --enable-strict-boot
```

Protected startup changes the public NPMplus, Anubis, and Caddy restart policies to `on-failure`, but does not depend on Docker honoring that behavior in every daemon-restart edge case. `npmplus-boot-guard.service` is a required precondition for Docker, installs raw-table rules before the daemon starts, and blocks non-private sources on ports 80/443. If the guard itself cannot be installed, Docker startup fails closed instead of exposing an unguarded listener. The firewall-bouncer unit is restarted with Docker after its packet chains are restored; `npmplus-public.service` then waits for the containerized CrowdSec LAPI, verifies CrowdSec rules in both `INPUT` and `FORWARD`, allows a short initial decision-stream grace period, starts the public containers behind the guard, and removes the guard only after every service and both local HTTPS/API probes are healthy. A failed security or health check leaves the external guard active. CrowdSec itself retains `unless-stopped` so the LAPI can become ready.

The firewall bouncer uses its supported iptables/ipset backend with both `INPUT` and `FORWARD` chains. `INPUT` protects host-networked listeners; `FORWARD` protects ordinary Docker-published ports that bypass UFW's usual input path. The bouncer is coupled to Docker so its rules are reinstalled after a daemon restart.

If every public hostname sharing the origin IP is Cloudflare orange-clouded, the optional origin lock can be enabled in the fresh-install prompt or during the same safe update:

```bash
wget -qO setup-npmplus.sh https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh &&
wget -qO setup-npmplus.sh.sha256 https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.4/setup-npmplus.sh.sha256 &&
sha256sum -c setup-npmplus.sh.sha256 &&
sudo bash setup-npmplus.sh --update --enable-strict-boot --enable-cloudflare-origin-lock
```

The lock downloads Cloudflare's [published IPv4 and IPv6 ranges](https://www.cloudflare.com/ips/), validates them, atomically keeps a last-known-good copy, and permits those ranges plus loopback/RFC1918/ULA networks on public web ports. It rejects other sources in an iptables raw-table pre-routing chain, before host `INPUT`, Docker `FORWARD`, UFW, and destination NAT. Its list refresh runs daily. This does not disable CrowdSec: allowed Cloudflare requests continue to pass through CrowdSec and AppSec. Because rejected direct-origin probes never reach Nginx, they are blocked rather than recorded as CrowdSec attack activity. Leave this opt-in off while specifically evaluating how the release candidate observes direct scans. It also does not replace upstream DDoS protection; a router/hypervisor allowlist or Cloudflare Tunnel remains stronger because unwanted traffic is discarded before reaching the VM.

Do not enable the origin lock while any website, licensing API, webhook, or other public hostname on ports 80/443 is DNS-only. Such traffic correctly stops reaching the origin. Multiple orange-clouded websites and APIs may share the same public IP. Keep Anubis disabled per API host even when Cloudflare and CrowdSec remain enabled.

Manual and scheduled updates use the same maintenance lock and safe-update wrapper. The update refuses to use an unhealthy or incomplete running stack as its rollback baseline. It then:

1. Saves the Compose file, exact running image IDs, setup/helper scripts, cron definitions, and installer-owned boot/firewall helpers.
2. Creates an online SQLite backup before a new application image can perform migrations.
3. Briefly stops CrowdSec and Anubis while copying their database-backed state, then restarts them. An exit trap attempts to restart a service if this snapshot is interrupted.
4. Resolves the configured image channels to immutable digests, refreshes optional Anubis policy and CrowdSec credentials, and redeploys. A transient Docker port-release failure during container replacement is retried once before rollback.
5. Checks every configured container, Docker health status, both NPMplus API listeners, CrowdSec LAPI credentials, and the AppSec listener when AppSec is configured.
6. Restores the saved application database, security-service state, host helpers, Compose file, and exact image IDs if the checks fail twice.

When upgrading an installation made by setup script v1.4 or earlier, v1.6 and later automatically replace the legacy updater before delegation and repair the installed setup script's execute permission. This avoids the legacy `/opt/npmplus/setup-npmplus.sh: Permission denied` failure and wrapper recursion.

Setup script v1.7 and later also repair the ownership of the persistent Anubis data directory before the safe-update preflight. Anubis runs as a non-root user; older root-owned `/opt/anubis-data` directories could make its bbolt database unwritable and leave `npmplus-anubis` restarting after installation or reboot.

Setup script v1.9 corrects the strict update probes: port 443 is checked as the public frontend listener, while the pretty-printed JSON API health response is checked on the admin listener at port 81.

Setup script v1.10 bumps the generated safe-update wrapper to version 3, ensuring installations with the older version-2 health probes replace that wrapper before the preflight runs.

Setup script v1.11 retries Compose deployment once when Docker has not yet released a published port from the container being replaced. Persistent port conflicts still trigger the normal automatic rollback.

Setup script v1.12 updates image references within their specific Compose service and retains the source tag alongside each immutable digest. This prevents the `develop` application and `caddy` images, which share one container repository, from being confused during an update.

Setup script v1.13 discovers the latest Anubis release through GitHub's public release redirect instead of the rate-limited anonymous REST API. An exhausted API quota can therefore no longer abort an otherwise healthy safe update.

Setup script v1.14 installs a Docker `ExecStartPre` resolver-file gate for hosts where `network-online.target` becomes active before DHCP or resolvconf publishes a nameserver.

Setup script v1.15 recognizes and safely recreates an NPMplus container whose Docker-managed resolver file is empty while the host resolver is populated. This repairs an existing `no name servers defined` boot failure before the transactional update takes its rollback baseline.

Setup script v1.16 removes one-time administrator bootstrap credentials from generated Compose files. Existing inline credentials are scrubbed at the beginning of the next update; new installations use a temporary Docker secret that is erased as soon as account creation is confirmed.

Setup script v1.18 keeps fresh-install defaults on bridge networking, loopback-only administration, and UID/GID 1000. It also protects browser-based initial setup with a one-time token. `--update` deliberately preserves an existing installation's network layout and UID/GID to avoid silently breaking proxy targets or filesystem ownership; recreate or edit the stack during a maintenance window if you want to adopt those isolation changes.

Setup script v1.19 makes CrowdSec AppSec the recommended default for fresh installations and adds the explicit `--update --enable-appsec` opt-in for existing installer-managed deployments. Ordinary updates continue to preserve the operator's existing choice. The safe updater now verifies the private AppSec listener whenever AppSec is configured.

Setup script v1.20 writes CrowdSec's current `appsec_configs` list syntax for new and explicitly enabled AppSec acquisitions. Updates also migrate the deprecated singular `appsec_config` key in installer-managed acquisition files.

Setup script v1.21 installs generated host helpers by atomic replacement. An update can therefore refresh `/usr/local/bin/npmplus-safe-update` without truncating the copy that is currently executing. Existing version-3 wrappers are replaced before delegation. The preflight also waits up to three minutes when a recently recreated NPMplus container is still in Docker's `starting` health state; an unhealthy or missing service still fails closed.

Setup script v1.22 adds a terminal-aware maintenance menu to the same standalone script. A new server defaults to installation; an existing server defaults to safe update and also offers the integrated CrowdSec doctor, read-only startup/reboot report, advanced reconfiguration, and guarded uninstall. Explicit command-line options remain available for automation, and piped installations keep their previous no-menu behavior.

Setup script v1.23 creates the Anubis honeypot log before deployment and mounts its directory read-only outside NPMplus's `/data` bind. This prevents Docker from replacing the expected file with conflicting directory placeholders. Updates repair the affected release-candidate layout before health checks, retain a root-only Compose backup, and restart Anubis when its log path needed repair.

Setup script v1.24 distinguishes an installed native CrowdSec daemon from Debian's harmless `config-files` record. A successful `apt remove crowdsec` can leave that record behind; it no longer blocks the Dockerized CrowdSec service or causes an interrupted fresh installation.

Setup script v1.25 replaces the ambiguous public-admin prompt with an optional private-LAN mode. It detects and confirms the VM's RFC1918 address and subnet, keeps Docker port 81 on loopback, and exposes the private address through a systemd socket relay governed by a source-subnet-limited UFW rule. This avoids Docker's ordinary UFW-bypass behavior. It also removes installer-owned legacy global port-81 UFW rules. The default remains loopback-only access through an SSH tunnel. Router port forwarding can still make the private address reachable externally, so port 81 must not be forwarded.

Setup script v1.52 removes filename typing from migrations: `--backup` prints the ready-to-paste `scp` command with the real archive name (and a LAN pull variant), and `--restore` without a file searches `/var/backups/npmplus`, `/tmp`, and the current directory for archives and lists them newest-first. An explicit argument accepts any filename (the layout check is the gate), a directory (newest archive inside), or an unquoted glob.

Setup script v1.51 rebuilds the recommended UFW set: SSH defaults to the detected private LAN subnet only (explicit `n` keeps it reachable from anywhere), plain HTTP port 80 becomes an explicit opt-in, and 443 opens for both HTTPS and HTTP/3. The recommended rules are therefore `443/tcp` and `443/udp` from anywhere, SSH and the admin UI `81/tcp` from the private LAN, and optional `80/tcp` for ACME http-01 challenges or redirect-only sites.

Setup script v1.26 retains the safe SSH port-22 fallback when `sshd -T` cannot inspect an incomplete host configuration, rather than aborting UFW setup under shell `pipefail`.

Setup script v1.27 locates `systemd-socket-proxyd` in both Debian/Ubuntu systemd library paths when the distribution does not place this helper on root's executable search path.

Setup script v1.28 makes private-LAN administration a single yes/no choice. After `y`, the installer uses the detected private VM address and connected subnet automatically and prints them for reference instead of asking beginners to re-enter or approve raw networking values.

Setup script v1.29 changes Anubis's global unmatched-request challenge to an explicit opt-in. Its default is now `n`, preserving API, licensing, webhook, monitoring, RSS, and other non-browser clients while leaving targeted Anubis protection available.

Setup script v1.30 repairs containers left with the deleted `/run/npmplus-initial-admin-password` bind mount and prevents fresh installs from creating that reboot dependency. The CrowdSec doctor now reports the actual stopped-container error instead of mislabeling it as a missing bouncer key. The generated auxiliary services use read-only root filesystems, drop all Linux capabilities, enable `no-new-privileges`, and expose Docker health checks; Caddy receives only `NET_BIND_SERVICE`. Existing installer-managed services adopt these profiles through the transactional updater, while manually customized security profiles are preserved.

Setup script v1.32 fixes two additional host-service failures found during an RC3 reboot test. The private-LAN port-81 socket can now bind before DHCP assigns the VM address and is ordered after `network-online.target`. Installer-managed firewall bouncers receive the complete logging configuration plus the daemon compatibility setting required by supported Ubuntu packages, validate before startup, and wait for the containerized CrowdSec LAPI. Safe update repairs both RC3 configurations automatically. The reboot report and CrowdSec doctor now include these host services directly.

Setup script v1.33 closes the Docker forwarding gap by migrating installer-managed firewall bouncers to iptables/ipset rules on both `INPUT` and `FORWARD`. Its recommended protected-startup mode prevents public containers from bypassing those rules after a reboot, fails closed if enforcement is unavailable, and is covered by a CI daemon-restart test that continuously probes the HTTPS port during an intentionally failed bouncer start. An optional Cloudflare origin lock uses validated, last-known-good Cloudflare network lists and preserves private-LAN sources. The CrowdSec doctor and reboot report now verify these rules, units, markers, and restart policies. Safe-update wrapper v5 snapshots and restores the installer-owned host-security state. RC4 is intentionally not retagged or replaced with these changes.

Setup script v1.34 removes Ubuntu's package-generated `crowdsec-firewall-bouncer.yaml.local` overlay from installer-managed bouncers. Without that cleanup, the overlay silently forced the old nftables backend over v1.33's generated iptables configuration and could crash Ubuntu's 0.0.25 bouncer parser. The main generated config remains the single installer-owned source of truth.

Setup script v1.35 adds the independent pre-Docker boot guard after live CI showed that Docker can revive an `on-failure` container in a daemon-restart edge case. The guard blocks external 80/443 traffic even if a container appears early and is removed only after CrowdSec enforcement plus application health are verified. CI repeatedly probes the guarded listener from a network namespace using a non-private source address, confirms every probe is blocked during a forced bouncer failure, and verifies the owned guard rules are removed after protected startup and local application health recover.

Setup script v1.36 fixes the command-line validator so the documented emergency uninstall form, `--uninstall --no-backup`, reaches the existing confirmation and cleanup path. Unknown uninstall flags and extra arguments are still rejected.

Setup script v1.37 removes a protected-start race caused by combining `grep -q` with shell `pipefail` while discovering optional Compose services. Protected startup now reads the complete Compose service list once and starts every configured public service, so Anubis or Caddy cannot be intermittently omitted by a harmless upstream SIGPIPE.

Setup script v1.38 repairs RC-era installations where an interrupted/retried setup left the installer-generated firewall-bouncer package and configuration without its ownership marker. During update, adoption occurs only when the CrowdSec Compose service, installed package, local-LAPI address, and setup-script configuration signature all match. This lets protected startup be enabled without blindly claiming an unrelated administrator-managed bouncer.

The rollback snapshot is stored root-only in `/var/backups/npmplus-last-good`. Setup v1.72 checks the current stack before building a replacement in a separate root-only directory. An unhealthy preflight, failed copy, or incomplete image inventory preserves the previous snapshot. The completed replacement is promoted before deployment; the older snapshot remains available until update or rollback health is verified. These snapshots do not replace the daily archives.

The v1.72 updater also handles Ctrl+C, termination and SSH disconnection. It stops the deployment process group before restoring the saved database, generated configurations, credentials, image references and host helpers. Rollback detaches the boot guard from Docker before stopping the guard, so recovery does not restart the shared Docker daemon. Before restoring CrowdSec, recovery closes the public boot guard and stops the firewall bouncer and its startup gate so they cannot recreate a database writer during restoration. Recovery logs are written independently of the terminal under the printed `/var/log/npmplus-update.*` directory. A restored stack must pass its health and enforcement checks before the updater reports recovery. A failed recovery reports `rollback FAILED` with the saved snapshot and diagnostics paths; installations using protected startup keep the public boot guard closed.

Image downloads show progress. Deployment has a 30-minute deadline, with a five-second forced-stop allowance when a child ignores termination. `NPMPLUS_UPDATE_TIMEOUT_SECONDS` adjusts that deployment deadline; `NPMPLUS_RECOVERY_TIMEOUT_SECONDS` adjusts the restored-service readiness budget (five minutes by default). Both accept 1–7200 seconds and cannot disable the deadline. Individual network, service and readiness checks have their own bounds. Updates still recreate containers; these checks provide verified recovery rather than a zero-downtime guarantee.

Backup archives created before upgrading to v1.16 can still contain an older Compose file with the initial password. Keep those archives mode `0600`; if one was copied or disclosed, change the administrator password in the UI and remove the exposed copy.

## Unknown-host page

Select **Settings > Default Site > Animated forbidden page (403)** and save.
The built-in animated page returns HTTP 403 without pasting HTML or entering a
status code. It supports reduced motion and a visitor-controlled motion toggle.
See the [page guide](examples/README.md) for customization and the source.

Existing settings remain unchanged until you save this option. Configured proxy
hosts and CrowdSec block pages are unaffected. Existing HTTP and TLS rejection
rules still apply, so a rejected connection cannot display this page.

## Security dashboard

**WAF by proxy host** and **Observed enforcement** in the WAF and System tabs are
included in RC6. They require the updated image plus installer v1.56.
See [reporting definitions, collection limits, and deployment steps](security-telemetry.md).

The **Explore older alerts** control can browse beyond the recent
history sample in bounded batches. See [extended history and IPv6 offender guidance](security-history.md)
for its limits and how IPv6 visitors can be blocked through a trusted proxy even
when the origin uses IPv4.

Open **CrowdSec** in the NPMplus navigation to see the combined CrowdSec, AppSec, and Anubis security dashboard. Its five tabs separate the daily operator view from deeper details:

- **Overview** shows attack activity, local bans, community protection, and honeypot bans as clickable summary cards. The attack-mix donut groups attacks by type—brute force, probing, injection, WAF blocks, and so on—with a clickable legend that opens the attacks breakdown modal, and the activity strip underneath shows when they happened, with the current interval highlighted. Machine scenario identifiers are shown as readable labels ("crowdsecurity/http-probing" becomes "HTTP probing"); unknown identifiers keep their raw name instead of guessing wrong. The WAF card summarizes AppSec inspection: how many requests were blocked, the pass/blocked traffic split, and whether AppSec is configured at all. The local-bans card reports decision availability and LAPI read activity. Those reads do not prove that a bouncer blocked traffic. Clickable filters cover top scenarios, countries, ASNs, attacker IPs, and targets. The geographic map animates up to 12 aggregated attack origins with one inline SVG and CSS-only effects; it does not load map tiles, use WebGL, perform browser-side IP lookup, or render the full CAPI address list. The pulses are a visual sequence, not inferred network routes.
- **Attack activity** shows alerts observed by this instance, with search, filters, sanitized event details, and one-click manual-ban prefilling. The table separates the two sides of an attack: **Source** is the offender IP CrowdSec recorded, and **Target** is the URI that was attacked, so an entry never reads as your own address being the attacker.
- **Active bans** lists only local detections, manual bans, and imported local decisions. It loads 25 rows at a time and provides audited unban actions.
- **WAF** reports whether AppSec is configured, request totals since CrowdSec started, passed and blocked traffic, block rate, the non-secret failure/body-handling policy, and the top triggered rules with hit counts since CrowdSec last started.
- **System** contains parser, bouncer, machine, and LAPI performance metrics.

CrowdSec CAPI and blocklist decisions remain downloaded and enforced by the configured remediation components. The dashboard summarizes them as a community-protection count instead of loading the large remote IP list. It intentionally does not offer ordinary unban actions for those remote entries because CrowdSec can download them again. Clicking the community card shows the aggregate origin counts without exposing the individual addresses.

The header reports CrowdSec availability, AppSec state, Anubis reachability, and honeypot-log readiness separately. Honeypot readiness means the Anubis trap log is readable; it does not claim that an attacker has already been caught. The honeypot KPI reports active bans created from those catches, and its detail modal lists each active honeypot ban with its source, reason, and expiry time, plus the addresses recently caught by the trap. If CrowdSec decision counts are temporarily unavailable, the AppSec configuration, Anubis, and honeypot checks still report independently where possible.

Each proxy host and custom location has a positive **CrowdSec AppSec protection** switch. It is on by default and takes effect when AppSec is configured globally. Turn it off only for the affected host or location when a legitimate upload, API, or webhook has a confirmed compatibility problem. This exception disables WAF inspection for that route only; CrowdSec IP decisions and firewall-bouncer enforcement remain active.

The activity strip and the donut include per-interval tooltips and screen-reader summaries. On busy instances the dashboard samples the alert window and labels the sampled figures as a lower bound instead of presenting the cap as a real total. Dashboard tabs support the standard arrow, Home, and End keys; they use one row on wider screens and a scrollbar-free two-column wrapping grid on phones. Long identifiers wrap safely, reduced-motion preferences disable map animation, and loading, empty, stale, partial-failure, and blocked-notification states are shown explicitly. The toolbar remains visible while its content scrolls, and the normal NPMplus page header and footer remain part of the page.

Attack history and active-ban details include recorded rule names, suggested attack
types, detection windows, retained request metadata, and User-Agent tool hints when
available. Honeypot history offers **Detection evidence** with a bounded same-IP
alert lookup. Related alerts may describe separate activity; a tool claim is
spoofable, and a detection does not prove exploitation or client-side blocking.
See [attack evidence and limits](security-telemetry.md#attack-evidence-details).

## Secrets and certificate plugins

Use mounted secret files instead of literal secret values in Compose. NPMplus supports `_FILE` variants for `COOKIE_SECRET`, `OIDC_CLIENT_SECRET`, `INITIAL_ADMIN_PASSWORD`, `INITIAL_SETUP_TOKEN`, `ACME_EAB_HMAC_KEY`, `DB_MYSQL_PASSWORD`, and `DB_POSTGRES_PASSWORD`. The sample `compose.yaml` contains commented Compose-secret examples. Do not set both a value and its `_FILE` variant. A custom `INITIAL_SETUP_TOKEN` must contain at least 32 characters; operator-supplied secret files are not deleted by NPMplus.

NPMplus installs missing Certbot DNS plugins on demand into the running application container, matching upstream NPMplus. The first DNS-challenge request downloads the provider plugin from PyPI at that moment; keep this in mind when the server has restricted egress. Pip and Certbot itself are version-pinned in the image build, and the daily container scan keeps a reviewed, expiring baseline for the packaging-tool findings inside pip.

## Container vulnerability monitoring

GitHub Actions resolves and scans the exact published NPMplus, Caddy, CrowdSec, and Anubis image digests selected by the develop installer every day with a digest-pinned Trivy release. Installer v1.62 uses fork-maintained [CrowdSec](../security-images/crowdsec/README.md) and [Anubis](../security-images/anubis/README.md) builds from immutable stable upstream sources. Both architectures pass native tests, runtime checks, and scans before those auxiliary images are published. Anubis's policy comes from the exact source revision recorded in its pinned image; the daily gate also checks that it matches the latest stable upstream release. Existing release candidates retain their release-specific installer and image choices.

Medium, high, or critical findings fail the deployed CrowdSec, Anubis, and Caddy gates without exceptions. NPMplus retains its high/critical gate and reviewed packaging-tool baseline in `.trivy/npmplus.yaml`. As reviewed on October 2, 2026, four high-severity exceptions still expire **October 4, 2026**; two medium packaging findings remain visible in the raw report below that gate's threshold. The separately installed Certbot urllib3 is patched, while current stable pip still bundles affected dependencies. Runtime DNS-provider plugin installation remains supported.

Pull requests also scan the final Linux/AMD64 NPMplus image and any changed Caddy image before they can pass. Daily artifacts retain readable reports, actionable SARIF, and unsuppressed JSON at every severity for 30 days. Accepted NPMplus findings stay in the readable/raw artifacts while GitHub code scanning receives actionable findings. Original upstream CrowdSec and Anubis images have separate unsuppressed comparison reports; their historical exception files are not used by the deployed-image gates. Unclassified Go module findings remain in raw reports, with affected-package dependency checks documented in the build guides and [fork notes](../FORK.md). CrowdSec, AppSec, the firewall bouncer, and Anubis remain enabled.

The optional Caddy image retains stable Caddy 2.11.4 with a patched Go toolchain, explicit patched module versions, and refreshed Alpine packages. Before publication, its generated build module passes a source vulnerability check, an import guard for deprecated OpenPGP, and upstream HTTP/tracing tests. Its trace exporters now use the patched 1.45.0 release alongside the logging modules.

Reset a SQLite user's password without placing it in shell history or process arguments:

```bash
read -rsp 'New NPMplus password: ' NPMPLUS_NEW_PASSWORD; echo
printf '%s' "$NPMPLUS_NEW_PASSWORD" | \
  sudo docker exec -i npmplus password-reset.js user@example.com --password-stdin
unset NPMPLUS_NEW_PASSWORD
```

Append `--disable-mfa` when both the password and MFA need to be reset.

## Backups and restoration

Daily archives are written to `/var/backups/npmplus/npmplus-YYYY-MM-DD-HHMMSS.tar.gz`, mode `0600`, with the newest seven retained. They contain NPMplus data and certificates, CrowdSec state, the generated Compose file, and optional Anubis policy. While NPMplus is running, the helper creates `npmplus/database.backup.sqlite` through SQLite's backup API and includes it in the archive.

To restore an archive, run the setup script's restore action. It validates the archive, snapshots the state it replaces, restores the database, certificates, access lists, CrowdSec state, and optional Anubis policy, re-registers any CrowdSec key the LAPI rejects - including the host firewall bouncer, whose key the restored CrowdSec database has never seen and whose death after the next reboot would keep the protected boot gate closed - restarts the stack, and waits for it to become healthy. Without a file argument it lists the newest archives found in `/var/backups/npmplus`, `/tmp` (the documented `scp` landing spot for a migration), and the current directory; the file argument may also be a directory (the newest archive inside it is picked) or any renamed archive, since the layout check is the gate:

```bash
# interactive: pick one of the listed archives
sudo bash setup-npmplus.sh --restore

# explicit archive (for automation or a file copied from another server)
sudo bash setup-npmplus.sh --restore /path/to/npmplus-YYYY-MM-DD-HHMMSS.tar.gz
```

To create a fresh archive immediately - before a migration, after configuration changes, or whenever the newest state matters more than the daily 02:17 schedule - run:

```bash
sudo /opt/npmplus/setup-npmplus.sh --backup
```

It uses the same helper as the daily cron, takes the consistent database copy, and prints the new archive's path and size. The interactive menu lists it as **Create a backup now** (option 5) and the restore as **Restore a backup from an archive** (option 6).

The restore replaces data only. The current machine's Compose configuration (image digests, LAN binding, published ports, admin secret) is kept, which is what makes a server migration work: install NPMplus on the new machine, copy an archive from the old one, and restore it on top. Archives can move between supported Debian and Ubuntu installations. The fresh installation supplies host integration; restore can restart the host firewall bouncer when its CrowdSec key needs repair. Afterwards, log in with the account from the restored database. The restore requires the typed word `restore` as confirmation, keeps a copy of the replaced state in `/var/backups/npmplus/pre-restore-<timestamp>.<random>/`, and refuses archives that do not match the npmplus backup layout.

Since setup script v1.55, restore acquires the same lock as backup and update, stops the stack before taking its recovery snapshot, and retains SQLite WAL/SHM files with the database. It restores access-list password files (`/data/access`) and custom HTML (`/data/html`) as well as certificates and generated nginx configuration. A failed snapshot leaves the original data in place; a failed restore attempts to recover the saved data and restart the stack. The root-only snapshot is retained for inspection if recovery itself fails.

Setup script v1.63 validates a private copy of the archive before stopping services. Database files must be regular files; hard links, special files, duplicate paths, and links that escape the backup or point through another link are refused. Normal Certbot certificate links and CrowdSec hub links remain supported. Validation uses Python already shipped in the installed NPMplus image, with networking disabled.

Setup script v1.64 also restores uploaded avatars and downloaded Gravatar images with their database references. It removes destination-only image caches so reused user IDs do not display another machine's images. These files share the database's recovery snapshot and return to their prior state if restore fails.

A full migration to a new machine is therefore:

```bash
# 1. on the old machine: create a fresh backup, then copy it out with the scp
#    command the script prints (root-only folder, SSH only)
sudo /opt/npmplus/setup-npmplus.sh --backup
sudo scp /var/backups/npmplus/<newest-archive> user@newmachine:/tmp/

# 2. on the new machine: install NPMplus first - that sets up Docker, UFW,
#    CrowdSec, and the crons for THIS machine
sudo bash setup-npmplus.sh        # menu option: Install

# 3. then put the old data on top - no filename typing: it finds the archive
#    in /tmp and lists what it found (menu option 6, or:)
sudo /opt/npmplus/setup-npmplus.sh --restore
```

Copying the whole `/var/backups/npmplus/` folder instead of one file works too: drop it at the same path on the new machine and the interactive picker lists every archive newest-first. Two caveats: transfer archives over SSH only (they contain TLS private keys and the full database; keep them mode `0600`), and point DNS at the new machine before the next certificate renewal so Let's Encrypt challenges reach the new address.

The equivalent menu path is **Restore a backup** in the maintenance menu.

Use the restore action for migrations. Extracting a whole archive over `/` can overwrite machine-specific settings and bypass the lock, key repair, recovery snapshot, and health checks.

Choose the archive explicitly and retain a copy until the restored stack has been verified. Prefer the restore action over the manual path: it validates the archive, keeps a pre-restore snapshot, re-registers CrowdSec keys, and waits for the stack to become healthy.

## Uninstalling

Run the current setup script and select **Uninstall**. The normal uninstall requires a successful final backup and typed confirmation. The equivalent automation command is:

```bash
sudo /opt/npmplus/setup-npmplus.sh --uninstall
```

If the backup helper is unavailable or fails, the uninstall stops without deleting the installation. `--no-backup` is an explicit escape hatch:

```bash
sudo /opt/npmplus/setup-npmplus.sh --uninstall --no-backup
```

Uninstall removes NPMplus containers, `/opt/npmplus`, optional CrowdSec and Anubis state, the protected-start/origin-lock packet rules, and the cron/helper files owned by this script. It retains `/var/backups/npmplus`, container images, unrelated Docker systemd drop-ins, unrelated packages, and all UFW rules. A CrowdSec firewall bouncer is removed only when an ownership marker proves this script installed it.

## Diagnostics

The Security overview's **Honeypot decisions** modal separates Anubis reachability,
log readiness, CrowdSec decisions, and the honeypot bridge's last run. Installer
v1.57 and the accompanying image add bridge status and pending-ban evidence; older
tooling displays "Not observed". Allow one five-minute cron interval after updating.
See [Anubis reporting](anubis-reporting.md) for reporting definitions and limitations.

Installer v1.58 or later (v1.59 in RC8) and its accompanying image also add **Anubis outcomes**, expandable
host/location configuration coverage, and timestamped observation/ban history in
that modal. Metrics stay private and run on a one-minute collector; windowed values
need a baseline and a completed five-minute interval. See [Anubis reporting](anubis-reporting.md)
for installation requirements, retention limits, and the distinction between an
observed address and the original request time.

Run the current setup script and select either **Check or repair CrowdSec** or **Create a startup/reboot diagnostic report**. Both tools are built into the setup script, so no second download is needed.

Useful manual checks and logs:

```bash
sudo docker compose -f /opt/npmplus/compose.yaml ps
sudo docker compose -f /opt/npmplus/compose.yaml logs --tail 200
sudo tail -n 200 /var/log/npmplus-update.log
sudo tail -n 200 /var/log/npmplus-backup.log
sudo tail -n 200 /var/log/npmplus-crowdsec-heal.log
```

For automation, the integrated actions are also available as explicit options:

```bash
sudo /opt/npmplus/setup-npmplus.sh --doctor
sudo /opt/npmplus/setup-npmplus.sh --boot-trace
```

For a failure after reboot, create the read-only report before manually restarting Docker or the Compose stack. This preserves the failed state. The report is written with mode `0600` under `/tmp/npmplus-boot-trace-*.log`. It includes systemd's Docker critical chain, network-online services, host and NPMplus resolver files, the current boot journal, container state/restart policy, recent container logs, Docker events, port listeners, and basic resource checks. Review it for hostnames and IP addresses before sharing it.

After a failed update, the last-good directory also contains `failed-ps.txt` and `failed-logs.txt`. The maintenance lock is `/run/lock/npmplus-maintenance.lock`; update, backup, and restore will not run concurrently.

The GitHub smoke workflow exercises default and alternate installations on disposable Ubuntu runners. It verifies digest-pinned Compose images, administrator login with Compose-sensitive password characters, transactional update health checks, and uninstall preservation of operator-owned Docker configuration.
