# Cross-check packet for the independent reviewer

Review `git diff 07d2547b1...claude/connection-audit` in `Quirkyquasar42/t3code`. The audit and the fixes were done by one team of agents, so treat every claim here as unproven until you have read the code or run the test.

- What each chunk changed: [CHANGES.md](./CHANGES.md). Findings and status: [README.md](./README.md). Full reports: [raw/](./raw/).
- Lists marked **verbatim** are copied from the fix reports. They keep the authors' wording, including references to line numbers and to `/home/claude/audit/...`. Those logs and scratch files were left in the cloud workspace and are not in the repository.
- Nothing was run on Windows, in Electron, with a real `ssh`, a real `cloudflared`, a real `warp-cli`, or against the live relay.

## Invariants that must still hold

Try to break these first.

1. **A revoked credential still blocks.** `session_revoked` and `session_expired` end in `blocked`, also when the clock is off. A revoked T3 Connect link is still marked revoked at once when the host's clock is right. Tests: `Authorization.story.ts`, `CloudLink.lifecycle.test.ts`.
2. **Nothing refused before is accepted now.** No signature, expiry or proof check was changed on the server.
3. **No kill or lock line in the remote SSH scripts changed.** Two nearby inputs did: the readiness wait uses a monotonic clock, and `owner_elsewhere` output counts only on exit 0. Readiness exit code 2 can still lead to `kill -9` in `managed_server_stopping`.
4. **No new listening address.** The `vpn` flag is added after the addresses are chosen. T3²'s own port range starts at 4773.
5. **No token, proof, key or credential is logged.** New log lines: `ssh.environment.connect.failed`, `ssh.tunnel.ready.failed.remoteLog` (holds remote log text, as an existing line did before), two clock warnings, and two `cloudflared` lines.
6. **A real SSH login failure still prompts, and a refused connect never does.** `Permission denied (publickey,password)` with exit 255 prompts. `connect to host ...: Permission denied` does not.
7. **Retry and wake still reset the delay and dial at once**, except a retry during `opening` or `synchronizing`, which waits for that attempt.
8. **Older builds can still read saved environments.** `vpn` is a new optional key. No new value was added to `network` or `kind`, because an older client then discards the whole catalog.
9. **A pairing never takes over a plain reconnect's SSH setup**, or the reverse. Removing an environment forgets both.
10. **Resends of one message keep one command ID**, up to the cap of 5 rounds.
11. **A direct POST is never repeated automatically** after a `replay` refusal.
12. **Without `--flavor`, the desktop build is the official one.**

## Chunks by risk, highest first

### 1. Reconnect core (S, P3)

`packages/client-runtime/src/connection/supervisor.ts`, `src/state/server.ts`. Every client and every route goes through this loop.

**Behaviour changes to challenge (verbatim, fix-S.md):**

1. **Retry during a hung socket open waits.** A retry pressed while an attempt is `opening` / `synchronizing` used to
   redial at once. Now it waits for that attempt's own deadline (up to 15 s for a socket that never opens), then
   redials at once. The other choice (restart on a second press in the same stage) keeps starving a slow host under
   repeated presses, which is the reported defect.
2. **A silent socket found by the session's own check passes through `backoff`.** The first one retries after
   125-250 ms instead of 0 ms; later ones in a row wait 4 s, 8 s and so on. A wake, a Retry or an offline report
   still replaces it at once.
3. **Route cool-down now fires for stalling sessions** (second unstable loss in a row, two or more routes). A flaky
   preferred route is left for 5 minutes in favour of the next one.
4. **Adopted SSH replacement is bounded.** If its SSH setup needs more than about 15 s after adoption, the attempt
   ends with "did not respond during connection setup", waits 2 s and dials again; the pending SSH setup is adopted by
   that dial (`pendingSshSetups` in `platform.ts`), not restarted. The precise SSH error then arrives one attempt later.
5. **The 15 s extension applies to offline-report probes too**, and only when a frame arrives. An asymmetric stall
   (frames in, nothing out) on a remote route now takes 15 s to detect after a retry instead of 3 s.
6. **The nudge needs one quiet second.** A stream that emitted more often than once a second for ever would never
   nudge. The supervisor publishes only on change, and nothing publishes during `backoff` or `blocked`.
7. **A pending retry outranks a block.** If a retry was left for an attempt and that attempt ends blocked (sign-in,
   version), the loop dials once more before it parks.
8. **Monotonic time and sleep.** Where the monotonic clock does not run during system sleep, a session younger than
   30 s at suspend is not "stable" after the wake. Every wake signal still resets the ladder; a plain browser has no
   such signal (A4).
9. **Rewritten unit test** (A1b above).

**Added by P3** (from fix-S.md): `sshFailure.ts` sets `mesh_disconnected` also for `timeout` and `unreachable` when the Cloudflare client is not connected. Those get the 30 s ceiling too, although a timeout is not a cheap local refusal.

### 2. Window side of SSH environments (P1)

`apps/web/src/connection/platform.ts`. This is the fix for the only high finding, B1/E1.

**Behaviour changes to challenge (verbatim, fix-P1.md):**

1. **The live attempt can report an old attempt's failure.** It adopts the setup started by the interrupted attempt.
   If that setup then fails, the fresh attempt fails with it and the next dial waits one backoff step (1 to 2 s after
   a reset). Before, the fresh attempt queued behind it and ran its own launch.
2. **A setup stuck since before a sleep is still waited for.** Same wait as before (it held the per-host lock), but
   now with nothing queued behind it. Removing the wait needs an abort channel in main (handoff item 2).
3. **A stale success can be adopted.** A setup that started before a system resume can finish with a tunnel that
   main marked unverified. Before, the queued second ensure probed again in main. Now the websocket fails first and
   the next attempt repairs it: one extra cycle.
4. **Two saved environments on the same host share the pending setup** (the key is the SSH target, not the connection).
   One can adopt the other's interrupted setup. Same tunnel, and identity is checked afterwards, so I see no harm.
5. **A timed-out prompt now needs a signal.** A password host whose prompt expired while the user was away stays
   "blocked" until Retry, the window becoming visible, a resume or a network signal. It no longer retries on a timer.
6. **The new network signal can re-open a password prompt.** Any signal ends the blocked wait, and the desktop signal
   now fires up to once per 30 s on a flapping mesh. This also applies to a prompt the user cancelled (handoff item 1).
7. **"cancel" in error text is now a retry, not a block.** A failure that older code parked as "authentication"
   because the remote log said "cancelled" now retries on the ladder. That is the intended fix.
8. **The marker is accepted behind the IPC prefix too** (M0's parser strips it). ssh output that _starts_ with the
   literal `[ssh_auth_cancelled:user] ` would block. Text with the marker later in the line does not (tested).
9. **Blocked detail text changed**: the marker and prefixes are removed, so it reads `SSH authentication cancelled for X.`
10. **`remote-unavailable` became `network` / `timeout` / `transport` for marked SSH failures**, which enables the fast
    retry after a wake and M2's diagnosis, including its item 3 (the Cloudflare headline can be wrong for a host that is
    not on the mesh).
11. **The add-environment form strips more.** Any `XxxError: ` tag and any IPC channel prefix are removed, not only
    `Ssh...Error:` on the ensure channel.
12. **F8 clamp gives one early retry** when the clock steps back by more than about 3 s right after a rejection.
    One extra token exchange; the delay then doubles from the new time.

### 3. SSH tunnel (T, and P2's launch-script line)

`packages/ssh/src/tunnel.ts`, `auth.ts`, `apps/server/src/cli/sshHelper.ts`. fix-T.md has no "challenge" list. These are its known limits.

**Verbatim, fix-T.md:**

- B3: if ssh drops (exit 255) just after the remote script has printed its log tail, that text can still match. Narrow window.
- B7: `closeAllTunnels` does not stop a remote launch command already running, and a request queued behind it can still start a new tunnel. A permanent "closed" flag was not added because a failed update install calls `closeAllTunnels` and then keeps running.

**Also check:**

- `GatewayPorts=no` rests on the OpenSSH manual only. It also keeps `LocalForward` lines in the user's config on loopback inside T3 Code's own `ssh`.
- `closeAllTunnels` and a tunnel that finishes starting at the same moment: exactly one side must close the scope.
- The `owner-elsewhere` test uses a stub that prints help and exits 1. The real 0.1.17 archive was not run.

### 4. T3 Connect recovery and credentials (Da, Db, P2's `CloudMintKeys.ts`)

`apps/server/src/cloud/`.

**Behaviour changes to challenge (verbatim, fix-Da.md):**

1. Skew now retries forever instead of stopping after one 401. A host with a permanently wrong
   clock sends one recovery/registration request every 2-5 min and logs a warning each time.
2. During startup with a skewed clock, `registerManagedTunnel` keeps retrying, so the steps after it
   in `server.ts` (startup recovery request, CLI link reconcile) wait, as they already do while the
   relay is unavailable. After the 10 min window the confirmed-origin connector is started.
3. Linking from the app on a skewed host (`applyRelayConfig`): 3 quick attempts, then the caller gets
   the clock message instead of `origin-unconfirmed`; the fresh link is no longer marked revoked.
4. Trusting `Date`: it arrives in the same TLS response as the 401. Someone able to forge it could
   already forge the 401; forging `Date` only delays the "revoked" mark. A proxy that rewrites
   `Date` could do the same.
5. Thresholds 60 s ahead / 110 s behind. In the band a few seconds wide around them a real
   revocation can be read as skew (retry, not marked) or skew as revocation (old behaviour).
6. A tunnel rejection now causes one extra relay call per recovery, at once, also when the relay
   answered 5xx without `Retry-After` (not only on transport failure).
7. A recovery woken by a rejection sets `rejectionTried` (when its cooldown is the base one), so the
   next rejection in the same streak backs off (4 min) instead of getting the 2 min fast pass.
8. D-3 uses max(wall span, monotonic span), not monotonic alone. A forward wall-clock step still
   shortens or skips a cooldown, as before.
9. `Effect.retry` was replaced by a hand-written loop over `Schedule.toStep`. Same schedule and same
   `isRetryable` test; defects and interrupts are not retried, as before.

**Behaviour changes to challenge (verbatim, fix-Db.md):**

1. A forward wall-clock step of 60 s or more on an awake host counts as a sleep. It costs one extra check and restarts the 2 or 3 minute counts. A clock that jumps forward every couple of minutes would keep postponing the dead-connector restart.
2. After every sleep the not-ready wait drops from up to 30 min to 3 min. A laptop that wakes for more than 3 minutes at a time while offline will restart cloudflared once per wake.
3. D-4's retry has no attempt limit. It ends only when a connector runs, T3 Connect is turned off, the failure is no longer a spawn failure, or the server stops. The rate matches the existing crash-loop limit (one per 60 s), plus one or two warning lines per attempt in relay-client.ndjson. It also covers a failed start after a cloudflared update or a switch to HTTP/2.
4. Each wake adds one reachability check, which also marks a 5 minute "always on" slot. A machine that wakes very often could look slightly more always-on.
5. `dns_failed` now also covers Cloudflare's edge names; its help link lands on a section about the T3 Connect address (handoff-Db.md, item 1).
6. The two background lines are Info, not Debug, so they still appear every 5 minutes under WARP.
7. The new reason, hint and fix texts are English server strings like the existing ones. No translation catalog holds these strings, so none was changed.

D-7 source check: both messages were found in cloudflared's `master` on GitHub, inside periodic refresh loops that only log the error. The pinned 2026.11.2 source was not checked.

### 5. DPoP proofs and sign-in (Gauth, P2's `environmentHttpAuth.ts`)

`packages/client-runtime/src/authorization/service.ts`, `src/connection/errors.ts`, `src/relay/managedRelayState.ts`.

**Behaviour changes to challenge (verbatim, fix-Gauth.md):**

1. **Skew no longer shows "blocked".** The UI says "Failed to connect. Reconnecting..." with the same clock hint, and it retries for as long as the skew lasts (up to 5 min apart). After the clock is corrected, reconnecting can take up to one backoff step; a wake or network change shortens it.
2. **Callers that give up on `blocked` now wait** during skew, as they do for a network failure (for example `awaitSession` in `operations/commands.ts`, up to its own timeout).
3. **Several routes:** if a direct route's host revoked this device AND the relay route fails on skew, the environment stays in backoff until the skew ends, because the driver ranks a transient error above a refusal. This already happens when the relay is down. With the skew gone it ends in blocked. A single route with a revoked session blocks as before (tested, single T3 Connect route).
4. **Replay retry:** is one immediate retry acceptable for a security-relevant refusal? It uses the same key and a new `jti`, and the host still judges it in full. A retried relay `/connect` can leave one unused bootstrap credential, as any lost reply does today.
5. **The renewal loop for T3 Connect sockets no longer ends at token expiry**; it ends when the socket's scope closes or on a blocked error. If a dead socket goes unnoticed it can try once a minute until then.
6. **A forward clock jump that makes the token look expired causes one early renewal** (one extra mint per jump), within a minute of the jump.
7. Forced renewal after a backward step removes the stored T3 Connect token before the new one arrives. It is within 60 s of its real expiry by then.
8. `isHostCredentialRefusal` lost its `clock_skew` exception: no blocked error carries that cause any more.

**For a reviewer (verbatim, fix-P2.md; item 3 belongs to section 4):**

1. **POST on a direct connection still fails on one `replay`.** The host may already have acted on the first copy (for example, created a pairing link). The brief said "retry once"; the handoff limited it to requests safe to repeat, and I followed the handoff.
2. A T3 Connect GET with `replay` now keeps its token (before: a new token was minted through the relay). T3 Connect POSTs are unchanged: they still retry once with a new token.
3. The clock warning is worded "may be wrong": a genuine relay request delivered very late gives the same result. It logs the claim code and token type only, never the token; claims are checked after the signature, so a forged token cannot trigger it. HTTP answers are unchanged.

### 6. Send outcome (G4)

`packages/client-runtime/src/state/threadCommands.ts`, `src/operations/commands.ts`, `apps/web/src/components/chat/useComposerSend.ts`, `apps/mobile-nitro/src/features/thread/Composer.tsx`. fix-G4.md has no "challenge" list.

**Residual cases (verbatim, fix-G4.md):**

- **After the cap** (5 unanswered rounds) the text returns to the composer, labelled as unknown, and sending it then uses a new id, so a duplicate is still possible there. A prototype that reuses the ids for an unchanged draft is in `g4-alt/retained-ids.patch`. It adds about 190 lines, over the brief's limit, so it is not applied.
- **Reload while pending** loses the text if the message never arrived. This was already so during reconnect backoff; it now also applies while the environment is disconnected or blocked.
- **Not changed, still use new ids after a lost reply:** Resume (web, mobile, nitro), mobile "work locally", and nitro's MCP-app and Siri/shortcut sends. I did not check whether the server refuses a second Resume.
- **Not run:** the nitro composer has no render test, so its wording is type-checked only. Nothing was run on a device or in Electron.

**Also check:** a server refusal must still come back unchanged, Stop must still work while a send is pending, and a message that never left must still fail after 15 s.

### 7. Mesh classification (M0, M1, M2)

`packages/client-runtime/src/connection/routes.ts`, `sshFailure.ts`, `diagnosis.ts`, `driver.ts`; `apps/server/src/environment/DirectEndpoints.ts`, `startupAccess.ts`.

**Behaviour changes to challenge (verbatim, fix-M2.md).** "The 4.4 table" is in [raw/mesh-design.md](./raw/mesh-design.md). Item 9 is out of date: P3 applied it, for both causes.

1. **Routes disappear (Q2, accepted).** After a host update, a device that paired by hand at a plain-HTTP mesh address
   loses its learned plain-HTTP LAN routes at the next report, with no message. It must pair again on the LAN or use T3 Connect.
2. **The token rule now reads the report first.** `mergeLearnedRoutes` checks the rule against routes as the current
   report marks them, not as saved. Needed so the first report after an update does not learn a LAN route and drop
   it on the next. Side effect: a Tailscale mark gained or lost in a report also applies one report earlier than before.
3. **"Cloudflare One Client on this device is not connected" can be wrong.** The 4.4 table maps `unreachable` and
   `timeout` to `mesh_disconnected` whenever the client is installed and not connected. Someone who keeps the client
   off and uses SSH to a host that is not on the mesh, and that host is down, gets this headline, "Nothing needs
   fixing on host", and (after the handoff) the 30 s ceiling. Only `blocked-on-device` is solid evidence. Fixing it
   needs M3 to read the status only when the target is reached through the Cloudflare adapter; I implemented the table as written.
4. **`vpn_unreachable` is by route kind, and kind `vpn` includes every `100.64.0.0/10` address that is not Tailscale.**
   A host behind carrier NAT gets "over its VPN route". It also covers a socket that opened and dropped during the
   first sync, and it changes "This device: ok" to "not checked" for these failures.
5. **Which failure is shown.** When a VPN route and T3 Connect both fail, the first transient failure is reported, as
   before; it now reads as a VPN problem even if the host is simply off. Step 2 ("Make sure host is awake and online") covers that case.
6. **No re-sorting.** A route learned as LAN before the host update keeps its saved place ahead of Tailscale after it
   becomes VPN. Only newly inserted routes get rank 2.
7. **Pairing address list.** For a flagged address the saved "default address" choice is forgotten once: its
   preference key contains the reachability and label, which change from `lan`/`LAN` to `private-network`/`VPN`.
8. **A flagged plain-HTTP route is not exempt from the token rule the way a Tailscale one is.** A token paired over
   HTTPS is not sent to a flagged plain-HTTP mesh address, though the mesh encrypts it. Same as other VPN addresses today; the design left it.
9. **Handoff, not in the tree yet:** the 30 s ceiling covers `device_blocked` as well as `mesh_disconnected` (the
   brief named only the second; the design both). `device_blocked` is also what any local firewall produces, so a
   permanently firewalled host is retried every 15 to 30 s for ever instead of every 2.5 to 5 min.

**Known limit (verbatim, fix-M1.md):**

A platform where Node reports a zero MAC for every adapter (possible in some sandboxes) would flag its LAN address as VPN: longer probes, no plain-HTTP token reuse, still connects. `HostProcess.TunnelAddresses` already uses the same test.

### 8. Desktop main process (M3, M4d, Dlow)

`apps/desktop/src/ssh/`, `backend/DesktopNetworkChanges.ts`, `backend/DesktopServerExposure.ts`, `updates/DesktopUpdates.ts`, `window/DesktopWindow.ts`.

**Differences from the design (verbatim, fix-M3.md):**

- `connect to host ...` with any other reason (`Unknown error`, `Connection aborted`, both seen in the incident) is `unreachable`.
- Also `dropped`: `Timeout, server X not responding` (what ssh prints when ServerAlive gives up) and `... closed by remote host`.
- A jump host that rejects the login or whose host key is unknown also prints `Connection closed by remote host`. Those stay unclassified.
- The 5 s cache uses the monotonic clock. `Effect.cachedWithTTL` uses the wall clock, so a clock set back after a wake would have pinned an old status.
- New warning log line `ssh.environment.connect.failed` with kind, host, port, cloudflareOne. It names the jump host when that is the hop that failed.

**Limits (verbatim, fix-M3.md).** "An old frontend" means a window older than this desktop build.

- `warp-cli status` is read-only. The limit is 1.5 s, but a hung client also has to be killed: 3.0 s in total, measured here with a fake that ignores SIGTERM. That delays the failure report by the same time.
- Every status except `Connected` counts as not connected, as designed. A machine where the client is installed but unused or unregistered will therefore be told about it when any SSH host is unreachable.
- Not classified: failures without an exit code (`SSH command timed out after ...`, `SSH connection to X did not come up within ...`).
- `disconnectEnvironment` can also open a prompt; its cancel is not marked. It is not part of the retry loop.
- An old frontend with this desktop shows the marker text raw. Its "cancel" match still blocks, because the marker contains the word.

**Design choice (verbatim, fix-M4d.md):**

`DesktopNetworkChanges` is a `Context.Reference` whose default watches nothing, not a `Context.Service`. A required service
would have needed an edit in `DesktopWindow.test.ts`, which is not my file. Cost: if the `Layer.provide` line in `main.ts`
is lost, the signal stops with no type error. To make it strict: change it to a `Context.Service` and add a
`Layer.succeed(..., { onAddressAdded: () => Effect.void })` to `layerTest` in `DesktopWindow.test.ts`.

**Not covered (verbatim, fix-M4d.md):**

- An adapter that drops and returns with the same address between two polls (under 5 s), or that stays in place while
  the mesh is down (`persistent_tunnel_device`): no signal. The 30 s backoff ceiling (M2) covers these.

**Updater (from fix-Dlow.md):** up to 5 interrupted downloads per version per run are free, and each retry can download the whole release again. Connection resets count as an interruption only if the machine slept during the download.

### 9. Packaging (PKG)

`scripts/build-desktop-artifact.ts`, `scripts/lib/desktop-flavor.ts`, `apps/desktop/src/app/`.

- T3² must never open `~/.t3` or `%APPDATA%\t3code-v2`. Look for any path that skips the flavor's home.
- T3² reports version 0.1.17, so hosts run the official 0.1.17 server. Server-side fixes here are not active on those hosts.
- By reading only: port 4773, the User-Agent name, the icon, skipping the V1 import, the stale-bundle stop in a real build, and this client against a 0.1.17 server.
- The `²` in the installer name and executable metadata is the author's highest-risk point. No installer was built.
- `scripts/verify-windows-desktop-artifact.ts` (CI only) does not know flavors.

## Where the red-run evidence is weak

A strong red run is the final test failing on the original code by its own assertion. These fall short of that.

| Chunk  | Weakness                                                                                                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S      | One guard story passes on the original code. It was shown to fail only by breaking the fix.                                                                                                                              |
| S      | The test "retries rejected credentials only while the update restart is in progress" was rewritten. The new form also passes on the original code.                                                                       |
| T      | B4 "when the server never answers" and B7 "remote launch" were red by timeout, in the first pass only.                                                                                                                   |
| Da     | The guard for "leaves a relay call in flight alone" was green before and after. The two lifecycle tests were first red for a setup mistake, then red again by assertion. No test asserts the new outbound clock warning. |
| Db     | F4, D-4 (2 tests) and D-7 were red only by a 120 s timeout. One of the 15 red tests failed only because a stub value was renamed.                                                                                        |
| Db     | F11 and the F4 step-back case were shown red separately, by undoing the fix (F4 by timeout).                                                                                                                             |
| Db     | Tests for F1, F2, D-8 and F14 were edited after the red run. The edited D-8 test and the F1 step-back test were not seen red again.                                                                                      |
| Db     | D-6: the socket code that tells a DNS failure from a blocked port has no committed test.                                                                                                                                 |
| Gauth  | "keeps a revoked or expired session blocked ..." passed before and after. It is a guard.                                                                                                                                 |
| Dlow   | Two E6 cases passed before and after. They are guards.                                                                                                                                                                   |
| M0, M3 | Red because the functions were missing or stubs. For M3 the wiring was also removed and 6 tests failed.                                                                                                                  |
| M2     | `sshFailure.test.ts` was red because the file did not exist. The onboarding step was red by removing its line.                                                                                                           |
| M2     | B5/E5: the new failure reasons are tested. The quick retry they enable was confirmed by reading only.                                                                                                                    |
| M4d    | The poller tests were red because the file did not exist; removing single rules later made them fail. Sending the signal to the window was shown with a temporary test that was deleted.                                 |
| P1     | The wakeup test was first red because `layerWakeups` was not exported. Its real red was by removing the stream, and by timeout.                                                                                          |
| G4     | The browser test's red was made by switching the hold off. One of the two `threadCommands` tests was red by timeout. The `mobile-nitro` wording has no test.                                                             |
| PKG    | `desktop-flavor.test.ts` was never run red.                                                                                                                                                                              |

## Where the source reports disagree or are out of date

- **30 s ceiling.** fix-M2.md and handoff-S.md say it is not applied. The P3 section of fix-S.md applied it, and it is in the tree.
- **0.1.17 launch script.** fix-PKG.md lists it as open. P2 fixed it.
- **Handoffs already done:** handoff-M3 items 1 and 2 (P1), handoff-Gauth items 1 (GET only) and 2, handoff-Da item 1 and handoff-Db item 1 (P2), handoff-M2 section 1 (P3) and section 3 (P1).
- **Retry presses.** The audit brief called "each press reconnects at once" expected. Finder A showed it as a bug while an attempt is already talking to the host (A2).
- **Port on VMs.** mesh-design.md proposed opening it. [raw/DECISIONS.md](./raw/DECISIONS.md) said no, and nothing was changed.
- **"Local network" address.** The design allows the mesh address as a last resort. M4d never shows it there.
- **`warp-cli` time limit.** The design says 1.5 s. fix-M3.md measured up to 3.0 s for a client that hangs.
- **Time to reconnect after the mesh returns.** The design's hand test says about 35 s. M4d and P1 say about 6 s when the adapter gets its address back. Both can be right: 30 s is the ceiling when no signal comes.
- **Mobile translation key `2fc7da2ccaeffac9`.** fix-M2.md could not say who added it. fix-G4.md says G4 did.
- **Whole-package checks.** M4d saw 8 type or lint errors in `apps/desktop`, all in files another fixer was editing. M2's last package check also stopped on files in progress. Use the integrator's run.

## Assumptions nobody verified

- The live relay sends a `Date` header on a 401. If not, D-2 behaves as before.
- Windows gives the `CloudflareWARP` adapter that name or an all-zero MAC in Node.
- `Permission denied` on connect comes from the Cloudflare client while it reconnects. It is an inference from the logs.
- Windows `ssh.exe` exits with 255 on its own failures.
- Whether elapsed time on Windows includes sleep.
- Chromium resending a request on a dropped connection, the assumed trigger for G3.

## Commands to re-run

Setup: Node 26.15.1, `pnpm install --frozen-lockfile`, then put `node_modules/.bin` on `PATH`. Run each block from the repository root.

```sh
(cd packages/client-runtime && vp test run src/connection src/rpc src/environmentAccess.test.ts stories src/state/server.test.ts src/relay/managedRelayState.test.ts --maxWorkers 1)
(cd packages/client-runtime && vp test run src/operations src/state/threadCommands.test.ts src/state/resumeThread.test.ts src/state/runtime src/state/threads-sync.test.ts src/unconfirmedSideChatFork.test.ts --maxWorkers 1)
(cd apps/web && vp test run src/connection/platform.test.ts src/connection/desktopLocal.test.ts src/connection/storage.test.ts src/components/settings/ConnectionsSettings.logic.test.ts --maxWorkers 1)
(cd apps/web && vp test run src/components/ChatView.browser.test.tsx --maxWorkers 1)   # needs a Playwright browser
```

```sh
(cd packages/ssh && vp test run --config ../../vite.config.ts --dir . --maxWorkers 1)
(cd packages/contracts && vp test run src/ipc.test.ts src/server.test.ts --maxWorkers 1)
(cd packages/shared && vp test run src/hostClassification.test.ts src/cloudflareOne.test.ts --maxWorkers 1)
```

```sh
(cd apps/server && vp test run src/cloud src/cli/sshHelper.test.ts src/environment/DirectEndpoints.test.ts src/startupAccess.test.ts --maxWorkers 1)
```

```sh
(cd apps/desktop && vp test run src/ssh src/ipc/methods/sshEnvironment.test.ts src/app src/backend/DesktopNetworkChanges.test.ts src/backend/DesktopServerExposure.test.ts src/backend/tailscaleEndpointProvider.test.ts src/backend/DesktopHomeOwner.test.ts src/backend/DesktopBackendConfiguration.test.ts src/window/DesktopWindow.test.ts src/updates src/wsl/DesktopWslEnvironment.test.ts --maxWorkers 1)
(cd scripts && vp test run --config ../vite.config.ts --dir . build-desktop-artifact.test.ts lib/desktop-flavor.test.ts --maxWorkers 1)
```

```sh
effect-tsgo vp check packages/client-runtime packages/ssh packages/contracts   # format, lint, types, Effect rules
node scripts/i18n-check.ts
```

These combine the fixers' own commands. `src/cloud` and `src/app` as whole folders are wider than any fixer ran.

**Failures the fixers saw that this work did not cause:** the `packages/ssh` test "adopts a running server bound to IPv6 loopback" on a machine without IPv6, and the desktop test "tears down the whole mounter session on exit" (Linux AppImage). `tsc` on `packages/client-runtime` reports TS2871 in `routes.ts`, also in the untouched code.
