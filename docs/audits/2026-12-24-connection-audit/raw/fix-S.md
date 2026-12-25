# fix-S: reconnect core (`supervisor.ts`, `state/server.ts`)

Status: **known lead, G1, A1, A2 (retry half), A3 fixed. A2 (late resume half), A4, A5 skipped by name.** No commits.
Every existing supervisor story passes unchanged. One existing unit test was rewritten (see A1b).

## Files changed (4)

| File                                                           | Change                                        |
| -------------------------------------------------------------- | --------------------------------------------- |
| `packages/client-runtime/src/connection/supervisor.ts`         | +58 / -22 (all fixes below)                   |
| `packages/client-runtime/src/state/server.ts`                  | +5 / -4 (`nudgeReconnectDuringUpdateRestart`) |
| `packages/client-runtime/stories/ConnectionLifecycle.story.ts` | 20 stories kept as they were, 9 added         |
| `packages/client-runtime/src/state/server.test.ts`             | 1 test rewritten, 1 added                     |

Other files written, outside the repo: `/home/claude/audit/handoff-S.md`, scratch in `/home/claude/audit/S-work/`.

## Commands and results (23:07, one worker)

```sh
export PATH=/home/claude/node26/node_modules/.bin:/home/claude/pingdotgg/t3code/node_modules/.bin:$PATH
cd /home/claude/pingdotgg/t3code/packages/client-runtime
timeout 900 vp test run stories/ConnectionLifecycle.story.ts src/state/server.test.ts --maxWorkers 1  #  2 files,  42 passed (29 + 13)
timeout 900 vp test run src/connection src/rpc --maxWorkers 1                                        # 10 files,  72 passed, 0 failed
timeout 900 vp test run stories src/state/server.test.ts --maxWorkers 1                              # 16 files, 223 passed, 0 failed
timeout 900 vp test run src/state src/operations src/cloudLink.test.ts --maxWorkers 1                # 85 files, 762 passed, 0 failed
cd /home/claude/pingdotgg/t3code && effect-tsgo vp check packages/client-runtime                     # format, lint, types: pass (712 files)
```

Baseline at the clean tree was 9 files / 46 tests for `src/connection src/rpc` and 15 files / 206 tests for the
stories plus `server.test.ts`. The rest of the difference is other fixers' new tests. Not run: the whole package
(`vp test run` with no path), any `apps/*` test, anything on Windows or in Electron.

**Red record.** The two test files above, run with `supervisor.ts` and `server.ts` taken from `HEAD`:
`9 failed | 33 passed (42)`. The nine are exactly the red-first tests below; the full output is in
`/home/claude/audit/S-work/red-on-head.txt`.

## Per finding

### Known lead: stability measured on the wall clock. FIXED

- `connectedAt` / `connectedForMs` now read `Clock.monotonicTimeNanos`. `retryAt` (shown and stored) stays on wall time.
  No other stability decision in either file reads the wall clock.
- Tests (stories): "does not count a short session as stable when the wall clock jumps forward" (+8 h during a 3 s
  session), "counts a long session as stable when the wall clock jumps back" (-2 h during a 60 s session). They run
  on a clock whose wall time steps while elapsed time and pending sleeps do not (`withWallClockStep` in the story file).
- Red: `expected 'connecting' to be 'backoff'` (3 s session reset the ladder) and `expected 'backoff' to be 'connected'`
  (60 s session treated as unstable). Green after.
- Behaviour change: a clock correction no longer resets or inflates the retry ladder.

### G1: stalled sessions redial with no backoff and never cool the route. FIXED (finder A's rule, extended to one more exit)

Judgement between the two proposals:

- Finder G (redial at once only for a stable session or a first loss, for every failed probe) also catches probes the
  user or a wake asked for. A Retry press on a young stalled session would then wait out the ladder. That breaks the
  reset the brief says to keep.
- Finder A (do not mark a probe the session started itself) keeps those resets, but covers only the exits that fail
  the attempt. The exit behind G's "one socket every 5.5 s" case is `SocketSilent`, which returned "reset" without
  looking at the flag.
- Done: `probeUnanswered` is set only when a wake, a retry or an offline report started or joined the probe. A probe
  from the unanswered-request check alone is an ordinary lost session: failed probe, timed-out probe and silent socket
  all go through the normal loss path (first loss 125-250 ms, then the ladder, and the existing route cool-down on the
  second unstable loss). A silent socket found that way still dials while the network reports offline, as before
  (`hostAnsweredSilentSocket`).
- Tests (stories): "backs off when every new session's socket goes silent, and still redials at once on an explicit
  retry" (delays 0.25 s, 4 s, 8 s, then a Retry starts over), "backs off when a young session's own health check goes
  unanswered", "cools down a route whose sessions keep going silent and connects over the next one".
- Red: `expected 'connecting' to be 'backoff'` (twice), `expected '...preferred-route...' to be '...fallback-route...'`.
- Guard story "redials a silent socket at once when a retry joins the session's own check, and while the network
  reports offline": passes on `HEAD` too (kept behaviour). It fails if the "a signal joined" line is removed
  (`expected 'backoff' not to be 'backoff'`) or if the offline carry-over is removed (`expected 'offline' not to be 'offline'`).
- Behaviour change: a session that connects and then stalls backs off; with two or more routes the stalling route is
  cooled down for 5 minutes on its second loss in a row.

### A1a: explicit retry gives every route 3 s. FIXED

- On a frame during the probe, the deadline moves to the route's usual time counted from the probe start: 15 s on
  tailnet, VPN, relay, SSH and public routes, 3 s on loopback and LAN (unchanged there). A socket that delivers
  nothing still fails at 3 s. The same applies to the probe an offline report starts.
- Test (story): "keeps a remote session through an explicit retry when its socket delivers a frame before a slow
  probe answer" (probe answers after 5 s, one frame at 1 s; second half: no frame, replaced within 3.5 s).
- Red: `expected 'connecting' to be 'connected'`. Green after.

### A1b: update-restart nudge hits a session that has reconnected. FIXED

- `nudgeReconnectDuringUpdateRestart` debounces the state stream by the interval instead of sleeping after each
  backoff state. Only a state that lasted the whole second is nudged. Inputs are unchanged, so the second caller
  (`apps/web/src/components/sidebar/updateEverythingRun.tsx`) is fixed too without an edit.
- Why not "read the state again after the sleep": that needs a new required input, and the web caller is not mine.
- Tests (`server.test.ts`): new "leaves an environment alone once it has left backoff during the wait".
  Red: `AssertionError: expected 1 to be +0`. Green after.
- **Existing test rewritten:** "retries rejected credentials only while the update restart is in progress" fed three
  states in one instant and expected the middle one to be retried. That is the case the fix removes. It now presents
  the same three states one second apart with the same expectations (0, 1, 1). The rewritten test also passes on the
  `HEAD` code, so it asserts nothing weaker.

### A2: a retry restarts an attempt that is making progress. FIXED for explicit retry; late resume SKIPPED

- "Making progress" is the published stage: `opening` or `synchronizing`. Such an attempt is talking to the host and
  ends on deadlines it already has (15 s to open the socket, the ping timeout, the setup and sync budget). A retry
  no longer interrupts it. In every other state (`preparing`, or no stage yet) a retry restarts as before.
- The retry is not lost: its flag stays set. If the attempt connects, that session answers it and the flag is
  cleared. If the attempt fails or is interrupted, the loop takes the flag and dials again at once with a fresh ladder.
- Test (story): "lets an attempt that is opening its socket finish when the user retries, and redials at once if it
  then fails". Red on `HEAD`: `expected 'connecting' to be 'connected'`. Red with the deferral alone:
  `expected 'backoff' to be 'connected'`. Without the flag clear the same story times out at its next loss. Green after.
- **Skipped: late `application-active-long`.** No tracked state separates an attempt started after the wake from one
  that slept through it, and an existing story pins the restart for a 150 ms old attempt. See handoff-S.md section 1.

### A3: adopted replacement on an SSH-only environment has no setup timeout. FIXED

- The setup clock pauses during `preparing` only when the attempt dials itself. An adopted replacement publishes no
  stage, so its clock now runs from adoption (15 s per route, plus 75 s per route that reached synchronizing).
- Not done: publishing the stage as `opening` (finder's first option). It would also have changed what a retry does
  to an adopted attempt, and I found no screen in web or mobile that shows this stage.
- Test (story): "times out the setup of an SSH environment that adopts the connection a long wake started".
  Red: `expected 1 to be greater than or equal to 2` (still attempt 1 after 95 s). Green after.

### A4: desktop resume is always "long", browser has none. SKIPPED

Both edits are in files I do not own (`DesktopWindow.ts`, `apps/web/src/connection/platform.ts`). Written up in
handoff-S.md section 1.

### A5: an offline report parks loopback secondaries. SKIPPED

The supervisor half is small, but the trigger is not proven: nobody has shown `navigator.onLine` going false on a
Windows machine that has a WSL backend, whose virtual adapter stays up. Sketch in handoff-S.md section 2.

## Behaviour changes a reviewer should challenge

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

## Windows hand test (0.1.17+ build with these changes)

- Sleep the laptop for a few minutes with the three SSH environments connected, wake it, and let Windows correct the
  clock. Expect: no "stable" reset from the correction; left alone, the delays grow while the mesh flaps (a
  quarter second, then 2-4 s, 4-8 s, 8-16 s).
- While an environment shows connecting after the SSH tunnel is up, press Retry several times. Expect one socket and
  a connection, not a restart per press. (A press while the SSH tunnel itself is still being set up still restarts
  the attempt; that part depends on B1/E1.)
- With an environment connected over the mesh and busy, press Retry. Expect it to stay connected.
- Check one trace: `connection.connected_ms` on `EnvironmentSupervisor.connectionLost` is now elapsed time. Whether
  it includes the sleep on Windows (Electron `performance.now()`) is not known here.
- Update one remote server from Settings and run "Update everything". Expect one reconnect per restart, and no extra
  socket right after the server comes back.

## Notes for M2 (30 s ceiling near `retryDelayMs` and the delay block)

- `retryDelayMs` (L240) and the `const delayMs = ...` block (now ~L1942-1951) are untouched. M2's patch applies with
  a 21 line offset and its story passes on a patched copy (handoff-S.md section 3). I did not apply it.
- New line above the blocked branch (~L1896): `if (yield* Ref.get(resetRetryState)) continue;`. A failure with a
  pending retry never reaches the delay block, so the ceiling cannot apply to it.
- A probe failure the session started itself now reaches the delay block (it used to skip it). Its error has reason
  `timeout` and no `failureCause`, so it keeps the 300 s ceiling.
- `replacing` is now set from `hostAnsweredSilentSocket` after each attempt, not to `false`. Do not reintroduce
  `replacing = false` there.
- The health check error is built in one place, `healthCheckUnanswered()` (~L1265). The English text and its
  catalog key are unchanged; no catalog edit is needed for anything in this chunk.

## P3: 30 s retry ceiling for connects this device refuses (handoff-M2.md section 1)

- Status: fixed. `mesh_disconnected` and `device_blocked` retry at most 30 s apart; every other failure keeps 300 s.
- Files: `packages/client-runtime/src/connection/supervisor.ts` (M2's patch, unchanged, hunk 2 at offset 21),
  `packages/client-runtime/stories/ConnectionLifecycle.story.ts` ("holds retries of a connect this device refused to a 30s ceiling").
- Added to M2's test: a `device_blocked` case. M2's version only produced `mesh_disconnected`.
- Red, unpatched: `AssertionError: expected 256000 to be less than or equal to 30000` (story line 1104).
- Red, with the `device_blocked` clause removed: same message at story line 1111, so each cause is covered.
- Green: `timeout 900 vp test run src/connection src/rpc stories src/state/server.test.ts --maxWorkers 1`:
  26 files passed, 296 tests passed, 0 failed. `effect-tsgo vp check` on both files: pass, 0 warnings or errors.
- Note: `sshFailure.ts` also sets `mesh_disconnected` for `timeout`/`unreachable` when Cloudflare One reports
  not-connected. Those get the 30 s ceiling too, and a timeout is not a 100 ms local refusal.
