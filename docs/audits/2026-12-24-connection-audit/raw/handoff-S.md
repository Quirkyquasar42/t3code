# handoff-S: what the reconnect-core chunk needs from files it does not own

Written by fixer S (owner of `connection/supervisor.ts`, `state/server.ts`, their tests). Nothing below was edited by S.

## 1. A4 (skipped by S): resume handling lives in the platform layer

Files: `apps/desktop/src/window/DesktopWindow.ts` (resume dispatch, ~L1476) and `apps/web/src/connection/platform.ts`
(`layerWakeups`, ~L128-141). Finder A's fix (findings-A-supervisor.md, A4) stands as written:

- Main process: note the time at `suspend`, send the elapsed time with the resume event.
- Web layer: under 10 s emit `application-active-probe`, otherwise `application-active-long` (mobile already splits at 10 s).
- Plain browser (no `desktopBridge`): a 2 s interval that compares `Date.now()` steps and emits the same two reasons.
- Emit at most one resume wake per gap.

The last point is also the only clean fix for the "late resume signal" half of A2. The supervisor cannot tell an
attempt that started after the wake from one that slept through it: both are `connecting`, same stage, same attempt
number, and the story "redials at once on a long wake while the interrupted retry's socket is opening" pins the
restart for an attempt that is 150 ms old in virtual time. S left `application-active-long` restarting a running
attempt. With B1/E1 (pending SSH setup is adopted) the cost of that restart is one redundant dial per resume.

## 2. A5 (skipped by S): loopback secondaries and an offline report

If someone proves that `navigator.onLine` goes false on a Windows machine that has a reachable desktop-local
secondary backend (WSL), the supervisor change is small: in `make`, compute once
`const ignoresOfflineReport = target._tag === "PrimaryConnectionTarget" || connectionRoutes(entry).every((route) => connectionRouteKind(route) === "loopback")`
and use it in `targetNetwork` and in the `NetworkChanged` branch of `waitForEstablishmentInterrupt` (both test
`target._tag` today). SSH routes have kind `ssh` and stay gated. Story: start offline with a loopback bearer host,
expect `connected`; a remote bearer host in the same story stays `offline`.

## 3. M2's 30 s ceiling (handoff-M2.md section 1): ready to apply, not applied

S did not apply it: it is M2's change, and M2 left the coordinator a choice (cap `mesh_disconnected` only, or also
`device_blocked`). Checked at 23:00 against S's final `supervisor.ts`:

- `patch --dry-run packages/client-runtime/src/connection/supervisor.ts < /home/claude/audit/m2-scripts/supervisor-backoff.patch`
  succeeds (hunk 2 at offset 21 lines).
- M2's scratch story, run against a patched copy of S's final file: 1 passed. The scratch files are deleted.
- The story file already imports `Clock`, `Deferred`, `Effect`, `BearerConnectionCredential`, `SshConnectionProfile`,
  `SshConnectionRegistration`, `SshConnectionTarget`. M2's test needs three more: `formatSshConnectFailure`,
  `TestClock`, `sshPreparationFailure`.
- What M2's lines must know about S's changes: see "Notes for M2" in fix-S.md.

## 4. Nothing needed in `apps/web/src/components/sidebar/updateEverythingRun.tsx`

It is the second caller of `nudgeReconnectDuringUpdateRestart`. The fix is inside the function and its inputs are
unchanged, so "Update everything" gets it too. No web test covers the nudge timing; S could not run one.

## 5. Docs

`docs/internals/09_connection-runtime.md` needs no change: "backoff ... resets only after a connection stays up" and
"only a failed probe replaces the socket" both still hold (the first now holds for stalled sessions too).
