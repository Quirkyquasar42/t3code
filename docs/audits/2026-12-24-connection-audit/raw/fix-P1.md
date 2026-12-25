# fix-P1: renderer side of SSH environments (`apps/web/src/connection/platform.ts`)

Status: all five items fixed in the files I own. Nothing skipped. Three follow-ups in files I do not own are in
`/home/claude/audit/handoff-P1.md`. No new user-facing strings; no translation catalog touched.

## Files changed

- `apps/web/src/connection/platform.ts`
- `apps/web/src/connection/platform.test.ts`
- `apps/web/src/components/settings/ConnectionsSettings.logic.ts`
- `apps/web/src/components/settings/ConnectionsSettings.logic.test.ts`

New exports in `platform.ts` (used by the gateway and by the tests): `layerWakeups`, `disconnectDesktopSshEnvironment`.

## Per finding

| Item                                                 | Status | Behaviour change in one line                                                                                                                                                                                                   |
| ---------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1 / E1 (H)                                          | fixed  | A reconnect with a saved token adopts the unfinished setup of the interrupted attempt for the same host instead of sending another `ensureSshEnvironment`; one setup per host is in flight however often Retry is pressed.     |
| Mesh glue: `onNetworkChanged`                        | fixed  | The bridge event becomes the `network-changed` wakeup. No debounce here. A desktop build without the method works as before.                                                                                                   |
| Mesh glue: `sshPreparationFailure` (also B2, B5, E5) | fixed  | Every SSH setup failure that is not an unanswered prompt goes through `sshPreparationFailure`: the incident's text now gives `network` / `device` / `mesh_disconnected`, with the IPC prefix and markers gone from the detail. |
| B6 / E3 (false cancel)                               | fixed  | The word "cancel" in error text no longer blocks. Only M0's marker does, plus the exact texts older desktop builds throw (below).                                                                                              |
| B6 / E4 (prompt timeout)                             | fixed  | `timeout` gives the same `ConnectionBlockedError{reason:"authentication"}` as `user`. See "The timeout choice".                                                                                                                |
| Item 4, add-environment form                         | fixed  | `formatDesktopSshConnectionError` drops `[ssh_connect:...]`, `[cloudflare_one:...]` and `[ssh_auth_cancelled:...]` with the IPC prefix and error tag.                                                                          |
| F8                                                   | fixed  | A rejected desktop-local bootstrap is retried at once when the wait left is longer than its own delay (the wall clock was set back).                                                                                           |

### How B1 is done

- `ensureDesktopSshEnvironment(bridge, target, mode)` now serves three modes: `pair`, `pair-and-claim`, `reuse`.
  The mode is part of the key, so a pairing never adopts a `reuse` result (it has no pairing credential), and the
  reverse. Options sent to main are unchanged for each path.
- Adoption rule is unchanged from the pairing path: only when the earlier waiter's signal is aborted.
- `disconnect` forgets all three keys before any await (it forgot two).
- `prepareDesktopSshEnvironment` loads its messages only in the branch that needs them. Before, an await came before
  the bridge call. This was done first, so that the test can interrupt an attempt that has reached the bridge.

### The timeout choice (item 3)

Smallest behaviour that stops the loop: a timed-out prompt blocks exactly like a cancelled one. The supervisor then
sets no timer. It dials again only on a signal: Retry, the window becoming visible, a system resume, a network or
connectivity change, an account change. So it is not permanent, and the 3-minute prompt, backoff, prompt loop of E4
is gone. It is not "until an explicit retry": that needs the supervisor (handoff-P1.md item 1).

### Fallback for older desktop builds

Kept, as one anchored pattern on the whole raw message: `SSH authentication cancelled[ for X].`,
`SSH authentication timed out for X.`, `SSH authentication was cancelled because the app window closed.`,
`SSH password prompt service stopped.` These are thrown by the old preload script without a prefix. Every other
failure reaches the renderer as `Error invoking remote method ...`, so ssh output, a remote log or a host name cannot
match. Test rows cover the same sentence inside an IPC error (stays transient).

### F8, part not changed

`refreshAtEpochMs` (a cached bearer reused past its refresh point after a backward step): left alone. The backend
that checks the token runs on the same machine and clock, and the brief named only the retry.

## Tests

Commands, PATH as in TOOLCHAIN.md, from `apps/web`, one worker:

`timeout 900 vp test run src/connection/platform.test.ts src/connection/desktopLocal.test.ts src/connection/storage.test.ts src/components/settings/ConnectionsSettings.logic.test.ts --maxWorkers 1`

- Baseline before my edits (the two files that existed with tests): 20 passed.
- Red (new tests, fixes absent; log `/home/claude/audit/red-P1.log`): `Tests 20 failed | 27 passed (47)`. Lines:
  - B1: `expected "ensureSshEnvironment" to be called once with arguments` (it was called 6 times).
  - mesh: `expected ConnectionTransientError ... to match object { reason: 'network', …(3) }`.
  - E3: `expected ConnectionBlockedError: Error invoking re… to be an instance of ConnectionTransientError` (5 rows).
  - E4: `expected ConnectionTransientError: Could not prepa… to be an instance of ConnectionBlockedError`.
  - F8: `expected true to be false`.
  - form: `expected 'DesktopSshConnectError: [ssh_connect:…' to be 'ssh: connect to host 10.88.99.2 port …'`.
  - wakeups: failed in that run only because `layerWakeups` was not exported. Real red by mutation below.
- Green (log `/home/claude/audit/green-P1.log`): `Test Files 4 passed (4)`, `Tests 59 passed (59)`.
  `platform.test.ts` alone, 4 runs in a row: 34 passed each time.
- Mutations run against the final tests, each restored afterwards:
  - network stream removed: `wakes connections once ...` fails by its 15 s timeout (the listener is never registered).
  - one key for `pair` and `reuse`: `never hands an interrupted reconnect ... to a pairing` fails.
  - disconnect forgets only the pairing keys: `does not adopt a reconnect that was started before a disconnect` fails (`called 2 times, but got 1`).
  - clamp removed: `retries when the clock was set back by more than the delay` fails.
- `effect-tsgo vp check` on the four files plus `AddEnvironmentDialog.tsx`: format, lint, types pass.
- `node scripts/i18n-check.ts`: `i18n catalogs match the source in apps/web, apps/mobile, apps/desktop.`
- Client-runtime connection set, from `packages/client-runtime`:
  `timeout 900 vp test run src/connection src/rpc src/environmentAccess.test.ts stories --maxWorkers 1`:
  26 files, 305 passed at 23:19. No failure in S's files at that time.
- Not run: `apps/web` browser tests (`*.browser.test.ts`), whole-`apps/web` typecheck, Electron, Windows, a real `ssh`.

Test note: unfinished setups are remembered per host for the whole module. The test file settles every pending setup
in `afterEach`; without that one stuck test hangs all later ones.

## Behaviour changes a reviewer should challenge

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

## Windows hand tests

1. Incident replay: `warp-cli disconnect`, press "Retry now" 20 times fast on one SSH environment. Desktop log: one
   `ensure` per host in flight, no run of queued launches after the mesh returns; the environment connects on the
   first setup that succeeds.
2. Same state: Details show the Cloudflare headline and no `[ssh_connect:...]` or `Error invoking remote method` text.
3. `warp-cli connect`: environments retry within about 6 s without a click (needs M4d's signal).
4. Password host: cancel the prompt, and separately let it expire (3 min). Neither opens again on its own while the
   network is steady. Retry opens it once. Then toggle the mesh and note whether the prompt returns (item 6 above).
5. Add environment over SSH with the mesh off: the form shows ssh's own sentence, no markers.
6. Remove an SSH environment while it is "connecting", add it again: it connects (no adopted setup from before).
