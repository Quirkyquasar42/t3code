# Handoff from P1 (files I do not own; nothing here was edited)

1. **Supervisor, `packages/client-runtime/src/connection/supervisor.ts` (S).** In phase `blocked`, `waitForSignal`
   dials again on any signal: every wakeup that reaches the supervisor, connectivity changes, Retry. With the new
   desktop `network-changed` signal (at most one per 30 s), an SSH environment blocked because its password prompt was
   cancelled or timed out is dialled again, and the prompt opens again, each time the mesh adapter gets an address.
   Before this wave that signal almost never fired on desktop Windows. To make "blocked until the user acts" strict,
   the blocked wait would have to skip `network-changed` and connectivity signals when
   `lastFailure.reason === "authentication"` on an SSH target. I cannot tell an explicit Retry from a wakeup inside
   `platform.ts` (`SshEnvironmentGateway.prepare` gets no reason), so it cannot be done on my side.
   Test idea: story with an SSH prepare that fails blocked/authentication, send `network-changed`, expect no second
   `prepare` call; send `RetryRequested`, expect one.

2. **Abort channel for SSH setup, `apps/desktop/src/ipc/DesktopIpc.ts`, `apps/desktop/src/preload.ts`,
   `packages/ssh/src/tunnel.ts` (E1 follow-up).** Adoption removes the queue of orphans, but an `ssh` that has been
   stuck since before a sleep is still waited for (10 s connect timeout, or about 45 s of keepalives), and its failure
   is what the live attempt reports. An IPC cancel that interrupts the ensure in main would remove that wait.
   Not needed for B1/E1 as scoped.

3. **`disconnectSshEnvironment` cancel (M3 limit, unchanged).** A prompt opened by a disconnect and left unanswered is
   not marked in main. The renderer reports it as "Could not disconnect the SSH environment: ..." as before.
