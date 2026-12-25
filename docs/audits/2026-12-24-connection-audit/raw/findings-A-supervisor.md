# Findings A: client reconnect core (HEAD 07d2547b1)

Scope read end to end: `packages/client-runtime/src/connection/{supervisor,registry,driver,wakeups,layer,resolver}.ts`, the wake and network feeders in `apps/web/src/connection/platform.ts`, `apps/desktop/src/window/DesktopWindow.ts` (resume dispatch), `stories/ConnectionLifecycle.story.ts` (pinned behaviour).
Paths below are under `packages/client-runtime/src/connection/` unless they start with `apps/` or `packages/`.

Counts: H 0, M 2, L 3. Three are reproduced on virtual time, two are by code reading.
Repros (outside the repo; they assert or print today's behaviour): `/home/claude/audit/repro-A/a.story.ts`, `a2.story.ts`.
Run: `cd packages/client-runtime && vp test run --config /home/claude/audit/repro-A/vite.config.ts --maxWorkers 1` (6 tests pass, 3 s; results are appended to `/tmp/repro-a.txt`).

| ID  | Sev | Confidence                      | One line                                                                                                                                                                     |
| --- | --- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | M   | reproduced                      | "Retry now" on a connected session gives every route 3 s, and a frame that arrives meanwhile does not extend it, so a live but slow remote session is torn down              |
| A2  | M   | reproduced                      | "Retry now" (and a late resume signal) restarts an attempt that is already opening its socket or synchronizing; pressed every few seconds, a slow environment never connects |
| A3  | L   | reproduced                      | After a wake, an SSH-only environment that adopts its replacement connection has no setup timeout and shows "preparing" for the whole attempt                                |
| A4  | L   | code reading                    | Desktop treats every system resume as a long one; a plain browser has no resume signal at all                                                                                |
| A5  | L   | code reading; trigger plausible | An "offline" report parks loopback environments that are not the primary one                                                                                                 |

Already reported by others and confirmed from this side (not counted): see "Cross-references".

---

## A1 (M) Retry on a connected session replaces a live, slow session

**Where**

- `supervisor.ts:1219-1222` `probeTimeoutFor`: `RetryRequested` and `NetworkChanged(offline)` always get `QUICK_CONNECTION_PROBE_TIMEOUT` (3 s). Route kind is not looked at. The same function, lines 1236-1241, says a tailnet, VPN or relay "can spike past it on a live socket" and gives those routes 15 s for wake signals.
- `supervisor.ts:1436-1451` `SocketAlive`: a frame seen during the probe extends the deadline only when `longResume` is set.
- `supervisor.ts:1458-1475`: on timeout the session fails; `failedProbe` (`:1883`) then resets the ladder and redials at once.

**Scenario (reproduced, `a.story.ts` "A1")**
Remote route, session connected. The probe answer needs 5 s (busy host, or the reply is queued behind a large sync on a slow mesh link). A config frame arrives 1 s after the probe starts.

- `Wakeup("network-changed")`: session kept (1 socket).
- `retryNow`: session closed at 3 s and a second socket opened (2 sockets at 3.5 s).

**How a retry reaches a connected session**

1. The user presses the reconnect button and the press lands just after the attempt connected. During the incident there were about 670 presses.
2. `packages/client-runtime/src/state/server.ts:453-476` `nudgeReconnectDuringUpdateRestart`: for every `backoff` state it sleeps 1 s and calls `retryNow` without reading the phase again. The states queue up, so a nudge often fires after the supervisor has reconnected to the freshly restarted, cold server. That session gets the 3 s deadline (or, if still connecting, is restarted: A2).

**Smallest fix**
In the `SocketAlive` branch, when the probe is not a long resume, move the deadline out to `CONNECTION_PROBE_TIMEOUT` from the probe start. A dead socket still fails at 3 s; a socket that delivered a frame gets the normal time. In `nudgeReconnectDuringUpdateRestart`, read the current state after the sleep and call `retryNow` only if it is still `backoff` or blocked on authentication.

**Test**
Story: remote host, probe `ok` with 5 s delay, `retryNow`, push one discovery event at 1 s, advance 6 s; expect generation 1 and one socket. Fails today. Second case with no frame: expect the reconnect at 3 s (unchanged).

---

## A2 (M) Retry restarts an attempt that is making progress

**Where**

- `supervisor.ts:1121-1127` `waitForEstablishmentInterrupt`: `RetryRequested` with the flag set returns `false`, which ends the running attempt whatever stage it is in.
- `supervisor.ts:1142-1146`: `application-active-long` does the same, also for an attempt that started after the resume.

**Scenario (reproduced, `a.story.ts` "A2")**
Host whose socket needs 2 s to open. Without retries it is connected at 2 s. With `retryNow` every 1.5 s: 7 sockets after 6 presses, still `connecting`. Each press discards the opening socket and starts again.
On the owner's setup an SSH environment needs 3-5 s for `ssh` plus the sync, and the path stayed up only 2-5 s. A press during `opening` or `synchronizing` threw the up-window away. For SSH each interrupt also leaves an abandoned `ensureSshEnvironment` call in the main process (B1/E1).
Second trigger: after a wake the lost-session retry starts 125-250 ms after the socket closes. If the resume IPC arrives after that, the fresh attempt is restarted and one more abandoned SSH ensure is queued.
Third trigger: the update nudge in A1.

**Smallest fix**
In `waitForEstablishmentInterrupt`, when the published stage is `opening` or `synchronizing`, do not interrupt on `RetryRequested`. Leave `resetRetryState` set. In `run`, before computing a backoff delay for a failed attempt, `continue` if the flag is set (the loop top then resets the ladder and redials at once), and clear the flag when an attempt reaches `connected`. Keep the interrupt while the stage is `preparing`; B1/E1's adoption fix makes that cheap for SSH. For the long wake, skip the interrupt when the attempt started less than about 1 s ago.

**Test**
Story: `socketOpenDelay` 2 s, `retryNow` at 1.5 s, advance 0.6 s; expect connected on the first socket. Fails today (2 sockets, still connecting). Add: the attempt fails after the retry -> next attempt starts with no backoff delay.

**Note.** The packet lists "each press reconnects at once" as expected. That holds for a press during backoff. The defect is the press during an attempt that is already talking to the host.

---

## A3 (L) Adopted replacement on an SSH-only environment: no setup timeout, wrong stage

**Where**

- `supervisor.ts:1532-1538`: when an attempt adopts a replacement that is still connecting, it publishes `connectingState(...)`, whose stage defaults to `preparing`. The replacement's progress is never published (`connectBeside`, `:1004-1022`).
- `supervisor.ts:1571-1581`: for entries whose routes are all SSH the timeout clock waits for `stage !== "preparing"`. With an adopted replacement that never happens, so the `TimedOut` branch cannot fire.

This is the normal desktop wake path for an SSH environment: resume -> probe unanswered at 150 ms -> replacement starts -> probe deadline at 1.5 s -> next attempt adopts the replacement.

**Scenario (reproduced, `a2.story.ts`)**
SSH-only environment; after the wake the new socket opens and answers pings but the initial config never arrives.

- Control (session dropped, plain redial): times out and retries, attempt 14 after 42 min.
- Adopted after `application-active-long`: `connecting / preparing`, attempt 1, same socket, for the whole 42 min.
  On a path that stops answering pings the session's own 15 s ping timeout ends it, so the unbounded wait needs a host that is alive but never sends its config. The wrong "preparing" label is shown on every such wake.

**Smallest fix**
Publish the adopted attempt with stage `opening` (or forward the replacement's progress into the state once it is adopted), so the clock runs and the label is right.

**Test**
The `a2.story.ts` "adopted" case; expect a second attempt within 15 s + 75 s.

---

## A4 (L) Resume handling: desktop is always "long", browser has none

**Where**

- `apps/web/src/connection/platform.ts:132-141`: every desktop `resume` becomes `application-active-long`. `apps/desktop/src/window/DesktopWindow.ts:1476-1479` forwards it with no sleep length.
- `supervisor.ts:1230-1231`, `:1469`: a long resume gives any route 1.5 s (3 s if a frame arrives), then replaces the session.
- Mobile separates short from long at 10 s (`apps/mobile/src/connection/app-state-wakeups.ts:3`); short resumes keep the 15 s probe and race a replacement.
- In a plain browser `window.desktopBridge` is absent, so there is no resume wake at all.

**Scenario**
Desktop: a 20 s lid close. On resume the adapter needs 2-5 s, so no remote probe answers in 1.5 s. Every remote session is replaced and resynchronized, and for SSH the tunnel is rebuilt (`packages/ssh/src/tunnel.ts:2461-2466`: an unverified tunnel that does not answer in 5 s is closed), although TCP would have carried on.
Browser: the machine sleeps while an environment is in backoff. After the wake nothing resets the ladder; the retry waits out what is left of a delay of up to 300 s unless the tab is hidden and shown or the user presses retry.

**Smallest fix**
Main process: record the time at `suspend`, send the elapsed time with the resume event; the web layer emits `application-active-probe` under 10 s and `application-active-long` otherwise. Browser: a 2 s interval in `layerWakeups` that compares `Date.now()` steps and emits the same two reasons when a gap is seen. Emit at most one resume wake per gap (a second long wake restarts the reconnect the first one began, A2).

**Test**
`platform.test.ts`: resume with 3 s elapsed -> `application-active-probe`; 60 s -> `application-active-long`; fake timers with a 60 s jump and no bridge -> one `application-active-long`.

---

## A5 (L) "Offline" parks loopback environments other than the primary

**Where**

- `supervisor.ts:389-390` `targetNetwork`: only `PrimaryConnectionTarget` ignores an offline report. The comment gives the reason: the report is often wrong and the server is on loopback.
- `supervisor.ts:399-405`, `:1803-1811`: any other target starts in, or returns to, `offline` and waits for a signal.
- Desktop-local secondary backends are `BearerConnectionTarget`s on a loopback URL (`apps/web/src/connection/platform.ts:551-599`).

**Scenario**
The laptop has no network (`navigator.onLine` false). The primary environment connects. A second local backend (for example the WSL one) is shown "Offline" and is not dialled until the network returns, or after its session drops while offline. Whether `navigator.onLine` goes false on a given Windows machine with virtual adapters was not verified.

**Smallest fix**
In `targetNetwork`, also map offline to `unknown` when every route of the entry is `connectionRouteKind(route) === "loopback"`. SSH routes stay gated (their kind is `ssh`).

**Test**
Story: start offline with a loopback bearer host; expect `connected`. Remote bearer host in the same story stays `offline`.

---

## Cross-references (found here too, reported by others)

- **G1** (failed probe / silent socket resets the ladder for a session of any age). Confirmed from the run loop: `probeUnanswered` is set at `:1353` for every probe, including the one started by `RequestUnanswered`, and `:1883-1887` resets and redials with no delay. On a path that stalls before it resets, this fires on every flap, which matches the incident's short cycle. A narrower fix than G1's: do not set `probeUnanswered` for a probe started by `RequestUnanswered` (set it when a wake, retry or offline signal joins the probe). The story at `ConnectionLifecycle.story.ts:181-187` (wake probe fails -> reconnect within 1 s) still passes, because a first loss retries in 125-250 ms.
- **B5 / E5** (`retryAfterWake` at `:1899-1905` never applies to SSH failures). Confirmed.
- **E2** (no network-change wake on desktop). Confirmed from `platform.ts:102-125`. Two more effects in this chunk: `silentRoutes` (`:98-102`, up to 30 min between checks of a better route) is cleared only by the missing signal or a resume; and `NetworkChanged(online)` is dropped during an attempt (`:1128-1138`) and does not reset the ladder during backoff (`:1750-1751`). Impact of the last one is small, because an offline park keeps the ladder low.
- **F8** (`platform.ts` wall clock for the rejected-bootstrap retry). No other wall-clock decision in this chunk besides the known `connectedAt`; `retryAt` (`:1931`, `:2036`) is display only.

## Checked, no bug found

- **Sleep with a connected session.** With the resume signal: probe at once, replacement at 150 ms, deadline 1.5 s, in any order with `application-active`, `offline` or `online` (a later long wake tightens a running foreground probe, `:1492-1507`). Without any signal the session's ping timeout ends a dead socket within about 25 s. No ordering leaves the supervisor on a dead socket.
- **Offline / blocked parking.** Every signal except `BetterRouteAvailable` leaves both states (`:1760-1766`); a retry ignores the offline report for one attempt. Blocked has no timer by design (see G2, E3).
- **Retry flag against the signal queue.** Flag set before the signal; the loop top, the setup waiter and the monitor each clear or honour it consistently. No ordering loses a retry or resets a later, unrelated failure.
- **Stale signals.** The queue is unbounded but always has a consumer; the longest gap is the roughly 1 s close of a dead socket. Producers are bounded by real events (focus is filtered out).
- **Ladder counting** for a route that fails without a pending probe: first loss 125-250 ms, then 2-4 s, 4-8 s and so on across flaps; no zero-delay loop other than G1.
- **Timers across sleep.** All decisions other than the known lead use the monotonic clock or plain sleeps; none can stall, they can only fire late.
- **Several windows.** Desktop pop-outs are `about:blank` children of the main renderer (`apps/web/src/threadPopoutStore.ts:290`), so there is one runtime and one supervisor per environment. Better-route preflight never prepares an SSH route (`driver.ts:346-363`, check is `unchecked`).
- **Registry.** Lease lock ordering, supervisor replacement on entry change, learned-route and label updates in place: no reconnect defect found.

## Not covered

- Mobile wake feeders (`apps/mobile*`).
- Whether Electron delivers `resume` on Windows Modern Standby machines. If it does not, A4's browser case applies to the desktop too.
