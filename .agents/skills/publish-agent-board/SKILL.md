---
name: publish-agent-board
description: Compile, publish and push AgentBoard2 releases. Include local work, sync origin/main, build Windows, standalone macOS daemon and signed Android packages, deploy changed Relay builds to Tencent Cloud when needed, then push main with verified version tags.
---

# Publish AgentBoard2

Use this sequence for a full release. Honor narrower user requests such as build-only. Run commands from the repository root. The scripts live in `.agents/skills/publish-agent-board/scripts`.

## 1. Commit local changes first

- Locate the working tree containing the requested work with `git worktree list` and `git status --short --branch --untracked-files=all`. Include all local changes in that tree, including staged, unstaged, deleted and new files. Check for credentials and signing material before staging. Keep secrets and ignored build outputs outside Git.
- Run `git add -A`, review `git diff --cached --stat`, then commit all staged changes with a descriptive message. Skip the commit when the index is empty. Verify the tree is clean and record the commit. Never lose work by starting from a clean checkout of the remote branch. If the current task spans linked worktrees, commit the relevant work in each and integrate those commits into the release branch. Leave unrelated worktrees alone.

## 2. Integrate latest main

- Run `git fetch origin --tags` and `git merge --no-edit origin/main` on the branch containing the saved work. Resolve conflicts preserving both sets of changes. Verify `git merge-base --is-ancestor origin/main HEAD` and the same check for each saved commit before building. A release branch can push `HEAD:main` even if another worktree owns main.
- Record the synchronized revision and starting versions from `package.json` and `relay/npm/package.json`. Run `node .agents/skills/publish-agent-board/scripts/prepare-version.mjs <app-start> <relay-start>`. Keep these inputs and the returned release plan for retries.
- The script advances the app patch and Android versionCode once. It checks committed Relay runtime, dependency, packaging and build changes since `v<app-start>`. Review `relayChanges`. For changes outside those paths requiring a new Relay build, pass `--with-relay`. App UI, Daemon business RPCs and compatible payload fields alone need no Relay rebuild. Check transport compatibility separately. If the baseline tag is missing or unrelated, resolve the baseline before proceeding.

## 3. Build and verify

- Run `npm ci`, `npm run typecheck`, `npm test` and `npm run package:desktop`. Build the signed APK on Windows with Android SDK and JDK using `& .agents/skills/publish-agent-board/scripts/build-android-signed.ps1`. Reuse the protected signing identity in `%LOCALAPPDATA%/AgentBoard2/signing` or the existing `AGENTBOARD2_ANDROID_KEYSTORE` and password/alias environment variables.
- Run `npm run package:daemon:mac` on every full release, including app-only releases. It uses curl and tar, verifies pinned downloads, tests the bundled CLI against a temporary local daemon and checks both Mach-O architectures. Keep `artifacts/AgentBoard2-daemon-macos-{arm64,x64}-<app-version>.tgz` and `artifacts/install-agentboard2-daemon.sh` together. The installer embeds both SHA-256 hashes. On an available clean Mac, test the matching archive with the installer, status, pairing and restart. Report any untested platforms. The distribution is not Apple notarized.
- Verify the NSIS EXE, matching blockmap and `latest.yml` version and SHA-512 in `packages/desktop/release/<app-version>`. Verify `artifacts/AgentBoard2-android-<app-version>.apk` version, increasing versionCode, ABIs and certificate against the previous published APK.
- Only if `includeRelay` is true, build Linux x64 with the build stage of `relay/Dockerfile`, extract `/app/_build/prod/rel/agentboard2_relay`, and run `sh relay/npm/pack.sh <extracted-release> artifacts`. Check the tarball version and readiness endpoint. Keep npm registry publication disabled unless requested.
- Review and commit the generated version changes in a **separate release commit**. The publisher compares this commit with its parent to determine whether to upload Relay. Verify a clean tree and record the release SHA. Fetch main again before publishing. If it advanced beyond the integrated history, integrate it and rebuild from the updated source before making anything public.

## 4. Publish GitHub releases

- Run `node .agents/skills/publish-agent-board/scripts/push-release.mjs tags <full-release-sha>`. The publisher requires both remote tags before upload. The script reads the committed app version, creates or reuses `v<app-version>` and `android-v<app-version>` on the release commit, and pushes only those tags. Stop on conflicts and never move an existing tag.
- With `GH_TOKEN` or `GITHUB_TOKEN` set, run `node .agents/skills/publish-agent-board/scripts/publish-github.mjs`. Verify asset lists and SHA-256 digests. The latest stable release contains three Windows files, both macOS daemon archives and the installer script under the same app tag. A Relay release adds its tarball. The Android prerelease contains one APK. Check the stable installer URL in README against the generated script.

## 5. Deploy Relay when needed

- The two release targets are 腾讯云Relay (`MyTencentCloud-Relay`) and 腾讯云Relay2 (`MyTencentCloud-Relay-2`). Use these names in reports. Resolve each SSH alias through the local configuration and use its existing credentials. Keep server addresses and credentials out of release assets.
- For a normal Relay release, check both hosts. If the user specifies a single target, limit deployment to that host. Keep traffic routing and data migration separate from release updates unless explicitly requested.
- Compare each host's deployed Relay version and artifact identity with the required release. Skip hosts already current. For app-only releases leave services running unless a missing required Relay update is confirmed. A health response alone does not identify a version.
- Update one host at a time using the steps below. Verify recovery or successful deployment before proceeding and report the outcome for each host. If either host is unavailable, report it explicitly.
- For a required deployment use the configured Tencent Cloud Relay target and existing service manager. Verify the uploaded artifact checksum. Preserve the service configuration, group credentials and persistent data. Back up the current build and group file, replace the service using its existing deployment method, and never run two processes against the same group file. Verify the installed version, `/health`, `/ready`, host reconnection and a client round trip. On failure restore the previous working build, check recovery and report the partial release.

## 6. Push main with the version tags

- Include the macOS installer and both architecture download links in the final report, with the Mac validation status.

- After publication and successful or skipped deployment, run `node .agents/skills/publish-agent-board/scripts/push-release.mjs final <full-release-sha>`. This atomic push includes main and both version tags, even on retries. Only report success after the script verifies all three remote refs resolve to the release SHA. Report the tag names and SHA alongside versions, download links, artifact checks and Relay deployment status.
- On retry resume at the failed step. Reuse the original version inputs, verified files, commit and tags. For a rejected final push, fetch main and reconcile without forcing or moving published tags. If integration changes published content, rebuild under a fresh version. Report outstanding steps explicitly.
