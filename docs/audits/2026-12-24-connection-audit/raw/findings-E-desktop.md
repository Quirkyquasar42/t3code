# Findings E: Electron desktop shell (HEAD 07d2547b1)

All by code reading. No test or app run was made. "Confirmed" = path read end to end.
Severity count: H 1, M 3, L 4.

## E1 (H, confirmed) Interrupted SSH reconnects keep running in the main process and queue up ahead of the live one

- Where: `apps/web/src/connection/platform.ts`, `prepareDesktopSshEnvironment`, saved-token branch (`bridge.ensureSshEnvironment(input.target, { issuePairingToken: false })`). Main side: `packages/ssh/src/tunnel.ts` `ensureEnvironment` -> `withTargetLock` (~L2555), `apps/desktop/src/ipc/DesktopIpc.ts` `handle` (runPromise, no cancel path).
- Wrong: an IPC invoke cannot be cancelled. The file knows this ("IPC keeps running after its waiter is interrupted") and `ensureDesktopSshEnvironment` + `pendingSshSetups` let a retry adopt the abandoned promise. Only the pairing path uses it. The saved-token path, which is every normal reconnect (`resolver.ts` makeSshBroker), calls the bridge directly with no adoption.
- Trigger: `supervisor.ts` `waitForEstablishmentInterrupt` ends a running attempt on "Retry now" (resetRetryState set), on `application-active-long` (system resume), and on offline. Each one leaves an orphan ensure and starts another.
- Scenario: the mesh black-holes packets. Each `ssh` waits ConnectTimeout=10 s. Five presses of Retry during "preparing" give five serial 10 s dials on one FIFO target lock; the attempt on screen is last, so it reports nothing for ~50 s. The establishment clock is paused while an SSH-only entry is "preparing" (supervisor ~L1565), so no timeout rescues it. If ssh connected and then the path died, each orphan can hold the lock ~45 s (ServerAlive 15x3).
- Resume case: a setup frozen by sleep is meant to be restarted ("likely stuck"), but the new attempt waits behind the same stuck ssh. Orphans also delay `disconnectEnvironment` (same lock).
- Limits: once the path is back, the first queued ensure builds the tunnel and the rest only probe it, so the queue then drains fast. In the logged incident most dials failed in <100 ms, so this was an aggravator at most, not the cause. FIFO order means an orphan runs before the newer request, so I found NO case of an old request closing a newer request's tunnel.
- Smallest fix: route the saved-token branch through the same adopt-abandoned map, with `issuePairingToken` in the key (a non-pairing result must never be adopted by a pairing caller) and also forget that key in `disconnect`. Better follow-up: an abort channel so main interrupts the ensure; adoption alone still waits for an ssh stuck since before sleep.
- Test: `platform.test.ts`, copy "adopts interrupted setup" (~L165) with `bearerToken` set: hold the ensure promise, interrupt, call prepare again, expect `ensureSshEnvironment` called once. Fails today (twice).

## E2 (M, confirmed logic; Chromium API part plausible) No nudge when the mesh/VPN adapter returns after the resume signal

- Where: `apps/web/src/connection/platform.ts` `networkPathChanges`, `layerConnectivity`, `layerWakeups`; `apps/desktop/src/window/DesktopWindow.ts:1477`; `packages/client-runtime/src/connection/wakeups.ts` `reachesConnectionSupervisor`.
- Wrong: `resume` is forwarded at once, one time, with no network check. Later signals are: `online` (not fired if Wi-Fi made `navigator.onLine` true before the mesh came up, or if a virtual adapter kept it true), `navigator.connection.type` (from my knowledge of Chromium it is undefined on desktop Windows unless an experimental flag is on; the app sets none, so this listener returns early), visibilitychange (not fired for a window that stays visible), and focus, which is filtered out before the supervisor.
- Scenario: wake at t0, resume resets the ladder, WARP is up at t0+8 min. The ladder is at its ceiling (`RETRY_MAX_DELAY_MS` 300 s, jittered 150-300 s), so SSH environments can stay down up to 5 more minutes, even while the user clicks inside the window. In the incident the ladder only reached ~23 s because attempts kept succeeding or were reset.
- Fix: in the main process, after `resume`, poll `os.networkInterfaces()` (e.g. every 2-5 s for some minutes; `DesktopNetworkInterfaces` already wraps it) and, when the set of non-internal addresses changes, send a channel that the web maps to `network-changed`. That reason already resets backoff. Debounce it: a flapping mesh must not reset the ladder on every flap (e.g. act on added addresses only, at most once per 30 s).
- Test: main: fake interfaces + TestClock, resume, add 10.88.99.x -> one event, no change -> none. Web: event -> `network-changed`.

## E3 (M, confirmed) Any SSH error text containing "cancel" becomes a permanent authentication block

- Where: `apps/web/src/connection/platform.ts` `sshPreparationError`: `message.toLowerCase().includes("cancel")` -> `ConnectionBlockedError(authentication)`.
- Wrong: the check runs on the flattened IPC string, which holds the full ssh stderr (`normalizeSshErrorMessage` in command.ts/tunnel.ts). Blocked parks the supervisor with no timer (`waitForSignal`), so auto-reconnect stops and the user sees an authentication problem.
- Scenarios: (a) the remote server is slow to start; the launch script writes the last 80 lines of `server.log` to stderr (tunnel.ts ~L1292) and one line has "canceled"/"cancelled"; (b) a ProxyCommand such as `cloudflared access ssh` reports "context canceled" on a network drop; (c) the host alias or a banner contains "cancel".
- Real user cancels do not need the match: main returns a typed `DesktopSshPasswordPromptCancelledType` value, which `preload.ts` `unwrapEnsureSshEnvironmentResult` turns back into a plain Error, losing the type.
- Fix: carry a fixed marker from preload (same idea as `[ssh_http:500]`; error props do not survive contextBridge) and match only that.
- Test: `ensureSshEnvironment` rejecting with "Error invoking remote method ...: SshCommandError: ... context canceled" -> expect ConnectionTransientError. Fails today.

## E4 (M, confirmed) A timed-out SSH password prompt is retried for ever and pops the window back up

- Where: `apps/desktop/src/ssh/DesktopSshPasswordPrompts.ts` `DesktopSshPasswordPromptCancellation` includes TimedOut and ServiceStopped; web `sshPreparationError` as in E3.
- Wrong: main classes a timeout as a cancellation and returns the cancelled result with the text "SSH authentication timed out for X." The web looks for "cancel", does not find it, and makes it transient `remote-unavailable`.
- Scenario: a password/2FA host drops while the user is away. Prompt opens, times out after 3 min, backoff, reconnect, new prompt, without end. Each prompt restores a minimised window and tries to focus it, and makes a failed login on the host.
- Not the owner's case if his three hosts use keys.
- Fix: the same marker as E3 (one change fixes both). Test: bridge rejects with the cancelled marker and "timed out" text -> expect blocked/authentication.

## E5 (L, confirmed) SSH failures never qualify for the accelerated retry after a wake

- Where: `sshPreparationError` always sets reason `remote-unavailable`; `supervisor.ts` ~L1900 `retryAfterWake` accepts only `network | transport | timeout`.
- Scenario: the user returns to the window (`application-active`) while an SSH setup is running and it then fails with "Connection aborted" or a connect timeout. Other route kinds retry after 1-2 s; SSH keeps the old, up to 300 s delay. `wokeDuringSetup` is consumed.
- Fix: classify connect-level text (`connect to host ... port`, `Connection reset|aborted|timed out|refused`, `Network is unreachable`, and the local `connect to host ...: Permission denied`) as `network`. Same place is right for the mesh "refused locally" diagnosis.
- Note: `isSshAuthFailure` (auth.ts:279) needs `permission denied (publickey...)`, so WSAEACCES does NOT open a password prompt or drop the saved secret. Not a bug.
- Test: rejected ensure with the incident's text -> reason `network`; existing supervisor wake test with that reason.

## E6 (L, confirmed) Sleep or a network change uses up the background update download budget

- Where: `DesktopUpdates.ts` `updateDownloadAttempts` / `downloadAvailableUpdate`; `patches/electron-updater@6.8.9.patch` `isDownloadStall`.
- Wrong: an attempt is recorded before bytes move. Only "Request timed out" / `net::ERR_TIMED_OUT` resume in place. `ERR_NETWORK_CHANGED`, `ERR_CONNECTION_RESET`, `ERR_NETWORK_IO_SUSPENDED`, `ERR_INTERNET_DISCONNECTED` fail at once.
- Scenario: two drops during the download of one version: first sets retryAt +24 h, second sets it to null, so that version is never fetched in the background again. Manual download still works. Background downloads run only on machines measured as always-on, so my-laptop is probably unaffected.
- Fix: add those codes to `isDownloadStall` (resume with Range is already there, 3 retries). Test: `ElectronHttpExecutor.test.ts` stall case emitting `net::ERR_NETWORK_CHANGED`.

## E7 (L, confirmed) After a wake, update checks give up for up to an hour if the network needs more than ~2 min

- Where: `DesktopUpdates.ts` `startUpdatePollers` / `pollForUpdates`: check at resume+15 s, one retry 2 min later, then only the hourly poll.
- Scenario matches the incident's ERR_NAME_NOT_RESOLVED failures: both tries fail, UI shows an update error until the next hourly poll. No permanent stall (see below).
- Fix: optional; repeat the retry a few times with growing delay while `lastCheckFailedRef` is true. Test: harness `resume`, fail 2 checks, expect a third before 1 h.

## E8 (L, confirmed, rare) Renderer crash recovery uses the wall clock

- Where: `DesktopWindow.ts:1239-1275` (`Clock.currentTimeMillis`, 3 attempts / 60 s window).
- Scenario: three renderer crashes, then the clock steps back by N before the next one: old timestamps look "in the future", never expire, and `reloadInMs = oldest + 60 s - now` is about N, so the main window stays blank for N.
- Fix: `Clock.monotonicTimeNanos`. Test: three crashes, set clock back 1 h, crash, expect reload within 60 s.
- Same family, not worth its own fix: `isRejectedSecondaryBootstrap` in platform.ts (WSL backends only).

## Checked, no bug found

- Resume delivery to windows: only the main renderer has the app preload and owns the connections; `isTrustedSender` limits IPC to it; pop-outs get no signal by design. If the page is loading, the send waits for did-finish-load. IPC messages queue for a busy renderer. One listener is shared (`Stream.share`), so one delivery per OS resume event. Whether Windows emits duplicate or missing resume events under Modern Standby was not testable here.
- Order on resume: `markTunnelsUnverified` runs synchronously in main, before any renderer-triggered ensure can arrive.
- Two callers for one host: serialised by `targetLocks`.
- Backend child (127.0.0.1): no liveness timer that a sleep could trip; restarts only on real exit; readiness wall-clock use only paces probes.
- Updater lock: "check" is released by `Effect.ensuring`; Electron requests get a 60 s idle timeout from the patch. "Skipping update check while another update action runs" is harmless: the running check owns its own retry. A failed check keeps an available or downloaded update.
- Tunnel claims (`SshOnboardingClaims`): released on navigation, crash and window destroy.
- Host power telemetry: a missed resume self-heals on a later sample.
