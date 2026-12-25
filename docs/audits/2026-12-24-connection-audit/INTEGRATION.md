# INTEGRATION: `claude/connection-audit` (base `07d2547b1`)

Written by the integrator, 2026-12-24. Tree: `/home/claude/pingdotgg/t3code`. Nothing was pushed.
Every check below ran on the tree that is now committed: a content hash of all 142 changed files was taken before the
first commit and was the same after every commit (`integ/treehash.sh`, `a35ab0bf...`).
Logs for every command: `/home/claude/audit/integ/`. PATH as in TOOLCHAIN.md. One command at a time, one worker.

## Step 1: unanswered SSH prompt and `network-changed` (handoff-P1 item 1). FIXED

- Files: `packages/client-runtime/src/connection/supervisor.ts` (+17 / -7), `packages/client-runtime/stories/ConnectionLifecycle.story.ts` (one story added).
- Change: in phase `blocked`, when the target is an SSH environment and the block's reason is `authentication`, the wait
  passes over the `network-changed` wakeup. Everything else still ends the wait: Retry, `application-active*`,
  `credentials-changed`, connect/disconnect, and an online/offline change.
- Story: "leaves an unanswered SSH password prompt closed on a network change, and asks again when the user returns or retries".
- Red (before the fix): `AssertionError: expected 3 to be 1` (the prompt opened once per `network-changed`). `1 failed | 30 passed (31)`.
- Green: `stories/ConnectionLifecycle.story.ts` 31 passed. The existing story "... stays idle while blocked, and recovers on
  network-changed" (a direct, non-SSH target) passes unchanged.
- Limits, on purpose:
  - The rule is "SSH target + reason `authentication`", not "prompt was cancelled". It also covers "did not issue a pairing
    credential" and a sign-in the host refused over the tunnel. A network change cannot fix either, so nothing is lost.
  - An online/offline change (`navigator.onLine`) still dials and can re-open the prompt. Skipping it would leave the
    published `network` field stale; not done.

## Step 2: commands and results

### Typecheck (`effect-tsgo vp check <workspace>`: format + lint + types + Effect rules)

| Workspace                                                                                                                                                                                                               | Result                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| packages/contracts                                                                                                                                                                                                      | pass (118 files formatted, 116 checked)                                                                                                                                     |
| packages/shared                                                                                                                                                                                                         | pass (373 / 369)                                                                                                                                                            |
| packages/ssh                                                                                                                                                                                                            | pass (14 / 12)                                                                                                                                                              |
| packages/client-runtime                                                                                                                                                                                                 | pass (712 / 709)                                                                                                                                                            |
| apps/desktop                                                                                                                                                                                                            | pass (388 / 363)                                                                                                                                                            |
| apps/server                                                                                                                                                                                                             | pass (1910 / 1889)                                                                                                                                                          |
| apps/mobile                                                                                                                                                                                                             | pass (1668 / 1625)                                                                                                                                                          |
| apps/mobile-nitro                                                                                                                                                                                                       | pass (654 / 592)                                                                                                                                                            |
| scripts                                                                                                                                                                                                                 | pass (559 / 555)                                                                                                                                                            |
| apps/web, whole workspace                                                                                                                                                                                               | **DID NOT COMPLETE.** Format passed (2306 files). The lint/type step was killed by the 6 GB memory limit (exit 137), twice (second time with `GOGC=15 GOMEMLIMIT=3500MiB`). |
| apps/web, replacement 1: `GOGC=15 GOMEMLIMIT=4000MiB effect-tsgo tsc -p apps/web/tsconfig.json --noEmit --singleThreaded`                                                                                               | 1 error, pre-existing: `packages/client-runtime/src/connection/routes.ts(289,10): error TS2871` (line 287 at base, in TOOLCHAIN.md's baseline). No other error.             |
| apps/web, replacement 2: `effect-tsgo vp check apps/web/src/connection apps/web/src/components/settings apps/web/src/components/chat apps/web/src/components/sidebar apps/web/src/components/ChatView.browser.test.tsx` | pass (736 / 735)                                                                                                                                                            |
| All 110 changed code files: `effect-tsgo vp check --no-fmt <files>`                                                                                                                                                     | pass                                                                                                                                                                        |
| Root `vp run check` (whole workspace + marketing typecheck)                                                                                                                                                             | **NOT RUN** (needs about 12 GB)                                                                                                                                             |

So for apps/web: types are checked for the whole app by `tsc`; lint and the Effect rules only for the touched folders.

### Tests

| Command (cwd)                                                                                                                                                                                                                                                             | Files                | Tests                                 | Failures |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------- | -------- |
| packages/contracts: `vp test run --config ../../vite.config.ts --dir . --maxWorkers 1`                                                                                                                                                                                    | 26 passed            | 170 passed                            | 0        |
| packages/shared: same command                                                                                                                                                                                                                                             | 137 passed           | 1953 passed, 3 skipped                | 0        |
| packages/ssh: same command                                                                                                                                                                                                                                                | 4 passed, 1 failed   | 87 passed, 1 failed                   | F1       |
| packages/client-runtime: `vp test run --maxWorkers 1` (whole package)                                                                                                                                                                                                     | 249 passed           | 2162 passed                           | 0        |
| scripts: `vp test run --config ../vite.config.ts --dir . --maxWorkers 1`                                                                                                                                                                                                  | 36 passed, 1 failed  | 147 passed, 6 failed, 1 skipped       | F5       |
| apps/server: `vp test run src/cloud --maxWorkers 1`                                                                                                                                                                                                                       | 26 passed            | 280 passed                            | 0        |
| apps/server: `vp test run src/environment src/startupAccess.test.ts --maxWorkers 1`                                                                                                                                                                                       | 7 passed, 1 failed   | 58 passed, 1 failed                   | F2       |
| apps/server: `vp test run src/cli --maxWorkers 1`                                                                                                                                                                                                                         | 24 passed, 2 failed  | 186 passed, 2 failed, 1 skipped       | F3, F6   |
| apps/server: `vp test run src/provider/AgentContextBudget.test.ts`                                                                                                                                                                                                        | 1 passed             | 2 passed                              | 0        |
| apps/desktop: `vp test run --passWithNoTests --maxWorkers 1` (whole suite)                                                                                                                                                                                                | 130 passed, 2 failed | 804 passed, 1 failed, 6 skipped       | F4, F7   |
| apps/web: `vp test run src/connection src/components/settings src/components/chat --project unit --maxWorkers 1`                                                                                                                                                          | 82 passed            | 627 passed                            | 0        |
| apps/web, alone: `PLAYWRIGHT_BROWSERS_PATH=/home/claude/audit/pw-g4 vp test run src/components/ChatView.browser.test.tsx --maxWorkers 1`                                                                                                                                  | 1 passed             | 38 passed                             | 0        |
| apps/web: `vp test run src/reactCompilerCoverage.test.ts -t "compiles <the 3 changed web source files>"`                                                                                                                                                                  | 1 passed             | 3 passed (1642 skipped by the filter) | 0        |
| apps/mobile: `vp test run --project unit src/state/threadOutboxDelivery.permissions.test.ts src/state/threadOutboxDelivery.test.ts src/state/thread-outbox-removal.test.ts src/state/thread-outbox.test.ts src/state/thread-triage-outbox-storage.test.ts --maxWorkers 1` | 5 passed             | 42 passed                             | 0        |
| apps/mobile-nitro: `vp test run src/state --maxWorkers 1`                                                                                                                                                                                                                 | 6 passed             | 36 passed                             | 0        |

A first run of contracts and shared used the wrong config (plain `vp test run`, which skips the root setup files) and
showed 8 failures in shared (`gt-i18n ... I18nConfig` not initialised). That was my command, not the code: the table shows the
rerun with the command from each package's `vite.config.ts`.

### Failures, by name

| #   | Test                                                                                                                                | Verdict                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | ssh `tunnel.test.ts > stale managed pid file > adopts a running server bound to IPv6 loopback`                                      | environmental (no IPv6), on the known list                                                                                                                                                                                                                                                                                                                                                           |
| F2  | server `PrivateNetworkListener.test.ts > hands connections to the server, and ends them once it stops listening`                    | environmental (no IPv6), on the known list                                                                                                                                                                                                                                                                                                                                                           |
| F3  | server `cli/pair.test.ts > publishes an IPv6-only server through Tailscale Serve when pairing` (`listen EAFNOSUPPORT ::1`)          | environmental (no IPv6), on the known list                                                                                                                                                                                                                                                                                                                                                           |
| F4  | desktop `DesktopCliShim.test.ts > renderCliShim > tears down the whole mounter session on exit`                                     | on the known list (Linux AppImage shim). fix-PKG.md records the same failure with the base files; not re-proved here.                                                                                                                                                                                                                                                                                |
| F5  | scripts `install.test.ts > installer archive` (6 cases: "installs with empty / missing binary / non-executable binary in home ...") | environmental. Output: `rm: command not found`. The test links whatever `command -v rm` returns into its tool folder; in this workspace that is the harness's `rm` wrapper, not `/usr/bin/rm`. `install.test.ts`, `install.sh` and the one module they import are byte-identical to base. A proof run with the wrapper off PATH was refused by the permission system, so this verdict is by reading. |
| F6  | server `cli/theme.test.ts > t3 theme > restores the previous theme when a re-publish fails to set`                                  | environmental. The test makes a folder read-only with `chmod 0o555` and expects a write to fail; tests here run as root, which ignores that. Fails the same when run alone. `theme.ts` and its test are unchanged from base. By reading, not re-run at base.                                                                                                                                         |
| F7  | desktop `scripts/browser-secret-native.test.mjs > bundled libsecret helper`                                                         | environmental: `pkg-config: Package libsecret-1 was not found`. File unchanged from base.                                                                                                                                                                                                                                                                                                            |

No failure was caused by the audit's changes. None is OPEN. No test was changed to get a pass.

### i18n, format, lint, unused code

| Command                                                                                                       | Result                                                                                                   |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `node node_modules/gt/bin/main.js generate` in apps/web, apps/mobile (also serves mobile-nitro), apps/desktop | "Translation files are up to date" in all three; all 33 catalog files byte-identical before and after    |
| `node scripts/i18n-check.ts`                                                                                  | pass: "i18n catalogs match the source in apps/web, apps/mobile, apps/desktop."                           |
| `python3 m2-scripts/p2count.py` (counts against base)                                                         | web +9 keys, mobile +11, desktop +0, in all 11 locales; 0 lost, 0 duplicate, 0 new keys still in English |
| `vp fmt --check` on all 142 changed files                                                                     | pass                                                                                                     |
| `effect-tsgo vp lint` on all changed files (also run by the commit hook on every commit)                      | pass                                                                                                     |
| `node scripts/knip-check.ts` (`vp run knip:check`)                                                            | pass, no findings                                                                                        |
| `node scripts/generate-html-render.ts --check`                                                                | pass                                                                                                     |
| `vp run --filter ./apps/server generate --check` (GraphQL operations)                                         | pass                                                                                                     |

## What was not run

- Root `vp run check` and the whole-workspace `effect-tsgo vp check`; `vp run check:changed` as one script (its steps were
  run one by one, see above, except the "unused patches" install check, which needs the registry).
- Lint and Effect rules for the parts of apps/web outside the touched folders.
- Whole test suites of apps/server (only `src/cloud`, `src/environment`, `src/cli`, `src/startupAccess.test.ts`, the
  context-budget test), apps/web (3 folders + 1 browser file), apps/mobile and apps/mobile-nitro (the files named above).
- Marketing typecheck, scenarios, evals, any bundle or installer build, Electron, Windows, a real `ssh`, a real `warp-cli`.
- The 12 commits were not built one by one. Only the final tree was checked. The order follows the imports
  (contracts and shared, then ssh, then client-runtime, then server, desktop, web, flavor, docs).

## Step 3: commits (no push)

The repo's commit hook (`vp staged`: `vp fmt` + `node scripts/lint-staged.ts`) ran and passed on every commit.
`--no-verify` was not used. `git log --oneline 07d2547b1..HEAD`:

```
c4e6b4a09 docs: Cloudflare Mesh guide and updated remote and T3 Connect notes
63ee906d9 feat(desktop): T3² build flavor that installs beside the official app
862a76818 fix(web): one SSH setup per host, plain failure text, and no prompt loop
674020906 fix(desktop): classify SSH failures, signal network changes and retry updates after a wake
973175699 feat(server): advertise mesh addresses as VPN and keep them out of the LAN pairing link
19179c278 fix(server): T3 Connect recovers after sleep and clock steps without waiting minutes
3667d3c65 fix(client-runtime): a message whose reply was lost stays sent instead of starting a second run
993888f60 fix(client-runtime): clock skew and replayed proofs no longer park a connection
ecb796361 fix(client-runtime): reconnect backoff survives clock steps, stalls and repeated retries
091fa557d feat(client-runtime): treat Cloudflare Mesh as a VPN route and say what is wrong
1396b6ce0 fix(ssh): stop false password prompts, slow failure reports and leaked tunnels
85117620b feat(contracts): wire markers for SSH connect failures, prompt cancels and VPN routes
```

`git diff --shortstat 07d2547b1..HEAD`: `142 files changed, 6449 insertions(+), 432 deletions(-)`

`git status`: clean except untracked `docs/audits/` (the docs writer's, not committed, not touched).

How shared files were split:

- The mesh commit comes before the reconnect-core commit, because `supervisor.ts` compares against the new failure causes
  and its story imports `sshFailure.ts`.
- 14 files carry two chunks each and were committed in two parts, by line: the 11 mobile catalogs (ten mesh keys in the
  mesh commit, the "Message may not have been sent" key in the send-outcome commit), and `apps/desktop/src/main.ts`,
  `updates/DesktopUpdates.ts`, `updates/DesktopUpdates.test.ts` (flavor lines in the T3² commit, the rest in the desktop
  commit). The hook hides and restores the unstaged part of such files; the content hash confirmed nothing was lost.
  The hook also makes a temporary backup stash and drops it; `git stash list` is empty.
- `apps/server/src/cli/sshHelper.ts` (F6) is in the ssh commit with the script that calls it.
- A copy of the whole uncommitted tree from before the first commit is in `/home/claude/audit/integ/backup/`.

## For the reviewer

1. Logic disagreements between chunks: none found that changes behaviour. The one open seam is item 2.
2. Step 1 closes handoff-P1 item 1 for `network-changed` only. An online/offline change still re-opens a cancelled prompt.
3. Still open from the fixers' notes, unchanged by integration: handoff-P1 items 2 and 3 (abort channel for a stuck SSH
   setup; unmarked cancel on disconnect), handoff-S 1 and 2 (A4 resume length, A5), G5, handoff-Dlow (resumable
   downloads), handoff-Da 3 (relay-side skew error), handoff-Db 2 (30 min restart wait while awake but offline),
   G4's residual after the 5-round cap, M2 item 3 (the Cloudflare headline can be wrong for a host that is not on the mesh).
4. Before any upstream PR: the owner's host names and mesh addresses (`10.88.99.x`, `mesh-host`, `meshhost-linux`,
   `devuser`) are used as fixture values in 17 test files and once in an example command in `docs/user/cloudflare-mesh.md`.
5. The translations (9 web keys, 10 mobile keys, 10 locales) were written by the audit; no native speaker has read them.

## After integration (coordinator, 2026-12-25)

- Before the first push, the 12 commits were rewritten once to replace the owner's real host names, SSH user and mesh
  addresses, which fixers had used as example values, with neutral ones of the same length (`mesh-host`, `devuser`,
  `10.88.99.x`). 18 files (17 tests, one example in `docs/user/cloudflare-mesh.md`), 70 lines, no logic change. The commit
  hashes in Step 3 above are superseded by the list below. A pre-rewrite copy is the local branch `backup/pre-scrub`
  (not pushed).
- Re-run after the rewrite, one worker: the 17 affected test files, 254 tests, all pass (contracts 25, ssh 18,
  client-runtime 100, server 29, desktop 35, web 47). `vp fmt --check` passes on the 18 files. Nothing else was re-run.
- The same replacement was applied to this audit folder, including `raw/`.

```
9d0ce50ff docs: Cloudflare Mesh guide and updated remote and T3 Connect notes
62f81039e feat(desktop): T3² build flavor that installs beside the official app
f936445d4 fix(web): one SSH setup per host, plain failure text, and no prompt loop
c2027082d fix(desktop): classify SSH failures, signal network changes and retry updates after a wake
1aa23e802 feat(server): advertise mesh addresses as VPN and keep them out of the LAN pairing link
e9222a45c fix(server): T3 Connect recovers after sleep and clock steps without waiting minutes
4c35ed2be fix(client-runtime): a message whose reply was lost stays sent instead of starting a second run
9d0084490 fix(client-runtime): clock skew and replayed proofs no longer park a connection
8cb49f7b3 fix(client-runtime): reconnect backoff survives clock steps, stalls and repeated retries
0a9bee901 feat(client-runtime): treat Cloudflare Mesh as a VPN route and say what is wrong
da46b3692 fix(ssh): stop false password prompts, slow failure reports and leaked tunnels
8eb5f9a6b feat(contracts): wire markers for SSH connect failures, prompt cancels and VPN routes
```

`142 files changed, 6449 insertions(+), 432 deletions(-)` (before the audit-docs commit)
