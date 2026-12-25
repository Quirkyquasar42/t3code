# fix-M3: SSH failure classification, Cloudflare One status, typed prompt cancel (desktop main)

Status: fixed in the main process. The user sees no better text until the renderer reads the markers (handoff-M3.md).

## Per finding

| Item                     | Status | Behaviour change                                                                                                                                                                                                                                                                        |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M3 / B2, E5 (main half)  | fixed  | An ssh that exits 255 before or outside a login now rejects `ensureSshEnvironment` with `DesktopSshConnectError`, message `[ssh_connect:<kind>] [cloudflare_one:<status>] <ssh text>`. Logins, host keys, remote-script failures (exit 1) and T3's own timeouts pass through unchanged. |
| B6 / E3 / E4 (main half) | fixed  | A prompt that ended unanswered returns `[ssh_auth_cancelled:user\|timeout] <text>`. TimedOut -> `timeout`; Cancelled, WindowClosed, ServiceStopped -> `user`.                                                                                                                           |

## Names

- `@t3tools/ssh/connectFailure`: `classifySshConnectFailure(error: SshCommandError): { kind, host: string|null, port: number|null } | null`
- `@t3tools/shared/cloudflareOne`: `parseWarpCliStatus(stdout)`, `makeReadCloudflareOneStatus` (an effect that builds the cached reader; the design's `readCloudflareOneStatus` is the local name of the reader in `DesktopSshEnvironment.make`)
- `DesktopSshEnvironment.ts`: `DesktopSshConnectError { kind, cloudflareOne?, cause: SshCommandError }`

## Files changed

- packages/ssh/src/connectFailure.ts, connectFailure.test.ts (new)
- packages/shared/src/cloudflareOne.ts, cloudflareOne.test.ts (new)
- packages/shared/package.json: one export line
- packages/ssh/package.json: one export line (`./connectFailure`). Not in the brief; the coordinator approved exactly this line. No lockfile change.
- apps/desktop/src/ssh/DesktopSshEnvironment.ts, DesktopSshEnvironment.test.ts (new)
- apps/desktop/src/ipc/methods/sshEnvironment.ts
- Not needed: the prompt source (`error.cause` already tells the reasons apart) and `sshEnvironment.test.ts` (the IPC handler is tested in `DesktopSshEnvironment.test.ts` over the real service).

## Differences from the design

- `connect to host ...` with any other reason (`Unknown error`, `Connection aborted`, both seen in the incident) is `unreachable`.
- Also `dropped`: `Timeout, server X not responding` (what ssh prints when ServerAlive gives up) and `... closed by remote host`.
- A jump host that rejects the login or whose host key is unknown also prints `Connection closed by remote host`. Those stay unclassified.
- The 5 s cache uses the monotonic clock. `Effect.cachedWithTTL` uses the wall clock, so a clock set back after a wake would have pinned an old status.
- New warning log line `ssh.environment.connect.failed` with kind, host, port, cloudflareOne. It names the jump host when that is the hop that failed.

## Limits

- `warp-cli status` is read-only. The limit is 1.5 s, but a hung client also has to be killed: 3.0 s in total, measured here with a fake that ignores SIGTERM. That delays the failure report by the same time.
- Every status except `Connected` counts as not connected, as designed. A machine where the client is installed but unused or unregistered will therefore be told about it when any SSH host is unreachable.
- Not classified: failures without an exit code (`SSH command timed out after ...`, `SSH connection to X did not come up within ...`).
- `disconnectEnvironment` can also open a prompt; its cancel is not marked. It is not part of the retry loop.
- An old frontend with this desktop shows the marker text raw. Its "cancel" match still blocks, because the marker contains the word.

## Tests (one worker)

| Command                                                                                                                               | Red                                                                                                                                                                                                                                                                        | Green     |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `cd packages/ssh && timeout 900 vp test run --config ../../vite.config.ts --dir . src/connectFailure.test.ts --maxWorkers 1`          | stub: 13 failed, 5 passed                                                                                                                                                                                                                                                  | 18 passed |
| `cd packages/shared && timeout 900 vp test run src/cloudflareOne.test.ts --maxWorkers 1`                                              | stub: 9 failed, 2 passed. Wall clock instead of monotonic: 1 failed (`expected 'connected' to equal 'not-connected'`)                                                                                                                                                      | 11 passed |
| `cd apps/desktop && timeout 900 vp test run --maxWorkers 1 src/ssh src/ipc/methods/sshEnvironment.test.ts src/app/DesktopApp.test.ts` | final tests, wiring removed: 6 failed, 1 passed (`expected 'ssh: connect to host 10.88.99.2 port …' to equal '[ssh_connect:blocked-on-device] …'`, `expected { reason: null } to deeply equal { reason: 'timeout' }`). The one that passes is the unchanged login failure. | 17 passed |

- `effect-tsgo vp check` on packages/ssh, the two cloudflareOne files, apps/desktop/src/ssh and src/ipc: pass.
- `effect-tsgo tsc -p apps/desktop/tsconfig.json --noEmit`: 2 errors, neither in M3 files: `routes.ts(289)` (the known baseline error) and `packages/shared/src/markdownLinks.ts(557)` (file unmodified in the tree; not in the TOOLCHAIN baseline, which did not cover desktop).
- Real process spawner on Linux with fake `warp-cli` scripts: absent -> undefined; `Connected` -> connected.
- Not run: Windows, Electron, a real `ssh`, a real `warp-cli`, the full desktop suite, knip.

## Windows hand tests

1. H3 (mesh-design.md): the exact ssh text and exit code while disconnected and while reconnecting. Must be exit 255.
2. `warp-cli status` in each state (Connected, Connecting, disconnected by hand, service stopped): the line must start with `Status update:`. Also run `Measure-Command { warp-cli status }`, best right after a wake: above 1.5 s the status is dropped and the text falls back to the generic one.
3. Whether `warp-cli.exe` is on PATH for the desktop app; if not, that `%ProgramFiles%\Cloudflare\Cloudflare WARP\warp-cli.exe` exists. No console window may flash.
4. H4 with this build: the desktop log shows `ssh.environment.connect.failed` with the right kind and `cloudflareOne`, and no password prompt opens.
5. vm01 through its jump host with the mesh down: the log line names 10.88.99.5.
6. A password host: let the prompt expire (3 min), and separately cancel it. Neither may open a new prompt by itself.
