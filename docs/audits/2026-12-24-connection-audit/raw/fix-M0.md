# fix-M0: wire helpers and shared predicates — status: fixed (foundation only, no behaviour change until wired)

## Exports

`@t3tools/contracts/ipc` (`packages/contracts/src/ipc.ts`)

```ts
const DESKTOP_SSH_CONNECT_FAILURE_KINDS: readonly ["blocked-on-device","unreachable","timeout","refused","dns","dropped"]
type DesktopSshConnectFailureKind = (typeof DESKTOP_SSH_CONNECT_FAILURE_KINDS)[number]
type DesktopCloudflareOneStatus = "connected" | "not-connected"
interface DesktopSshConnectFailure { readonly kind: DesktopSshConnectFailureKind; readonly cloudflareOne?: DesktopCloudflareOneStatus | undefined }
type DesktopSshAuthCancelReason = "user" | "timeout"
formatSshConnectFailure(failure: DesktopSshConnectFailure, message: string): string
parseSshConnectFailure(message: string): { readonly failure: DesktopSshConnectFailure | null; readonly message: string }
formatSshAuthCancelled(reason: DesktopSshAuthCancelReason, message: string): string
parseSshAuthCancelled(message: string): { readonly reason: DesktopSshAuthCancelReason | null; readonly message: string }
DesktopBridge.onNetworkChanged?: (listener: () => void) => () => void   // optional: absent in older desktop builds
```

`@t3tools/contracts` server (`packages/contracts/src/server.ts`): `ServerDirectEndpoint.vpn?: true` (optionalKey; omit it when false, never send `false`: that entry would be dropped).

`@t3tools/shared/hostClassification`

```ts
isTunnelInterfaceAddress(entry: { readonly mac?: string }): boolean
isCloudflareOneInterfaceName(name: string): boolean
```

## Wire format

- `[ssh_connect:<kind>] [cloudflare_one:<status>] <text>` (second marker omitted when status is unknown)
- `[ssh_auth_cancelled:<user|timeout>] <text>`
- Both parsers strip `Error invoking remote method '...': ` and one `XxxError: ` tag, always, marker or not. A marker counts only at the start of what is left, so one inside a remote log tail is ignored. Unknown kind/reason -> null, text unchanged.

## Notes for the wiring fixers

- `preload.ts` imports only types from contracts. Format the cancel marker in main, in the `catchIf` of `apps/desktop/src/ipc/methods/sshEnvironment.ts` (~L157, still has the typed error); `preload.ts` already rethrows that `message` unchanged, so it needs no runtime import.
- Prompt cancellation has other causes than the two reasons (window closed, service stopped). Suggested: `TimedOut` -> "timeout", `Cancelled`/`WindowClosed` -> "user"; `ServiceStopped` happens at shutdown, choose there. Both reasons must become blocked/authentication.
- The error the handler sees may be the wrapped `DesktopSshEnvironment` one; read the reason from its `cause._tag`.
- An older custom frontend with a newer desktop shows the marker text raw; it no longer matches "cancel" only if the text lacks the word (the auth marker contains "cancel", so old frontends keep blocking).

## Tests

Files changed: packages/contracts/src/{ipc.ts,ipc.test.ts (new),server.ts,server.test.ts}, packages/shared/src/{hostClassification.ts,hostClassification.test.ts}

- `cd packages/contracts && timeout 900 vp test run src/ipc.test.ts src/server.test.ts --maxWorkers 1`
  red: 8 failed | 17 passed (`formatSshAuthCancelled is not a function`; `- "vpn": true` missing). green: 25 passed.
- `cd packages/shared && timeout 900 vp test run src/hostClassification.test.ts --maxWorkers 1`
  red: 2 failed | 4 passed (`isTunnelInterfaceAddress is not a function`). green: 6 passed.
- `effect-tsgo vp check` on the 6 files and on `packages/contracts`: pass.
- Not run: typecheck of dependents (web, desktop, server, mobile); all additions are optional or new names.

## Hand test (Windows)

H1 in mesh-design.md section 7: the adapter's name and whether Node reports MAC 00:00:00:00:00:00 for it.
