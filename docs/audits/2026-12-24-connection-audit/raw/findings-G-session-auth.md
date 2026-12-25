# Finder G: RPC session + authorization layer (HEAD 07d2547b1)

Scope read end to end: `rpc/session.ts`, `rpc/client.ts`, `rpc/http.ts`, `authorization/*`, `state/environmentHttpAuth.ts`, `connection/errors.ts`, `connection/resolver.ts`, `clock.ts`,
server `auth/SessionStore.ts`, `auth/EnvironmentAuth.ts` (ticket/renew/upgrade), `auth/dpop.ts`, `ws.ts` upgrade route, `socketHeartbeat.ts`, the resend path in `operations/commands.ts`, the parts of `supervisor.ts` that consume them.
Paths below are under `packages/client-runtime/src/` unless they start with `apps/`.

Repros (outside the repo, all 4 pass, i.e. they assert today's wrong behaviour): `/home/claude/audit/repro-G/g.story.ts`
Run: `cd packages/client-runtime && vp test run --config /home/claude/audit/repro-G/vite.config.ts --maxWorkers 1` (G1 appends its socket timeline to `/tmp/g2.txt`).

| ID  | Sev | Confidence                                                    | One line                                                                                                                               |
| --- | --- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | M   | confirmed, reproduced                                         | A stalled socket resets the retry ladder on every loss, so the client redials for ever with no backoff and never leaves the bad route  |
| G2  | M   | confirmed, reproduced                                         | A DPoP clock-skew refusal parks the environment as "blocked" and nothing retries once the clock is corrected                           |
| G3  | M   | path reproduced; trigger plausible                            | One "replay" refusal of a DPoP proof parks the environment, although a new proof would work                                            |
| G4  | M   | confirmed by reading; needs 3 losses in a row or a 60 s stall | Web says "Message not sent" and gives the text back when the outcome is unknown, so a resend can start a duplicate run                 |
| G5  | L   | confirmed by reading                                          | The server-clock offset is not refreshed after a client clock step on a live session; an offset that is too high never heals by itself |

None of G2/G3 explains the incident: the three hosts are SSH environments, which use bearer tokens. G2/G3 apply to T3 Connect and DPoP-paired environments. G1 applies to every route, SSH over the mesh included.

---

## G1 (M) Stalled sockets redial without backoff and never cool the route down

**Where:** `connection/supervisor.ts` run loop (~L1883), `if (failedProbe) { resetRetryLadder(); ...; continue; }` and (~L1851) `if (outcome.resetRetry) { resetRetryLadder(); replacing = true; }`. `probeUnanswered` is set in `monitorConnectedLease` before every probe, including the `RequestUnanswered` one, and is cleared only by a probe success. (Supervisor file, so another finder may touch it. The trigger is the unanswered-request watchdog in this chunk.)

**Wrong:** both exits ignore whether the session was ever stable:

- `RequestUnanswered` -> probe -> host answers HTTP while the socket is silent -> `SocketSilent` -> `return true` -> ladder reset, immediate redial.
- `RequestUnanswered` -> probe -> socket closes or probe times out -> `failedProbe` -> ladder reset, immediate redial.

`docs/internals/09_connection-runtime.md` says backoff "resets only after a connection stays up", and the comment at `firstLoss` says "a host that keeps dropping sessions backs off".

**Scenario:** a path where small packets pass and larger ones stall (an MTU black hole on a WARP/VPN route is one way to get there). The handshake and the small `snapshotUnchanged` config succeed, then a request is never answered.
Reproduced on virtual time over 10 minutes:

- host answers HTTP, socket silent: **110 sockets, one every 5.5 s**, interval never grows.
- everything silent after connect: **34 sockets, one every ~18 s**, interval never grows.

Each cycle re-subscribes everything; for SSH a dead tunnel also means a new `ssh` launch.
**Second effect:** `attempt` is always 1, so `!stable && routes.length > 1 && attempt >= 2` never holds (and the `SocketSilent` exit returns before that check). A flapping preferred route is never cooled down in favour of a working fallback such as T3 Connect.

**Smallest fix:** keep the immediate redial for a stable session or the first loss only. When the ended session was not stable and `failureCount > 0`, fall through to the normal backoff branch, and let it count. For the `resetRetry` exit, apply this to `SocketSilent` / timed-out probes only; upgrades, ready replacements, resumes and explicit retries must keep resetting. Run the route cool-down for those exits too. Needs the monotonic `stable` fix from the packet's known lead.
**Test:** story: `suppressPong`, probe `silent`, send one unanswered RPC after each connect, step 10 minutes; expect the gaps between sockets to grow. Second story with two routes: expect the fallback after the second unstable loss.

## G2 (M) Clock skew parks the environment for good

**Where:** `connection/errors.ts` `mapEnvironmentAuthInvalidError` (`time_window` -> `ConnectionBlockedError`, `clock_skew`) and `relayProtectedError` (same for the relay); `supervisor.ts` blocked branch -> `waitForSignal` (~L1760), which has no timer. `connection/layer.ts` (~L113) retries on a fresh "online" status only when the phase is `backoff`, so it does not help.

**Scenario:** the laptop resumes with its clock more than 300 s off (`DPOP_MAX_CLOCK_SKEW_SECONDS`), or the host VM does. The first reconnect is refused with `time_window` and the environment goes to `blocked`. NTP corrects the clock a minute later. That raises no wakeup and window focus alone is filtered out (`reachesConnectionSupervisor`), so it stays blocked until the window is hidden and shown, the network changes, or the user presses Retry.
Reproduced: 0 HTTP requests in the hour after the host starts accepting again; one `application-active` wakeup then reconnects it.

**Smallest fix:** in the blocked branch, when `error.failureCause === "clock_skew"`, race `waitForSignal` with a fixed sleep (60 s) and retry. Keep phase and text as they are ("This device's clock is off" is right while it lasts).
**Test:** story: ticket fault `time_window`, drop sockets, expect `blocked`/`clock_skew`, clear the fault, advance 61 s, expect connected without a wakeup.

## G3 (M) A replayed DPoP proof is treated as a refused credential

**Where:** `authorization/service.ts` `authorizeDirectDpop` (retry only when `dpopFailureReason === undefined`), `directDpopToken`, `exchangeDpopToken`; `connection/errors.ts` (any reason other than `time_window` -> blocked, `dpop_proof_rejected`); `state/environmentHttpAuth.ts` (same exclusion for direct connections). Server: `apps/server/src/auth/dpop.ts` answers `replay` for a second use of the same `jti`.

**Wrong:** `replay` says only that this one proof was already used. A new proof succeeds. The client reports a refusal instead: the environment parks, and `isHostCredentialRefusal` marks the route as one that needs pairing again.

**Scenario:** the ticket or token POST goes out on a pooled keep-alive connection, the host processes it, the connection resets before the reply, and the network stack resends the same bytes on a new connection. The second copy gets 401 `replay`. Chromium resends on a reused connection that fails before any response headers, POST included; that is from my knowledge of Chromium, not tested here, and it is why the trigger is "plausible". A flapping mesh or tunnel is where it would show.
Reproduced from the 401 onward: one `replay` answer -> `ConnectionBlockedError`; the very next call succeeds.
Cached T3 Connect tokens mostly recover (`authorizeDpop` retries any `EnvironmentAuthInvalidError` once, at the cost of a new relay mint). Not covered: direct DPoP pairing, direct renewal, and the relay `/oauth/token` mint.

**Smallest fix:** in `mapEnvironmentAuthInvalidError`, map `dpopFailureReason === "replay"` to a `ConnectionTransientError` (reason `transport`, hop `server`). Every caller then retries with a new proof through the normal backoff. In `environmentHttpAuth.ts` retry once on `replay` without renewing the token.
**Test:** `errors.test.ts` for the mapping; story: direct DPoP host, ticket fault `replay` with `once: true`, drop sockets, expect reconnect and never `blocked`.

## G4 (M) An unknown send outcome is shown as "Message not sent"

**Where:** `apps/web/src/components/chat/useComposerSend.ts` ~L1927 and ~L1988 test `isAtomCommandInterrupted(failure)`. The shared helper for this is `isAtomCommandOutcomeUnknown` (`state/runtime.ts:418`), which side chat and file save already use. Related: `operations/commands.ts` `resendAfterSocketLoss` returns the last attempt's exit.

**Wrong:** the usual lost-socket failure is an `RpcClientError` (a Fail, not an interrupt), and the 60 s no-answer failure is `EnvironmentRpcUnavailableError` with `outcomeUnknown: true`. Neither is an interrupt, so both get "Message not sent", the optimistic row goes, and the text returns to the composer. The host may have accepted the command. The user's next send has a new command id and message id, so the receipt check cannot catch it and a second run starts.
**Also:** if a resend fails with a definite-looking error (`is not connected`, a permission-lookup failure) after an earlier copy was lost on the wire, the first copy's unknown outcome is forgotten. Narrow window; plausible only.

**Scenario:** flapping link: the send and both resends (`MAX_LOST_TRANSPORT_RESENDS = 2`) lose their sockets, or the host accepts the message and the reply stalls for 60 s.
**Smallest fix:** use `isAtomCommandOutcomeUnknown(failure)` for the title and skip the definite `setThreadError` text; in `resendAfterSocketLoss`, once `resends > 0`, turn a later `EnvironmentRpcUnavailableError` / authorization failure into one with `outcomeUnknown: true`. I did not check the main composers of `apps/mobile` and `apps/mobile-nitro`; check them for surface parity.
**Test:** extend the `ChatView.browser.test.tsx` case from #62397: three lost sockets -> "Message may not have been sent". Unit: attempt 1 lost, attempt 2 `EnvironmentRpcUnavailableError` -> `outcomeUnknown: true`.

## G5 (L) Server-clock offset goes stale after a client clock step

**Where:** `clock.ts` `recordServerClock` / `observeServerTime`; `rpc/session.ts` L944 (first snapshot) and L1103 (probe).
**Checked:** the offset is refreshed on every new session and on every successful probe (resume, visibility, network change, unanswered request).
**Wrong:** nothing refreshes it when the client's clock steps on a healthy session. `observeServerTime` only raises an offset. Client 2 min behind at the resume probe -> offset +120 s -> NTP corrects 30 s later -> `toServerClock` runs 2 min ahead until the next probe or reconnect. Running-turn timers and pairing-link countdowns are wrong by that much. (The opposite case, client ahead, heals through `observeServerTime`.) A step between a request and its reply can also store a wrong offset, because both ends of the window are wall-clock.
**Impact:** display only; I found no connection or auth decision that uses it.
**Smallest fix:** when recording, also keep `Date.now() - performance.now()`; on a live session, if that difference moves by more than 2 s, run `session.probe`.
**Test:** unit test with a stepped clock: record, step +120 s, expect a new sample.

---

## Checked, no bug found

- **Expired tickets after sleep:** a fresh ticket is fetched for each connect attempt and never stored. TTL is 5 min, issued and checked on the host clock only, so client skew does not matter.
- **Expired SSH bearer (30 days):** `prepareDesktopSshEnvironment` asks the host for the session state and pairs again when it is not authenticated. Self-heals.
- **Expired DPoP tokens:** renewed on the client clock, and a token the host refuses early is renewed once (relay and direct). Direct pairing can renew an expired token for 30 days. A client clock that is wrong but within 300 s only costs an extra renewal. An invalid relay token is dropped and refreshed once (`runDpopRequest`).
- **Bearer pairings (non-SSH):** `session_expired` / `session_revoked` park as blocked. Correct: only a new pairing fixes them.
- **Silent socket death:** monotonic clock. Idle socket: detected about 15 s after the last frame (ping after 5 s idle, at least 5 s for a reply). With a request outstanding: probe after 1-2 s, then replaced after ~2.5 s of silence on a remote route if the host answers HTTP, otherwise at the 15 s probe timeout.
- **#62397 resend:** same command id each time; the server replays accepted receipts and `ThreadLaunchService` reserves a launch in progress, so a resend does not duplicate. Capped at 2 resends. The only duplicate path found is G4.
- **Leaks per reconnect:** socket, ping loop, reader pump, ping cohort entry, config stream, DPoP renewal and probes are all tied to the attempt scope. The per-origin HTTP client cache has no eviction, but SSH tunnels reuse their preferred local port, so it stays small.
- **Initial sync while flapping:** config goes through `knownConfigDigest` against the cached copy, so an unchanged config is a small reply. Durable subscriptions follow the next session through `switchMap`; retries on the old session are interrupted.
- **`Effect.sleep` beyond 2^31 ms** (30-day session expiry in `awaitInvalidation`): Effect splits it. No busy loop.
- **`renewDpopBeforeExpiry` long sleep:** already reported as F5.
- **False "This connection requires orchestration:operate" during flaps:** the permission check denies when `/api/auth/session` fails on the network. An existing story asserts it ("denies on session HTTP failure"), so it is intended, but the message is misleading on a flapping link.

## Not covered

Real Electron/Windows behaviour (timers across sleep, Chromium resend), Clerk's own token cache after sleep, the relay server, mobile composers.
