# fix-M4d: desktop network signal and pairing addresses (M4, desktop half)

| Item                                                            | Status                                               |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| E2, desktop half (main process signals when an address appears) | fixed; no effect until the renderer glue below lands |
| C2, desktop half ("Local network" names the mesh address)       | fixed                                                |
| Mesh/tunnel address offered as "VPN IP"                         | fixed                                                |

## For the `apps/web/src/connection/platform.ts` fixer

- Bridge: `window.desktopBridge?.onNetworkChanged?.(listener: () => void): () => void`. Returns the unsubscribe.
  Optional in the contract: older desktop builds do not have it, so keep both `?.`.
- Channel: `NETWORK_CHANGED_CHANNEL` = `"desktop:network-changed"`. Payload: none (`undefined`).
- To do: one more `Stream.callback<"network-changed">` in `layerWakeups`, the same shape as the `onSystemResume` one,
  offering `"network-changed"`. Do not debounce again. Keep `networkPathChanges` (it is for plain browsers).
- Timing: the signal is already limited to one per 30 s, sent 1 s after the interfaces stop changing.
- Test: a fake bridge `onNetworkChanged` call -> the wakeups stream emits `network-changed`; no bridge method -> no throw.

## Behaviour

- Poller (`DesktopNetworkChanges.ts`): reads `os.networkInterfaces()` every 5 s (no child process; 0.03 ms per read here).
  Signals only when a non-internal IPv4 `name|address` pair is added. Ignores removals, IPv6 and 169.254.x.
  Flapping: one signal, then at most one per 30 s with a trailing one, only if the address is still present.
  The 30 s use the monotonic clock. A failed read is skipped. Worst case from address back to signal: about 6 s.
- `DesktopWindow` sends it to the main window beside the resume handler (`reveal: false`: never opens or raises a window).
- "Local network" never uses a private address on a tunnel adapter (named `CloudflareWARP`, or zero MAC). It goes out as
  "VPN IP" instead, with or without Tailscale.
- Stricter than design 4.6 (there: last resort). If the mesh is the only network, "Local network" is absent and only
  "VPN IP" is offered, as Tailscale-only hosts already work. Network access can still be turned on.
- Applies to every zero-MAC tunnel, so a commercial WireGuard VPN with a private address also shows as "VPN IP"
  (design 4.2/4.6; CGNAT VPN addresses already did).

## Choice to know about

`DesktopNetworkChanges` is a `Context.Reference` whose default watches nothing, not a `Context.Service`. A required service
would have needed an edit in `DesktopWindow.test.ts`, which is not my file. Cost: if the `Layer.provide` line in `main.ts`
is lost, the signal stops with no type error. To make it strict: change it to a `Context.Service` and add a
`Layer.succeed(..., { onAddressAdded: () => Effect.void })` to `layerTest` in `DesktopWindow.test.ts`.

## Not covered

- An adapter that drops and returns with the same address between two polls (under 5 s), or that stays in place while
  the mesh is down (`persistent_tunnel_device`): no signal. The 30 s backoff ceiling (M2) covers these.

## Files changed

apps/desktop/src/backend/DesktopNetworkChanges.ts (new), DesktopNetworkChanges.test.ts (new), DesktopServerExposure.ts,
DesktopServerExposure.test.ts, tailscaleEndpointProvider.ts, tailscaleEndpointProvider.test.ts (all in `backend/`);
apps/desktop/src/{main.ts,preload.ts,ipc/channels.ts,window/DesktopWindow.ts}

## Tests

`cd apps/desktop && timeout 900 vp test run src/backend/DesktopNetworkChanges.test.ts src/backend/DesktopServerExposure.test.ts src/backend/tailscaleEndpointProvider.test.ts src/window/DesktopWindow.test.ts --maxWorkers 1`

- Red (first three files; log `/home/claude/audit/red-M4d.log`): 3 failed, 15 passed, and the poller file did not load.
  `expected '10.88.99.9' to equal '192.168.1.10'`; `expected 'http://10.88.99.9:4173' to equal null`; the VPN IP rows missing;
  poller: `Cannot find module './DesktopNetworkChanges.ts'`.
- The poller tests also fail when I remove the 30 s limit (2 fail), the 1 s settle (7) or the "still present" rule (1).
- Green: 4 files, 50 passed.
- Dispatch: proved with a temporary copy of `DesktopWindow.test.ts` using the real poller and fake interfaces (adapter
  appears -> exactly one `desktop:network-changed` on `webContents.send`). Deleted afterwards; no permanent test covers it.
- `effect-tsgo vp check` on the 10 files: pass. Whole `apps/desktop`: see the end of this file.
- Not run: Electron, Windows, `preload.ts` in a real renderer, the rest of the desktop test suite.

## Windows hand tests (my-laptop)

1. H1 in mesh-design.md section 7: the adapter's name and MAC in Node. If the name is not `CloudflareWARP` AND the MAC is
   not all zero, recognition fails and "Local network" can still name the mesh address.
2. App open, DevTools console: `window.desktopBridge.onNetworkChanged(() => console.log("net", new Date().toISOString()))`.
   Then `warp-cli disconnect`, wait 15 s, `warp-cli connect`. Expect one "net" line within about 6 s of the address
   returning (check with `Get-NetIPAddress`). If none: the adapter kept its address while disconnected.
3. Same listener, app idle 5 minutes: no lines. Toggle the mesh 4 times in a minute: at most one line per 30 s.
4. Same listener, sleep 10+ minutes with the mesh connected, then wake: note whether a line follows the resume.
5. Settings > Connections, network access on, Wi-Fi and mesh up: "Local network" shows the Wi-Fi address, "VPN IP" shows
   `http://10.88.99.x:<port>`. Open the VPN IP link from another mesh device.
6. After the renderer glue: put the SSH environments in a long backoff (mesh off for 5+ minutes), reconnect the mesh:
   they should retry within about 6 s without a click.

## Whole-package check

`effect-tsgo vp check apps/desktop` (362 files): FAIL, 8 errors. The other SSH fixer's files were mid-edit at that time;
file list below. The 10 files of this chunk pass on their own.
All 8 are in `src/ssh/DesktopSshEnvironment.ts` (1), `src/ssh/DesktopSshEnvironment.test.ts` (6) and
`src/ipc/methods/sshEnvironment.test.ts` (1): none in this chunk's files. Repeat the check when that chunk is done.
During the second whole-package run the kernel killed at least one process for lack of memory (shared limit). The runs
here finished, so it may have been another agent's process: an unexplained exit 137 around then is probably this.
