# Findings B: SSH environments (HEAD 07d2547b1)

Read-only. Repro script: `/home/claude/audit/repro-B/repro.mjs` (outside the repo). Run it with
`cd <repo>/apps/desktop && node --experimental-strip-types --no-warnings --input-type=module < /home/claude/audit/repro-B/repro.mjs`.
It drives the real `SshEnvironmentManager` with fake processes and TestClock. No real ssh and no Windows host were available here.

Counts: H 1, M 5, L 4.

## Answer to item 1 (incident text)

`ssh: connect to host ... port 22: Permission denied` is **not** treated as an auth problem at HEAD. No prompt, no `blocked` state, no cleared secret (repro B, third case: 0 prompts). What is wrong is the diagnosis (B2). The full classification map is at the end.

---

## B1 (H, confirmed by repro A + code path): "Retry now" stacks abandoned SSH launches; the live attempt waits behind all of them

- `apps/web/src/connection/platform.ts:367-371` (`prepareDesktopSshEnvironment`, saved-token path, i.e. every normal reconnect): calls `bridge.ensureSshEnvironment(..., { issuePairingToken: false })` directly.
- `apps/web/src/connection/platform.ts:217-266`: the pairing path already handles this. Its comment says "IPC keeps running after its waiter is interrupted", and `pendingSshSetups` lets a retry adopt the unfinished setup. The saved-token path skips that helper.
- `packages/client-runtime/src/connection/supervisor.ts:1121-1127`, `:1141-1144`: `RetryRequested` and `application-active-long` interrupt the running attempt and start another.
- `apps/desktop/src/ipc/DesktopIpc.ts:111-120`: `runPromise` with no signal, so main never cancels.
- `packages/ssh/src/tunnel.ts:2543`: ensures for one host serialize on a FIFO lock. After a failure, each waiter runs its own full launch.
- `supervisor.ts` ~L1568-1592: for SSH-only entries the setup clock is paused while `preparing`, so nothing times the wait out.

**Scenario.** Host unreachable, `ConnectTimeout=10`. The user presses Retry 5 times during one attempt. Repro A: 6 launches run one after another, finishing at 10, 20, 30, 40, 50, 60 s. The UI's attempt is the last. If the path returns at 12 s the queue drains quickly, but until then the UI shows stale "connecting" and the app keeps dialling. With password hosts each queued ensure can prompt.
The owner pressed Retry about 670 times. How deep the queue got in the incident is not known from this code reading: local refusals fail in <100 ms, launches take 3-5 s, so stacking happens during the 3-5 s launches and during any timeouts.

**Smallest fix.** Route the saved-token call through `ensureDesktopSshEnvironment` with its own key (e.g. `reuse:${sshTargetKey}`), passing `issuePairingToken: false`; delete that key in `disconnect` (L509-510) too. Adoption only when the earlier waiter's signal is aborted, as today.
**Test.** `platform.test.ts`, next to "exchanges one setup credential after repeated interrupted provisions": call `prepareDesktopSshEnvironment` with a `bearerToken`, interrupt twice, retry; expect `ensureSshEnvironment` called once.

## B2 (M, confirmed by code path): a refusal on this device is reported as "T3 Code on <host> did not answer"

- `platform.ts:203-215` `sshPreparationError`: everything becomes `ConnectionTransientError{reason:"remote-unavailable"}` with no `hop` and no `failureCause`.
- `packages/client-runtime/src/connection/diagnosis.ts:83-94` `locate`: no hop -> `{hop:"server", guessed:true}`.
- Headline (`:174-180`): "T3 Code on {host} did not answer". Steps (`:359`): "Make sure T3 Code is running on {host}." / "Retry. If it keeps failing, copy the diagnostics."
- The error text is raw Electron IPC text: `Could not prepare the SSH environment: Error invoking remote method 'desktop:ensure-ssh-environment': SshCommandError: ssh: connect to host 10.88.99.2 port 22: Permission denied`. The prefix is stripped only in the add-environment form (`ConnectionsSettings.logic.ts:241-256` `formatDesktopSshConnectionError`).

**Scenario.** The incident: the hosts were healthy and the laptop refused `connect()`, but the app sent the user to check the hosts, with "Permission denied" reading like a login problem.
**Smallest fix.** Classify the SSH failure (table at the end) and set `reason`, `hop` and a new `failureCause`; strip the IPC prefix in `sshPreparationError`. `hop:"device"` alone is not enough: its generic copy is "Restart T3 Code on this device" (`diagnosis.ts:315-319`). It needs its own cause, headline and steps. New copy needs web and mobile translations.
**Test.** `platform.test.ts`: ensure rejects with the exact IPC string -> expected reason/hop/cause. `diagnosis` test: headline names this device/VPN, not the host.

## B3 (M, confirmed by repro B): remote log text is mistaken for an SSH login failure and pops the password dialog

- `packages/ssh/src/auth.ts:279-290` `isSshAuthFailure` searches the whole error message, which is the full stderr (`command.ts:215-227`), and ignores `exitCode`.
- `tunnel.ts:1291-1293`: a failed remote launch prints `tail -n 80 server.log` to that same stderr and exits 1.
- `tunnel.ts:2212-2248`: a match deletes the cached secret, prompts, and reruns the launch, up to 2 times.

**Scenario.** SSH login works, but the remote server does not become ready and its log contains `git@github.com: Permission denied (publickey)` or `authentication failed`. Repro B: 2 password prompts for each of these, for a host whose login was fine. The real error is hidden behind the prompt. Text printed by the remote login profile can trigger it too.
**Smallest fix.** In `isSshAuthFailure`, return false when the error is an `SshCommandError` with a non-null `exitCode` other than 255. ssh uses 255 for its own errors; the launch script exits 1. Existing tests pass plain `Error`s and stay valid.
**Test.** `auth.test.ts`: `SshCommandError{exitCode:1, message:"...Permission denied (publickey)"}` -> false; same with 255 -> true.

## B4 (M, confirmed by repro D): when a new tunnel dies, the failure is held back by up to 10 s for a log-only ssh call

- `tunnel.ts:2031-2069`: `tapError` runs `readRemoteServerLogTail` (a new ssh, 10 s limit at `:1674`) before the error is returned. The result only goes into a log line. The per-host lock is held meanwhile.

**Scenario.** The forwarder exits at 0.4 s with `client_loop: send disconnect: Connection reset` and the path is now black-holed. Repro D: `ensureEnvironment` fails at 10.4 s instead of 0.4 s. In the incident's fast-refusal windows the extra ssh fails in <100 ms, so the cost there is small; it bites on timeouts. It also makes one more login attempt after a genuine auth failure.
**Smallest fix.** Read the tail only when the tunnel's ssh is still running (`processRunning === true`), which is the case it diagnoses (forward up, server silent).
**Test.** `tunnel.test.ts`: tunnel process exits 255; assert no further ssh is spawned after it.

## B5 (M, confirmed by code path): SSH failures never get the fast retry after a wake or network change during setup

- `supervisor.ts` ~L1899-1905: `retryAfterWake` requires reason `network`, `transport` or `timeout`.
- `platform.ts:211`: every SSH failure is `remote-unavailable`.
- `waitForEstablishmentInterrupt` (~L1146-1150) consumes a `network-changed`/focus wake during setup and relies on that fast retry.

**Scenario.** The network returns (`network-changed`) while an SSH attempt is stuck on the old path. Direct and relay routes then retry with the first ladder delay; an SSH environment waits its full current backoff. A true system resume (`application-active-long`) is not affected: it restarts the attempt.
**Smallest fix.** Comes with B2: give ssh connect failures reason `network` or `timeout`.
**Test.** Supervisor test: SSH prepare fails with the classified error after a mid-setup wake -> first-step delay.

## B6 (M, confirmed by code path): cancel detection by the word "cancel" fails in both directions

- `platform.ts:205`: `message.toLowerCase().includes("cancel")` -> `ConnectionBlockedError{reason:"authentication"}`.
- **Missed cancel.** A password prompt that expires after 3 minutes is deliberately flattened as a cancellation (`DesktopSshPasswordPrompts.ts:173-178`, `ipc/methods/sshEnvironment.ts:157-162`), but its message is `SSH authentication timed out for X.` (`DesktopSshEnvironment.ts:157`). There is no "cancel" in it, so it becomes transient, and the supervisor retries and prompts again. Each prompt restores and focuses the window (`DesktopSshPasswordPrompts.ts:457-474`). Same for "SSH password prompt service stopped."
- **False cancel.** A remote launch failure whose 80-line log tail contains "cancelled", or a host alias containing "cancel", is shown as an authentication failure and stops automatic retries until the next signal (focus, wake, Retry).

The owner's hosts appear to use keys, so the first half matters mainly for password hosts.
**Smallest fix.** Have `preload.ts:92-104` throw an error with a fixed marker for the cancelled result, and match that marker instead of the word. A custom property may not survive `contextBridge`; put the marker in the message, as `[ssh_http:500]` already does.
**Test.** `platform.test.ts`: timed-out prompt -> blocked; launch error text containing "cancelled" -> transient.

## B7 (L, confirmed by repro C for the manager; orphan on Windows is plausible): a tunnel still starting is missed at quit

- `tunnel.ts:2314` creates `entryScope` standalone; the entry joins `tunnels` only after readiness (`:2346`). `closeAllTunnels` (`:2152-2157`) walks `tunnels` only, and in-flight ensures run outside the manager's scope.

**Scenario.** Quit or update-install while hosts flap. Repro C: 1 forwarder spawned, 0 killed by `closeAllTunnels`. On Windows a child is not killed with its parent, so `ssh.exe -N -L` can outlive the app until its connection drops.
**Smallest fix.** Track starting scopes in a set and close them in `closeAllTunnels`.
**Test.** Repro C as a `tunnel.test.ts` case.

## B8 (L, plausible): a `LocalForward` in the user's ssh config can break the tunnel

- `tunnel.ts:1833-1855`: the direct forwarder reads the user's config and sets `ExitOnForwardFailure=yes`. OpenSSH applies config forwards along with `-L`, so an occupied port in `LocalForward` ends the whole tunnel. The ControlMaster path avoids this with `-F none` (`command.ts:132-136`).

**Scenario.** The alias has `LocalForward 8080 ...` and a terminal `ssh` to it is open, or the line sits under `Host *` and several environments connect. The tunnel exits with a forwarding error on every retry. Not run (no ssh here); I did not see the owner's config. `ClearAllForwardings` is not a fix: it also drops the `-L`.
**Smallest fix.** At least give this its own message. A silent fix needs a design choice.
**Test.** Real-ssh check first.

## B9 (L, plausible): `GatewayPorts yes` in the user's config exposes the forward on all interfaces

- `tunnel.ts:1852`: `-L <port>:host:port` has no bind address, so `GatewayPorts` decides. The ControlMaster variant pins `127.0.0.1` for this reason (`:1857-1858`).
- **Fix.** Prefix `127.0.0.1:`. T3 only uses `http://127.0.0.1:<port>`. **Test.** Update the `forwardPorts` expectation in `tunnel.test.ts:559`.

## B10 (L, plausible): the jump-host leg gets none of T3's timeouts

- `command.ts:113-130`, `tunnel.ts:1845-1848`: `ConnectTimeout`, `ServerAlive*` and `BatchMode` are command-line options. OpenSSH applies those to the destination, not to a `ProxyJump` host.

**Scenario (vm01 via 10.88.99.5).** The 10 s `ConnectTimeout` has to cover the whole jump login plus the target's banner, and the jump leg has no keepalive of its own. Outer keepalives still end a dead session after about 45 s.
**Fix.** None needed in code; set `ConnectTimeout` and `ServerAliveInterval` under the jump host in `~/.ssh/config`. The diagnosis should name the host printed in the `connect to host` line, which may be the jump host.

---

## Checked, no bug found

- **Dead forwarder detection.** Checked on the next ensure (`tunnel.ts:2438`); the websocket drop is what triggers it. An ssh that exited is never probed or reused. Closing a stale entry does not stop the remote server (`:2494`, `:2360`).
- **Slow forward.** A live but silent ssh is kept unless the machine slept (`markTunnelsUnverified`). Without a sleep event, a black-holed ssh is kept until its keepalive gives up, about 45 s. Deliberate and tested.
- **Port reuse.** Falls back to a new port when the old one is taken.
- **Interrupted mid-launch leaks.** The renderer's interrupt never reaches main, so ensures finish rather than leak (that is B1). Quit is the exception (B7).
- **Two callers for one host.** Serialized; the second reuses the tunnel if the first succeeded.
- **Remote launch script.** Overlapping launches serialize on `.launch.lock`; the script is parsed fully before locking; a dropped session exits through the traps. Every managed-server `kill` in the reuse/adopt paths first checks uid and the `serve --host 127.0.0.1 --port` command line, so PID reuse is covered. `kill -9` needs the runtime record to name that PID and every probe in the 2 s window to be refused. I found no path where a reconnect with an unchanged app version stops a healthy server.
- **Version change.** A desktop update replaces an older _managed_ remote server on the next connect (`:1161`). By design, but going 0.1.16 -> 0.1.17 will interrupt work on such a server. Servers reported as `external` are left alone.
- **Clocks.** No wall-clock decision in the local ssh code. Remote waits use `Date.now()`/`date +%s`; a clock step there ends a wait early or late and leads to a retry, not a kill.
- **`config.ts`.** Used for host discovery only; connections use `ssh -G` and ssh itself. Args are passed without a shell, so `C:\Users\Sample User` is safe; quoted Include paths with spaces and `~\` parse correctly.

## Classification map (for the Mesh diagnosis feature)

| Step              | Where                                                                              | Behaviour                                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stderr -> message | `command.ts:215` `normalizeSshErrorMessage`; tunnel: `tunnel.ts:272`, `:1987-1997` | full trimmed stderr, else stdout or a fallback                                                                                                                                                             |
| Host key          | `command.ts:193` `hostKeyVerificationMessage`                                      | `includes("Host key verification failed")`; changed key if `includes("REMOTE HOST IDENTIFICATION HAS CHANGED")`. Launch commands only, not the forwarder                                                   |
| Auth              | `auth.ts:279` `isSshAuthFailure`                                                   | lower-cased message matches `/permission denied \((?:publickey\|password\|keyboard-interactive\|hostbased\|gssapi-with-mic)[^)]*\)/u`, `/authentication failed/u` or `/too many authentication failures/u` |
| Agent signing     | `auth.ts:293` `isSshAgentSigningFailure`                                           | `/sign_and_send_pubkey: signing failed(?: for [^\n]* from agent:\|: (?:agent refused operation\|communication with agent failed))/u` -> no prompt                                                          |
| On auth match     | `tunnel.ts:2212` `handleSshAuthFailure`; `:2335` ControlMaster fallback            | drop cached secret, prompt, retry, max 2 prompts                                                                                                                                                           |
| Over IPC          | Electron                                                                           | tag, `exitCode` and `stderr` are lost; only `Error invoking remote method '<channel>': <Tag>: <message>` remains                                                                                           |
| Client            | `platform.ts:203` `sshPreparationError`                                            | "cancel" -> blocked/authentication; all else -> transient/remote-unavailable                                                                                                                               |
| Diagnosis         | `diagnosis.ts:69` `locate`, `:102` `headline`, `:184` `steps`                      | see B2                                                                                                                                                                                                     |

`Permission denied (publickey,...)` that survives the prompts also ends as transient/remote-unavailable, so it retries (and re-prompts) rather than blocking.

Suggested classes. Classify in main, where `exitCode` and `stderr` still exist, and only when `exitCode === 255`. Strings marked * come from the incident logs; the rest are standard OpenSSH wording to confirm on Windows.

| stderr                                                                                               | Meaning                                                         |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `/connect to host (\S+) port (\d+): Permission denied/`*                                             | refused on this device (WSAEACCES): VPN/mesh client or firewall |
| `connect to host ...: Unknown error`_, `Connection aborted`_                                         | local network stack or mesh client; treat as network            |
| `connect to host ...: Connection timed out`, `No route to host`, `Network is unreachable`            | path down; network/timeout                                      |
| `connect to host ...: Connection refused`                                                            | host reached, no sshd                                           |
| `client_loop: send disconnect: Connection reset`_, `ssh_dispatch_run_fatal: ... Connection aborted`_ | session was up, then dropped                                    |

Test the `connect to host` pattern before the auth pattern, and take the host from the match: it may be the jump host.
