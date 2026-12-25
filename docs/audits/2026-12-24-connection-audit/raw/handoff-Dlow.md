# Handoff from Dlow

Optional, E6: resume an interrupted transfer in place instead of starting over.

- File: `patches/electron-updater@6.8.9.patch`, `isDownloadStall` (outside Dlow's list).
- Change: also return true for `net::ERR_NETWORK_CHANGED`, `net::ERR_NETWORK_IO_SUSPENDED`, `net::ERR_INTERNET_DISCONNECTED`, and possibly `net::ERR_CONNECTION_RESET`. Range resume and 3 retries (2, 4, 8 s) already exist there; the digest still covers the whole file.
- Test: a stall case in `apps/desktop/src/electron/ElectronHttpExecutor.test.ts` that emits `net::ERR_NETWORK_CHANGED`.
- Cost: a patch edit needs a `pnpm install` (new patch hash in the lockfile), so do it when no other agent is running tests.
- Gain is limited: 14 s of retries covers a network switch, not a long outage.
