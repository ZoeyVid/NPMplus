# Merging upstream translations

NPMplus is a fork of [Nginx Proxy Manager](https://github.com/NginxProxyManager/nginx-proxy-manager). Upstream keeps its translations in another place and format, so `git merge` cannot apply them here. `merge-upstream.sh` converts them and merges them into `frontend/translations`. All paths below are relative to `frontend/translations`, the scripts can be run from any directory in the repository.

## Differences to upstream

| | Upstream | NPMplus |
|---|---|---|
| UI strings | `frontend/src/locale/src/<code>.json` | `frontend/translations/ui/<code>.json` |
| Simplified Chinese | `zh` | `zh-cn` |
| European Portuguese | `pt` | `pt-pt` |
| Format | `"key": { "defaultMessage": "text" }` | `"key": "text"`, tabs, keys sorted with `sort-locale.sh` |
| Help docs | `frontend/src/locale/src/HelpDoc/<code>/*.md` and `index.ts` | not used |
| Language list | `"locale-<code>-<REGION>": { "defaultMessage": "<name>" }` | `"<code>": { "flag": "<region>", "name": "<native name>" }` |
| Right to left | `rtlLocales` in `IntlProvider.tsx` | `"rtl": true` in `lang-list.json`, these languages are hidden in the language picker for now |
| Registration | imports in `IntlProvider.tsx` | automatic |

Renamed keys:

| Upstream | NPMplus |
|---|---|
| `2fa.title` | `mfa.title` |
| `2fa.backup-*`, `2fa.regenerate*` | `mfa.backup-*`, `mfa.regenerate*` |
| `2fa.*` | `totp.*` |
| `login.2fa-*` | `login.totp-*` |
| `user.two-factor` | `user.mfa` |
| `lets-encrypt*` | `acme*` |

Replaced text, in every language:

| Upstream | NPMplus |
|---|---|
| `Nginx Proxy Manager`, `NPM` | `NPMplus` |
| `Let's Encrypt` | `ACME` |
| `SSL/TLS`, `TLS/SSL`, `SSL` | `TLS` |
| `SSL` in `domains.force-ssl` | `HTTPS` |

Some English texts are reworded in NPMplus, for example "Two-Factor Authentication" is "TOTP" or "MFA". These cannot be converted automatically, the script prints them instead.

NPMplus uses lego instead of Certbot, so `certificates.dns.warning`, `certificates.dns.credentials`, `certificates.dns.credentials-note`, `certificates.dns.credentials-warning` and `certificates.dns.propagation-seconds-note` have another meaning than upstream. Always translate them from `ui/en.json` and never take over the upstream text.

## Usage

```sh
LLMs/merge-upstream.sh [old-ref] [new-ref]
```

- `new-ref`: the upstream commit to merge, default `upstream/v2`
- `old-ref`: the upstream commit merged last time, default `git merge-base HEAD <new-ref>`

The script needs a remote with upstream, for example `git remote add upstream https://github.com/NginxProxyManager/nginx-proxy-manager.git`.

It only looks at what upstream changed between `old-ref` and `new-ref`, for every language. UI keys are converted (key, text) and compared with the old upstream value. A key is taken over if NPMplus has no value, still has the old upstream value or already has the new one. For other languages than `en` the English text in `ui/en.json` must also match the converted upstream English text, so `en` is processed first.

Everything else is printed:

| Message | Meaning | What to do |
|---|---|---|
| `missing in or reworded by en.json, translate manually: <text>` | The key is missing in `ui/en.json` or NPMplus uses another English text | Translate the text from `ui/en.json`, the upstream text helps as a reference |
| `changed by NPMplus and upstream, merge manually: <text>` | NPMplus changed the text and upstream too, the NPMplus text was kept | Compare both and keep the better one |
| `removed upstream` | Upstream deleted the key | Delete it if NPMplus does not use it anymore |
| `New language: <code>` | Upstream has a language NPMplus does not have | See [New upstream languages](#new-upstream-languages) |

## Updated upstream translations

1. `git fetch upstream`
2. `git merge upstream/v2`. If upstream changed translations, git reports conflicts for `frontend/src/locale/src`, because these files do not exist in NPMplus anymore.
3. Run `LLMs/merge-upstream.sh` before committing the merge. While the merge is not committed, the default `old-ref` is still the upstream commit merged last time. If the merge is already committed, pass it yourself, for example `LLMs/merge-upstream.sh "$(git merge-base HEAD^1 HEAD^2)"` if `HEAD` is the merge commit.
4. Handle the printed messages.
5. Remove the upstream files again: `git rm -r :/frontend/src/locale/src`
6. Check the result with `check-locale.sh`

## New upstream languages

The script handles a new upstream language like an update with an empty old version. It:

- creates `ui/<code>.json` from the upstream file, without the keys NPMplus rewords (they are printed)
- adds `<code>` to `lang-list.json`: `flag` is the region of the upstream key `locale-<code>-<REGION>` (or `locale-<code>` if `<code>` already contains the region, for example `pt-br`) in lowercase, `name` is its `defaultMessage` and `rtl` is set if upstream lists the language in `rtlLocales`

Check by hand:

- `name` in `lang-list.json` must be the native name, upstream sometimes uses the English one (for example `German`)
- `flag` in `lang-list.json`
- translate the printed keys and the keys only NPMplus has, `check-locale.sh <code>` lists them
- translated product names are not replaced, for example `Bainisteoir Proxy Nginx` or `Nginx 代理管理器`
- grammar around replaced names, for example `du NPMplus` instead of `de NPMplus` in French

## Limits

- Only the patterns listed above are replaced.
- Keys that NPMplus adds itself are never touched.
