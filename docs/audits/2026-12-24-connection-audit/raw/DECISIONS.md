# Coordinator decisions (2026-12-24). Fixers: these are binding.

## Mesh design questions (mesh-design.md section 7)

- Q1 (open the server port on the Cloudflare adapter on Linux/cloud VMs): **NO in this pass.** Do not change what any server listens on or binds to. Advertise/flag only. Record it as an option in the docs. Reason: a new listening address is a network change the owner must approve.
- Q2 (a token paired over a mesh address is not reused on plain-HTTP LAN addresses): **accepted**, same rule as Tailscale routes.
- Q3 (label): **keep "VPN"**. No "Cloudflare Mesh" label work.
- Q4: **fork first, written to upstream quality.** Follow AGENTS.md i18n rules as far as the tooling here allows; say exactly what was and was not translated.

## Working rules for all fixers

- Shared working tree, no commits by fixers, no branch changes. Touch only files in your brief. If a fix needs a file outside your list, do not edit it: write what is needed to `/home/claude/audit/handoff-<your chunk>.md` and carry on.
- Toolchain: `/home/claude/audit/TOOLCHAIN.md`. Run only your own test files, one worker, each run under `timeout 900`. Other agents are editing other packages, so type or test errors in files you do not own are theirs: note them, do not fix them.
- Red first: write the failing test, run it, see it fail for the right reason, then fix. Keep the red output line in your notes.
- A finding you cannot confirm at HEAD, or whose fix is riskier than the bug, is skipped by name with the reason. Do not force a fix.
- Write `/home/claude/audit/fix-<chunk>.md`: per finding: status (fixed / skipped + why), files changed, test file + command + result (red then green), behaviour change in one line, anything a Windows hand test must confirm.
- Final reply at most 15 lines.

## Chunk ownership (wave 1)

| Chunk                                                                                                                                    | Files                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0                                                                                                                                       | packages/contracts/src/server.ts, packages/contracts/src/ipc.ts, packages/shared/src/hostClassification.ts (+ their tests)                                      |
| S                                                                                                                                        | packages/client-runtime/src/connection/supervisor.ts (+ its tests/stories), packages/client-runtime/src/state/server.ts (+ test)                                |
| T                                                                                                                                        | packages/ssh/src/tunnel.ts, packages/ssh/src/auth.ts, apps/server/src/cli/sshHelper.ts (+ their tests)                                                          |
| Da                                                                                                                                       | apps/server/src/cloud/managedTunnelStartup.ts, CloudLink.ts, relayResponse.ts and files only they need (+ tests)                                                |
| Db                                                                                                                                       | ConnectReachability.ts, ManagedEndpointRuntime.ts, the cloudflared log classifier (+ tests)                                                                     |
| Gauth                                                                                                                                    | packages/client-runtime/src/authorization/*, packages/client-runtime/src/connection/errors.ts, packages/client-runtime/src/relay/managedRelayState.ts (+ tests) |
| Dlow                                                                                                                                     | apps/desktop/src/updates/*, apps/desktop/src/window/DesktopWindow.ts (crash-reload part only), apps/desktop/src/backend/DesktopHomeOwner.ts (+ tests)           |
| Later waves: M1, M2, M3, M4 (mesh-design.md section 6), G4, then `apps/web/src/connection/platform.ts` (B1/E1, B6/E3/E4, F8, mesh glue). |
