# Fix PKG: T3² side-by-side Windows build

Switch: `node scripts/build-desktop-artifact.ts --flavor t3sq` (or `T3CODE_DESKTOP_FLAVOR=t3sq`). Without it the build is the official one (existing build-config tests still pass unchanged). Windows only; mac/linux are refused. Runbook: `docs/operations/t3sq-side-by-side-build.md`. Not committed.

## Part 1: how it works at HEAD (line numbers are of HEAD 07d2547b1)

- Packaging: `scripts/build-desktop-artifact.ts` stages the app and calls electron-builder 26.16.1 (`createBuildConfig` L2946). NSIS is one-click, per user. App id `com.t3tools.t3code` (L70), product name "T3 Code (Beta)" or "T3 Code (Nightly)" (L2940), install folder from the staged package name `t3code` (L4242, `getWindowsInstallationDirName`), executable = product name. Stable, beta and nightly share app id, folder, profile and home; only name, icon and feed differ. Dev differs by `VITE_DEV_SERVER_URL`.
- Identity at runtime: AUMID `DesktopEnvironment.ts:239`; single-instance lock is per Electron profile, `%APPDATA%\t3code-v2` (`DesktopUserData.ts:46-49`, `DesktopClerk.ts:142`).
- Protocol: `t3code` (`ElectronProtocol.ts:19`). `@clerk/electron`'s `createClerkBridge` calls `app.setAsDefaultProtocolClient(renderer.scheme)`, so every start claims `t3code://` for the account. The window's own origin must stay `t3code://app`: servers allow only that (`apps/server/src/httpCors.ts:19`).
- Updates: feed = `app-update.yml` written from `GITHUB_REPOSITORY`/`T3CODE_DESKTOP_UPDATE_REPOSITORY` (build script L2870), or a managed-policy feed (`DesktopUpdates.ts` `resolveDisabledReason`).
- Home: `T3CODE_HOME`, else `~/.t3`, then `userdata` (`DesktopStatePaths.ts:14-32`). The server prefers an inherited `T3CODE_HOME` to the home the app passes (`apps/server/src/cli/config.ts:275-283`). Owner lock `userdata/server-owner.sqlite` (`DesktopHomeOwner.ts`). CLI shim `<home>/bin/t3.cmd` (`DesktopCliShim.ts:161`). Port scan from 3773 (`DesktopApp.ts:53`). `T3CODE_HOME` was the only existing way to give a build its own home, and it is per process, not per build.
- SSH hosts: `archiveVersion: environment.appVersion` (`DesktopSshEnvironment.ts:121`). The host downloads `<T3CODE_RELEASE_BASE_URL or GitHub>/v<version>/` (`tunnel.ts:737`). A missing version fails with "Could not download t3 ..." before the running server is touched.
- Shared hosts: both apps use one record per host, but each has its own `ssh-launcher-id`. A server started by the other app is only borrowed, never replaced (`tunnel.ts`, `FOREIGN_LAUNCHER`).
- Skew: orchestration protocol is 2 in 0.1.17 and at HEAD (`packages/contracts/src/environment.ts:15`), newer features are capability-gated, and only "server behind client" shows a mismatch (`apps/web/src/versionSkew.ts`).

## Part 2: what the flavor does

| Item             | Change                                                                                                                                | Files                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| One definition   | ids, name, port; bundle stamp; unknown name throws                                                                                    | scripts/lib/desktop-flavor.ts (new), apps/desktop/src/app/buildFlavor.ts (new), apps/desktop/vite.config.ts, src/main.ts |
| Installer        | "T3²", `local.t3sq.desktop`, folder `t3sq`, `t3sq.exe`, blueprint icon, no feed; stops if `dist-electron` was built for the other app | scripts/build-desktop-artifact.ts                                                                                        |
| Home             | always `~/.t3sq`; `T3CODE_HOME` ignored by app, server and CLI shim                                                                   | DesktopEnvironment.ts, DesktopBackendConfiguration.ts, DesktopCliShim.ts                                                 |
| Profile and lock | `%APPDATA%\t3sq`; no copy of the official credential key; no V1 storage import                                                        | DesktopUserData.ts, DesktopLegacyLocalStorage.ts                                                                         |
| Links            | does not claim `t3code://`                                                                                                            | DesktopClerk.ts                                                                                                          |
| Port, CLI        | scan from 4773; `t3sq.cmd`                                                                                                            | DesktopApp.ts, DesktopCliShim.ts                                                                                         |
| Updates          | always off                                                                                                                            | updates/DesktopUpdates.ts                                                                                                |
| WSL server       | off (it would share `~/.t3` in the distro)                                                                                            | wsl/DesktopWslEnvironment.ts                                                                                             |
| User-Agent       | ASCII "T3sq"                                                                                                                          | DesktopAppIdentity.ts                                                                                                    |

`DesktopUpdates.ts` also carries chunk Dlow's edits. Mine is one `if (environment.flavor)` block at the top of `resolveDisabledReason`. `main.ts` also carries another chunk's edits; mine is one import and one `flavor:` line.

## SSH host pairing: option (a), chosen

T3² reports the manifest version, 0.1.17, so hosts run the official 0.1.17 server. Checked: `v0.1.17/SHA256SUMS` answers 200 and lists linux-x64.
Why not the nearest nightly (0.1.18-nightly.20261224.6746, also published): 0.1.17 ends at database migration 164, HEAD at 182, and a server refuses a database with a migration it does not know (`Migrations.ts:611`, present in 0.1.17). One nightly run on a host would end the rollback to 0.1.17.
Cost: server-side fixes in this branch are not active on the hosts, only in T3²'s local server.
Option (b), own archives through `T3CODE_RELEASE_BASE_URL`, already works without code changes and is documented.
0.1.16 ends at migration 135, so the official app must be on 0.1.17 before T3² starts a server on a host. The runbook says so.

## Tests

Red first (flavor data file present, behaviour not yet written):

- apps/desktop, `-t "side-by-side"`: `Tests 7 failed | 90 skipped (97)`, e.g. `expected '/tmp/.../t3code-v2' to equal '/tmp/.../t3sq'`, `expected 'checking' to equal 'disabled'`
- scripts, `-t "side-by-side"`: `Tests 1 failed | 29 skipped (30)` (`appId: 'com.t3tools.t3code'`)
- `lib/desktop-flavor.test.ts` was not run red; it tests the new file only.
- The pinned-home shim test was one of the 7.

Green:

- `cd apps/desktop && vp test run src/app/{DesktopEnvironment,DesktopUserData,DesktopClerk,DesktopCliShim,DesktopCliCommand,DesktopAppIdentity,DesktopApp}.test.ts src/backend/DesktopBackendConfiguration.test.ts src/updates/DesktopUpdates.test.ts src/wsl/DesktopWslEnvironment.test.ts --maxWorkers 1`: 109 passed, 1 failed. The failure, "tears down the whole mounter session on exit" (Linux AppImage), fails the same way with HEAD's files.
- `cd scripts && vp test run --config ../vite.config.ts --dir . build-desktop-artifact.test.ts lib/desktop-flavor.test.ts --maxWorkers 1`: 34 passed.
- `effect-tsgo vp check` on all 27 touched files: pass.
- One-off checks: electron-builder's own naming code gives folder `t3sq`, `t3sq.exe`, a different uninstall GUID and shortcut "T3²"; the flavor stamp survives bundling, minified or not; `--platform linux/mac --flavor t3sq` and a misspelled flavor are refused.

By reading only: port 4773, User-Agent name, blueprint icon, V1 import skip, the stale-bundle stop inside a real build, T3² (HEAD client) against a 0.1.17 server.
Not run: knip, full suites, any bundle or installer build, Electron, Windows.

## The owner's first build must confirm

1. The build finishes, and `release\T3sq-0.1.17-x64.exe` exists. Highest-risk point: `²` in NSIS and in the executable's metadata. If it breaks, change `displayName` in `scripts/lib/desktop-flavor.ts` to plain text.
2. Installed beside the official app: two entries in Installed apps, two taskbar groups, both open at once.
3. `%USERPROFILE%\.t3sq\userdata` appears, and T3² starts with no saved environments.
4. A `t3code://` link still opens the official app after T3² has run.
5. Settings shows updates as off.
6. Each SSH host connects, and the official app still connects to it afterwards.
7. Uninstalling T3² leaves the official app working.

## Open

- `handoff-PKG.md` item 1: a launch-script bug that T3² triggers against 0.1.17 hosts, in `packages/ssh/src/tunnel.ts`. Should be fixed before the build.
- `scripts/verify-windows-desktop-artifact.ts` (CI only) does not know flavors.
- T3 Connect is not available in T3²: local builds have no service keys, and the browser sign-in returns through `t3code://`.
