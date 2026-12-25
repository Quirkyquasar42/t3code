# Fix T: SSH tunnel, auth, ssh helper (base 07d2547b1, not committed)

Files changed (all in the working tree):

- packages/ssh/src/auth.ts
- packages/ssh/src/tunnel.ts
- packages/ssh/src/tunnel.test.ts
- apps/server/src/cli/sshHelper.ts
- apps/server/src/cli/sshHelper.test.ts

(`packages/ssh/package.json` and `connectFailure*.ts` also show in git status; they belong to another fixer.)

## Per finding

| Finding      | Status        | Behaviour change                                                                                                                                                                                                                                                                                                |
| ------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B3           | fixed         | A failed ssh command counts as an auth failure only when ssh itself failed (exit 255). A remote script's exit 1 with "Permission denied (publickey)" in its log no longer prompts, drops the cached password or reruns the launch. A real `Permission denied (publickey,password)` with exit 255 still prompts. |
| B4           | fixed         | If the tunnel's ssh has exited, no log-tail ssh is started and the error is returned at once. If ssh is still running but the server is silent, the error is returned at once and the tail is read in the background (10 s limit, ends with the manager) into a separate log line.                              |
| B7 (manager) | fixed         | `closeAllTunnels` also closes tunnels still being created. A forwarder in progress is killed. If the remote launch is still running, no forwarder is started afterwards. The caller gets "The SSH tunnel to X was closed while it was starting."                                                                |
| B9           | fixed         | The direct forwarder passes `-o GatewayPorts=no`.                                                                                                                                                                                                                                                               |
| F6           | fixed         | The remote wait-ready script and `__ssh-helper wait-ready` use `performance.now()`.                                                                                                                                                                                                                             |
| F7           | skipped       | See below.                                                                                                                                                                                                                                                                                                      |
| B8, B10      | not attempted | As briefed; hand tests below.                                                                                                                                                                                                                                                                                   |

Log format change (B4): `ssh.tunnel.ready.failed` no longer carries `remoteLogTail`/`remoteLogTailError`. They are now in `ssh.tunnel.ready.failed.remoteLog` (`remoteLogTail` or `cause`). Nothing else in the repo reads those names.

### B9 basis

- OpenSSH ssh(1), `-L`: with no bind address, the local port is bound according to `GatewayPorts`.
- ssh_config(5): `GatewayPorts` defaults to `no` (loopback); command-line options are read before the user's config, and the first value obtained wins.
- So `GatewayPorts=no` equals the default for everyone who has not set it, and overrides `yes`. An explicit `127.0.0.1:` prefix was not used because it would also drop the default `::1` listener.
- Side effect: `LocalForward` lines without a bind address in the user's config are loopback-only inside T3's own ssh process. A terminal ssh is unaffected.
- Based on documentation only; no ssh binary is installed here.

### F7: why skipped

- Both loops run while the launch lock is held, and `REMOTE_LAUNCH_LOCK_WAIT_SECONDS` budgets them in elapsed time. Counting iterations alone would overrun that budget: each pass also runs helper processes and, for the owner wait, HTTP probes of up to about 3 s.
- Adding a count beside the record-wait deadline would only cover a backward step, and the script tests never exercise a server that does not publish its record.
- Remaining risk (low): a clock step during those waits ends them early (retry), or a backward step stretches the record wait until the outer ssh timeout.

### Kill and lock paths

- No kill or lock line in the remote scripts was changed.
- F6 does feed one of them: `managed_server_stopping` treats wait-ready exit 2 as "stopping" and can lead to `kill -9`. Before, a forward clock step before the first probe gave exit 2 with no probe made. That can no longer happen. This is a very narrow window, not a likely cause of anything seen.

## Tests

Command (ssh): `cd packages/ssh && timeout 900 vp test run --config ../../vite.config.ts --dir . --maxWorkers 1`
Command (helper): `cd apps/server && timeout 300 vp test run src/cli/sshHelper.test.ts --maxWorkers 1`

Red = final tests against the original sources, except the two rows marked (1), which were run red in the first pass only.

| Finding | Test                                                                                          | Red                                 |
| ------- | --------------------------------------------------------------------------------------------- | ----------------------------------- |
| B3      | `does not ask for a password when only the remote server's log names a failed login`          | `expected [ 1 ] to deeply equal []` |
| B4      | `reports a failed tunnel without waiting for the remote log when ssh exits`                   | `expected 1 to equal +0`            |
| B4      | same, `when the server never answers`                                                         | test timeout (1)                    |
| B7      | `closing all tunnels leaves no ssh behind when one is still in its local forward`             | `expected 1 to equal +0`            |
| B7      | same, `remote launch`                                                                         | test timeout (1)                    |
| B9      | assertion added to the 5 `reconnects to a tunnel whose ...` rows                              | `expected false to be true`         |
| F6      | `retries a readiness reply cut off mid-body when the host clock steps forward while it waits` | `expected 2 to equal +0`            |
| F6      | `wait-ready still probes when the host clock steps forward while it waits`                    | `expected 2 to equal undefined`     |

Green:

- packages/ssh: 86 passed, 1 failed of 87, same result on two runs. The failure is the known IPv6 loopback baseline. The 87 include another fixer's `connectFailure.test.ts`.
- sshHelper.test.ts: 3 passed.
- apps/desktop `src/ssh/DesktopSshEnvironment.test.ts` (consumer): 3 passed.
- `effect-tsgo vp check packages/ssh` plus the two helper files: pass.

Logs: red-T-tunnel.log (first pass), red-T-tunnel-final.log, red-T-helper.log, green-T-ssh.log, green-T-helper.log.

## Known limits

- B3: if ssh drops (exit 255) just after the remote script has printed its log tail, that text can still match. Narrow window.
- B7: `closeAllTunnels` does not stop a remote launch command already running, and a request queued behind it can still start a new tunnel. A permanent "closed" flag was not added because a failed update install calls `closeAllTunnels` and then keeps running.

## Hand tests (Windows / real ssh; none were run)

1. Password host: wrong key gives one prompt, and the right password connects (confirms Win32 `ssh.exe` exits 255).
2. Quit the app while an environment is connecting; Task Manager shows no leftover `ssh.exe -N -L`.
3. B9: put `GatewayPorts yes` under the alias, connect, and check with `netstat -ano` that the forward listens on 127.0.0.1/[::1], not 0.0.0.0.
4. B8: put a `LocalForward` on an occupied port under the alias and connect; expected today: the tunnel exits with a forwarding error on every retry.
5. B10: through the jump host 10.88.99.5 (vm01), drop the jump leg and time how long ssh takes to exit. Then set `ConnectTimeout`/`ServerAliveInterval` for the jump host in `~/.ssh/config` and compare.
