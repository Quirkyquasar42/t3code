# Changes by chunk

All chunks were written in one shared working tree, so there were no separate merges. The order below is the planned wave order; the integrator's commits may group files differently. Full reports: [raw/](./raw/).

Run each command from the repository root, with Node 26.15.1 and `node_modules/.bin` on `PATH`. The fixers ran most of them under `timeout 900`. The results are the fixers' own runs in a Linux cloud workspace. One `packages/ssh` test (IPv6 loopback) fails there in the untouched code too, because that workspace has no IPv6.

## Wave 1

### M0: shared wire format

- **Files:** `packages/contracts/src/ipc.ts`, `server.ts` and tests; `packages/shared/src/hostClassification.ts` and test.
- **Behaviour:** none by itself. Adds the markers that carry an SSH failure's kind from the desktop's main process to the window, an optional `vpn` flag on a host's reported addresses, and two checks that recognise a VPN adapter.
- **Tests:** `cd packages/contracts && vp test run src/ipc.test.ts src/server.test.ts --maxWorkers 1` (red 8 failed, green 25 passed); `cd packages/shared && vp test run src/hostClassification.test.ts --maxWorkers 1` (red 2 failed, green 6 passed).

### S: reconnect core (clock lead, G1, A1, A2, A3) and P3 (30 s ceiling)

- **Files:** `packages/client-runtime/src/connection/supervisor.ts`, `src/state/server.ts`, `src/state/server.test.ts`, `stories/ConnectionLifecycle.story.ts`.
- **Behaviour:**
  - Session length is measured in elapsed time, so clock corrections no longer touch the retry delay.
  - A session that stalls soon after connecting backs off. On its second loss in a row its route is set aside for 5 min if there is another.
  - "Retry now" keeps a slow session if its socket still delivers data, and lets an attempt that is opening its socket finish first.
  - An SSH environment that takes over a connection started by a wake now has a time limit.
  - P3: when this device refuses the connection, or the mesh client is not connected, tries are at most 30 s apart. Other failures keep the 5 min ceiling.
- **Tests:** `cd packages/client-runtime && vp test run stories/ConnectionLifecycle.story.ts src/state/server.test.ts --maxWorkers 1` (red 9 failed, green 42 passed before P3). With P3: `vp test run src/connection src/rpc stories src/state/server.test.ts --maxWorkers 1` (296 passed). P3 red: `expected 256000 to be less than or equal to 30000`.
- **Not done:** A4, A5 and the late-resume half of A2. One existing test in `server.test.ts` was rewritten.

### T: SSH tunnel (B3, B4, B7, B9, F6)

- **Files:** `packages/ssh/src/auth.ts`, `tunnel.ts`, `tunnel.test.ts`; `apps/server/src/cli/sshHelper.ts` and test.
- **Behaviour:**
  - Only a failure of `ssh` itself (exit 255) can open a password prompt. Remote log text cannot.
  - A dead tunnel reports its error at once.
  - Closing all tunnels also closes those still starting.
  - The tunnel port stays on loopback even with `GatewayPorts yes` in the user's SSH config.
  - Readiness waits on the host ignore clock steps.
  - Log change: the remote log tail moved from `ssh.tunnel.ready.failed` to `ssh.tunnel.ready.failed.remoteLog`.
- **Tests:** `cd packages/ssh && vp test run --config ../../vite.config.ts --dir . --maxWorkers 1` (green 86 passed, 1 known IPv6 failure); `cd apps/server && vp test run src/cli/sshHelper.test.ts --maxWorkers 1` (green 3 passed).
- **Not done:** F7 (counting passes could overrun the launch lock's time budget), B8, B10.

### Da: T3 Connect recovery (D-1, D-2, D-3/F3, outbound half of D-9)

- **Files:** `apps/server/src/cloud/managedTunnelStartup.ts`, `relayResponse.ts`, `CloudLink.ts`, and `managedTunnelStartup.test.ts`, `relayResponse.test.ts`, `CloudLink.lifecycle.test.ts`.
- **Behaviour:** a tunnel rejection wakes a waiting recovery once. A clock set back cannot stretch the cooldown. When the relay refuses a proof and its `Date` header shows this machine's clock is off, the host retries and logs the clock instead of marking the link revoked.
- **Tests:** `cd apps/server && vp test run src/cloud/relayResponse.test.ts src/cloud/CloudLink.lifecycle.test.ts src/cloud/managedTunnelStartup.test.ts src/cloud/CloudLink.test.ts --maxWorkers 1` (green 57 passed).
- **Not done:** a host whose clock stays wrong still cannot recover. Not verified: that the live relay sends `Date`. Not run by the fixer: `http.test.ts`, `up.connect.test.ts`, `CliState.test.ts`, which import the changed code.

### Db: cloudflared supervision and status (F1, F2, F4, F11, F14, D-4 to D-8)

- **Files:** `apps/server/src/cloud/ConnectReachability.ts`, `ManagedEndpointRuntime.ts` and tests.
- **Behaviour:** sleep is detected by a clock gap of 60 s or more. After it, status is rechecked within about 33 s and restart counters start fresh. A `cloudflared` that fails to start is retried at 1 s, doubling to 60 s. DNS failures are named as DNS. Two harmless lookups are logged at Info.
- **Tests:** `cd apps/server && vp test run src/cloud/ConnectReachability.test.ts src/cloud/ManagedEndpointRuntime.test.ts --maxWorkers 1` (red 15 failed, green 49 passed).
- **Not done:** D-5 for a host that is awake but offline.

### Gauth: sign-in and proofs (G2, G3, F5, F9)

- **Files:** `packages/client-runtime/src/connection/errors.ts`, `src/authorization/service.ts`, `src/relay/managedRelayState.ts`; tests `src/connection/errors.test.ts`, `src/relay/managedRelayState.test.ts`, `stories/Authorization.story.ts`.
- **Behaviour:** clock-skew refusals retry with backoff instead of blocking. One "replayed proof" refusal is retried once with a new proof; a second one blocks. Renewal rechecks the clock at least every 60 s.
- **Tests:** `cd packages/client-runtime && vp test run stories/Authorization.story.ts src/connection/errors.test.ts src/relay/managedRelayState.test.ts --maxWorkers 1` (red 6 failed, green 32 passed).
- **Not done:** G5. The one-time pairing exchange has no replay retry, because a new proof would not help there.

### Dlow: desktop updater, window, startup (E6, E7, E8/F10, desktop half of F15)

- **Files:** in `apps/desktop/src/`: `updates/DesktopUpdates.ts`, `window/DesktopWindow.ts`, `backend/DesktopHomeOwner.ts` and tests.
- **Behaviour:** a failed update check is retried after 2, 4, 8 and 16 min. A download cut by sleep or a network change does not use up an attempt (at most 5 times per version per run). Crash reload and one startup wait ignore clock steps.
- **Tests:** `cd apps/desktop && vp test run src/updates src/window/DesktopWindow.test.ts src/backend/DesktopHomeOwner.test.ts --maxWorkers 1` (red 7 failed, green 111 passed).
- **Not done:** resuming a download in place (needs an edit to the `electron-updater` patch); the `apps/server/src/cli/connect.ts` half of F15.

## Wave 2

### M1: what a host reports, and mesh docs (server half of C1 and C2)

- **Files:** `apps/server/src/startupAccess.ts`, `apps/server/src/environment/DirectEndpoints.ts` and tests; `docs/user/cloudflare-mesh.md` (new), `docs/user/README.md`, `docs/user/remote-access.md`, `docs/internals/05_remote.md`, `docs/internals/06_t3-connect.md`.
- **Behaviour:** a host marks private addresses on a VPN adapter with `vpn`. With `--lan`, the printed pairing address prefers a real LAN adapter. What the server listens on is unchanged.
- **Tests:** `cd apps/server && vp test run src/environment/DirectEndpoints.test.ts src/startupAccess.test.ts --maxWorkers 1` (red 2 failed, green 29 passed). Two more tests need IPv6 and are unverified: `PrivateNetworkListener.test.ts` and `pair.test.ts`, one case each.
- **Not done:** opening the port on a VM's Cloudflare adapter (owner decision). `--host 0.0.0.0` without `--lan` still prints the first external address.

### M2: VPN routes, diagnosis, translations (client half of C1; B2, B5/E5)

- **Files:** in `packages/client-runtime/src/connection/`: `catalog.ts`, `routes.ts`, `onboarding.ts`, `model.ts`, `diagnosis.ts`, `driver.ts`, `index.ts`, `sshFailure.ts` (new) and tests; `src/environmentAccess.ts` and test; `stories/VpnRoutes.story.ts` (new); the web and mobile translation files.
- **Behaviour:** flagged addresses become VPN routes: 15 s health checks, same rank as Tailscale, label "VPN". A token paired over such a plain-HTTP address is not reused on plain-HTTP LAN addresses. New headlines and steps for a refused connection, a disconnected mesh client and an unreachable VPN route.
- **Tests:** `cd packages/client-runtime && vp test run src/connection src/rpc src/environmentAccess.test.ts stories --maxWorkers 1` (green 300 passed). Red per file: routes 6 failed, diagnosis and sshFailure 2 failed, VpnRoutes 2 failed, environmentAccess 1 failed.
- **Translations:** 9 new web keys and 10 mobile keys in all ten languages, none left in English. No native speaker has read them.
- **Differs from the design:** the driver also marks failures whose hop is already `server`, because the design's condition could never be true.

### M3: SSH failure kinds and Cloudflare client status (main-process half of B2, B5/E5, B6/E3/E4)

- **Files:** `packages/ssh/src/connectFailure.ts` and `packages/shared/src/cloudflareOne.ts` (new, with tests), one export line in each package's `package.json`; `apps/desktop/src/ssh/DesktopSshEnvironment.ts` and test (new), `apps/desktop/src/ipc/methods/sshEnvironment.ts`.
- **Behaviour:** the desktop classifies why `ssh` failed and, for path failures, reads `warp-cli status` (read-only, cached 5 s). A hung client can delay the error by about 3 s. Unanswered prompts carry a typed marker. New log line: `ssh.environment.connect.failed`.
- **Tests:** `cd packages/ssh && vp test run --config ../../vite.config.ts --dir . src/connectFailure.test.ts --maxWorkers 1` (18 passed); `cd packages/shared && vp test run src/cloudflareOne.test.ts --maxWorkers 1` (11 passed); `cd apps/desktop && vp test run --maxWorkers 1 src/ssh src/ipc/methods/sshEnvironment.test.ts src/app/DesktopApp.test.ts` (red 6 failed, green 17 passed).
- **Not done:** failures without an exit code are not classified. A prompt opened by a disconnect is not marked.

### M4d: network signal and pairing addresses (desktop half of E2 and C2)

- **Files:** in `apps/desktop/src/`: `backend/DesktopNetworkChanges.ts` (new), `backend/DesktopServerExposure.ts`, `backend/tailscaleEndpointProvider.ts` and tests; `main.ts`, `preload.ts`, `ipc/channels.ts`, `window/DesktopWindow.ts`.
- **Behaviour:** the app checks its network addresses every 5 s and signals when one is added, at most once per 30 s. "Local network" never shows a mesh address; it is offered as "VPN IP" instead.
- **Tests:** `cd apps/desktop && vp test run src/backend/DesktopNetworkChanges.test.ts src/backend/DesktopServerExposure.test.ts src/backend/tailscaleEndpointProvider.test.ts src/window/DesktopWindow.test.ts --maxWorkers 1` (red 3 failed and one file did not load, green 50 passed).
- **Not covered:** an adapter that keeps its address while the mesh is down gives no signal. The 30 s ceiling covers that case.
- **Stricter than the design:** if the mesh is the only network, "Local network" is absent.

### G4: messages with a lost reply

- **Files:** `packages/client-runtime/src/state/threadCommands.ts`, `state/runtime.ts`, `operations/commands.ts` and tests; `apps/web/src/components/chat/useComposerSend.ts`, `ChatView.browser.test.tsx`; `apps/mobile-nitro/src/features/thread/Composer.tsx`; one line in each mobile translation file.
- **Behaviour:** the message stays shown as sent and is resent with the same command ID until the host answers. After 5 unanswered rounds the text comes back as "Message may not have been sent".
- **Tests:** `cd packages/client-runtime && vp test run src/operations src/state/threadCommands.test.ts src/state/resumeThread.test.ts src/state/runtime src/state/threads-sync.test.ts src/unconfirmedSideChatFork.test.ts --maxWorkers 1` (153 passed); `cd apps/web && vp test run src/components/ChatView.browser.test.tsx --maxWorkers 1` (38 passed, needs a Playwright browser).
- **Not done:** reusing IDs after the cap, and for Resume and some mobile sends. The `mobile-nitro` wording is type-checked only.

### PKG: T3² side-by-side build

- **Files:** `scripts/build-desktop-artifact.ts` and test, `scripts/lib/desktop-flavor.ts` (new) and test; in `apps/desktop/`: `vite.config.ts`, `src/main.ts`, `src/app/buildFlavor.ts` (new) and the identity, profile, link, port, CLI, update and WSL modules listed in [raw/fix-PKG.md](./raw/fix-PKG.md); `docs/operations/t3sq-side-by-side-build.md` (new), `docs/README.md`.
- **Behaviour:** `--flavor t3sq` builds "T3²" with its own app ID, folder, profile, home (`~/.t3sq`) and port range (from 4773), updates off, WSL server off, and no claim on `t3code://` links. Without the flag the build is the official one. Windows only.
- **Tests:** `cd scripts && vp test run --config ../vite.config.ts --dir . build-desktop-artifact.test.ts lib/desktop-flavor.test.ts --maxWorkers 1` (red 1 failed, green 34 passed); `cd apps/desktop && vp test run src/app/{DesktopEnvironment,DesktopUserData,DesktopClerk,DesktopCliShim,DesktopCliCommand,DesktopAppIdentity,DesktopApp}.test.ts src/backend/DesktopBackendConfiguration.test.ts src/updates/DesktopUpdates.test.ts src/wsl/DesktopWslEnvironment.test.ts --maxWorkers 1` (red 7 failed, green 109 passed and 1 failed; that Linux AppImage test fails the same way without the change).
- **Not done:** no installer was built.

## Last wave

### P1: window side of SSH environments (B1/E1, F8, and the window half of B2, B5/E5, B6/E3/E4, E2)

- **Files:** `apps/web/src/connection/platform.ts`, `apps/web/src/components/settings/ConnectionsSettings.logic.ts` and tests.
- **Behaviour:** a reconnect takes over the unfinished SSH setup of the interrupted attempt, so one setup per host runs at a time. An expired password prompt blocks like a cancelled one. Error text no longer decides blocking, except the exact texts of older desktop builds. The new network signal wakes connections. Forms and details no longer show internal markers.
- **Tests:** `cd apps/web && vp test run src/connection/platform.test.ts src/connection/desktopLocal.test.ts src/connection/storage.test.ts src/components/settings/ConnectionsSettings.logic.test.ts --maxWorkers 1` (red 20 failed, green 59 passed).
- **Not done:** cancelling a setup already running in the main process; the cached sign-in refresh in F8.

### P2: leftovers (G3 for HTTP, inbound half of D-9, 0.1.17 launch script, docs)

- **Files:** `packages/ssh/src/tunnel.ts`, `tunnel.test.ts`, `launcherTestHarness.ts`; `packages/client-runtime/src/state/environmentHttpAuth.ts`, `stories/EnvironmentHttpAuth.story.ts`; `apps/server/src/cloud/CloudMintKeys.ts` and test; `docs/user/t3-connect-troubleshooting.md`.
- **Behaviour:** the launch script waits for a 0.1.17 host that is still starting. A GET refused as "replayed" is sent once more with a new proof. A host with a wrong clock logs that, at most every 10 min.
- **Tests:** `cd packages/ssh && vp test run --config ../../vite.config.ts --dir . src/tunnel.test.ts --maxWorkers 1` (57 passed, 1 known IPv6 failure); `cd packages/client-runtime && vp test run stories/EnvironmentHttpAuth.story.ts stories/Authorization.story.ts --maxWorkers 1` (33 passed); `cd apps/server && vp test run src/cloud/CloudMintKeys.test.ts --maxWorkers 1` (9 passed). Each had one red test first.
- **Not done:** a direct POST refused as "replayed" is not repeated, because the host may already have acted on it.
