# fix-Db: ConnectReachability.ts, ManagedEndpointRuntime.ts, cloudflared output classifier

CR = ConnectReachability.ts, MER = ManagedEndpointRuntime.ts (both in apps/server/src/cloud).

## How sleep is detected

A loop reads the wall and monotonic clocks every 30 s. If either moved 60 s or more since the last read, the host slept or its wall clock stepped forward. The larger of the two is used because the monotonic clock leaves out sleep on some platforms. A step back is never a "sleep"; monotonic time carries on. Checks also read the clocks themselves, because after a wake their timers can fire before the 30 s loop does.

## Per finding

| Finding | Status       | Behaviour change                                                                                                                                                                                   |
| ------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1      | fixed        | The dead-connector streak uses monotonic time. A streak from before a sleep is dropped, so a restart needs 2 full minutes awake. A -2 h step no longer delays it.                                  |
| F2      | fixed        | "Connector stalled" needs 3 minutes of trying since the last sleep. `connectedOrConfiguredAt` is now monotonic ms (only CR reads it).                                                              |
| D-8     | fixed        | A detected sleep triggers a new check: at most about 33 s after wake, was up to 5 min.                                                                                                             |
| F4      | fixed        | Crash-loop uptime uses monotonic time.                                                                                                                                                             |
| D-4     | fixed        | A restart that fails to spawn cloudflared retries by itself, 1 s doubling to 60 s.                                                                                                                 |
| D-5     | partly fixed | After a detected sleep the not-ready count and its wait go back to the normal 3 min. Awake-but-offline for hours is SKIPPED, see below.                                                            |
| D-6     | fixed        | A failed or unfinished lookup of the edge names reports `dns_failed` with DNS advice, not "port 7844".                                                                                             |
| D-7     | fixed        | The DNS local resolver and feature selector lines get their own kind, logged at Info as "Relay client background lookup failed; this does not affect the tunnel". They still count toward nothing. |
| F11     | fixed        | QUIC stalls age out by whichever clock moved more, so a step back cannot keep them.                                                                                                                |
| F14     | fixed        | The 10 s wait for public DNS uses monotonic time.                                                                                                                                                  |

SKIPPED, D-5 second half (restart as soon as `connectorStalled` is first true): it would also restart connectors on awake hosts whose tunnel Cloudflare is rejecting, which is more aggressive in the normal case.

## Files changed

apps/server/src/cloud/: ConnectReachability.ts, ConnectReachability.test.ts, ManagedEndpointRuntime.ts, ManagedEndpointRuntime.test.ts

## Tests

`cd apps/server && timeout 900 vp test run src/cloud/ConnectReachability.test.ts src/cloud/ManagedEndpointRuntime.test.ts --maxWorkers 1`

- Before any edit: 35 passed.
- Red (new tests, old source): 15 failed, 34 passed. Log: /home/claude/audit/fix-Db-red.log. 14 are the new tests; the 15th ("names the exit node when the edge is unreachable") failed only because its stub uses the renamed probe value.
- Green: 49 passed, run repeatedly.
- With guest/http, guest/GuestShareService and Da's managedTunnelStartup tests: 80 passed.
- `effect-tsgo vp check` on the 4 files: pass.

How strong the red is:

- By assertion: F1 (both directions), F2, D-8, D-5, D-6, F14.
- By 120 s timeout, because the awaited log line never came: F4, D-4 (2 tests), D-7.
- F11: the red run stopped at an earlier assertion (`connectedOrConfiguredAt` was wall time). Shown red separately by putting wall time back in the finished code.
- F4 step back: shown red separately the same way, by timeout.
- F1, F2, D-8 and F14 tests were adjusted after the red run (awaiting events instead of polling a queue size). The F1 sleep cases, F2 and F14 were seen red again by breaking the finished code. The adjusted D-8 test (that run was cut off by its time limit) and the F1 step-back test were not seen red again; their earlier forms were.

Not covered by a committed test: the socket code that tells a lookup failure from a blocked port. Checked with a throwaway Node script that copies its logic: unknown name -> getaddrinfo error; lookup that never answers -> timeout, not resolved; resolved name -> resolved.

## Behaviour changes a reviewer should challenge

1. A forward wall-clock step of 60 s or more on an awake host counts as a sleep. It costs one extra check and restarts the 2 or 3 minute counts. A clock that jumps forward every couple of minutes would keep postponing the dead-connector restart.
2. After every sleep the not-ready wait drops from up to 30 min to 3 min. A laptop that wakes for more than 3 minutes at a time while offline will restart cloudflared once per wake.
3. D-4's retry has no attempt limit. It ends only when a connector runs, T3 Connect is turned off, the failure is no longer a spawn failure, or the server stops. The rate matches the existing crash-loop limit (one per 60 s), plus one or two warning lines per attempt in relay-client.ndjson. It also covers a failed start after a cloudflared update or a switch to HTTP/2.
4. Each wake adds one reachability check, which also marks a 5 minute "always on" slot. A machine that wakes very often could look slightly more always-on.
5. `dns_failed` now also covers Cloudflare's edge names; its help link lands on a section about the T3 Connect address (handoff-Db.md, item 1).
6. The two background lines are Info, not Debug, so they still appear every 5 minutes under WARP.
7. The new reason, hint and fix texts are English server strings like the existing ones. No translation catalog holds these strings, so none was changed.

D-7 source check: both messages were found in cloudflared's `master` on GitHub, inside periodic refresh loops that only log the error. The pinned 2026.11.2 source was not checked.

## Needs a hand test on Windows (my-laptop)

- Sleep over 10 min with T3 Connect on: no cloudflared restart in the first 2 minutes after wake if it reconnects by itself, and Settings > Sharing & access is right within about 40 s.
- With WARP on: relay-client.ndjson shows the new Info wording every 5 minutes and no restart follows.
