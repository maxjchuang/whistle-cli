# Release Checklist

Practical checklist for publishing `whistle-cli` to npm. It covers the happy
path plus the failure modes that actually bite (staged publishing, the "202
looks like success" trap, and zombie versions).

See also: `docs/release-workflow.md` for the commands and exit codes.

---

## 0. Prerequisites

- [ ] On `main`, working tree clean (`git status`)
- [ ] Logged in to the **public** registry — this is not the default here, since
      `~/.npmrc` points at an internal mirror:

      npm whoami --registry https://registry.npmjs.org

- [ ] Confirmed you can publish (you must be a package owner):

      npm owner ls whistle-cli --registry https://registry.npmjs.org

- [ ] npm ≥ 11 available if you may need staged-publish commands
      (`npm stage list/approve/reject`). Older npm cannot manage staged versions:

      npx --yes npm@11 --version

## 1. Choose the version number

- [ ] Check the version is **actually free** on the public registry:

      npm view whistle-cli@<version> version --registry https://registry.npmjs.org

      Expect `E404`. If it returns a version, pick a different number.

> **A version number can be burned without ever going live.** A staged-but-never-
> approved publish permanently consumes that version, and it may not show up in
> `npm view` or in `npm stage list`. See §5.

## 2. Bump and commit

- [ ] `version` bumped in **both** `package.json` and `package-lock.json`
      (the lockfile has it in two places: root and `packages[""]`)
- [ ] Commit as `chore(release): <version>`
- [ ] Push to `main`

## 3. Verify before publishing

- [ ] `npm run build`
- [ ] `npm run lint`
- [ ] `npm test` — all tests pass
- [ ] `npm run release:verify`
- [ ] Inspect the artifact **without uploading**:

      npm pack --dry-run

      Confirm the file list and `version:` line. Do not rely on
      `npm publish --dry-run` for this on npm ≥ 11 — it can still hit the registry.

- [ ] If the release changes behavior users depend on, verify the change against a
      real install (§6), not just unit tests.

## 4. Publish

```bash
npm publish --registry https://registry.npmjs.org
```

> **Do not trust the `+ package@version` line alone.** npm prints that even when
> the publish was only *staged* and nothing is live yet.

- [ ] Record the HTTP status from the debug log:

      ls -t ~/.npm/_logs/*debug-0.log | head -1 | xargs grep -E "http fetch PUT"

  | Status | Meaning |
  | --- | --- |
  | `201` | Published directly. Live. |
  | `202` | **Staged / accepted, not live yet.** Needs approval or time. |
  | `409` | Version already staged. That number is spent — bump and retry. |
  | `403` / `401` | Auth or permission problem. Fix credentials first. |

## 5. If you get 202 (staged) or 409

A `202` means the registry accepted the upload but is holding it. Options:

- [ ] Wait and re-check (can take ~1–3 minutes). Poll the **version**, not the CLI:

      curl -s -o /dev/null -w "%{http_code}\n" \
        https://registry.npmjs.org/whistle-cli/<version>

      `200` = live. `404` = still not live.

- [ ] If it stays `404`, list staged versions with npm 11 and act on them:

      NPM_CONFIG_REGISTRY=https://registry.npmjs.org npx --yes npm@11 stage list
      NPM_CONFIG_REGISTRY=https://registry.npmjs.org npx --yes npm@11 stage view <stage-id>
      NPM_CONFIG_REGISTRY=https://registry.npmjs.org npx --yes npm@11 stage approve <stage-id>
      NPM_CONFIG_REGISTRY=https://registry.npmjs.org npx --yes npm@11 stage reject <stage-id>

> Approval requires an **interactive 2FA challenge**. A bypass-2FA automation
> token can stage, but it **cannot approve**. If nobody can approve, the version
> stays burned: bump to the next number instead of fighting it.

- [ ] Never re-run `npm publish` with the same version after a `409`. It will keep
      failing and the number will not come back.

## 6. Verify the published package for real

Do not stop at `npm view`. Install it somewhere disposable:

- [ ] Metadata and tag are correct:

      npm view whistle-cli version dist-tags --registry https://registry.npmjs.org

- [ ] Tarball actually exists (a zombie version returns `404` here even though
      its metadata is `200`):

      curl -s -o /dev/null -w "%{http_code}\n" \
        https://registry.npmjs.org/whistle-cli/-/whistle-cli-<version>.tgz

- [ ] Clean install works and reports the right version:

      tmp="$(mktemp -d)" && cd "$tmp" && npm init -y >/dev/null
      npm install whistle-cli@<version> --registry https://registry.npmjs.org
      ./node_modules/.bin/whistle-cli --version

- [ ] If the release changed behavior, exercise the actual change (for example,
      start the service, set the proxy, stop the service, confirm the proxy was
      released).

## 7. After publishing

- [ ] `npm i -g whistle-cli@<version>` succeeds locally
- [ ] `whistle-cli --help` works
- [ ] `whistle-cli --format json instance status` emits a JSON envelope
- [ ] Release notes published (template: `docs/release-notes-template.md`)
- [ ] Git tag created and pushed, if the project uses tags

## 8. If a version is broken

Prefer **deprecate** over **unpublish** — unpublish is time-limited and
disruptive to anyone who already resolved the version.

- [ ] Mark the broken version with actionable guidance:

      npm deprecate "whistle-cli@<bad-version>" \
        "Broken publish: <reason>. Use <good-version> or later." \
        --registry https://registry.npmjs.org

- [ ] Verify the message is visible to consumers:

      npm view whistle-cli@<bad-version> deprecated --registry https://registry.npmjs.org

- [ ] Document the remediation in the release notes.

> A version whose tarball is missing (metadata `200`, tarball `404`) is
> uninstallable but still selectable by version pinning. Always deprecate these.

## 9. Credential hygiene

- [ ] Publish tokens are **not** pasted into chat, tickets, or committed files
- [ ] Any token shared during a release is **revoked** afterwards:
      https://www.npmjs.com/settings/<user>/tokens
- [ ] `~/.npmrc` is not world-readable (`chmod 600`)
- [ ] Remember: bypass-2FA direct publishing is being removed in **January 2027**.
      Plan to move to stage-only tokens + approval.
