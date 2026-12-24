# Maintaining the NPMplus security fork

This fork follows `ZoeyVid/NPMplus` while maintaining the installer, CrowdSec and
Anubis reporting, recovery tooling, and documented security corrections. Upstream
updates enter through reviewed merge proposals into `mangyan1/NPMplus:develop`.
The installed server then updates from this fork's tested image and installer.

Small, isolated additions reduce merge conflicts. They cannot guarantee that
future upstream changes will preserve behavior, even when Git merges cleanly.
Keep existing paths where they already isolate a feature; moving every file into
a new directory would add merge work without improving the boundary.

## Where fork behavior belongs

| Area | Fork-owned implementation | Shared integration points to review |
| --- | --- | --- |
| Installation and recovery | `setup-npmplus.sh`, doctors, `tests/installer-recovery.py` | Compose mounts, rootfs startup, health checks, image channels |
| Security dashboard | `frontend/src/pages/Crowdsec/`, CrowdSec API/hooks and manual-ban modal | Router, admin menu/permissions, translations, proxy-host controls |
| Security API and retained observations | CrowdSec routes/internal helpers, Anubis reporting, security telemetry and their tests | `backend/routes/main.js`, startup in `backend/index.js`, database migrations |
| Browser deployment recovery | `frontend/src/fork/deployment-recovery.ts`, `ErrorBoundary.tsx` | Small startup call in `main.jsx`, route boundary in `Router.jsx`, nginx no-store policy |
| nginx enforcement observations | `npmplus_telemetry.lua`, private telemetry listener, bouncer instrumentation script | Dockerfile hook, proxy template host ID, rootfs configuration |
| Fork publishing and maintenance | Fork release/security/smoke workflows, `.github/scripts/upstream-sync.sh`, this guide | Upstream dependency changes, image builds, final-image scans |
| Security corrections in shared code | Auth, OIDC/MFA, validation, nginx privilege handling, certificate compatibility tests | Review each overlapping upstream change against the relevant regression test |

Prefer one small import or startup call in a shared entry point over embedding a
new subsystem there. Add implementation beside the existing feature modules.
Avoid unrelated formatting, bulk renaming, dependency churn, or moving historical
migrations. Never remove a required security correction just to shrink the diff.

Certificate behavior has an additional owner restriction: do not restructure
`backend/internal/certificate.js`. Preserve DNS plugin installation and deliberately
update `backend/test/certificate-dns.test.js` before any approved behavior change.

## Upstream sync behavior

The daily/manual `upstream sync` workflow runs only in `mangyan1/NPMplus`. Its
script refreshes ZoeyVid's `develop` tracking ref and prepares a merge on
`automation/upstream-sync` from the current `origin/develop`.

- Every `gh` API command names the fork explicitly. GitHub CLI can otherwise
  [default to a fork's parent](https://cli.github.com/manual/gh_repo_clone).
- If upstream is already included, nothing is published.
- A clean merge refreshes the disposable proposal branch and opens a PR if one
  does not already exist. Only that branch may be replaced, with an explicit
  expected-tip lease that rejects concurrent updates.
- A conflict stops the run and lists the files in its summary. The existing
  proposal, `develop`, and release tags remain untouched. Other merge/GitHub
  failures are reported as failures, rather than being mistaken for no changes.
- A conflict is expected, transitional state that repeats until a reconciliation
  merge lands, so reporting is edge-triggered. One open issue labeled
  `upstream-sync` holds that state, and its body ends with
  `upstream-sync:<signature>` — a digest of the upstream revision plus the sorted
  conflicted paths. The first blocked run creates the label and the issue and fails.
  A scheduled run that finds the same signature writes only its summary and exits
  green, so one known conflict cannot send a notification once per day. A changed
  signature, and any manual run, reports again on that same issue. Once upstream is
  mergeable again the run closes it.
  This tracking needs Issues enabled on the fork, which forks are created without.
  If the issue cannot be read or written, the run records that in its summary and
  keeps reporting the conflict rather than going quiet.
- The workflow does not auto-merge, deploy, or create a release. Its only issue
  writes are that single tracking issue in this fork; it never writes to the upstream
  repository. Check the job summary when a run is red.

GitHub may put PR checks created with `GITHUB_TOKEN` into an approval-required
state. Select **Approve workflows to run** on the PR and wait for required checks.
See [GitHub's token event rules](https://docs.github.com/en/actions/concepts/security/github_token).
If PR creation is denied, verify the target repository and its Actions setting
allowing Actions to create pull requests; do not broaden permissions upstream.

The script is intended for an Actions checkout. Use the local procedure below
when reviewing a merge manually. Its regression tests use local bare Git remotes
and a fake GitHub CLI; no real branch or PR is created by the tests.

## November 17 reconciliation (2026-11-17)

The November 17 sync incorporates upstream `537e04f8` on top of the October 26
reconciliation. The upstream graph is about 250 commits; `git cherry` finds 183
genuinely new patches and 26 patch-equivalent repeats from another rewrite, and
`merge-tree` stops on 110 conflicted files. Upstream rewrote its history again,
so the merge base is older than the last integrated revision (`a27d1f2d`) and the
conflict count includes rewrite noise. The reconciliation is a regular merge
commit on `fix/upstream-sync-20261117`; never squash or rebase it.

Adopted from upstream: Caddy 2.11.9 (already carrying chi v5.4.0 and x/net
v0.60.0, so the targeted replaces are removed while the source build and
govulncheck gate stay), AWS-LC 5.15.0, nginx-auth-ldap v1.4.0 and the new
compression-module revisions, the checked-in `patches/<module>/*.patch` layout,
`npmplus_is_admin` replacing legacy roles, renamed permission-schema path keys
(`{host_id}`, `{user_id}`, ...), server-managed nicknames, UTC-safe date handling,
the frontend Swagger page and shared table/modal refactors, and the inverted
per-host flags `npmplus_disable_crowdsec_appsec` /
`npmplus_disable_proxy_request_buffering` with string-valued response buffering.
The new migrations are `user_is_admin`, `location_auth_request_global`,
`location_type_without_space`, `not_null_user_permission_meta`,
`proxy_buffering` and `disable_columns`; the last three flag migrations cannot
migrate down, so roll back with the safe updater's matching database and image
snapshot.

Kept deliberately fork-side: the ES512 JWT/token payload and database-backed
session revocation, the pinned-pip Certbot DNS-01 pipeline (not upstream's `uv`
switch), CrowdSec/Anubis telemetry instrumentation and the host observers,
installer/safe-update/recovery tooling, ACL ownership scoping for delegated
managers, nginx-syntax neutralization of legacy stored payloads, the
`getCompiledSchema` test contract, `CommandError` remaining an internal 500, the
setup-token gate, and the no-store admin UI. Upstream's `docs.js`/Swagger backend
route is removed in favour of the frontend page, and the installer's secret-file
resolution was extended to the new `_FILE` variables.

Verification for this reconciliation: backend Biome CI and 234/234 tests, schema
validation, frontend Biome CI, 24/24 tests, TypeScript, production Vite build,
`tests/security-invariants.mjs`, 28 installer-recovery tests and six heal-migration
tests in Linux containers. These local results do not replace a real VM
update/reboot test or a fresh multi-architecture image scan.

## Reviewing an upstream update

The October 26 reconciliation incorporates upstream `a27d1f2d`. The rewritten
history through `375418ab` repeats the eleven already integrated commits through
`5ba8fe1c`; range-diff finds nine identical patches and two dependency refreshes.
A history-only merge records that rewrite before the new changes are merged.
Neither merge removes fork commits or rewrites published branches.

Adopted changes include nginx 1.31.8, updated compression and native GeoIP modules,
Alpine 3.24.3, stronger host/schema validation, regex-location quoting, mTLS HTTPS
enforcement, UTC timestamps, paginated tables and audit history, and UI fixes.
Audit history now returns `{ results, total }`, with server-side filtering and
bounded pages. Existing ACL rollback, ownership checks, explicit deny-all policies,
username control-byte rejection, bounded external fetches and template caching
remain. The GeoIP configuration migration is described in `ADVANCED.md`.

Three upstream replacements remain deliberate fork integration boundaries:

- The Node 24 runtime and reviewed `better-sqlite3` driver stay. Upstream's new
  `node:sqlite` adapter requires its Node 26 runtime and does not replace the
  fork's established contention/cache settings and upgrade coverage.
- Database-backed sessions and MFA challenges, the existing JWT payload/key format,
  revocation and replay protections stay. Upstream's `jose`/Ed25519 switch is not
  imported piecemeal. Startup must retain `keys-ec.json`; the container browser
  gate verifies that an authenticated session survives a restart when a persistent
  `COOKIE_SECRET` is configured. Deployments using the random per-process default
  continue to require a fresh login after restart.
- The pinned-pip runtime DNS-plugin pipeline and certificate implementation stay
  under the owner's existing restriction. Pinned pip and Certbot receive reviewed
  version updates, while upstream's `uv` packaging switch remains deferred.

Both npm manifests and lockfiles retain fork attribution, test/typecheck commands
and seven-day quarantine. Mature Express 5.3.0 and Undici 8.12.3 are adopted, with
an override covering older Undici 8 transitive clients. New body-parser and multer
security patches published October 22 stay quarantined until October 29. Encoded
API bodies are rejected before decompression using the parser maintainer's
workaround; upload sites keep the synchronous default file filter. Exact-version
scanner exceptions expire October 30 and must be removed when those patches age in.
Upstream's new Biome-only config
rules and package-manager switch are deferred with their dependency updates. UTC
upgrade coverage checks a populated database in a non-UTC timezone, an already-UTC
certificate expiry, one-time migration and recovery of the pre-upgrade snapshot.
The npmplus packaging-tool baseline is reassessed separately from auxiliary image
exceptions; raw scans continue to include accepted findings.

The October 16 reconciliation incorporates upstream `5ba8fe1c` while retaining
the fork's reviewed dependency versions (including Objection 3 during the new
major release's quarantine), database-backed session/MFA replay guards, and
certificate implementation. Custom locations now use `npmplus_location` and
ordered ACL relations. Fork reporting and ACL rollback must fetch those relations;
reading the legacy `proxy_host.locations` JSON column loses the new data.

The hard-delete and location migrations cannot migrate down. Roll back with the
safe updater's matching database/files snapshot and image, rather than only
switching image tags. `backend/test/upstream-location-upgrade.test.js` reconstructs
a populated pre-migration fork database, verifies ordered ACLs and inherited
Anubis coverage after upgrade, and checks the pre-upgrade SQLite snapshot. Its
coverage assertion was first observed failing on the unadapted query.

The fork's fresh-session helper remains asynchronous: MFA enrollment and backup
code regeneration must await it before setting the replacement cookie. The HTTP
regression reproduced enrollment's 500 response before restoring both awaits.
ACL form validation continues to accept explicit `deny all` policies; the browser
regression first timed out waiting for a save request under upstream's empty-policy
check, then verified the exact deny-all payload after the correction.

Certificate renewal and downloads remain under the owner's existing restriction:
do not import upstream's certificate restructuring without deliberate replacement
pins. The UI continues to offer downloads only for Certbot certificates. Custom
auth-request upstreams retain the fork's URL-only validation contract; upstream's
named-upstream extension needs a separate privilege review. These are deliberate
integration boundaries, not conflicts to erase in a later automated sync.

From a clean checkout, fetch and inspect before changing the working branch:

```bash
git fetch origin develop
git fetch upstream develop
git log --oneline origin/develop..upstream/develop
git merge-tree --write-tree --name-only origin/develop upstream/develop
```

`merge-tree` creates Git objects without changing the index or working tree. A
zero exit code establishes only that the text merge succeeds. For an actual
review, create a separate branch from `origin/develop`, merge upstream there,
and resolve overlaps file by file. Never reset `develop` to upstream, rebase away
published fork commits, or blindly select one side of every conflict.

When upstream replaces one of our fixes, compare behavior and regression tests.
Keep the upstream implementation if it covers the same requirements, then remove
only the redundant fork implementation in a normal reviewable commit. Preserve
attribution and upstream history with merge commits.

### Rules for performance changes (learned 2026-09-13)

Two mistake classes occurred in one day, and both are now guarded:

1. **Never cache anything that embeds per-request identity.** The Ajv
   permission cache (PR #19) was only safe because the four `users-*`
   permissions embedded the calling user's id enum through the per-request
   `objects` schema and were therefore excluded from validator caching. That
   cache was removed with upstream's plain `can()`/`canUser()` permission
   model - identity is now per-request by construction, and Rule 4 of
   `tests/security-invariants.mjs` records the logout-revocation contract that
   replaced it. If per-request caching ever returns, the exclusion must return
   with it. The regression pin is
   `cached permission checks never leak one user's id into another's validation`
   in `backend/test/api.test.js` - it fails the suite if a cached validator is
   ever applied to a `users-*` permission, and it was verified to fail against
   a deliberately sabotaged guard before being trusted. Run it whenever touching
   access control, and keep the negative-verification habit: break the guard on
   purpose, prove the test turns red, restore, prove green.

2. **Verify the mechanism, not just the outcome, before writing it down.** The
   `mmap_size` exclusion (PR #20) was initially recorded with the wrong reason -
   "compiled out" - when the real mechanism was better-sqlite3's pragma-API
   whitelist silently rejecting it. Both the exclusion decision and its recorded
   justification were corrected in `85d9c244`. When a claim about a driver,
   dependency, or runtime enters the CHANGELOG, it must be backed by a direct
   probe of that exact build (e.g. `PRAGMA compile_options`), not inference
   from a symptom like an empty readback.

### Enforced guardrails (2026-09-13)

The two rule classes above are also machine-enforced so future sessions cannot
drift past them, even under pressure to "just make it work":

- `.github/CODE_GUIDELINES.md` is the always-loaded constraint summary for
  every coding session (VS Code reads it automatically): the nine security
  invariants, the change discipline, and the verification ladder. It points
  here and to the tests for rationale.
- `tests/security-invariants.mjs` runs in `lint-and-format` and fails the
  build on drift in eight load-bearing properties: subprocess output never
  reaching API responses (app.js shape, error-object schema, CommandError
  visibility), the jwtdecode 401-for-rejected-session contract (comment-aware
  so a commented-out 401 cannot satisfy it), the no-store Cache-Control on
  the admin index and SPA fallback location blocks, per-request logout
  revocation at the access layer, the bounded-fetch timeout/byte-cap
  contracts, the merged permission model failing closed on malformed
  inputs, fork-only package.json lines surviving upstream merges, and the
  crowdsec data dir being dereferenced before the hub refresh.
- Every rule in the checker was **negative-verified before being trusted**:
  each guarded file was sabotaged with its real drift pattern, the checker
  had to catch it, and the tree was restored. A check that has never been
  seen to fail proves nothing - keep that discipline when adding rules.
- The behavioral layer is the regression pins in `backend/test/api.test.js`,
  notably `cached permission checks never leak one user's id into another's
  validation`, which was itself proven red against a sabotaged cache guard.
- When a new incident reveals a drift class worth guarding, add a rule to the
  checker AND a sabotage case to the negative-verification habit, never a
  rule alone. Never edit the checker to make a change pass; redesign the
  invariant with owner approval instead, and record it here.

Before merging the proposal:

1. Review the shared integration points above, dependency/lockfile changes, and
   any upstream rewrite. Confirm admin authorization, 401/403 semantics, DNS-01
   support, CrowdSec/AppSec/Anubis enforcement, and no-store HTML behavior survive.
2. Run `lint-and-format`: both application linters/tests, schema validation,
   installer recovery tests, sync contracts, frontend build, translation sorting,
   and the clean-diff gate. Run `python3 tests/upstream-sync.py` directly on Linux
   when changing sync behavior; it needs Bash and Git.
3. Exercise affected browser/API smoke flows. Deployment changes also need the
   installer variants, Debian restore, boot-resilience, and relevant image scans.
   Wait for required checks; an absence of checks is not a pass.
4. Merge the reviewed proposal into this fork and let its image build finish.
   Update installed servers with this fork's safe updater. A direct switch to
   ZoeyVid's image is a separate migration, not this sync process.

## Documentation and current verification

Update this tracked guide when an integration boundary or sync rule changes.
Record user-visible behavior in CHANGELOG and the relevant `docs/` guide. The
local `AGENTS.md` handoff is intentionally ignored and must not be force-added;
durable maintenance rules therefore also live here.

Internal audit reports belong in ignored local storage, outside the published
`docs/` tree. Preserve the fork's `.gitignore` and `.dockerignore` exclusions and
intentional report deletions during upstream merges. Git ignore rules do not
prevent a merge from adding tracked files: review incoming documentation before
publishing a proposal. If upstream edits a report deleted by the fork, stop for
review rather than restoring it automatically. Keep security implementation,
regression tests, reporting policies, and scanner exception files maintained.
Local handoffs and private reports are not available in a fresh clone.

Release notes are user-facing and stay short: one line per change, no commit
hashes or file paths, with the full record kept in CHANGELOG. `.github/release-notes/TEMPLATE.md`
carries the skeleton and the rules; `release.yml` refuses a tag whose notes file
is missing or empty and appends the image-digest sections itself.

The 2026-09-08 tidy extracts the sync workflow into a tested script and the browser
deployment recovery into a dedicated module. Existing dashboard modules and
database migrations retain their paths.

The September 12 integration merges upstream `3d5ac185` through
[PR #16](https://github.com/mangyan1/NPMplus/pull/16), landed on `develop` as
`c891f43f`. Five conflicts were resolved: user routes, frontend manifest and
lockfile, and both CrowdSec nginx configurations. It preserves central Express
error handling, 401/403 semantics, server-side logout revocation, no-store HTML,
CrowdSec telemetry instrumentation, reviewed dependency versions, and nginx
basic-auth bcrypt cost 6. Public CommandError debug payloads were removed by the
security fixes in `8639e5a7`; do not reintroduce them during a later merge.

Upstream Argon2id login passwords and recovery codes are integrated. A conditional
legacy-hash update prevents a stale login from overwriting a password reset.
Token issuance waits out the revocation second rather than issuing future-dated
tokens. Preserve the migration, concurrent recovery-code, immediate-login, and
logout regression tests when updating shared authentication code.

Local validation passed: 118 backend tests, 10 frontend tests, production build,
schema, real-router/browser smoke, 8 Linux sync contracts, and 15 Linux recovery
tests. A disposable container check verified Argon2 password reset, session
revocation, and MFA clearing. PR checks, the candidate image vulnerability scan,
installer variants, and reboot resilience all passed before merging. The
[post-merge upstream sync](https://github.com/mangyan1/NPMplus/actions/runs/34697402798)
succeeded. This records a tested merge, not a guarantee for later upstream revisions.

The September 20 integration merges upstream `a1ac84c8` through
[PR #29](https://github.com/mangyan1/NPMplus/pull/29), landed on `develop` as the
merge commit `bfa66942` (parents `7e6aca60` + the reviewed merge `2dfec1a6`;
regular merge, ancestry preserved). Thirteen upstream commits, 18 conflicts.
It adopts upstream's per-row second-factor model, which is the one change that
could not be declined: see the resolution notes below. The fork's TOTP replay
protection, backup-code single-use, ACL ownership scoping, DB-backed token
challenges, and reviewed dependency versions are all preserved. Local validation:
163 backend tests, 15 frontend tests, `validate-schema`, both biome runs, the
production build, and `tests/security-invariants.mjs`. The three Linux-only python
contracts cannot run on the Windows rig (MSYS path mangling) and were confirmed
environmental by reproducing identical failures on a pristine `origin/develop`
worktree; all three are green on CI. Every PR check passed before merging, and the
post-merge `develop` push is green including `boot-resilience` and the caddy
build-and-scan job.

## Upstream merge resolution notes (September 13)

Upstream rewrote develop again (the previous integration `16116b76` was followed by
`58f8a1b9`, `968d7e07`, and `ec092c26`), which made the scheduled `upstream sync`
run fail closed on conflicts. That failure is the intended stop-for-review
behavior, not a CI regression. The prepared merge on `fix/upstream-sync-20260913`
resolves three files:

- `backend/app.js`: upstream now publishes `payload.error.output` from
  `CommandError` messages. That reintroduces the raw subprocess stdout/stderr leak
  (certbot command lines can carry credentials and paths) that `8639e5a7`
  removed, so the fork's generic-message handler is kept. The auto-merged
  `error-object.json` `output` property was reverted for the same reason: the
  schema must describe what this fork actually returns. The frontend modal
  changes are kept because `err.payload?.error?.output` is simply never set; the
  translated `<T id={err.message}>` fallback renders instead.
- `backend/internal/user.js`: upstream's avatar rework (id-keyed gravatar cache,
  magic-byte image detection, stale-extension cleanup, post-insert avatar patch)
  is adopted, merged with the fork's hardening: the bounded 5s fetch timeout and
  1 MiB bounded body read remain, and `backfillGravatarAvatar` keeps backfilling
  empty avatars on login (now writing id-keyed files). The gravatar contract
  tests assert the id-keyed file names.
- `backend/routes/users.js`: upstream's strict setup whitelist (only `name`,
  `nickname`, `email`, `auth`, forced `roles: ["admin"]`) replaces the fork's
  field-defaulting block, while the fork's setup-mode race guard
  (`setupCreationInProgress`), one-time setup-token verification, token removal
  on completion, and `finally` release are preserved. The tightened
  `post.json` `auth` object schema (password type/secret required when present)
  is accepted; the admin UserModal sends no `auth` on create and the setup
  wizard sends exactly `name`, `nickname`, `email`, `auth`.

Auto-merged without conflicts: `backend/setup.js` now seeds the initial admin via
`internalUser.create` with internal access (the audit entry records user id 1),
`backend/schema/paths/users/post.json`, the seven frontend certbot-error modals,
and `rootfs/usr/local/bin/envs.sh` (the upstream Unraid app-template refusal and
the `UID`/`GID`/`$UID`-env root checks; the fork's compose.yaml sets neither, so
the standard deployment is unaffected).

The installer smoke workflow points its self-check at the file under test via a
`file://` SELF_URL; the production stale-script guard remains enabled. Channel
selection and password-hash rollback compatibility are documented in the
[operations guide](docs/setup-npmplus.md#september-12-develop-upgrade).

## Upstream merge resolution notes (September 20)

The scheduled `upstream sync` run was red because upstream force-pushed `develop`
again after the previous integration (`82a09947`); that is the intended
stop-for-review behavior, not a CI regression. Merging the current upstream tip
through [PR #29](https://github.com/mangyan1/NPMplus/pull/29) restores it. The
reviewed merge on `fix/upstream-sync-20260920` resolves 18 files; the decisions
that matter:

- **Second factors moved to their own rows.** Upstream `7efc56c0` gives each
  factor its own `auth` row under a `type` column (`password`, `totp`,
  `totp_pending`, `backup_code`), and its migration
  `20260919230355_auth_factor_rows.js` clears `meta` to `{}` on every password
  row. The fork's factors lived in `auth.meta`, so keeping our side was not a
  different-but-working option: upstream's migration would have wiped the fields
  those functions read, silently turning 2FA off and locking out the users who
  rely on it. Adopted, with both fork protections re-expressed on the row model:
  - TOTP replay stays atomic. `verifyCode` claims the matched step with an
    id-scoped conditional patch
    (`WHERE id = ? AND (last_used_step IS NULL OR last_used_step < ?)`), so
    concurrent logins cannot reuse a code, and a run whose enrollment row was
    replaced mid-verification has nothing left to claim. `enable` stamps the
    step the enrollment code came from when it promotes `totp_pending` to
    `totp`, and that promotion is itself conditional on the row still being
    pending.
  - Backup codes stay single-use through the row-existence-guarded delete
    (`findById(code.id).delete() === 1`), equivalent to the fork's CAS under
    concurrency.
  - `models/auth.js` drops the now-unused `getPasswordAuthSnapshot` and the
    `metaCast` static (the DB-cast optimistic lock is obsolete under rows) and
    adds `getTotpEnrollment`.
- **`validateAccessLists` takes upstream's argument order.** The body remains the
  fork's, which is stricter than upstream's visibility check: non-admins are
  scoped to their own ACLs via `canAdmin()` (try/catch, as in
  `lib/nginx-privilege.js`), and a missing `access` throws so a future caller
  cannot skip the scoping. This supersedes the
  `validateAccessLists(proxyHost, access)` order recorded for rc.8 — same
  semantics, upstream's order, both call sites in `proxy-host.js` updated.
- **Token challenges stay DB-backed.** Upstream's `a59e3db1` adds an in-memory
  `consumedChallenges` map whose own message concedes that restarts break it.
  The fork removed that map deliberately, so `token.js` is kept and the map is
  not reintroduced.
- **Dependency versions stay fork-side.** `backend/package.json`,
  `frontend/package.json` and both lockfiles are kept: upstream's bumps
  (`6887f082`, `20b56ee8`) are younger than the 7-day `minimumReleaseAge`
  window. Both workspaces still install under `--frozen-lockfile`, and the
  renovate cron ages the bumps in.
- **`access-list.js`** hashing takes upstream's async `bcrypt.hash` at the
  fork's cost 6.

Adopted from upstream without argument: the alpine `3.24.2` bump (`7dac39b6`) in
both Dockerfiles — nginx `release-1.31.6` and aws-lc `v5.9.0` were already the
fork's pins, so nothing was dropped — the uppercase-hex IPv6 binding acceptance
in `envs.sh`, the stricter certificate domain pattern in
`certificate-object.json`, `ubuntu-26.04-arm` in `docker-develop.yml`, and the
`| default: env.AUTH_REQUEST_*_UPSTREAM` fallbacks in `proxy_host.conf`, which
compose with the fork's `_upstream_resolved` handling. Four test files were
adapted to the row model (`mfa`, `totp-replay`, `sqlite-upgrade`). The ACL
ownership test was verified to still bite: with the scoping disabled, the hijack
`PUT` returns 200 instead of 400.

## Upstream merge resolution notes (September 22)

Upstream force-pushed `develop` again after the September 20 integration, so the
scheduled `upstream sync` run fails closed until this merge lands — the intended
stop-for-review behavior. Because upstream's rewrite orphans the September 20
merge from upstream's history, the merge-base regressed to `20b56ee8` and git
re-offers ten commits the fork already carries as `upstream/develop..develop`
noise; patch-id comparison confirms they are identical, and only seven upstream
commits are genuinely new. The reviewed merge on `fix/upstream-sync-20260922`
resolves 20 files; the decisions that matter:

- **Backup-code logic moves into upstream's module.** `9d3fa731` creates
  `backend/internal/backup-codes.js` (generate, count, create, delete, verify)
  and `97849ffb` switches generation to the Crockford Base32 alphabet with
  O/I/L input normalization. `mfa.js` takes upstream's module calls. The
  fork's inline loop was the same delete-on-use logic, so the module loses
  nothing and this also fixes a latent break: the fork's tree referenced
  `generateBackupCodes` with no import or definition anywhere. The
  row-existence-guarded delete (only the request that removes a code counts it
  as used) survives inside `verify`.
- **TOTP reuse stays DB-level.** `68fce1e9` blocks enrollment-code replay with
  an in-memory `usedSteps` map. Declined: the fork's `enable` already claims the
  enrollment step with a conditional patch on `npmplus_totp_last_used_step`, and
  `verifyCode` claims login steps the same way — both survive restarts, which
  upstream's map does not (its own commit message concedes this for the MFA
  variant).
- **Token challenges stay session-backed.** The September 20 decision stands:
  upstream's `consumedChallenges` map is not reintroduced.
- **Everything else fork-side stays.** bcrypt cost 6 in `access-list.js`, the
  `canAdmin` try/catch ownership scoping in `proxy-host-access-list.js`
  (upstream's `visibility !== "all"` variant is the same protection in the
  same place), the strict `address`/`forward_host`/domain patterns in
  `common.json` and the host schemas, the secret-file compose envs, the
  empty `APPSEC_URL` with the fail-closed comment in
  `rootfs/etc/crowdsec.conf.example`, the fork README, and the reviewed
  dependency versions in both manifests and both lockfiles — upstream
  `643cb6a4` is Sep 15, inside the 7-day `minimumReleaseAge` window, so the
  renovate cron ages it in.

Adopted from upstream without argument: the error-class cleanup
(`8a8013ac`/`1338f918`: the unused `previous` parameter is dropped everywhere,
`AuthError` moves 400 → 401, `PermissionError` for expired/invalid tokens in
`models/token.js` and `lib/access.js`, call sites in `nginx.js`, `setting.js`,
`nginx/certificates.js` simplified), the `app.js` trust-proxy change
(`app.set("trust proxy", 1)` replaces the full trust plus the
`x-real-ip`→`x-forwarded-for` rewrite, and the now-redundant limiter
`validate` override is dropped), the login-form `resetForm` on TOTP error
(`97849ffb`), the schema `maxLength: 255` additions
(`f66dc0b7`), and the openresty patch-hash bump in the Dockerfile.

The 401 `AuthError` forced one further port: the fork's frontend logs out on
any 401 (`base.js` `processResponse`), so a login attempt that 401s now
clears the session and reloads the page instead of showing the form error.
Upstream pairs the 401 with `PermissionError` on every user-attempted
rejection, and `token.js` now takes that split: wrong password, invalid
TOTP (combined login and `/tokens/totp`), OIDC identity failures, disabled
password login, and the setup-wizard refusals are `PermissionError` (403,
rendered as a form error), while dead challenge tokens and consumed sessions
stay `AuthError` (401, where clearing the session is the intended recovery).
The i18n mapping is unaffected: `PermissionError` carries `messageI18n` in
the adopted `error.js`. The browser smoke caught this only because the
replay check waits for the visible alert — the raw-API tests alone missed
it.

The backend assertions move to the 403 semantics (wrong-password and
setup-token refusals in `api.test.js`, `auth-rate-limits.test.js`,
`initial-setup.test.js`), while the invalid-session-cookie and dead-session
replay checks stay 401; the same split applies to the docker smoke
(`security-regressions.mjs`, `security-ui.mjs`), whose three invalid-code
checks became 403 and whose challenge/logged-out replay checks stay 401.
The PUT-without-current-password refusal remains a 400 `ValidationError`.
Local validation: 163 backend tests, 15 frontend tests, `validate-schema`,
`tests/security-invariants.mjs`, `pnpm vite build`, biome clean on the edited
files, and the full `docker-security.mjs` integration (two disposable
containers: API privilege/replay checks, modal interactions, the CrowdSec
dashboard harness, fresh first-admin setup with MFA enrollment and
backup-code acknowledgement, visible replay rejection, and proxy creation)
against an image built from this branch. The only local biome complaints are
CRLF work-tree phantoms in untouched files (`sqlite-upgrade`/`totp-replay`
tests, the CrowdSec dashboard and the login page), all LF in the index. The
Linux-only python contracts remain unrunnable on the Windows rig
(environmental, as recorded for September 20).

## Ancestry repair (September 22, after the September 22 merge)

The September 22 reconciliation reached `develop` as PR #31 but its merge
commit `94e1fd4f` was a regular single-parent commit: during preparation the
conflicted merge commit was redone after a `git reset --soft HEAD^`, and a
plain `git commit` does not restore the second parent. Upstream's tip
(`1338f918`) was therefore content-merged but never an ancestor, and GitHub's
banner kept reporting the fork 17 behind. The repair merge `f1fa57ff` on
`develop` uses `-s ours`: no tree change (every upstream change was already
reconciled, tested, and container-smoked in `94e1fd4f` and `364f0c00`), it
only records the ancestry, so the banner clears and the next sync diffs
against a real merge-base instead of re-offering ten rebased duplicates.
When redoing a conflicted merge commit, redo it as a merge (`git checkout -m`
or `git merge` again), never a plain `git commit` after `--soft`.

## Upstream merge resolution notes (September 22, second sync)

Upstream force-pushed again and added eight genuinely new commits on top of
rebased duplicates of everything already carried (patch-id comparison again;
merge-base still regressed to `20b56ee8`). Resolution by file:

- `backend/internal/token.js`, `backend/internal/totp.js`: ours. Upstream's
  new "claim the challenge before checking the code, release it on failure"
  reorder builds on their in-memory `consumedChallenges`/`usedSteps` Maps and
  is needed only because those are non-atomic and restart-volatile. The fork's
  DB-level claims (`assertTokenSession`/`consumeChallengeSession` and the
  conditional `npmplus_totp_last_used_step` patch) already make the same race
  impossible atomically, and verify-then-claim keeps the friendlier behavior
  (a mistyped code does not burn the challenge; a replayed one still fails).
- `backend/routes/{tokens,oidc,users}.js` and certificates download limiter:
  adopted upstream's removal of `validate: { trustProxy: false }`. The
  suppression exists only to silence `ERR_ERL_PERMISSIVE_TRUST_PROXY`, which
  fires only when `trust proxy === true`; since the sync adopted
  `app.set("trust proxy", 1)` the check can never fire, and removing the
  suppression restores fail-loud behavior if someone ever sets it back to
  `true`.
- `backend/routes/nginx/certificates.js`: ours. The fork's multer limits
  (`files: 2, fields: 0, parts: 2, fieldNameSize: 64`) already exceed
  upstream's new `fields: 0`.
- `Dockerfile`: ours + upstream's deltas. The fork pins pip/certbot/luarocks
  versions and instruments the crowdsec bouncer
  (`instrument-crowdsec-telemetry.py`) in this file; upstream renamed
  `RCP_VER` to `ORP_VER`, swapped nginx patch 2 for PR 1756, and added
  openresty patches 8 (resolver_hosts), 9 (upstream_pipelining), and 10
  (reuseport_close_unused_fds, applied with `-C1`).
- `rootfs/usr/local/nginx/conf/nginx.conf`: auto-merged to upstream's new
  `resolver local=on hosts=on ipv6=on` (backed by the new resolver_hosts
  patch) and the reworked quoted `alog` format.
- `rootfs/etc/dinit.d/goaccess`: upstream's new log-format fields (which must
  track the nginx `alog` change) plus the fork's `--external-assets`, which
  upstream never had and which keeps the goaccess page loadable under the
  fork's strict CSP.
- `rootfs/etc/crowdsec.conf.example`: ours (fail-closed empty `APPSEC_URL`).
- Dependencies: upstream's bump set split by maturity. Taken: `multer 2.4.0`,
  `react-router 8.4.0`. Held back as younger than the 7-day
  `minimumReleaseAge` window (renovate will age them in): `@biomejs/biome
  2.5.14`, `undici 8.11.0` (published the day of the merge),
  `@apidevtools/json-schema-ref-parser 16.0.3`,
  `@apidevtools/swagger-parser 13.1.0`, `@tabler/icons-react 3.48.0`,
  `@tanstack/react-query 5.103.2`, `markdown-to-jsx 9.10.3`, and
  `react-intl 12.1.2` (a two-major jump, kept at 10.1.26; the bundled
  `intl-messageformat 12.1.2` is also inside the window). Lockfiles were
  regenerated with `pnpm install --lockfile-only`, which enforces the policy;
  `minimumReleaseAgeExcludePrune` then dropped the now-mature
  `multer@2.3.0`/`react-router@8.3.1` excludes by itself.
- Frontend locale loading: combined, with a fork-specific adjustment.
  Upstream's RTL support (`isRTLLocale`, dynamic `tabler.rtl.min.css`,
  `dir=rtl` document handling, Persian (`fa`) and Turkish (`tr`)
  translations) was adopted on top of the fork's
  `installDeploymentRecovery()` in `main.jsx`. The RTL code only uses
  `createIntl`/`RawIntlProvider`, so it stays compatible with the held-back
  react-intl 10. Upstream makes the tabler stylesheet itself conditional
  (dynamic import of either `tabler.min.css` or `tabler.rtl.min.css`);
  the fork cannot copy that shape because the fork's `vite.config.js`
  `ui-vendor` code-splitting group matches every `@tabler` module, so both
  dynamically imported stylesheets collapse into the single always-loaded
  `ui-vendor` css asset and the RTL-flipped rules apply to LTR pages (this
  broke the responsive smoke checks: dialogs measured 12px wider than their
  viewport). Instead, `main.jsx` keeps the LTR `tabler.min.css` as a static
  import before `App.css` (identical cascade and chunk to before the merge),
  and only RTL locales dynamically import `tabler.rtl.min.css` before the
  first render; `vite.config.js` excludes `tabler.rtl.min.css` from the
  `ui-vendor` group so it is emitted as its own asset and can never be
  concatenated into the always-loaded sheet.
- `.github/workflows/dependency-updates.yml`: upstream's
  `resolver_conf_parsing-update` job became `openresty-patches-update`
  updating all four ORP patch hashes; kept with the file.

No schema, access-list, proxy-host, compose, or token/totp behavior changed:
those conflict regions were resolved with the fork's versions, which are
already stricter than upstream's state.

## Upstream merge resolution notes (September 22, third push)

Upstream's same-day "further simplify locale code" pass (through
`a2b765f8`) was adopted nearly wholesale: `changeLocale` now persists the
choice and reloads instead of live-swapping a cached `intl` (dropping
`createIntlCache`, `loadMessages`, and `applyDocumentLocale`),
`formatDateTime` reads the module-level `currentLocale` internally so
callers stop threading a locale argument, the tabler stylesheet selection
moved to a top-level `await` keyed on `document.dir` (set synchronously at
`src/locale` module init, so it is readable before the awaits), and
`context/LocaleContext.jsx` plus `hooks/useTheme.js` are gone with
`ThemeContext` providing `useThemeState`. Two adjustments were required:

- `api/backend/base.js` keeps the fork's 401 handling: the 401 branch runs
  before `response.json()` so a proxy's HTML error page cannot crash the
  parse, logout still calls `deleteToken()` so a stale token cannot poison
  the next login, `error.status` survives, and the helpers tolerate a null
  `params` and a bare `AbortSignal`. Upstream's pass removed those
  capabilities from its own copy; no fork call site passes `headers` or
  bare signals, but the 401 hardening is fork-documented behavior.
- The fork-only CrowdSec pages kept their `crowdsec-decision` rendering
  (gavel icon, `Decision #<id>`, the i18n'd unknown-type fallback) and were
  moved onto the locale-free `formatDateTime(value)` signature; upstream
  deleted the `useLocaleState` hook they had been using.

`main.jsx` adopts the top-level `await` shape with `installDeploymentRecovery()`
called before the stylesheet awaits, so the boot guard installs even when a
broken deploy 404s the chunks it awaits.

## Upstream merge resolution notes (September 26)

The September 26 reconciliation on `fix/upstream-sync-20260926` merges
upstream `a4a29e09` (merge-base `03688155`, the 71-commit gap) into the
fork's develop state after PRs #35–#39 landed. The dominant upstream change
is the move from row `meta` to dedicated `npmplus_*` columns
(`meta_to_columns`: nginx online/err, directory, mTLS verify, and the
certificate dns-provider fields), together with a global `jsonReplacer` in
`helpers.js` — wired with `app.set("json replacer", …)` — that blanks
`password` and drops `certificate`, `certificate_key`, and the dns-provider
credentials from every response. That replacer supersedes the fork's old
per-site meta masking for those fields, so the merge adopts upstream's
shapes. Two fork behaviors ride on the new model:

- The forward-destination reachability probe (`configureWithReachability`)
  survives as the only remaining meta writer: it runs `internalNginx.configure`
  — which now persists `npmplus_nginx_online`/`npmplus_nginx_err` itself —
  then patches only `reach_ok`/`reach_err` into meta. `proxy_host`'s
  `$parseDatabaseJson` no longer destructures `meta` out (upstream's version
  stripped it), so the probe state reaches the API; the frontend sorts
  enabled → offline → unreachable → online and passes
  `npmplus_nginx_online`/`meta.reach_ok` separately.
- The access-list row masking (`maskItems`/`maskAccessListItems`, lodash
  `_.omit` plus blanked item passwords) is kept, and `lodash` returns to the
  backend manifest for it. Upstream's recursive replacer may now blank the
  nested item passwords too; per this file's replacement rule, any redundancy
  sweep happens later in a normal reviewable commit — never inside the merge.

The permission model is a true MERGE-BOTH: upstream's sync `canAdmin()` and
`canUser(id)` (both throwing, ids must be positive) and async `can()` are
adopted, while the fork-only crowdsec routes gate through a local
`requireAdmin(res)` helper because their handlers are not per-user scoped.
Host CRUD takes upstream's `savedRow`/`try`/`finally` shape with the fork's
`assertPrivilegedNginxFields`, `validateIncomingPort`, mTLS, and SSL/HSTS
cleanup intact; `user.js` takes upstream's email/avatar handling and keeps
the fork's bounded gravatar fetch. `token.js` keeps the fork's session-token
architecture. Dependency aging held: `@tabler/core` 1.6.0 and `vite` 8.3.1
failed the `minimumReleaseAge` window and stay at 1.5.1/8.3.0 (both
lockfiles regenerated under the policy). Upstream's ECH key rotation is
adopted (rootfs hooks, `ECH_ROTATION_INTERVAL`, the cloudflare example);
the README section keeps the 1300-word release-discipline budget and the
full guide lives in `docs/ech.md`. The caddy build keeps the fork's source
build and CVE pin matrix, `npmplus.conf` keeps the goaccess CSP/no-cache
headers, and upstream's goaccess dinit flag reorder landed.

Test fixtures and smokes track the new contract per this file's rules:
`certificate-dns.test.js` moved its fixture to the `npmplus_*` columns,
`sqlite-upgrade.test.js` seeds the legacy proxy row through raw knex with
the columns the pre-replay schema actually had and asserts survival at the
field level, and the live smokes (`security-regressions.mjs`,
`rc5-features.mjs`) read `npmplus_nginx_online` plus `meta.reach_ok`. The
security-regressions assertions were updated because the response shape
changed upstream, not to loosen a check: the container smoke caught the
first miss against the real image.

Local validation: 163 backend and 15 frontend tests, `validate-schema`,
biome on both LF-normalized trees, the vite build,
`tests/security-invariants.mjs`, frozen lockfiles, the 45-check
in-process backend smoke, and the full disposable-container smoke
(security-regressions, modal-ui, ui-driver, and browser-driven
security-ui against the image built from this branch). The Linux-only
python contracts (installer-recovery, heal-migration, upstream-sync) and
`sort-locale.sh` (needs jq) reproduce identically on a pristine fork-HEAD
worktree on this rig and stay green on CI.

## Post-merge review (September 26)

A three-reviewer pass over the merged tree landed two fix commits on develop
(recorded in the changelog): the response-layer user masking restored as
model `$formatJson` hooks, and error-preservation hardening across the host
CRUD paths. Three items are recorded here so a future sync cannot silently
drop or misread them:

- **SEC-002, accepted as upstream shape.** The production error handler in
  `app.js` honors `err.expose` (http-errors convention) in addition to the
  fork's `err.public`-only rule. Only body-parser and multer set `expose` in
  this tree, both already user-facing, so the widening is benign. It stays
  because upstream relies on it; if a future dependency classifies an
  internal error with `expose: true`, tighten the handler then, with a test.
- **H-6, documented rather than fixed.** `meta_to_columns`
  (`20260926160524`) interleaves `alterTable` with per-row updates whose
  `JSON.parse` can throw on corrupt meta. On the MySQL family, DDL commits
  implicitly, so a mid-loop failure leaves the columns added but the
  migration unrecorded — and the 1s startup retry re-runs the alter and
  dies on duplicate columns (MySQL has no `ADD COLUMN IF NOT EXISTS`).
  SQLite, the tested default, is unaffected, and Postgres DDL is
  transactional. Upstream itself declares MariaDB/MySQL unsupported — the
  boot-time `logger.warn` in `config.js` calls it not recommended with no
  advantage over SQLite — so this is a known edge on an unsupported path,
  not a supported-config bug. Restructuring (validate-before-alter, or
  split DDL/DML migrations) would only serve that unsupported path; do it
  if the support stance ever changes, never inside a sync.
- **The certificate renew site is the one exception to the hands-off
  restriction above.** Converting its audit write to the shared
  `finalize()` shape was explicitly in the approved error-preservation
  scope; the DNS-01 pipeline and its `certificate-dns.test.js` pins are
  untouched and green. This is a deliberate, owner-approved exception, not
  a precedent for restructuring the file.

## Upstream merge resolution notes (October 2)

The later reconciliation through `668b1b74` records upstream's React Query
5.104.1 update with a normal merge while retaining the mature 5.103.2 pin. React
Query and query-core 5.104.1 were published on October 2 and do not yet meet the
seven-day quarantine. The fork's semantic type-check gate and typed interfaces
remain intact; neither the package manifest nor lockfile changes in this merge.

The reconciliation through `e0acff4a` preserves upstream ancestry with a regular
merge. The remaining upstream changes are dependency and build-tool updates.
AWS-LC 5.11.0 and the digest-pinned Dockerfile frontend 1.27.1 are adopted.

Both package manifests retain fork attribution, test commands, Playwright, and
the backend's lodash dependency. The Caddy Dockerfile retains the source build,
patched Go modules, non-root runtime, validation, and health check; only its
Dockerfile frontend changes.

Registry publication times and frozen installs enforce the seven-day policy.
Adopted mature versions include schema-ref-parser 16.0.3, swagger-parser 13.1.0,
undici 8.11.2, Biome 2.5.14, Tabler core 1.6.0/icons 3.48.0, React Query 5.103.2,
markdown-to-jsx 9.10.3, react-intl 12.1.3, and Vite 8.3.1. Upstream's newer
LiquidJS, mysql2, pg, Biome, Tabler core, React Query, and Vite releases stay
deferred until they meet the policy. Both lockfiles are regenerated under it.

The image security gate additionally requires patched brace-expansion 5.0.11,
fast-uri 3.1.7, and urllib3 2.8.0. Backend overrides constrain only vulnerable
version ranges; urllib3 is pinned alongside the existing pip/Certbot versions.
Runtime DNS-plugin installation stays intact. A fresh image build refreshes
Alpine's PCRE2 and Python packages. Latest stable pip 26.2.1 still vendors
urllib3 2.7.0; two package/version-scoped exceptions in `.trivy/npmplus.yaml`
accept that packaging-tool risk until October 4. The patched installed urllib3
remains scanned, suppressed findings remain in reports, and existing exception
expiries are unchanged. No bundled pip module is rewritten.

The Caddy source replacement argument now includes `@$CADDY_VERSION` as well
as the local source path. Without it, xcaddy's plugin request selects the newest
Caddy release and conflicts with the separately requested pinned version.

## Pre-expiry auxiliary image adoption (2026-10-02)

Installer v1.62 selects fork-maintained CrowdSec 1.8.1 and Anubis 1.27.0 builds.
Immutable source/base pins, native AMD64 and ARM64 tests, a scan without exceptions
at MEDIUM/HIGH/CRITICAL, and exact tested-image promotion precede publication.
The fork now owns their dependency updates and upstream release compatibility.

CrowdSec keeps the official entrypoint, staged data, native RE2, static SQLite,
all notification plugins, LAPI, AppSec, CAPI and firewall-bouncer integration.
The maintained pgx/v5 stdlib driver replaces the end-of-life pgx/v4 protocol
through two imports. Malformed-field and real PostgreSQL concurrency tests pin
that change. A dependency guard excludes deprecated OpenPGP from all commands;
its unclassified module advisory remains in raw reports without suppression.

Anubis retains its non-root runtime and challenge/honeypot behavior. The installer
reads validated upstream release/source metadata from the digest-pinned image and
fetches the policy by its exact source commit, preserving catch-all choices.
A negative-verified recovery test rejects arbitrary policy references.

Daily and release enforcement targets the auxiliary images actually selected by
the installer, without the historical CrowdSec/Anubis exception files. Daily
upstream comparison artifacts retain all original findings, and a newer stable
Anubis release fails the compatibility check until a rebuilt image is available.
Existing upstream exception dates remain October 4; they are historical records,
not permission to suppress deployed-image findings. NPMplus packaging exceptions
also keep that expiry. Runtime Certbot DNS plugins and pinned pip remain intact.
No RC tag is moved and no release is created by this installer change.

## CrowdSec v1.8.3 rebuild and automated version check (2026-12-22)

Issue 141 reported the bundled CrowdSec image outdated at v1.8.1. The security
image now rebuilds CrowdSec v1.8.3 at its immutable release commit on the
golang 1.27.5-alpine3.24 builder. The upstream go directive (1.27.3) is a floor, not a target: 1.27.5 carries the patched stdlib for the CVE-2026-97044..97054 series that a 1.27.3 toolchain still ships.
The v1.8.1-era PostgreSQL driver patch is retired: v1.8.3 ships the maintained
pgx/v5 standard-library driver natively, so the end-of-life pgproto3/v2
protocol no longer enters the build. The malformed-field parser regression and
the real-PostgreSQL concurrency test are retained unchanged.

The CVE floors are retained and the grpc and kin-openapi floors follow the
v1.8.3 graph at v1.85.0 and v0.153.0, each at the maximum of floor and
upstream requirement. Digest pinning, the no-exceptions candidate scan,
rollback by merge revert, and the installer's floating crowdsec channel are
unchanged.

A daily version-check workflow resolves the latest stable CrowdSec release,
fails closed on pre-release tags and non-forward candidates, and opens a pull
request carrying the mechanical pin bump. Dependency-floor re-evaluation,
builder jumps and documentation updates stay human-reviewed before merge; the
generated pull request never merges itself.

## AppSec boundary reversal (2026-12-24)

The frontend engine's WAF boundary is reversed. CrowdSec AppSec was previously
OFF by default (opt-in via the setup prompt); it is now ON by default, rigid,
with zero operator edits. The canonical acquisition set stays
crowdsecurity/appsec-default and npmplus/crs-observe, written identically by
the fresh-install writer and every guarded-merge branch. The change is append-with-guards, not replace:
appsec-default stays, and any
operator-customized acquisition list is still rejected for manual review, never
overwritten. APPSEC_DROP_UNREADABLE_BODY now ships true (fail-closed on
malformed request bodies), matching rootfs/etc/crowdsec.conf.example. The
behavioral contract cases live in tests/installer-recovery.py.

Owner decisions, round 1 (2026-12-24):
1. Rigid-by-default direction.
2. MFA stays optional - not mandatory.
3. Focus = frontend engine; app-layer auth out of scope.
4. WAF is in (the owner serves websites and wants WAF coverage).
5. Anubis removed only after everything is wired and working in production.
6. No honeypot; its loss (including the ban bridge) is accepted.
7. Both install paths; zero-downtime in-place upgrade is primary.
8. Many-vs-one: upstream-maintained mechanisms preferred.

Owner decisions, round 2 (2026-12-24):
9. Per-host challenge on upgrade: detect active hosts, apply automatically,
   skip API-only hosts, per-host on/off toggle like the proxy-host toggles.
10. Production = LAN-local, old version (pre-red-CI-fix), not yet upgraded.
11. Challenge-on-admin resolved L3: challenge ON for admin HTML, /api exempt,
    documented caveats plus owner escape hatches.
12. Gate criteria resolved: six binary items, 14-day window, LAN-proof
    good-bot rig.

Owner decisions, round 3 (2026-12-24):
13. Bot-challenge deferred to Phase 2. crowdsecurity/appsec-bot-challenge is a
    hub collection (bundles appsec-configs + scenarios + parsers), not an
    appsec-config; listing it under appsec_configs is a CrowdSec fatal ("no
    appsec-config found") unless `cscli collections install` provides it first,
    and the Phase 1 installer does not. Anubis keeps providing bot checking
    (proof-of-work) meanwhile. Phase 2 proves the collection-install mechanism
    on the eval VM before this becomes a default.

Anubis retirement gate (decisions 5 and 12): Anubis is removed only once all
systems are wired and working in production, then removed and deployed. The
gate is six binary items, each with a named evidence artifact; anything
ambiguous leaves the gate open. (1) Upgrade stability: healthchecks green every
day of the window, zero crash loops, every proxied site confirmed working.
(2) Zero unexplained false judgements: every decision, alert and challenge
rejection triaged; the unexplained count must be 0. (3) Owner access clean:
zero repeat-challenge loops on the owner's browsers and admin tooling. (4)
Canary clean: zero bouncer connection-refused events. (5) Good-bot passage:
the Phase 2 LAN rig proofs with the cscli appsec-configs match-bot output
archived. (6) WAF review: CRS stayed out-of-band during the window; its alerts
reviewed; any promotion is deliberate. The window is 14 days. All six pass with
evidence and the gate closes only on an explicit owner GO. Losses stated
explicitly: honeypot, the 7-day auto-ban and the ban bridge (accepted).
