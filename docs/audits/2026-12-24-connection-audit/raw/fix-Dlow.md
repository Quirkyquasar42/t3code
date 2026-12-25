# Fix Dlow (desktop, low severity)

All files under `/home/claude/pingdotgg/t3code/apps/desktop/src/`. Not committed.

| Finding       | Status                                   | Files                                    | Behaviour change                                                                                                                                                                      |
| ------------- | ---------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E7            | fixed                                    | updates/DesktopUpdates.ts (+ .test.ts)   | A failed automatic check is retried after 2, 4, 8 and 16 min (was one retry at 2 min), then left to the hourly poll. A new wake during a retry wait restarts the sequence 15 s later. |
| E6            | fixed in the budget, not in the transfer | updates/DesktopUpdates.ts (+ .test.ts)   | A download cut off by a network change or sleep restores the previous attempt record, so the next poll or wake tries again.                                                           |
| E8/F10        | fixed                                    | window/DesktopWindow.ts (+ .test.ts)     | Crash-reload window uses monotonic time. One line of logic, in the `render-process-gone` handler only.                                                                                |
| F15 (desktop) | fixed                                    | backend/DesktopHomeOwner.ts (+ .test.ts) | `awaitHomeAvailable` deadline uses monotonic time. The `apps/server/src/cli/connect.ts` half is not in this brief and is untouched.                                                   |

## E6 details

- Always an interruption: `ERR_NETWORK_CHANGED`, `ERR_NETWORK_IO_SUSPENDED`, `ERR_INTERNET_DISCONNECTED`.
- Only if a suspend/resume event fired during the download: `ERR_CONNECTION_*`, `ERR_TIMED_OUT`, `ERR_NAME_NOT_RESOLVED`, `ERR_ADDRESS_UNREACHABLE`, "Request timed out", "Request has been aborted". Without a sleep these still count, since a failing server or proxy gives the same errors.
- Checksum, signature and disk errors always count.
- Cap (my choice): 5 free interruptions per version per app run, then the normal two attempts apply. Each retry can download the whole release again.
- A quit or crash during a download still counts, as before.
- The transfer still restarts from the beginning after an interruption. See `handoff-Dlow.md`.

## Tests

Command (from `apps/desktop`): `timeout 900 vp test run src/updates src/window/DesktopWindow.test.ts src/backend/DesktopHomeOwner.test.ts --maxWorkers 1`

Red, before the fix (3 files that hold the new tests): `Tests  7 failed | 65 passed (72)`

- E6: `expected 1 to equal 4` (two cases), `expected 2 to equal 7` (cap)
- E7: `expected 3 to equal 4`, `expected 2 to equal 5`
- E8: `window shows nothing after renderer crash 4: expected 4 to be above 4`
- F15: `expected undefined to not equal undefined` (still waiting after 1 min)

Two further E6 cases (connection reset without sleep; checksum mismatch with sleep) passed before and after: they guard that those still count.

Green, after: `Test Files 8 passed (8)`, `Tests 111 passed (111)`.
`effect-tsgo vp check` on the 6 files: pass (format, lint, types).
The existing test "keeps an offered update and retries once when a poll fails" was renamed to "... and stops retrying once a check succeeds"; its assertions are unchanged.

Not run: the full desktop test suite, Electron itself, anything on Windows.

## Windows hand test

- Sleep my-laptop, wake with the network off for about 5 min: a check should succeed at the first retry after the network returns (wake + about 2, 6, 14 or 30 min).
- E6 needs an always-on, unmetered machine, because background downloads run only there. Not testable on my-laptop if it is not classed as always-on.

## Side effect

During a long outage the hourly poll starts its next hour after its last retry, so its cycle is about 90 min, with no gap between checks above 1 h.
