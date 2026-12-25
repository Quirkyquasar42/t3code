# Handoff from PKG

## 1. packages/ssh/src/tunnel.ts, `owner_elsewhere` against an older server archive (M, confirmed by running the CLI)

- Where: `REMOTE_LAUNCH_SCRIPT`, `OWNER_HOST="$(owner_elsewhere || true)"` (HEAD ~L1248).
- What: the `owner-elsewhere` helper was added after v0.1.17 (`git diff 60731df45 HEAD -- apps/server/src/cli/sshHelper.ts`). T3² pairs this branch's launch script with the official 0.1.17 archive, which lacks it. The CLI answers an unknown subcommand with its help text on **stdout** and exit 1 (ran HEAD's `bin.ts __ssh-helper no-such-command`; same effect 4.2.0 as v0.1.17; the 0.1.17 archive itself was not run). `|| true` drops the exit code and keeps the text.
- Result: whenever the home is held but its server does not answer yet (boot service starting or updating, a server still exiting, a host just rebooted), the launch stops at once with "The T3 server that holds ... runs on USAGE t3 __ssh-helper ..." instead of waiting up to the ready timeout. The next retry usually works.
- Smallest fix: `OWNER_HOST="$(owner_elsewhere)" || OWNER_HOST=""` (trust the output only on exit 0; the helper exits 1 when there is no other owner).
- Test idea: run the launch script with a runner stub whose `owner-elsewhere` prints usage and exits 1 while `home-owned` exits 0, then frees; expect the launch to start a server.
- Every other `__ssh-helper` subcommand the script uses exists in v0.1.17 with the same arguments. Do not add new ones without the same exit-code rule.

## 2. packages/ssh/src/tunnel.ts, fixes to `sshHelper.ts` do not reach the hosts (information)

T3² hosts run the official 0.1.17 archive, so chunk T's `sshHelper.ts` change (monotonic deadline) and every apps/server fix in this branch are active only in T3²'s local server on my-laptop.
