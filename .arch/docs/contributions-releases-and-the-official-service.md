> Joinlet · Fonte: `docs/releases.md`. Projeção do arquivo do repositório. Alterações feitas aqui são preservadas para revisão; o arquivo original não é substituído.

# Contributions, releases and the official service

The source repository contains the Joinlet product. The operations repository contains procedures and deployment decisions, not a second application fork.

```mermaid
flowchart LR
  Contribution[Contribution] --> PR[Pull request]
  PR --> Checks[CI and security checks]
  Checks --> Review[Maintainer review and merge]
  Review --> Main[main commit]
  Main --> Image[Build an immutable release image]
  Image --> Staging[Staging validation]
  Staging --> Approval[Operator approval]
  Approval --> Official[Official hosted service]
```

## Current behavior

Pushes and pull requests run application and publication/security checks. These workflows do not deploy, publish a container, copy secrets, contact production or automatically merge contributions. A merge alone does not update the official service.

Releases are tag-driven. Pushing a `vMAJOR.MINOR.PATCH` tag (a `-suffix` marks a prerelease) runs `.github/workflows/release.yml` for the tagged commit:

1. **Gate** — the tag must point to a commit reachable from `main` whose `verify`, `publication` and `performance` checks (GitHub Actions) succeeded; it waits while they are still running.
2. **Image** — one `linux/arm64` build from `git archive` with `JOINLET_REVISION`, the container smoke test on that exact image, a push to `ghcr.io/marcopeixot/joinlet` and a build-provenance attestation for its digest.
   A separate job builds the `joinlet` packages for macOS and Linux (`scripts/build-connector.ts --all`, also run on every pull request), which the release attaches with their SHA-256 files; `apps/web/public/install.sh` downloads them. Production waits for it and for the check of the four packages: if it fails, nothing is deployed or released; open that run and use **Re-run failed jobs**. In the moments between the new site and its release, the installer tries again for up to a minute.
3. **Production** — the job of the `production` environment pulls that digest, verifies the attestation (repository, workflow, source commit) and sends the image plus a manifest to the official host over SSH. The deploy key only runs the host's release tool, which re-verifies the image, takes a fresh backup, tests the upgrade on a copy, promotes with automatic rollback and checks the public build.
4. **Notes** — a GitHub Release with generated notes, the deployed `release.json` and the connector packages. If a person already wrote a draft release for that tag, this step fails without publishing: copy its text, delete the draft and use **Re-run failed jobs**.
Afterwards `.github/workflows/installer.yml` runs the command on the connect screen (`curl -fsSL https://app.joinlet.co/install.sh | sh`) on clean Linux and macOS runners; it does not hold the release queue. To install a given version (for example after a rollback): `curl -fsSL https://app.joinlet.co/install.sh | JOINLET_VERSION=v0.1.0 sh`.

Only repository administrators can create `v*` tags, and the `production` environment accepts only `v*` tag refs, so pull requests and branches never receive the deploy credential. To deploy an existing tag again (for example, to go back to an earlier version), run the workflow on that tag ref; it reuses the digest recorded in that tag's GitHub Release instead of rebuilding.

```sh
git switch main && git pull --ff-only
git tag v0.1.0 && git push origin v0.1.0
```

The product is released as open source; operational materials remain private. The product's code license is AGPL-3.0-only; publication and source distribution must make the corresponding source accessible. The private operations repository and the old development repository must remain private.

## Accepting a contribution

Contributors submit pull requests against this product repository. Maintainers review behavior, authorization boundaries, tests, dependency changes, copied assets and licenses. Code ownership files signal sensitive paths; only enabled GitHub protection rules can make review/check requirements mandatory.

At minimum, require the `verify` and `publication` checks for `main`, prevent force pushes/deletion and require pull requests. A solo maintainer can require a pull request and checks while setting the independent approving-review count to zero; this is not a two-person review. External contributors still cannot merge without write permissions. With additional trusted maintainers, enable required independent/code-owner approvals. Availability of protections on private repositories depends on the GitHub plan.

Public contribution workflows use read-only credentials, pinned actions and no production secrets. Never connect untrusted pull requests to a deployment runner or use `pull_request_target` to execute contributor code with privileged credentials.

## Promoting code to a hosted release

Select a full reviewed commit reachable from `main` whose exact revision passed the required workflows. Create the Docker build context from `git archive <commit>` rather than the operator's working directory, so ignored/untracked `.env`, customer exports and personal files do not enter the build context. The archive does not replace secret scans of committed source.

Build once with `JOINLET_REVISION=<commit>`. Identify the resulting registry image by its immutable `@sha256:<digest>` and record source revision, CI runs, image digest and provenance in private release records. Labels identify a revision but do not independently prove how an image was built; verified build provenance/attestations are a separate release control.

Test that same image in staging with separate credentials, volume and GitHub application. Validate login, isolation of two accounts, sharing/revocation, WebSocket reconnection and backup/restore. An operator then approves production promotion using that same digest. Do not rebuild another image or select a mutable `latest`/`beta` tag during promotion.

Operational secrets, customer databases and backups stay outside both repositories. Keep data volumes and the encryption key across updates. Take a consistent backup before a migration. A code rollback does not automatically reverse a database migration; assess compatibility or restore a validated snapshot before reopening writes.

The release workflow implements this sequence for the official service except staging: there is no separate staging installation yet, so the gate is the exact-image smoke test plus the host's upgrade test on a copy of a fresh backup. Deployment credentials live only in the `production` environment; the host-side tool and its runbook stay in the private operations repository.
