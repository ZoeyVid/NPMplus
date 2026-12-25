# NPMplus advanced reference

This is the original detailed reference for manual Compose deployments and expert configuration. Most users should start with the simple instructions in [README.md](README.md).

> [!IMPORTANT]
> **This fork adds:** the 5 proxy/stream/access-list bypass fixes (#3806-#3810), a one-command hardened server setup (`setup-npmplus.sh`: UFW, crowdsec + anubis with auto-bans, auto-updates with rollback, daily backups), and a daily auto-sync with upstream.
> Details: [Changes in this fork](#changes-in-this-fork-vs-zoeyvidnpmplus)

If you don't need the web GUI of NPMplus, you may also have a look at caddy: https://caddyserver.com

- [Compatibility (to Upstream)](#compatibility-to-upstream)
- [Quick Setup](#quick-setup)
- [Migration from upstream/vanilla nginx-proxy-manager](#migration-from-upstreamvanilla-nginx-proxy-manager)

**Note: this fork is distributed under the GNU Affero General Public License version 3 or any later version. It is based on the MIT licensed [nginx-proxy-manager](https://github.com/NginxProxyManager/nginx-proxy-manager).** <br>
**Note: by running NPMplus you agree to the ToS of Let's Encrypt/your custom CA.** <br>
**Note: remember to expose udp/quic for the https port (443/udp).** <br>
**Note: remember to add your domain to the [hsts preload list](https://hstspreload.org) if you enabled hsts for your domain.** <br>
**Note: please report issues first to this fork before reporting them to the upstream repository.** <br>

## List of some changes

- HTTP/3 (QUIC), needs https exposed over udp
- crowdsec (and appsec) support
- hardened TLS by default:
  - patched nginx build with aws-lc compiled form source
  - enforced cipher/curve order, certificate compression (zlib-ng+brotli)
  - optional encrypted client hello (ech)
- shortlived letsencrypt certificates by default, plus proper support for other acme servers
- mTLS with client certificates per host
- more ways to serve a host: grpc, proxy protocol, loadbalancing over multiple upstreams, and serving files or php directly with fancyindex support
- built-in auth_request support for the common auth providers, no advanced config needed
- OIDC login for the web UI
- multiple access lists per host and per location
- security headers always sent, fingerprinting headers stripped, based on the OWASP secure headers project
- hardened web UI itself: https, strict CSP, httpOnly cookie instead of local storage, rate limits and more
- opt-in logging
- zstd and brotli compression in addition to gzip
- Goaccess log analytics (/goaccess) and a Swagger UI (/api/docs) for the api, both in the web UI
- password/mfa reset (only sqlite): `printf '%s' "$NPMPLUS_NEW_PASSWORD" | docker exec -i npmplus password-reset.js USER_EMAIL --password-stdin [--disable-mfa]` (read the password into `NPMPLUS_NEW_PASSWORD` with `read -rs` first; it is never accepted in argv; a password reset also invalidates all of the user's existing web-UI sessions, so every device must log in again)
- alpine based, much smaller image
- punycode domain support
- option to replace custom certs
- many other things, see this advanced reference and the compose.yaml

## Changes in this fork (vs ZoeyVid/NPMplus)

Security fixes (filed as upstream issues #3806-#3810, fixed here first):

- locations inherit the host auth_request unless they set their own, so a location can no longer be used to bypass SSO (authelia/authentik/anubis/etc)
- nginx alias traversal fix: path locations get their trailing slash normalized, and control characters are rejected in location paths
- multiple access lists per host: a single restrictive list is no longer widened into "allow all" by the other attached lists
- stream (port forward) incoming ports are validated: 1-65535, no leading zeros, no collisions with other streams or with the http/https/admin ports
- with `TRUST_CLOUDFLARE` unset, cloudflare IP ranges are not trusted (before, the real client IPs were lost, so bans and logs saw the CF edge IP)

Automation, run `sudo bash setup-npmplus.sh` on a fresh host (or `--update` later). If you do not have the script yet, this is all it takes on a fresh Debian/Ubuntu host:

```bash
wget -qO setup-npmplus.sh https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.2/setup-npmplus.sh &&
wget -qO setup-npmplus.sh.sha256 https://github.com/mangyan1/NPMplus/releases/download/v2.17.1-mangyan1.rc.2/setup-npmplus.sh.sha256 &&
sha256sum -c setup-npmplus.sh.sha256 &&
sudo bash setup-npmplus.sh
```

See [docs/setup-npmplus.md](docs/setup-npmplus.md) for update, rollback, backup restoration, uninstall, and reboot diagnostics with `npmplus-boot-trace.sh`.

Fresh v1.19 and later installations recommend AppSec by default. Ordinary updates preserve the existing AppSec choice; an existing installer-managed CrowdSec deployment can opt in once with `sudo bash setup-npmplus.sh --update --enable-appsec` and receive the normal snapshot, health-check, and automatic-rollback protection.

CRS observation is an explicit v1.65 opt-in on an installer-managed CrowdSec stack: `sudo bash setup-npmplus.sh --update --enable-crs`. It also enables AppSec if necessary and uses the normal transactional snapshot and rollback. Fresh installs keep the baseline high-confidence rules until this option is applied. Ordinary updates preserve the choice.

Starting with installer v1.66, an ordinary update also installs the dashboard activation helper. In **CrowdSec → WAF → OWASP CRS observations**, choose **Enable CRS observation**, review the confirmation, and watch its progress. The button requires an installer-managed CrowdSec stack with AppSec already enabled and an acquisition list made only of Hub-managed configs (`crowdsecurity/*`, e.g. the bot-challenge scoring and exclusions) plus the installer's own `npmplus/crs-observe` entry. Enabling inserts that entry without touching anything else, so Hub-managed posture configs coexist with CRS observation. The button stays unavailable on older installations, standalone Compose deployments, and custom `npmplus/*` policies, which require manual review; the CLI opt-in above remains available and can enable AppSec too. Updating only the application image does not install the host helper. No SSH access from the application is required.

Installer v1.69 adds the matching **Disable CRS observation** action in the same place: it removes the observation policy and only its own acquisition entry — every other Hub-managed config in the list is preserved verbatim — and returns the stack to its pre-enablement detection behavior while high-confidence blocking keeps running. Enabling and disabling share the same audit, cooldown, and transactional protection.

Dashboard activation and deactivation are single-purpose host operations, not an image update. The admin-only API audits the request and sends one of two fixed verbs over a private Unix socket mounted read-only into NPMplus; Docker socket access, command arguments, arbitrary paths, and policy uploads are not exposed. The root-installed helper shares the CLI observation policy, locks against updates/backups/restore, and writes a persistent snapshot of the private CrowdSec configuration and bouncer setting before every change — kept after the run in `/var/lib/npmplus/crs-control/snapshot/` as the known-good instance for manual recovery. It validates the new configuration, restarts only CrowdSec, and waits for health before recording the change. During either restart, fail-closed protection may briefly deny proxied traffic and dashboard API requests; the dashboard retains the last progress and retries status automatically. CrowdSec may regenerate its own local machine credential at startup. Failure restores the snapshot and restarts CrowdSec; a separate recovery-failed state needs host repair, and the kept snapshot is the starting point for it. Attempts have a persistent five-minute cooldown. Helper diagnostics remain in `journalctl -u npmplus-crs-control.service`; API responses contain only bounded status values. Standard PUID/PGID 1000 deployments are supported; custom user mappings require reviewing Unix-socket access. Backup creation and restore remain CLI-only. Ordinary updates roll back helper files with host tooling; uninstall removes its units, executables, and snapshot. Reboot creates the socket before Docker starts.

The installer inserts `npmplus/crs-observe` directly after `crowdsecurity/appsec-default`, leaving the rest of the acquisition list untouched, installs only the `crowdsecurity/crs` rule package, and keeps Hub-managed policies unchanged. CRS runs out of band: matches produce alerts and metrics, with `allow` scoped to CRS out-of-band matches. Native observation alerts are retained while CRS scenario events are suppressed, preventing automatic-ban scenarios from consuming these observations. The CRS collection's automatic-ban scenario is not installed. Existing virtual patches still block, and the firewall bouncer and Anubis remain enabled. This is observation, not full CRS blocking; requests that bypass AppSec per host/location also bypass CRS. Custom AppSec acquisition lists or an operator-owned observation file require manual review and are rejected rather than replaced. Disabling removes the observation policy and acquisition entry but leaves the rule package installed and inert; removing it from the Hub is a separate operator decision.

In **CrowdSec → WAF**, **OWASP CRS observations** shows the installer setting separately from observed live matches, the top ten rule IDs with attack families, and out-of-band attack-pattern match counts since CrowdSec restart. CRS initialization, anomaly-score evaluation, and correlation counters are excluded from those totals. A request can match several rules; these totals are neither unique requests nor confirmed exploits or bans. Quiet counters do not establish rule loading. Missing, disabled, unavailable, stale, and in-band-match states remain distinct. The other-rules list includes both evaluation bands, with CRS out-of-band rules shown only in the dedicated observation panel. The installer marker in the bouncer config describes its last configured choice; the v1.69 disable action removes the marker together with the policy and acquisition entry, and manual removal remains documented for older installations. Review actual alerts and tune false positives before selectively enabling blocking; do not use an unreviewed blanket CRS blocking switch.

Backups retain both the CrowdSec acquisition/policy/datafiles and the bouncer setting. Safe-update rollback now restores the bouncer config as well as the existing CrowdSec snapshot, so a failed enablement cannot leave a misleading mode or an AppSec URL without a listener. Upstream sync continues through reviewed merge PRs. Keep this fork-owned policy separate and rerun benign traffic, existing blocking, CRS observation, update, and recovery tests when upstream changes AppSec integration.


The CrowdSec overview separates service health from security activity. Select a service status to open its diagnostics, WAF view, or Anubis/honeypot details. The snapshot distinguishes detections in the selected time window from decisions active now; neither is a count of requests blocked. WAF request totals retain their own "since CrowdSec last started" scope. Open **Explore detection details** for country, network, IP, target, and scenario filters; **View activity** opens the retained detection history. Service reachability and available metrics alone do not prove enforcement—review the System tab for observations from the configured enforcement layers.

Later updates: repeat the `wget` line, review the downloaded change, and run `sudo bash setup-npmplus.sh --update` instead. Manual and scheduled updates both go through the transactional snapshot/health/revert wrapper. The script checks its version and content against GitHub at startup; `--update` stops when a newer script exists instead of silently using stale host logic. To wipe the install completely: `sudo bash setup-npmplus.sh --uninstall` — it takes one final backup first (kept in `/var/backups/npmplus`, `--no-backup` skips that) and aborts if that backup fails. It removes only NPMplus containers, data and owned tooling; shared images, unrelated Docker drop-ins/packages and UFW rules are left alone.

- generates the compose stack: npmplus (this fork's own image, ghcr.io/mangyan1/npmplus, so the fixes below are included), CrowdSec with recommended AppSec WAF protection and firewall bouncer, Anubis (optional), and Caddy (optional). AppSec can be exempted per proxy host or custom location without disabling CrowdSec IP decisions. Mutable update channels are resolved to immutable image digests before they are written to compose.
- keeps an explicitly supplied initial administrator password out of `compose.yaml` by using a root-only, one-time Docker secret; the secret and its Compose references are erased after account creation, and v1.16 scrubs plaintext credentials left by older installer versions during update
- locks the browser setup wizard behind a generated 256-bit one-time token; retrieve it locally with `docker exec npmplus cat /data/npmplus/setup-token`
- uses a bridge network, loopback-only admin port, and non-root service UID/GID by default on fresh v1.19 and later installations; host networking remains an explicit compatibility choice for targets on host `127.0.0.1`
- UFW firewall: default deny, the detected/configured SSH port plus 443 (+80 or 81 if you opt in); ssh can be restricted to a subnet (e.g. 192.168.1.0/24), and any pre-existing rule set — including inactive, DENY-only or LIMIT-only configurations — is preserved unless you explicitly approve a reset
- anubis: image and policy are pinned to the same release, status codes adjusted for auth_request, bbolt store instead of memory, persistent directory ownership matched to the image's non-root user, honeypot IP logging, optional catch-all that challenges everything unmatched (kept off by default for API, webhook, and licensing compatibility; answer yes at the prompt or use `--update --enable-anubis-catchall` to opt in)
- honeypot to crowdsec bridge: IPs caught in anubis' honeypot are auto-banned for 7 days via a 5 minute cron; `--update --enable-anubis-catchall` turns the catch-all on for an existing install
- integrated security view in the admin UI ("CrowdSec" page, admin only): current decisions and Anubis honeypot bans, an attack-mix donut grouped by attack type with a per-interval activity strip, geolocation, count-aware scenario/country/ASN/IP/target filters, bounded server-side alert-history pagination, a dedicated AppSec WAF tab with configuration state, inspected/passed/blocked traffic, and the top triggered rules with hit counts, a WAF verdict card and bouncer decision-hit counts on the overview (bans actually served to the proxy, not just collected), CrowdSec Prometheus summaries, and opt-in browser alerts for attack spikes, active-ban changes, or LAPI outages while the page is open. It queries the existing CrowdSec LAPI directly and creates no second dashboard service or database. Unban (deletes the exact decision and lands in the audit log), manual ban, historical alert details, and per-ban context use a LAPI machine account because bouncer keys are read-only. Needs `/data/crowdsec/lapi-ui.key` and `/data/crowdsec/lapi-ui-machine.key`; `setup-npmplus.sh` creates and heals both. Prometheus is read on the private Docker network at `http://crowdsec:6060/metrics` and is published only to host loopback for host-network compatibility; metrics failure degrades only that panel.
- attack-map meteors fly from each attacker origin toward the instance, marked by a green "your instance" dot: the instance location comes from the `HOME_LATITUDE`/`HOME_LONGITUDE` env pair when set, otherwise the instance's public IP is geolocated once through ipwho.is (only the IP leaves the box, nothing about your traffic), cached for 24h with a 1h failure backoff; without a location the map degrades to marking origins only. Meteors are illustrative, not network routes
- the parser metric card understands CrowdSec 1.8's rename of `cs_parser_hits_*` to `cs_node_hits_*` (old names preferred, new names as fallback); a permanently empty parser table is normal for stacks fed only through AppSec — no log lines are parsed there, so the card shows its "no parser activity" note rather than being broken
- proxy host status dot reflects backend reachability, not just config validity: saving a proxy host tcp-probes its forward destination (3 second timeout, skipped for path/empty schemes, unix sockets, and upstream names) and the dot shows green = reachable, orange = unreachable (hover for the connect error), yellow = disabled, red = nginx config invalid (hover for the nginx error). The probe runs at save time, so a backend that dies later keeps its last state until the next edit. Other host types keep the config-validity dot.
- boot survival: docker is enabled on the host (`systemctl enable docker`), containers run with `restart: unless-stopped` - the whole stack comes back on reboot (containers stopped by hand stay stopped)
- monthly safe-update cron: snapshots the running image digests, application sqlite database, CrowdSec config/data, Anubis state and host helpers; updates the stack; strictly checks every container, Docker health, both NPMplus listeners, CrowdSec LAPI, and the AppSec listener when configured; and restores state plus images if anything breaks. `--update` also self-heals crowdsec keys: if an unclean shutdown rolled crowdsec's sqlite back, every bouncer key and the UI machine key are re-registered automatically (a dead nginx bouncer key means bans silently stop being enforced)
- daily backup cron (keeps the last 7, root-only permissions): consistent online NPMplus and CrowdSec SQLite snapshots, certificates, CrowdSec config, and Anubis policy; protection stays active and incomplete archives are never published
- daily crowdsec key-heal cron: verifies the UI bouncer, UI machine, nginx bouncer, and host firewall bouncer keys against the LAPI every day and re-registers any the LAPI rejects, so a sqlite rollback after an unclean shutdown never leaves the ban view broken, bans unenforced, or the protected boot gate closed after a reboot; after healing the host firewall bouncer it re-attempts the protected startup so the public ports reopen on their own (log: `/var/log/npmplus-crowdsec-heal.log`)
- unattended-upgrades for OS security patches
- daily upstream sync workflow: opens a reviewable pull request from an automation branch; conflicts are reported in the job log and step summary with a resolve recipe (an issue is filed only when issues are enabled on the repository), and the run fails softly instead of dying on the issue step
- boot-resilience CI: on every major change the image is built and proven to survive the boot dns race (container starting before the host's dns answers) and a docker daemon restart, recovering without human help

Admin UI fixes:

- the admin UI's index.html is served with `no-store`, and an already-open tab reloads once if an update replaces a lazy-loaded chunk, so deployments cannot leave the UI half-loaded on stale assets
- administrator access is determined from the admin role before optional per-user permissions are evaluated, so a missing legacy permissions expansion cannot hide every dashboard card and menu entry

## Compatibility (to Upstream)
- Supported architectures: x86_64-v2/amd64v2 (check with `/lib/ld-linux-x86-64.so.2 --help`, plain x86-64 is not supported only v2 and up) and aarch64/arm64 (other archs (including 64-bit ones) and any 32-bit arch (like armhf/armv7 (dropped), armel/armv6) are not supported, because of the duration to compile).
- I test NPMplus with docker, but podman should also work (I disrecommend you to run the NPMplus container inside an LXC container, it will work, but please don't do it, it will work better without, install docker/podman on the host or in a KVM and run NPMplus with this)
- MariaDB(/MySQL)/PostgreSQL may work as Databases for NPMplus (configuration like in upstream), but are unsupported, have no advantage over SQLite (at least with NPMplus) and are not recommended. Please note that you can't migrate from any of these to SQLite without making a fresh install and/or copying everything yourself.
- NPMplus uses https instead of http for the admin interface
- NPMplus won't trust cloudflare until you set the env TRUST_CLOUDFLARE to true, but please read [this](#notes-on-cloudflare) first before setting the env to true.
- route53 is not supported as dns-challenge provider and Amazon CloudFront IPs can't be automatically trusted in NPMplus, even if you set TRUST_CLOUDFLARE env to true.
- The following certbot dns plugins have been replaced, which means that certs using one of these proivder will not renew and need to be recreated (not renewed): `certbot-dns-he`, `certbot-dns-dnspod`, `certbot-dns-online`, `certbot-dns-powerdns` and `certbot-dns-do` (`certbot-dns-do` was replaced in upstream with v2.12.4 and then merged into NPMplus)
- There are many changed and improvements to the nginx config, so please don't follow guides in the internet about custom/advanced config, they are either redundant or should not be used at all with NPMplus
- Many forms have changed behavior, see [Comments on some buttons](#comments-on-some-buttons)

## Quick Setup
1. Install Docker and Docker Compose (podman or docker rootless may also work)
- [Docker Install documentation](https://docs.docker.com/engine/install)
- [Docker Compose Install documentation](https://docs.docker.com/compose/install/linux)
2. Download this fork's [compose.yaml](https://raw.githubusercontent.com/mangyan1/NPMplus/refs/heads/develop/compose.yaml) (or use its content as a portainer stack)
3. Adjust TZ to match your Timezone and maybe adjust other env options to your needs
4. Start NPMplus by running (or deploy your portainer stack)
```bash
docker compose up -d
```
5. Log in to the Admin UI: When your docker container is running, connect to the admin interface using `https://` on port `81`.

On first use, the setup form requires the one-time setup token. Read it on the Docker host with `docker exec npmplus cat /data/npmplus/setup-token`. The file is removed after the first administrator is created. The sample publishes port 81 only on host loopback; use an SSH tunnel instead of exposing it publicly.

## Migration from upstream/vanilla nginx-proxy-manager
- **NOTE: Migrating back to the original version is not possible.** Please make a **backup** before migrating, so you have the option to revert if needed
1. Please read [this](#compatibility-to-upstream) first
2. make a backup of your data and letsencrypt folders (creating a copy using `cp -a` should be enough)
3. download the latest compose.yaml of NPMplus
4. adjust your paths (of /etc/letsencrypt and /data) to the ones you used with nginx-proxy-manager
5. adjust TZ to match your Timezone and maybe adjust other env options to your needs
6. stop nginx-proxy-manager
7. deploy the NPMplus compose.yaml
8. You should now remove the `/etc/letsencrypt` mount, since it was moved to `/data` while migration, then redeploy the compose file
9. Since many forms have changed, please check if they are still correct for every host you have.
10. If you proxy NPM(plus) through NPM(plus) make sure to change the scheme from http to https
11. Gravatar avatars are downloaded server-side and served locally. Users seeded by older versions without one (the installer's initial admin) get their avatar backfilled automatically on their next login
12. Maybe setup crowdsec (see below)
13. Please report all (migration) issues you may have

# Crowdsec

For upgrade behavior, session renewal, Argon2 password migration,
and image/data rollback compatibility, see the [operations guide](docs/setup-npmplus.md#september-12-develop-upgrade).
The [attack-evidence guide](docs/security-telemetry.md#attack-evidence-details) explains
recorded rules, tool hints, and what the dashboard cannot establish from counters.

The dashboard's map destination is looked up through ipwho.is by default. This
sends the server's public source IP and NPMplus User-Agent to that provider;
attack records and CrowdSec credentials are not sent. Set `HOME_GEOLOCATION=false`
in the NPMplus container environment to disable this lookup, or set both
`HOME_LATITUDE` and `HOME_LONGITUDE` to use explicit coordinates without an external
request. Automatic results are cached for a day, failures back off for an hour,
and responses are limited to 16 KiB.

<!--Note: Using Immich behind NPMplus with enabled appsec causes issues, see here: [#1241](https://github.com/ZoeyVid/NPMplus/discussions/1241) <br>-->
Note: If you don't [disable sharing in crowdsec](https://docs.crowdsec.net/docs/next/configuration/crowdsec_configuration/#sharing), you may need to mention that [this](https://docs.crowdsec.net/docs/central_api/intro/#signal-meta-data) is sent to crowdsec in your privacy policy.
1. Install crowdsec and the ZoeyVid/npmplus collection for example by using crowdsec container at the end of the compose.yaml, you may also want to install [this](https://app.crowdsec.net/hub/author/crowdsecurity/collections/http-dos), but be warned of false positives
2. Set LOGROTATE to `true` in your `compose.yaml` and redeploy
3. Open `/opt/crowdsec/conf/acquis.d/npmplus.yaml` (path may be different depending how you installed crowdsec) and fill it with:
```yaml
filenames:
  - /opt/npmplus/nginx/logs/*.log
labels:
  type: npmplus
---
listen_addr: 0.0.0.0:7422
appsec_configs:
  - crowdsecurity/appsec-default
name: appsec
source: appsec
labels:
  type: appsec
```
4. On the default Compose bridge network, set `CROWDSEC_LAPI_URL=http://crowdsec:8080`. Host networking is not required.
5. Run `docker exec crowdsec cscli bouncers add npmplus` and save the api key of the output
6. Open `/opt/npmplus/crowdsec/crowdsec.conf`
7. Set `ENABLED` to `true`
8. Use the output of step 5 as `API_KEY`
9. Save the file
10. Register the admin UI bouncer key — the CrowdSec dashboard reads it, and without it every dashboard request fails with "not wired":
```bash
docker exec crowdsec cscli bouncers add npmplus-ui -o raw | sudo tee /opt/npmplus/crowdsec/lapi-ui.key > /dev/null
sudo chmod 600 /opt/npmplus/crowdsec/lapi-ui.key
```
If your `cscli` has no `-o raw` support, run `docker exec crowdsec cscli bouncers add npmplus-ui` and copy the key from the output table.
11. Register the admin UI machine account — unban and other write actions need it; the machine id must be `npmplus-ui` (the backend default):
```bash
docker exec crowdsec cscli machines add npmplus-ui -a -f - 2>&1 | sed -n 's/^password:[[:space:]]*//p' | head -1 | sudo tee /opt/npmplus/crowdsec/lapi-ui-machine.key > /dev/null
sudo chmod 600 /opt/npmplus/crowdsec/lapi-ui-machine.key
```
Ownership is corrected on the next container start (the entrypoint chowns `/data` to PUID/PGID), so redeploy right after.
12. Redeploy the `compose.yaml`
13. It is recommended to block at the earliest possible point, so if possible set up a firewall bouncer: https://docs.crowdsec.net/u/bouncers/firewall, make sure to also include the docker iptables in the firewall bouncer config
14. Note that when using crowdsec requests will always be buffered, so setting `proxy_(request_)buffering` to off will not work

Note: the manual ban form only offers the `captcha` action when the deployment configured a Recaptcha site key for the CrowdSec captcha plugin **and** set `CROWDSEC_CAPTCHA_ENABLED=true` on the NPMplus container. Without the key the captcha plugin fails to load, captcha decisions would be stored but never enforced, so the backend refuses them instead of pretending.

## Use external PHP-FPM when serving PHP directly

Project decision (2026-09-06): backup creation and restore remain host CLI actions driven by `setup-npmplus.sh`, and no backup/restore features will be added to the web UI. An archive contains the SQLite database (host configuration, password hashes, and session records) plus TLS private keys, so a UI path would let any stolen admin session download total takeover material; the hardened containers (`cap_drop: ALL`, no Docker socket) cannot reach the root-only `/var/backups/npmplus` anyway; and a self-served restore could delete the running database mid-request. Tar/zip-bomb and key-exposure risks also concentrate in the UI's trust boundary. The safe ceiling for UI involvement is a read-only backups status panel; the CLI flow (now with archive discovery and printed `scp` commands) remains the supported path.

Project decision (2026-09-04): this fork remains focused on reverse proxying and security. `setup-npmplus.sh` will not create, configure, update, or monitor PHP-FPM. When NPMplus only reverse-proxies an application, that application's own deployment must manage its PHP runtime; leave the NPMplus `PHP83`, `PHP84`, and `PHP85` options disabled, do not publish FastCGI port 9000, and do not mount application data into NPMplus.

The example below is retained as advanced compatibility guidance for operators who deliberately use NPMplus to serve PHP files directly. In that situation, a separately isolated PHP-FPM container is preferred over the inbuilt option. Its private FastCGI listener must not be exposed to the host or internet.

To set it per location: press the gear button, set the scheme to `path`, put in the path and paste the following in the new text field at the bottom, you need to adjust the last line:
```
location ~* [^/]\.php(?:$|/) {
  fastcgi_split_path_info ^(.*\.php)(/.*)$;
  try_files $fastcgi_script_name =404;
  fastcgi_pass ...; # set this to the address of your php-fpm (socket/tcp): https://nginx.org/en/docs/http/ngx_http_fastcgi_module.html#fastcgi_pass
}
```

## Use of inbuilt PHP-FPM (not recommended)
1. First enable php inside your compose file (you can add more php extension using envs in the compose file)
2. Set the forwarding port to the php version you want to use and is supported by NPMplus (like 83/84/85)

## Comments on some buttons
- Forward Hostname / IP / Path: if the scheme is set to path you can just put here a path in and nginx works as a file server, otherwise you need to input ip/domain, you can also append a path to the ip/domain like `127.0.0.1/path` to proxy to a subpath.
  - For custom locations with a set path, dns will be only refreshed on nginx reloads and the path of the location will be stripped. So a request `GET /cdf/abc` to a custom location `/cdf` which proxies to `127.0.0.1/abc` will proxy to `127.0.0.1/abc/abc`, a custom location `/cdf/` which proxies to `127.0.0.1/` will proxy to `127.0.0.1/abc`  and a custom location `/cdf` which proxies to `127.0.0.1` will proxy to `127.0.0.1/cdf/abc`
  - If the scheme is set to `path`, a path ending with a `/` will be searched relative to the custom location (is uses nginx alias) and a path ending without a `/` will be searched relative to the main `/` location (it uses nginx root)
- Forward Port (optional): port of upstream or php version if scheme is `path`
- Send noindex header and block some user agents: This does what is says, it appends a header to all responses which says that the site should not be indexed while blocking requests of crawlers based on the user agent sent with the request
- Disable Crowdsec Appsec: this will disable crowdsec appsec only for one host/one location, this will only do something if appsec is configured
- Disable Response Buffering: Most time you want keep buffering enabled, you may want to disable this if you for example want to stream videos and you have a fast and stable connection to the upstream server, this effects the connection from the upstream server to NPMplus
- Disable Request Buffering: Most time you want keep buffering enabled, request buffering will always be enabled if crowdsec appsec is enabled, you may want to disable this if you for example want to upload huge files and have a fast and stable connection to the upstream server, this effects the connection from the NPMplus to the upstream server
- Enable compression by upstream: this will allow the backend to compress files, I recommend you to keep this disabled unless your backend provides precompressed assets, there may be cases where this is needed since otherwise the upstream missbehaves for some reason (like collabora in nextcloud all-in-one)
- Enable fancyindex: this will enabled fancyindex, which shows a index of all files in the folder if there is no index file, only enable this if you know what you are doing and you need the index
- Websockets: this button was removed, websockets are now always enabled
- Reuse Key: this will make the new cert always keep its key unless you force renew it, I recommend you to keep this disabled (not to keep the key), a reason to keep the key would be TLSA/pubkey pinning
- TLS to upstream (for Streams): This can be used if your stream target already uses tls but you want to override it with a NPMplus cert, do not enable if you don't set a new cert, since this will downgrade the connecting to be unencrypted
- X-Frame-Options: will control the X-Frame-Options header, none will remove the header, SAMEORIGIN/DENY will set it to these values and upstream will keep what upstream sends

## Examples of implementing some services using auth_request

Note: The upstream URL for an auth request provider can be overridden in the UI; a main location's override takes precedence over any custom location's override.

### Anubis
1. Deploy an anubis container (see the compose.yaml for an example and information)
2. In the mounted anubis bot policy file the "status_codes" should be set to 401 and 403, like this:
```yaml
status_codes:
  CHALLENGE: 401
  DENY: 403
```
3. Set the AUTH_REQUEST_ANUBIS_UPSTREAM env in the NPMplus compose.yaml and select anubis in the Auth Request selection, no custom/advanced config/locations needed
4. You can override the "allow", "checking" and "blocked" images used by default by putting put your custom images as happy.webp, pensive.webp and reject.webp to /opt/npmplus/anubis and restarting NPMplus

### Tinyauth
1. Set the AUTH_REQUEST_TINYAUTH_UPSTREAM env in the NPMplus compose.yaml and select tinyauth in the Auth Request selection, no custom/advanced config/locations needed

### OAuth2Proxy
1. Set the AUTH_REQUEST_OAUTH2PROXY_UPSTREAM env in the NPMplus compose.yaml and select oauth2proxy in the Auth Request selection, no custom/advanced config/locations needed

### VoidAuth
1. Set the AUTH_REQUEST_VOIDAUTH_UPSTREAM env in the NPMplus compose.yaml and select voidauth in the Auth Request selection, no custom/advanced config/locations needed

### Authelia (modern)
1. Set the AUTH_REQUEST_AUTHELIA_UPSTREAM env in the NPMplus compose.yaml and select authelia (modern) in the Auth Request selection, no custom/advanced config/locations needed

### Authentik (single application)
1. Set the AUTH_REQUEST_AUTHENTIK_UPSTREAM env in the NPMplus compose.yaml and select authentik/authentik-send-basic-auth in the Auth Request selection, no custom/advanced config/locations needed

## Load Balancing
1. Open and edit this file: `/opt/npmplus/custom_nginx/http_top.conf` (or `/opt/npmplus/custom_nginx/stream_top.conf` for streams), if you changed /opt/npmplus to a different path make sure to change the path to fit
2. Set the upstream directive(s) with your servers which should be load balanced (https://nginx.org/en/docs/http/ngx_http_upstream_module.html / https://nginx.org/en/docs/stream/ngx_stream_upstream_module.html), they need to run the same protocol (either http(s) or grpc(s) for proxy hosts or tcp/udp/proxy protocol for streams), like this for example:
```
upstream cu_mybackend {
  zone cu_mybackend 128k;
  server 127.0.0.1:44 resolve;
  server 127.0.0.1:33 resolve;
  server 127.0.0.1:22 resolve;
  server 192.168.1.11:44 backup resolve;
}
```
3. Configure your proxy host/stream like always in the UI, but set the hostname to the exact name of your upstream block (e.g. `cu_mybackend`) and leave the forward port field empty (ports are defined inside the upstream block)
   - The `cu_` prefix (short for **c**ustom **u**pstream) is required: NPMplus uses it to detect that the hostname refers to a custom upstream block and skips generating its own upstream block for it

## Encrypted Client Hello (ECH)

- NPMplus supports generating and automatically rotating Encrypted Client Hello (ECH) keys. To enable and configure ECH, you need to set up a cron script that triggers the key generation and updates your DNS records.
- When the container starts, it automatically creates an empty file at `/opt/npmplus/tls/ech/cron.sh`. You need to fill this file with a script to handle your ECH keys. 
- If this file is not empty, NPMplus will automatically execute it regularly, enable ECH in the nginx configuration, and reload nginx after execution.
- Inside your `cron.sh`, use the built-in `ech.sh` command to generate your keys. The syntax is: `ech.sh <public-name> <identifier> [max-name-length (default 64)]`.
- This command generates the keys in `/opt/npmplus/tls/ech/` (saving the current and previous keys) and outputs the Base64-encoded ECH config list to standard output, which you can capture to update your DNS records.
- Because ECH requires advertising your public key via an HTTPS DNS record, your `cron.sh` must push the newly generated config to your DNS provider. 
- There is an example cron.sh script for Cloudflare in the repository: [`ech-cron-cloudflare-example.sh`](ech-cron-cloudflare-example.sh). You can adapt this script, add your API tokens, define your zones/records, and place its contents into `/opt/npmplus/tls/ech/cron.sh`.
- By default, the container will run your `cron.sh` script and reload nginx on container start and then on fixed clock hours (default every hour, `0 */N * * *`). You can change this interval by setting the `ECH_ROTATION_INTERVAL` environment variable in your `compose.yaml`; the interval is measured against the clock, not the container start time.
- I recommend you to use your servers hostname/PTR record as public name. The "identifier" is only used as part of the filename.
- I recommend you to only use one ECH key shared for all your hosts. If you configure multiple ECH keys then only the one with the alphabetically first "identifier" will be used in the retry_configs response.
- Do not set HTTPS records for FQDNs which use a CNAME record, but set them for the CNAME target, as only the HTTPS record of the CNAME target will be used by chromium.
- Deleting/clearing the cron.sh will disable ECH

## Geoblocking example (mainly community support) 

The native nginx GeoIP module now reads MaxMind databases and is always enabled.
Remove `NGINX_LOAD_GEOIP2_MODULE` from Compose and replace any existing `geoip2`
blocks before updating. Databases are reread when nginx reloads.

1. remove the legacy `NGINX_LOAD_GEOIP2_MODULE` environment option, if present
2. deploy a geoipupdate container (see the compose.yaml for an example, create credentials [here](https://www.maxmind.com/en/geolite2/signup))
3. open and edit this file: `/opt/npmplus/custom_nginx/http_top.conf`, if you changed /opt/npmplus to a different path make sure to change the path to fit
```yaml
geoip_country /data/goaccess/geoip/GeoLite2-Country.mmdb;

# whitelist example, you can add as many country codes as you want, country code list: https://en.wikipedia.org/wiki/ISO_3166-1_alpha-2#XY
#map $geoip_country_code $geoip2_country_rule {
#  default no;
#  AA yes;
#  XY yes;
#  '' yes; # if you want to allow IPs with unknown country codes, if you don't do this make sure to allow private IPs
#}

# blacklist example, you can add as many country codes as you want, country code list: https://en.wikipedia.org/wiki/ISO_3166-1_alpha-2#XY
#map $geoip_country_code $geoip2_country_rule {
#  default yes;
#  AA no;
#  XY no;
#  '' no; # if you want to block IPs with unknown country codes, if you do this make sure to allow private IPs
#}

# uncomment if you block/don't allow IPs with unknown country codes
#geo $is_private_ip {
#  default no;
#  127.0.0.0/8 yes;
#  10.0.0.0/8 yes;
#  172.16.0.0/12 yes;
#  192.168.0.0/16 yes;
#  169.254.0.0/16 yes;
#  ::1/128 yes;
#  fc00::/7 yes;
#  fec0::/10 yes;
#}
```  
4a. to set it per location: press the gear button (on the tab itself, not the tab selection) on the details tab (or on the custom location you want to use), set your proxy settings and paste the following in the new text field at the bottom, you may want to adjust the last lines (do not use the advanced tab with this example as it may break cert renewals):
```yaml
# uncomment if you block/don't allow IPs with unknown country codes
#if ($is_private_ip = yes) { 
#  set $geoip2_country_rule yes; 
#} 
if ($geoip2_country_rule = no) { 
  return 444; # this rejects the connection, but you can also return 403 to tell the client that it was denied
} 
```
4b. to set it for an entire host: put this in the advanced tab:
```yaml
# uncomment if you block/don't allow IPs with unknown country codes
#if ($is_private_ip = yes) { 
#  set $geoip2_country_rule yes; 
#}
if ($request_uri ~* "^/\.well-known/acme-challenge/") {
    set $geoip2_country_rule yes;
}
if ($geoip2_country_rule = no) { 
  return 444; # this rejects the connection, but you can also return 403 to tell the client that it was denied
} 
```
4c. to set it for all http hosts of them same type: put this in the `custom_nginx/server_proxy.conf` / `custom_nginx/server_redirect.conf` / `custom_nginx/server_dead.conf` file(s):
```yaml
# uncomment if you block/don't allow IPs with unknown country codes
#if ($is_private_ip = yes) { 
#  set $geoip2_country_rule yes; 
#}
if ($request_uri ~* "^/\.well-known/acme-challenge/") {
    set $geoip2_country_rule yes;
}
if ($geoip2_country_rule = no) { 
  return 444; # this rejects the connection, but you can also return 403 to tell the client that it was denied
} 
```
4d. to set it for all http hosts: put this in the `custom_nginx/server_http.conf` file:
```yaml
# uncomment if you block/don't allow IPs with unknown country codes
#if ($is_private_ip = yes) { 
#  set $geoip2_country_rule yes; 
#}
if ($request_uri ~* "^/\.well-known/acme-challenge/") {
    set $geoip2_country_rule yes;
}
if ($geoip2_country_rule = no) { 
  return 444; # this rejects the connection, but you can also return 403 to tell the client that it was denied
} 
```
5. you can create multiple rule lists by adding multiple map directive, but you need to use a unique name instead of `$geoip2_country_rule` for each rule list (you need the unique name also in the custom locations)

## Prerun scripts (EXPERT option) - if you don't know what this is, ignore it
If you need to run scripts before NPMplus launches put them under: `/opt/npmplus/prerun/*.sh` (please add `#!/usr/bin/env sh` / `#!/usr/bin/env bash` to the top of the script) you need to create this folder yourself, also set the `ENABLE_PRERUN` env to `true`

## Notes on Cloudflare
- I strongly advise against using cloudflare proxy/tunnel before NPMplus (so between the users and NPMplus `users <=> cloudflare <=> NPMplus`)
- Why?
  - cloudflare acts like a "man in the middle" (if you want you can also call it a "wanted man-in-the-middle attack"), this means all traffic going from your users to you/from you to your users will be decrypted by cloudflare before being encrypted again and being forwarded to you/your users, if you want this is your decision (security, privacy, etc.)
  - many optimizations done by NPMplus will because of this only be used between cloudflare and NPMplus, so your users won't notice them
  - cloudflare overrides many things done/configured by NPMplus (like headers (including HSTS), HTTP/3 (QUIC), TLS settings and more), so you might need to configure them again in Cloudflare, but this is not always possible
  - cloudflare has a limit of 100MB per connection, so uploading/downloading big files my cause problems, if no chunking is used
  - because all data does not take direct way between your users and you, the connection time will increase
  - cloudflare only forwards/protects http(s) traffic on port 80/443 to you, services running on other ports/different protocols are not forwarded/protected (STUN/TURN/SSH)
  - cloudflare can't protect you if the attacker knows your real ip, as cloudflare only rewrites your dns entries to itself and then acts as a reverse proxy, direct ip connectings to you are not protected (use a firewall like ufw, make sure to allow 80/tcp and 443/tcp+udp for NPMplus, if possible don't open SSH and NPMplus GUI to the internet, but secure them behind a VPN like Wireguard)
  - if you need a WAF => use [crowdsec](#crowdsec)
  - if you want to use the "I'm under attack mode" to protect you from (ai) web scrapes => use [anubis](#anubis-config-supported)
- What are reason for cloudflare?
  - The points above don't matter you (enough) and:
    - you depend on a not mentioned and unreplaceable feature of cloudflare
    - or you are under (a) DDoS-attack(s), which you can't handle yourself and the attacker does not know your real ip/does not use it to attack you, but instead your domain: you could use cloudflare as dns nameserver for your domain with the proxy disabled and only enable it if you are under an attack (only work if the attacker did not cache your real ip)
    - or you want to hide your IP and only expose http(s) services, but then: don't use NPMplus at all, install cloudflared and use cloudflare tunnels and point it directly to your upstreams, this way you can still manage everything in a GUI and you don't even need to expose any ports
- If you still want to use cloudflare proxy make sure to set `your domain => SSL/TLS => SSL/TLS encryption => Current encryption mode => Configure` to "Full (strict)"
- Just using cloudflare as a dns nameserver provider for your domain is fine
- If you use cloudflare to forward mails to your inbox, note that cloudflare also acts as man-in-the-middle in this case

## Hints for Your Privacy Policy
**Note: This is not legal advice. The following points are intended to give you hints and help you identify areas that may be relevant to your privacy policy. This list may not be complete or correct.**
1. NPMplus **always** writes the nginx error logs to your Docker logs; it uses the error level “warn” (so every error nginx and the nginx modules mark as error level “warn” or higher will be logged), as it contains user information (like IPs) you should mention it in your privacy policy. With the default installation no user data should leave your system because of NPMplus (except for data sent to your backends, as this is the task of a reverse proxy), this should be the only data created by NPMplus containing user information by default.
2. If you enable `LOGROTATE` the access and error (also level “warn”), logs will be written to your disk and rotated daily with three rotations kept (a cron checks the rotation hourly). The access logs use these formats: [http](https://github.com/ZoeyVid/NPMplus/blob/c6a2df722390eb3f4377c603e16587fe8c74e54f/rootfs/usr/local/nginx/conf/nginx.conf#L30) and [stream](https://github.com/ZoeyVid/NPMplus/blob/c6a2df722390eb3f4377c603e16587fe8c74e54f/rootfs/usr/local/nginx/conf/nginx.conf#L249). These include user information (like IPs), so make sure to also mention that these exist and what you are doing with them.
3. If you use crowdsec, and you do **not** [disable sharing in crowdsec](https://docs.crowdsec.net/docs/next/configuration/crowdsec_configuration/#sharing), you need to mention that [this](https://docs.crowdsec.net/docs/central_api/intro/#signal-meta-data) is sent to crowdsec in your privacy policy.
4. If you're blocking IPs — for example, using access lists, GeoIP filtering, or CrowdSec block lists — make sure to mention this as well.
5. If GoAccess is enabled, it processes access logs to generate statistics, which are saved on disk for a time you can configure. These statistics include user information (like IPs), so make sure to also mention this.
6. If you use the PHP-FPM option, error logs from PHP-FPM will also be written to Docker logs. These include user information (like IPs), so make sure to also mention this.
7. If you collect any user information (like through other custom nginx modules, modules you can load via env, lua scripts, etc.), also mention it.
8. If you use the caddy http to https redirect container, you should also mention the data collected by it, since it will also collect (error) logs.
9. If use use anubis, see here: https://anubis.techaro.lol/docs/admin/configuration/impressum
10. If you do any extra custom/advanced configuration/modification, which is in someway related to the users data, then yes, keep in mind to also mention this.
11. Anything else you do with the users data, should also be mentioned. (Like what your backend does or any other proxies in front of NPMplus (like cloudflare, still not recommended), how data is stored, duration, ads, analytic tools, how data is handled if they contact you, by who/which provider, etc.)
12. I don't think this needs to be mentioned, but you can include it if you want to be thorough (note: this does not apply if you're using Let's Encrypt, as they no longer support OCSP): Some clients (like Firefox) send OCSP requests to the certificate authority (CA) by default if the CA includes OCSP URLs in the certificate. This behavior can be disabled by users in Firefox. In my opinion, it doesn't need to be mentioned, as no data is sent to you — the client communicates directly with the CA. The check is initiated by the client itself; it's neither requested nor required by you. Your certificate simply indicates that the client can perform this check if it chooses to.
13. Also optional and, in my opinion, not required: Some information about the data stored by the nameservers running your domain. I don't think this should be required, since in most cases there's a provider between the users and your nameserver acting as a proxy. This means the DNS requests of your users are hidden behind their provider. It’s the provider who should explain to their users how they handle data in their role as a "DNS proxy."

## What connections can be expected from the NPMplus container?
- to your clients
- to your upstreams
- to your acme/ocsp server
- to this fork's GitHub commit API for an hourly cached update check while the UI is in use
- if not disabled gravatar for profile pictures
- if used to your OIDC
- if DNS challenges are used, a runtime connection to PyPI to install the required Certbot DNS plugin on first use (upstream NPMplus behavior)
- if used to your dns provider for acme dns challenges
- if used to www.site24x7.com for the reachability check
- if enabled to cloudflare to download their IPs
- if enabled to the crowdsec (container) lapi
- if you see more/others please report them. (DNS challenges add a one-time PyPI connection when the provider plugin is first installed, matching upstream.)

## Access Lists
When using multiple Access Lists on a Proxy Host or a Proxy Location, they are evaluated in a top-down order from the UI. 
The `Satisfy Any` or `Pass Auth to Upstream` only get applied if they are set on the first Access List assigned to a proxy host/location

## Contributing
All are welcome to create pull requests for this project, but this does not mean that they will be merged, so better ask if your PR would be merged before creating one (via Discussion), typos and translations are excluded from this.

# Please report issues first to this fork before reporting them to the upstream repository
## Getting Help
1. [Support/Questions](https://github.com/ZoeyVid/NPMplus/discussions) (preferred)
2. [Discord](https://discord.gg/y8DhYhv427) (only in the #support-npmplus forum channel, keep other channels free from NPMplus)
3. [Reddit](https://reddit.com/r/NPMplus) (not recommended)
4. [Bugs](https://github.com/ZoeyVid/NPMplus/issues) (only for feature requests and reproducible bugs)
