# AGENTS.md — NPMplus fork (local progress log)

> Local-only (gitignored, never committed). Context-loss resume log for
> `mangyan1/NPMplus`, a security-maintained fork of `ZoeyVid/NPMplus`.
> Fork policy lives in `FORK.md`; this file tracks working state + next steps.

## Current state
- Branch `fix/crowdsec-dashboard-qa-remediation` — 6 conventional commits on
  top of `7a8a82f4` (post PR #133 merge base). **Not pushed yet** (owner gate:
  push only after the VM simulation is green).
- `develop` last synced via PR #133 (upstream 8540c44d merged 2026-12-21).
- Working tree: clean.
- CI: GitHub Actions was scheduler-BLOCKED earlier (support ticket filed);
  re-check PR CI behavior at push time.

## This session (2026-12-21): CrowdSec dashboard QA remediation
QA'd the CrowdSec dashboard on the VM eval stack (192.168.1.179:81,
owner-prepared compose at `/home/npmplus/npmplus-eval/compose.yaml`,
VM user `npmplus`). All findings fixed in 6 commits `14bdc4fa..168ee481`:
1. `14bdc4fa` fix(crowdsec): manual-ban reason join (alerts→decisions,
   best-effort), search covers reason, captcha gate + `/captcha-status` (API).
2. `b3696d57` fix(crowdsec): reason column in bans table, success toasts on
   ban/unban, captcha option disabled+explained until available (fail closed).
3. `cf030c06` fix(crowdsec): `WINDOW_OPTIONS`/`clampWindowHours` — no more
   "Past NaN hours"; options single-sourced; tests.
4. `7735d573` fix(a11y): dialog `aria-labelledby` (useId, stack-safe), named
   theme/language buttons, `/crowdsec` document title.
5. `0784c2ea` fix(i18n): not-wired messages name the key file + guide;
   attackers.scanned / notifications.blocked clarified; 6 new keys.
6. `168ee481` docs: ADVANCED.md gains the two compose key-registration steps
   (UI bouncer `npmplus-ui` + UI machine) + captcha note; compose.yaml
   cross-references. Key paths verified: host `/opt/npmplus/crowdsec/` =
   container `/data/crowdsec/`.

### Gates (local, 2026-12-21)
- Backend: `node --check` clean; contract suite **24/24** (3 new: reason join
  x2, captcha gating). Full backend suite pending `pnpm install` (running).
- Frontend: full test suite **26/26** (2 new: window clamp, label coverage).
  Typecheck/build pending install completion.
- `en.json` validated as JSON after scripted edits (6 inserted, 4 updated).

## Next steps
1. ~~VM fresh-install simulation~~ **DONE 2026-12-21 (green)**: wiped +
   redeployed the eval stack, wired keys via the new ADVANCED.md steps
   verbatim, hot-fixed backend + frontend dist, verified all 11 findings
   end-to-end in the browser (reason join incl. search, toasts, captcha
   disabled + help, window clamp, a11y names, page title). One extra finding
   → refactoring list (`DeleteConfirmModal` ignores `confirmLabel`; unban
   confirm reads "Delete"). List: `D:\npmplus-dashboard-eval\refactoring-list.md`.
2. **PR #134** (mangyan1/NPMplus, base develop) — pushed 247a56cc (6 commits,
   biome fixes squashed in). NOTE: `gh` in this dir resolves to UPSTREAM —
   always pass `-R mangyan1/NPMplus`. CI unblocked (scheduler issue resolved):
   lint-and-format failed first run (fixed: joined line + `_req`), re-running.
   Merge myself once CI green (standing order).
3. After merge: release flow per FORK.md (develop image build), then visual
   eval refresh + functional verification on the merged build.
4. ~~Dependency vulns~~ **DONE 2026-12-22 (PR #135 merged 291cb307)**: security
   dep bumps — minimatch to 11.0.13 (frontend override floor; CVE-2026-140006 +
   CVE-2026-140008) and mysql2 to 3.25.0 (backend direct; CVE-2026-139877, which
   surfaced via the build-pr Trivy image scan, not Dependabot). Both minimatch
   alerts now fixed; 0 open. Quarantine-respecting picks: minimatch 11.0.13 =
   latest mature (aligns front+back); mysql2 3.25.0 = minimal fix (3.27.0 still
   ~6h inside the 7-day window). Full CI green; merge-commit convention like #134.

### Windows-only — environmental, pass on Linux CI (NOT defects)
- CRS tests (Unix-domain sockets) · `installer-recovery.py` (bash/tar/flock/
  `/dev/tcp`) · `safe-update-recovery.py` (`fcntl`) · `biome ci` format
  (autocrlf CRLF; repo stores LF) · `sort-locale.sh` (`jq` not installed).

## Standing rules for this repo
- Never edit `tests/security-invariants.mjs` to force a pass.
- 7-day dependency quarantine; renovate ages bumps in (FORK.md).
- Keep fork ES512 + better-sqlite3 (don't regress to upstream HS512).
- CRLF working tree: edit via Python `open(..., newline='')` with `count==1`
  anchors (the `patch` tool's `\n` anchors fail); never hardcode secrets in
  anchors.
- Security reports are local-only (gitignored: `security_*_report.md`,
  `.local-security-reports/`).