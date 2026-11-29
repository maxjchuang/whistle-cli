# Release Workflow

This document describes how to verify and publish `whistle-cli`.

## Verify Locally

```bash
npm run release:verify
```

## Skill Install Verification

Public repository install:

```bash
skills add https://github.com/maxjchuang/whistle-cli --skill whistle-cli
```

Local checkout install:

```bash
./scripts/install-skill.sh
./scripts/verify-skill-install.sh
```

## Dry Run

```bash
npm run release:dry-run
```

## Publish

1. Bump `package.json` version.
2. Run verification.
3. Publish to npm.

```bash
npm run release:verify
npm publish --access public --registry=https://registry.npmjs.org/
```

## Staged Publishing

npm may accept a publish without making it live. `npm publish` still prints
`+ whistle-cli@<version>`, but the request returned `202 Accepted` and the
version is sitting in the staging area awaiting approval.

How to tell the difference — check the HTTP status, not the CLI output:

```bash
ls -t ~/.npm/_logs/*debug-0.log | head -1 | xargs grep -E "http fetch PUT"
```

- `201` — published directly, live
- `202` — staged, **not live** until approved
- `409` — version already staged; that number is spent, bump and retry

Check whether a version is actually live (metadata can exist while the tarball
does not):

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://registry.npmjs.org/whistle-cli/<version>
```

Manage staged versions (requires npm ≥ 11):

```bash
NPM_CONFIG_REGISTRY=https://registry.npmjs.org npx --yes npm@11 stage list
NPM_CONFIG_REGISTRY=https://registry.npmjs.org npx --yes npm@11 stage approve <stage-id>
NPM_CONFIG_REGISTRY=https://registry.npmjs.org npx --yes npm@11 stage reject <stage-id>
```

Approval needs an interactive 2FA challenge. A bypass-2FA automation token can
stage a release but cannot approve it. If no one can approve, bump past the
version — a staged version number is permanently consumed.

## Rollback / Mitigation

- If a publish is broken, prefer `npm deprecate` with guidance instead of `npm unpublish` (unpublish is time-limited and disruptive).
- A version whose metadata exists but whose tarball 404s is a "zombie": it is
  uninstallable yet still selectable when users pin that exact version. Always
  deprecate it with a pointer to a working version.
- Always document remediation in release notes.

## Upgrade Verification Mode

`release:verify` supports an optional upgrade verification mode:

```bash
RELEASE_VERIFY_UPGRADE=1 \
RELEASE_VERIFY_FROM_VERSION=<semver> \
npm run release:verify
```

Expected exit codes:

- `0`: success
- `2`: usage / required inputs missing
- `10`: cannot install previous version
- `11`: smoke failed before upgrade
- `12`: cannot install current packed artifact
- `13`: smoke failed after upgrade
