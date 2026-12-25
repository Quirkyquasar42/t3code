# Cloudflare Mesh in T3 Code: design (agent C)

HEAD `07d2547b1`. Read-only pass; no repo file was edited. Proof scripts are in `/home/claude/audit/repro-C/`
(`classify.mjs`, `server.mjs`, `decode.mjs`), run from `apps/web` or `apps/server` with
`node --experimental-strip-types --no-warnings`.

## 0. Short version

- **Today, as a direct route, `10.88.99.2` is a LAN address** (`directAddressKind` returns `"lan"`, label "LAN"; run at HEAD).
  It gets the 3 s quick probe, the 100 ms "nearby" grace, a 3 s descriptor timeout, and a rank ahead of Tailscale.
  A Mesh address in Cloudflare's default range (`100.96.0.0/12`) is already `"vpn"` and is fine. The owner's custom
  range is the broken case.
- **As an SSH environment (the owner's setup) the route kind is `"ssh"`**, so timeouts are already right. What is wrong
  there is the diagnosis (finding B2), the missing wake-up when the adapter returns (E2), and a 300 s backoff ceiling
  for a failure that costs nothing to retry.
- **Design in one line:** the host says which of its addresses sit on a VPN tunnel adapter; clients store that as a
  new optional `vpn` flag and treat the route as the existing `"vpn"` kind. No new route kind, no hard-coded range,
  no setting. On the desktop, an SSH connect that this device refused is reported as such, with one cheap
  `warp-cli status` call to name the Cloudflare client when it is the cause.

## 1. Research (checked 2026-12-24; Cloudflare docs)

| Fact                                                                                                                                                                                                                                                                                                                                                                                 | Source                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Mesh is private networking between devices and Linux "Mesh nodes" that all run the Cloudflare One Client (formerly WARP). Traffic goes through Cloudflare, not peer to peer. Launched 2026-04-14.                                                                                                                                                                         | https://developers.cloudflare.com/mesh/concepts/ , https://developers.cloudflare.com/changelog/post/2026-04-14-cloudflare-mesh/                                                                    |
| Each participant gets a Mesh IP ("device IP"). Default IPv4 range `100.96.0.0/12` (inside CGNAT `100.64.0.0/10`). Default IPv6 `2606:4700:0cf1:1000::/64`, not configurable.                                                                                                                                                                                                         | https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/configure/device-ips/                                                                            |
| Admins can add custom IPv4 subnets from `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` or `100.64.0.0/10`, `/24` or larger, assigned per IP profile. A device keeps its address until it is re-registered. So a fixed range check can never be enough.                                                                                                                              | same page                                                                                                                                                                                          |
| On the device: Windows adapter `CloudflareWARP`, Linux interface `CloudflareWARP`, macOS a `utunN`. The docs' sample shows the address as a `/32` (and still shows the old `172.16.0.2`). So the adapter gives this device's own address, not the subnet.                                                                                                                            | same page ("Via the CLI")                                                                                                                                                                          |
| Status: `warp-cli status` prints `Status update: Connected` when up; `warp-cli connect` reconnects. `warp-cli` is on the system path. A JSON output option exists but its shape is not documented.                                                                                                                                                                                   | https://developers.cloudflare.com/mesh/troubleshooting/ , https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/troubleshooting/troubleshooting-guide/ |
| Required profile settings for Mesh: unique device IPs on, "allow Cloudflare One traffic to reach enrolled devices" on, Traffic and DNS mode, Gateway TCP/UDP proxy on, and the Mesh range must go through the tunnel (included in Include mode; not excluded in Exclude mode).                                                                                                       | https://developers.cloudflare.com/mesh/troubleshooting/                                                                                                                                            |
| Default Exclude list contains `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`. A custom Mesh subnet in `10.x` therefore needs a split-tunnel change, and must not overlap the LAN.                                                                                                                                                                                  | https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/configure/route-traffic/split-tunnels/                                                           |
| The client programs the OS routing table and its own "system firewall" while connecting (status steps "Configuring the firewall", "Setting up your routing table").                                                                                                                                                                                                                  | https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/troubleshooting/connectivity-status/                                                             |
| Sleep/wake: recent client releases fixed "Connecting stuck after sleep and wake" (Windows 2026.8.2100.0), service exits around sleep/wake, and "repeated reconnect with interface metric changes on multi-network devices" (Windows 2026.9.3927.0). `persistent_tunnel_device` (2026.9.3927.0) keeps the adapter between connections. Latest Windows GA: 2026.9.4083.0 (2026-12-01). | https://developers.cloudflare.com/changelog/product/cloudflare-one-client/                                                                                                                         |
| `cloudflared` on a Mesh host: Mesh can capture or block its outbound traffic; Split Tunnels is the only supported way to run both. `cloudflared` needs `region1/region2.v2.argotunnel.com` on port 7844 (TCP and UDP).                                                                                                                                                               | https://developers.cloudflare.com/mesh/best-practices/ , https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/            |
| The log line `Failed to refresh DNS local resolver ... lookup region1.v2.argotunnel.com: i/o timeout` every 5 min is a known cloudflared message when its resolver refresh cannot reach DNS.                                                                                                                                                                                         | cloudflare/cloudflared issue 1571 (read through a mirror: https://gh.r-mj.com/cloudflare/cloudflared/issues/1571)                                                                                  |
| Other VPNs (Tailscale, WireGuard, OpenVPN) next to Mesh on one machine: Cloudflare says the result is unpredictable routing. Tailscale uses all of `100.64.0.0/10`, which contains Mesh's default range.                                                                                                                                                                             | https://developers.cloudflare.com/mesh/best-practices/ , https://tailscale.com/docs/reference/faq/other-vpns                                                                                       |
| Windows Firewall blocks inbound traffic from the Mesh range by default; add an allow rule to host something on Windows.                                                                                                                                                                                                                                                              | https://developers.cloudflare.com/mesh/guides/connect-client-devices/                                                                                                                              |
| WSL2/Hyper-V: connectivity breaks when the range WSL uses to talk to the host is pulled into the tunnel; exclude it.                                                                                                                                                                                                                                                                 | https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/troubleshooting/common-issues/                                                                   |

Not documented, so treat as inference from the incident log: that `connect()` fails with WSAEACCES ("Permission denied")
while the Windows client reconnects. It fits the documented client firewall, and WSAEACCES can only come from this
device. Also unclear from the docs: whether phones get an address from a custom subnet (the device IP page lists
Windows, macOS and Linux only).

## 2. How the code treats networks today, and what `10.88.99.2` gets

"Run" = executed at HEAD with the scripts above. "Read" = code path read.

| Place (HEAD)                                                                                               | Rule                                                                                                          | `10.88.99.2` today                                                                                                  | After this design                                                              |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `packages/shared/src/hostClassification.ts:87-98`                                                          | Tailscale = `.ts.net` or `fd7a:115c:a1e0::/48`; shared space = `100.64.0.0/10`                                | neither                                                                                                             | unchanged                                                                      |
| `packages/client-runtime/src/connection/routes.ts:125-133` `directAddressKind`                             | loopback, tailnet, CGNAT -> `vpn`, RFC1918 -> `lan`                                                           | **`lan`** (run). `100.96.0.7` -> `vpn`; Mesh IPv6 -> `public`                                                       | `vpn` when the route carries the flag                                          |
| `routes.ts:135-152` `connectionRouteKind`                                                                  | SSH target -> `ssh` whatever the address                                                                      | SSH env: `ssh`. Direct route: `lan`                                                                                 | direct: `vpn`                                                                  |
| `routes.ts:206-214` `ROUTE_KIND_RANK`, `:216` `insertRoute`                                                | lan 1, tailnet/vpn 2                                                                                          | ranked **ahead of Tailscale** (run: `mesh > ts`)                                                                    | same rank as Tailscale                                                         |
| `routes.ts:267-291` `addressLabelText`                                                                     | by kind                                                                                                       | "LAN"                                                                                                               | "VPN"                                                                          |
| `routes.ts:441-452` `tokenAllowsPlainHttp`                                                                 | a token paired over plain-HTTP `lan`/`public` may go to other plain-HTTP addresses                            | a token paired over the mesh is reused in clear on a real LAN                                                       | not reused (same as Tailscale/CGNAT today)                                     |
| `supervisor.ts:1211-1212` `answersQuickly`, `:1214-1249` `probeTimeoutFor`                                 | lan/loopback get the 3 s quick probe on `network-changed` and the mobile app-switch probe                     | **3 s**; the comment at `:1236-1238` says a VPN must not get it                                                     | 15 s                                                                           |
| `supervisor.ts:1288` in `awaitSilentSocket`                                                                | non-LAN sockets get 2.5 s of silence before replacement                                                       | replaced after 0.5 s of silence                                                                                     | 2.5 s                                                                          |
| `driver.ts:79-83,186-204`                                                                                  | a LAN route still silent 100 ms after a farther route answers is skipped                                      | 100 ms grace, then connect elsewhere and "upgrade" back                                                             | 500 ms head start                                                              |
| `authorization/service.ts:145,258` + `routes.ts:197` `isNearbyAddress`                                     | 3 s descriptor timeout for loopback/LAN                                                                       | 3 s                                                                                                                 | **left as is** (every route's check already allows only 2.5 s, `driver.ts:75`) |
| `apps/server/src/environment/DirectEndpoints.ts:68-110` `resolveBoundEndpoints`                            | advertises private IPv4 of non-virtual interfaces; `tailnet` only for a Tailscale interface                   | advertised as **`kind: "lan"`** (run). On a Linux VM / cloud VM: **dropped**, only Tailscale kept (`:105`)          | `lan` + `vpn: true`; VM case is question Q1                                    |
| `apps/server/src/startupAccess.ts:55-69` `isVirtualInterface`                                              | docker, veth, vEthernet, ...                                                                                  | `CloudflareWARP` is not listed, so not filtered                                                                     | unchanged                                                                      |
| `startupAccess.ts:153-206` `resolveHeadlessConnectionHost`                                                 | first private IPv4, preferring non-CGNAT                                                                      | pairing URL names the mesh address when its adapter is listed first (run, win32 order)                              | prefers a non-tunnel adapter                                                   |
| `startupAccess.ts:86-92` `acceptsPrivateNetworkConnection`, `auth/utils.ts:195-205` `isDirectRouteRequest` | both ends private                                                                                             | accepted, counted as direct                                                                                         | unchanged                                                                      |
| `auth/utils.ts:211-218` `isTailscalePeerRequest`                                                           | any CGNAT peer is "Tailscale"                                                                                 | no; a default-range Mesh peer is reported as a Tailscale peer. No wrong behaviour follows (upload rule is the same) | unchanged                                                                      |
| `apps/server/src/environment/RemoteOpenTargets.ts:103-111` + `HostProcess.ts:153-172` `TunnelAddresses`    | tunnel adapters (MAC all zero) are not probed for sshd ("SSH discovery no longer dials VPN tunnel addresses") | sshd reachable only on the mesh gives no "Open in editor" target                                                    | out of scope                                                                   |
| `apps/desktop/src/backend/DesktopServerExposure.ts:73-120` `resolveLanAdvertisedHost`                      | first IPv4 not on a host-only adapter; `utun/tun/tap/wg` are host-only, `CloudflareWARP` is not               | can become the **"Local network"** pairing address on Windows/Linux (read)                                          | never while another adapter exists                                             |
| `apps/desktop/src/backend/tailscaleEndpointProvider.ts:53-111`                                             | CGNAT addresses become "Tailscale IP" or "VPN IP"                                                             | not offered (not CGNAT)                                                                                             | offered as "VPN IP"                                                            |
| `packages/ssh/src/auth.ts:279-290` `isSshAuthFailure`                                                      | needs `permission denied (publickey...)`                                                                      | `connect to host ...: Permission denied` is **not** auth (same result as B)                                         | unchanged                                                                      |
| `apps/web/src/connection/platform.ts:203-215` -> `diagnosis.ts:69-100,174-180,358-361`                     | every SSH failure is `remote-unavailable` with no hop                                                         | "T3 Code on meshhost-linux did not answer / Make sure T3 Code is running on ..." (B2)                               | "Cloudflare One Client on this device is not connected"                        |
| `platform.ts:102-125` `networkPathChanges`                                                                 | needs `navigator.connection.type`                                                                             | none on desktop, so no wake-up when the adapter returns (E2)                                                        | main-process signal                                                            |
| `supervisor.ts:56,240-243,1906-1915`                                                                       | ladder up to 300 s                                                                                            | up to 5 min between tries of a connect that fails in 100 ms on this device                                          | 30 s ceiling for that failure                                                  |

## 3. Findings (new; B2, B5/E5, E2, D-6, D-7 are other agents' and are only referenced)

### C1 (M; kind confirmed by run, effects confirmed by code path) A private address on a VPN or mesh adapter is a LAN route

- Where: `routes.ts:125-133`; consumers `supervisor.ts:1211-1249,1288`, `driver.ts:186-204`, `routes.ts:206-230,441-452`; source `DirectEndpoints.ts:104-109`.
- Wrong: the client decides "LAN" from the address alone. The server, which can see the adapter, reports the address
  as `kind: "lan"`. Only CGNAT addresses escape (`isSharedAddressSpaceHost`).
- Scenario 1 (no manual step needed): a non-VM Linux Mesh node has T3 Connect on. `resolveConnectOnly` listens on and
  advertises `http://10.88.99.2:3773/` as `lan`. Every signed-in device learns it and ranks it ahead of the host's
  Tailscale route. A phone on the mesh that switches apps for under 10 s gets `application-active-probe`; the probe
  has 3 s instead of 15 s, and the session is dropped with "did not respond to a connection health check" on a slow
  but live path. With Tailscale also present, whenever the mesh answer is more than
  100 ms behind Tailscale's, a reconnect connects over Tailscale and then switches to the mesh route.
- Scenario 2: pair at `http://10.88.99.2:3773`; later the host reports `http://192.168.1.10:3773`. The token paired
  through the mesh is sent in clear on that LAN, because its credential route counts as `lan`.
- Smallest fix: section 4.2 (server marks tunnel-adapter addresses; client maps the mark to kind `vpn`).
- Test: `routes.test.ts` row: reported `{kind:"lan", vpn:true, httpBaseUrl:"http://10.88.99.2:3773/"}` -> learned route kind `vpn`, placed after a `lan` route.

### C2 (L; logic confirmed by run for the server and by reading for the desktop; needs the OS to list the mesh adapter first) "Local network" pairing links can name the mesh address

- Where: `DesktopServerExposure.ts:79-87,106-118`; `startupAccess.ts:175-196`.
- Wrong: `CloudflareWARP` is neither in `HOST_ONLY_INTERFACE` nor CGNAT, so it qualifies as the LAN adapter.
- Scenario: Windows lists `CloudflareWARP` (10.88.99.9) before `Wi-Fi`. The QR code under "Local network: Reachable
  from devices on the same network" is `http://10.88.99.9:<port>`. A phone on the Wi-Fi without the Cloudflare client
  cannot open it. `resolveHeadlessConnectionString("0.0.0.0", 3773, {privateNetworkOnly:true, platform:"win32"})`
  returned `http://10.88.99.2:3773` with that order (run). Same class as commit `e3397489f` (Hyper-V adapters).
- Smallest fix: treat an adapter with no link-layer address, or named `CloudflareWARP`, as host-only in both places.
- Test: add the interface to the existing table tests in `DesktopServerExposure.test.ts` and `startupAccess.test.ts`.

### Trap confirmed by run (not a bug today; it shapes the design)

`BearerConnectionProfile.network` is `Literal("tailscale")` (`catalog.ts:32`). A profile saved with any other value
fails to decode on an older client, and `apps/web/src/connection/storage.ts:652-677` then **discards the whole
catalog** ("Discarding a corrupt web connection catalog"). An unknown extra key decodes fine and is dropped
(`decode.mjs`). `ForwardCompatibleArray(ServerDirectEndpoint)` drops an element with an unknown `kind`. So: new
optional keys only, never a new value on `network` or `kind`. The owner moves between release builds and fork builds,
so this matters.

### Checked, no bug

Default-range Mesh addresses (`vpn` on the client, offered as "VPN IP" on the desktop); private-network listener and
direct-upload checks accept mesh peers; local refusal does not open the SSH password prompt.

## 4. Design

### 4.1 Model

One rule: **a private address on a tunnel adapter is a VPN route, not LAN.** Only the machine that owns the address
can know that, so the host reports it and clients remember it. "VPN" is the route kind that already exists for
CGNAT addresses, with the timeouts, rank, icon and label already built on all four clients. Cloudflare-specific code
is limited to one adapter name and one status command, both on Node (server and Electron main).

Not doing (and why):

- No new `ConnectionRouteKind` and no "Cloudflare Mesh" route label: that needs a persisted provider name and UI on
  four clients for no behaviour change. The diagnosis names the client where it matters.
- No user setting for CIDRs. The host's report covers every client. If a case appears that it cannot cover (an old
  host that cannot be updated), a client-side `overlayCidrs` list would slot into `directAddressKind`.
- No route lookup by UDP connect. `HostProcess.ts:180-205` already avoids it on Windows (possible firewall prompt).
- No client-side detection for direct routes on web or mobile: browsers and React Native give no errno. They get a
  hint by route kind only (4.4).
- No Mesh IPv6, no Mesh "Open in editor" target, no change to `isNearbyAddress`.

### 4.2 Recognition

Shared predicates, `packages/shared/src/hostClassification.ts` (pure, no Node import):

```ts
/** A tunnel adapter has no link-layer address: VPN and mesh clients such as Cloudflare One or WireGuard. */
export const isTunnelInterfaceAddress = (entry: { readonly mac?: string }): boolean =>
  entry.mac === "00:00:00:00:00:00";
/** The Cloudflare One Client's adapter on Windows and Linux. macOS names it utunN. */
export const isCloudflareOneInterfaceName = (name: string): boolean =>
  /^CloudflareWARP$/iu.test(name);
```

The zero-MAC test is the one `HostProcess.TunnelAddresses` already uses. The name is a second signal in case Windows
reports a MAC for the adapter (hand test H1).

Wire, `packages/contracts/src/server.ts:1177-1185`:

```ts
export const ServerDirectEndpoint = Schema.Struct({
  kind: ServerDirectEndpointKind, // unchanged: "lan" | "tailnet"
  httpBaseUrl: TrimmedNonEmptyString,
  /** The address sits on a VPN tunnel adapter of this machine, so it is not a LAN address. */
  vpn: Schema.optionalKey(Schema.Literal(true)),
});
```

An older client ignores the key and behaves as today. A newer client with an older host sees no key: `lan`, as today.

Server, `DirectEndpoints.ts:68-110`: build `tunnelAddresses` (addresses on interfaces where
`isCloudflareOneInterfaceName(name) || entries.some(isTunnelInterfaceAddress)`, minus Tailscale ones) and add
`...(tunnelAddresses.has(address) ? { vpn: true as const } : {})` to each endpoint.

Client, `catalog.ts:28-32`: add next to `network`

```ts
/** The host found this address on a VPN tunnel adapter. A new key, not a `network` value: an older client
 *  discards the whole catalog when it meets a value it does not know. */
vpn: Schema.optionalKey(Schema.Literal(true)),
```

`routes.ts`:

- `directAddressKind(hostname, tailscale = false, vpn = false)`: line 128 becomes `if (vpn || isSharedAddressSpaceHost(hostname)) return "vpn";`
- `connectionRouteKind` (`:146-149`) passes `profile.vpn === true`.
- `ReportedEndpoint` (`:483-486`) gains `readonly vpn?: boolean`.
- `mergeLearnedRoutes` (`:354-369`) collects `vpnOrigins` beside `tailscaleOrigins`; the two `withNetwork` calls
  (`:383,389`) and the new profile (`:415-424`) carry it. Its change check (`:428-435`) compares kinds, so a new flag is saved. `withNetwork` (`:488-508`) takes both flags and copies `vpn`.
  A saved (hand-paired) route at a reported address gains or loses the flag the same way `network` does today.
- `sendsTokenInClear` and `tokenAllowsPlainHttp` are not edited. The effect of the kind change is intended: a token
  paired over a flagged route is not sent to plain-HTTP LAN addresses (Q2).
  `onboarding.ts:358-362` ("Pair directly") copies `vpn` like `network`. `environmentAccess.ts:632-641` builds
  `vpnOrigins` from the report and passes it to `directAddressKind`.

Where detection lives: **server** (any OS, for its own addresses), **desktop main** (its own adapters for pairing
links, and `warp-cli` for diagnosis), **web and both mobile clients**: none, they read the flag. Reverse state: when
the host stops reporting the flag, `withNetwork` removes it.

### 4.3 Timeouts and rank

Nothing to write. Kind `vpn` already means: 15 s probes, 2.5 s silent-socket grace, the full 500 ms head start, rank 2
with Tailscale, label "VPN", direct uploads allowed. Existing saved orders are not re-sorted.

### 4.4 Diagnosis

Classify in Electron main, where ssh's exit code and stderr still exist (B's table), only when `exitCode === 255`:

| ssh stderr (first match wins; test `connect to host` before any auth pattern)                                                      | kind                |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `connect to host (\S+) port (\d+): (Permission denied\|Operation not permitted)`                                                   | `blocked-on-device` |
| `connect to host ... : (Network is unreachable\|No route to host\|Unknown error\|Host is down)`                                    | `unreachable`       |
| `connect to host ... : (Connection\|Operation) timed out`, `Connection timed out during banner exchange`                           | `timeout`           |
| `connect to host ... : Connection refused`                                                                                         | `refused`           |
| `Could not resolve hostname`                                                                                                       | `dns`               |
| `client_loop: send disconnect`, `ssh_dispatch_run_fatal: Connection to`, `Connection reset by`, `Connection closed by remote host` | `dropped`           |

For `blocked-on-device`, `unreachable` and `timeout`, main runs `warp-cli status` once (1.5 s limit, result cached
5 s so three environments failing together cost one spawn). `Status update: Connected` -> `connected`; any other
`Status update:` -> `not-connected`; missing binary or no match -> nothing. On Windows try the path first, then
`%ProgramFiles%\Cloudflare\Cloudflare WARP\warp-cli.exe`.

Only the message survives Electron IPC, so the result travels as a prefix, like `[ssh_http:500]` does today
(`apps/desktop/src/ipc/methods/sshEnvironment.ts:89-93`):

```
[ssh_connect:<kind>] [cloudflare_one:<connected|not-connected>] <ssh's own text>
```

Helpers in `packages/contracts/src/ipc.ts`: `formatSshConnectFailure(failure, message)` and
`parseSshConnectFailure(message)`, which also strips `Error invoking remote method '...': ` and the `XxxError: ` tag.

Client mapping (`packages/client-runtime/src/connection/sshFailure.ts`, new, used by web `sshPreparationError`).
All are `ConnectionTransientError` with `via: "direct"` and detail
`` msg`Could not prepare the SSH environment: ${{ message }}` `` (existing string, cleaned message):

| kind                 | Cloudflare client   | reason                | hop      | failureCause        |
| -------------------- | ------------------- | --------------------- | -------- | ------------------- |
| blocked-on-device    | not-connected       | `network`             | `device` | `mesh_disconnected` |
| blocked-on-device    | connected / unknown | `network`             | `device` | `device_blocked`    |
| unreachable, timeout | not-connected       | `network` / `timeout` | `device` | `mesh_disconnected` |
| unreachable, dns     | other               | `network`             | none     | none                |
| timeout              | other               | `timeout`             | none     | none                |
| dropped              | any                 | `transport`           | none     | none                |
| refused, no marker   | any                 | `remote-unavailable`  | none     | none (as today)     |

Reasons `network`/`timeout`/`transport` also give SSH the existing fast retry after a wake (fixes B5/E5).

Direct routes: in `driver.ts:141-152`, a transient failure with no hop and no cause, reason
`network`/`timeout`/`transport`, on a route of kind `vpn`, is re-created with `failureCause: "vpn_unreachable"` and
`via: "direct"`. `diagnosis.ts` `locate` maps that cause to `{ hop: "server", cause, guessed: true }`. If time is
short, this is the part to cut.

New `ConnectionFailureCause` values (`model.ts:87-101`): `device_blocked`, `mesh_disconnected`, `vpn_unreachable`.
`helpSection` returns `"this-device-cant-reach-t3-connect"` for them; `moreInfoUrl` stays null on direct routes (the
help link points at the upstream repository, where a fork's new page does not exist).

Exact strings, all in `diagnosis.ts` with `msg` from `gt-i18n`. The product name is a value, per `14_i18n.md`:
`const CLOUDFLARE_CLIENT = "Cloudflare One Client";`

| Where                                          | English                                                                                                                           |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| headline `mesh_disconnected`                   | `` `${{ client: CLOUDFLARE_CLIENT }} on this device is not connected` ``                                                          |
| headline `device_blocked`                      | `` `This device blocked the connection to ${{ host }}` ``                                                                         |
| headline `vpn_unreachable`                     | `` `This device can't reach ${{ host }} over its VPN route` ``                                                                    |
| step `mesh_disconnected` 1                     | `` `Open ${{ client: CLOUDFLARE_CLIENT }} on this device and wait until it shows Connected. T3 Code reconnects on its own.` ``    |
| step `mesh_disconnected` 2                     | `` `If it stays on Connecting, turn it off and on again or run \`warp-cli connect\`.` ``                                          |
| step `mesh_disconnected` 3, `device_blocked` 3 | `` `Nothing needs fixing on ${{ host }}: the connection never left this device.` ``                                               |
| step `device_blocked` 1                        | `` `A VPN client, mesh client, or firewall on this device refused the connection before it left the device.` ``                   |
| step `device_blocked` 2                        | `` `If you reach ${{ host }} through ${{ client: CLOUDFLARE_CLIENT }} or another VPN, check that it is connected, then retry.` `` |
| step `vpn_unreachable` 1                       | `` `Check that the VPN or mesh client is connected on this device and on ${{ host }}.` ``                                         |
| step `vpn_unreachable` 2                       | existing `` `Make sure ${{ host }} is awake and online.` ``                                                                       |

Nine new strings. Web and mobile catalogs scan `client-runtime`; run `vp run i18n:generate` in `apps/web` and
`apps/mobile`, translate the nine keys in the ten non-English files of each, then `vp run i18n:check`. Desktop main
adds no copy.

### 4.5 Backoff while the mesh is down

- Each try while refused is one `ssh` that exits in under 100 ms and sends nothing off the device, plus at most one
  `warp-cli status` per 5 s for all environments.
- Ladder: unchanged up to 30 s, then held there while the last failure is `device_blocked` or `mesh_disconnected`
  (today: 300 s). `supervisor.ts:240-243`: `retryDelayMs(failureCount, random, maxDelayMs = RETRY_MAX_DELAY_MS)`;
  `:1915` passes `LOCAL_REFUSAL_RETRY_MAX_DELAY_MS = 30_000` for those two causes. Needed because Cloudflare's
  `persistent_tunnel_device` keeps the adapter in place, so an adapter event may never come.
- Adapter returns: desktop main polls `os.networkInterfaces()` every 5 s (one cheap OS call), keeps
  the set of non-internal IPv4 `name|address` pairs, and when an address is **added** sends `network-changed` after
  1 s of no further change. At most one signal per 30 s, with a trailing signal if more arrived in between, so a
  flapping adapter cannot reset the ladder on every flap and the last "up" is never lost. `network-changed` already
  resets the ladder (`wakeups.ts:21-23`) and probes live sessions (15 s for `ssh`/`vpn`).
- Flapping sessions (`dropped`) keep the normal ladder: that is the existing anti-flap rule.
- "Retry now" and system resume are unchanged.
- Worst case after the mesh is back: about 6 s when the adapter address reappears, 30 s otherwise.

### 4.6 Pairing links and advertising

- Desktop `resolveLanAdvertisedHost`: an adapter that is `isCloudflareOneInterfaceName` or has a zero-MAC entry is
  host-only (last resort), like `utun`/`wg`/`tun` already are by name.
- Desktop `resolveTailscaleIpAdvertisedEndpoints`: a private address on such an adapter is offered with the existing
  `VPN_ENDPOINT_PROVIDER` entry ("VPN IP"), whether or not Tailscale runs. CGNAT handling is unchanged, except that an
  address on the `CloudflareWARP` adapter is no longer hidden when the host also runs Tailscale.
- Server `resolveHeadlessConnectionHost`: prefer an address that is neither CGNAT nor on a tunnel adapter.
- Linux VM / cloud VM with T3 Connect on (`DirectEndpoints.ts:105`): keep addresses on the `CloudflareWARP` adapter
  too. Name-based only, not every tunnel. This changes what a VM listens on, so it waits for Q1.

### 4.7 Surfaces

Web/desktop: diagnosis and labels through `client-runtime`; desktop adds IPC. `apps/mobile` and `apps/mobile-nitro`:
same shared logic and catalogs, no platform code (ssh and `warp-cli` are Electron-only, the allowed platform reason).
Contracts: `server.ts`, `ipc.ts`. Agents and providers: no new capability. Connection modes: local unaffected; relay
learns flagged routes; SSH gets the diagnosis. Languages: nine strings, two catalogs. Docs: 5.

## 5. User doc: `docs/user/cloudflare-mesh.md` (new), linked from `README.md` and `remote-access.md`

Draft:

```md
# Cloudflare Mesh

T3 Code works over a Cloudflare Mesh private network. Use a machine's Mesh IP anywhere you would use a LAN or
Tailscale address.

## Connect

- **SSH (desktop app)**: **Settings → Environments → Add environment → SSH**, then `user@<mesh-ip>` or an alias
  from `~/.ssh/config` that points at the Mesh IP.
- **Direct**: on the host run `t3 up --lan`, then `t3 pair`. On the other device choose **Add route** and enter
  the host's Mesh IP with the port and pairing code that `t3 pair` printed.
- With T3 Connect on, signed-in devices that are on the mesh find the host's Mesh address by themselves.

T3 Code shows these routes as **VPN**. It recognizes them from the host's Cloudflare adapter, so a custom device IP
subnet needs no setting. The host must run a T3 Code version that reports it; until then a `10.x` Mesh address shows
as LAN.

## When the mesh drops

If Cloudflare One Client on your device is reconnecting, for example after a long sleep, the environment's
**Details** say **Cloudflare One Client on this device is not connected**. Nothing is wrong on the host. T3 Code
tries again at least every 30 seconds and reconnects when the client is back.

1. Run `warp-cli status`. It should print `Status update: Connected`.
2. If it stays on Connecting, run `warp-cli disconnect` and `warp-cli connect`, or toggle the client.
3. Update Cloudflare One Client. Recent versions fix reconnect problems after sleep on Windows.

## Running T3 Connect on the same machine

T3 Connect's tunnel needs `region1.v2.argotunnel.com` and `region2.v2.argotunnel.com` on port 7844. If
`t3 connect status` reports the tunnel as blocked while Cloudflare One Client is on, exclude those hosts in your
device profile's Split Tunnels.

## With Tailscale or another VPN

Cloudflare advises against running a second VPN client on the same machine. If you do, keep the Mesh subnet outside
`100.64.0.0/10`, which Tailscale uses.

## Hosting on Windows

Windows Firewall blocks inbound connections from the Mesh range until you allow T3 Code's port for it.
```

Internals: one bullet in `docs/internals/05_remote.md` under "Identity is independent of the route" (a private
address on a tunnel adapter is a VPN route; only the host can tell, so it reports `vpn`; it is a separate key because
an unknown `network` value makes older clients discard the catalog). In `06_t3-connect.md:94-99` adjust the VM
sentence only if Q1 is yes.

## 6. Work breakdown

Order: **M0 first** (about half an hour), then **M1, M2, M3 and the desktop half of M4 in parallel**, then M4's
`platform.ts` glue once M2 and M3 are in the tree. File lists are disjoint. Commands: see
`/home/claude/audit/TOOLCHAIN.md` (prefix the `PATH` export; `vp test run <file>` from the package;
`effect-tsgo vp check <paths>` from the root).

### M0 Foundation: wire and shared predicates. Opus 5.6, medium

- Files: `packages/contracts/src/server.ts` (+ `server.test.ts`), `packages/contracts/src/ipc.ts`,
  `packages/shared/src/hostClassification.ts` (+ `hostClassification.test.ts`).
- Change: `ServerDirectEndpoint.vpn`; in `ipc.ts` add `DesktopSshConnectFailureKind`, `formatSshConnectFailure`,
  `parseSshConnectFailure`, and `onNetworkChanged?: (listener: () => void) => () => void` on `DesktopBridge`
  (next to `onSystemResume`, `:1170`); the two predicates of 4.2.
- Tests first: decode `{kind:"lan", httpBaseUrl:"http://10.88.99.2:3773/", vpn:true}` keeps `vpn`; format/parse
  round trip; parse of the full IPC string below; predicate rows.
- Acceptance: `parseSshConnectFailure("Error invoking remote method 'desktop:ensure-ssh-environment': DesktopSshConnectError: [ssh_connect:blocked-on-device] [cloudflare_one:not-connected] ssh: connect to host 10.88.99.2 port 22: Permission denied")`
  -> `{ failure: { kind: "blocked-on-device", cloudflareOne: "not-connected" }, message: "ssh: connect to host 10.88.99.2 port 22: Permission denied" }`.
  A message with no marker -> `failure: null` and the prefixes stripped.

### M1 Server advertising and docs. Opus 5.6, high (decides what a host offers and listens on)

- Files: `apps/server/src/environment/DirectEndpoints.ts` (+ test), `apps/server/src/startupAccess.ts` (+ test),
  `docs/user/cloudflare-mesh.md` (new), `docs/user/README.md`, `docs/user/remote-access.md`,
  `docs/internals/05_remote.md`, `docs/internals/06_t3-connect.md`.
- Functions: `resolveBoundEndpoints` (`:68-110`); `resolveHeadlessConnectionHost` (`:153-206`, keep interface names
  with the entries so the name test works).
- Tests first (extend the existing tables):
  - `{eth0: 192.168.1.10, CloudflareWARP: 10.88.99.2 mac 00:..:00 cidr /32, tailscale0: 100.101.102.103}` ->
    `[{kind:"lan",...192.168.1.10}, {kind:"lan", vpn:true, ...10.88.99.2}, {kind:"tailnet", ...}]`. Today the second has no `vpn`.
  - an adapter named `CloudflareWARP` with a non-zero MAC is still flagged; `wg0` with zero MAC is flagged; `eth0` never.
  - `resolveHeadlessConnectionString("0.0.0.0", 3773, {interfaces:{CloudflareWARP first, "Wi-Fi": 192.168.1.10}, privateNetworkOnly:true, platform:"win32"})` -> `http://192.168.1.10:3773` (today `http://10.88.99.2:3773`).
  - if Q1 is yes: `onCloudVm: true` keeps the `CloudflareWARP` address as well as the tailnet one.
- Acceptance: on myhost with `t3 serve --host 0.0.0.0`, the server config's `directEndpoints` lists the mesh address with `"vpn": true`.

### M2 Client runtime: classification, diagnosis, backoff, translations. Fable 5.2, high (every client; token rule; supervisor)

- Files: `packages/client-runtime/src/connection/{catalog.ts, routes.ts, onboarding.ts, model.ts, diagnosis.ts, driver.ts, supervisor.ts, sshFailure.ts (new), index.ts}`,
  `packages/client-runtime/src/environmentAccess.ts`, their tests (`routes.test.ts`, `diagnosis.test.ts`,
  `environmentAccess.test.ts`, `sshFailure.test.ts` new, `stories/ConnectionLifecycle.story.ts`),
  `apps/web/src/i18n/translations/*.json`, `apps/mobile/src/i18n/translations/*.json`.
- Functions: as listed in 4.2, 4.4, 4.5. `sshFailure.ts` exports `sshPreparationFailure(message: string): ConnectionTransientError`
  (the table in 4.4), exported from `index.ts`.
- Tests first:
  - `routes.test.ts`: a profile with `vpn: true` at `http://10.88.99.2:3773/` -> kind `vpn`, label "VPN"; without -> `lan`.
    `mergeLearnedRoutes` over a relay route with the flagged report -> learned profile has `vpn: true` and sits after a
    `lan` route; a saved route at that address gains the flag and loses it when the report drops it; a token paired
    over a flagged plain-HTTP route is not offered to a learned plain-HTTP LAN route.
  - `diagnosis.test.ts`: the three causes -> the headlines above; `mesh_disconnected` hops `device:failed, server:unchecked`; `moreInfoUrl` null.
  - `sshFailure.test.ts`: one row per line of the 4.4 table, starting from the full IPC string.
  - story, next to "polls approval-pending at a fixed 4s cadence" (`:953`): eight failures with `mesh_disconnected` ->
    every `retryAt - now <= 30_000`; with a plain `network` failure the eighth exceeds it.
  - `driver`: a `vpn` route failing with reason `network` ends with `failureCause: "vpn_unreachable"`; a `lan` route does not.
- Acceptance: `sshPreparationFailure(<IPC string from M0>)` -> `{ reason:"network", hop:"device", via:"direct", failureCause:"mesh_disconnected", detail:"Could not prepare the SSH environment: ssh: connect to host 10.88.99.2 port 22: Permission denied" }`.
  `vp run i18n:check` passes.
- Shared file: `supervisor.ts` is also the clock fixer's (`~L1658/L1703`) and G1's. This chunk's edit there is six
  lines (`:240-243`, `:1915`); give it to whoever owns the file, or run M2 after them. `diagnosis.ts` and the reason
  mapping make separate fixes for B2 and B5/E5 unnecessary.

### M3 SSH failure classification and Cloudflare client status in desktop main. Opus 5.6, high (Windows behaviour, cannot run in the cloud workspace)

- Files: `packages/ssh/src/connectFailure.ts` (new, + test), `packages/shared/src/cloudflareOne.ts` (new, + test),
  `packages/shared/package.json` (one export line), `apps/desktop/src/ssh/DesktopSshEnvironment.ts`
  (+ `DesktopSshEnvironment.test.ts` new), `apps/desktop/src/ipc/methods/sshEnvironment.ts` only if the error type
  must be re-exported.
- Functions: `classifySshConnectFailure(error: SshCommandError): { kind, host, port } | null` (pure; null unless
  `exitCode === 255`); `parseWarpCliStatus(stdout)`, `readCloudflareOneStatus` (spawn through `ChildProcessSpawner`,
  follow `packages/tailscale/src/tailscale.ts:255-310`); in `DesktopSshEnvironment.ensureEnvironment` (`:201-207`),
  `Effect.catchIf` an `SshCommandError` that classifies, read the cached status when the kind calls for it, and fail
  with a new `DesktopSshConnectError` whose `message` getter is `formatSshConnectFailure(...)`.
- Tests first:
  - classify rows: `ssh: connect to host 10.88.99.2 port 22: Permission denied` (255) -> `blocked-on-device`, host `10.88.99.2`;
    the same line followed by `kex_exchange_identification: Connection closed by remote host` with host `10.88.99.5` -> the jump host;
    `devuser@10.88.99.2: Permission denied (publickey).` -> null; `Connection timed out` -> `timeout`;
    `client_loop: send disconnect: Connection reset` -> `dropped`; exit code 1 with the connect line inside a log tail -> null.
  - status rows: `Status update: Connected` -> connected; `Status update: Disconnected. Reason: Manual Disconnection`
    and `Status update: Connecting` -> not-connected; empty -> undefined; spawn error -> undefined.
  - `DesktopSshEnvironment.test.ts` with a fake `SshEnvironmentManager` and spawner: the incident error plus
    `Status update: Connecting` -> message `[ssh_connect:blocked-on-device] [cloudflare_one:not-connected] ssh: connect to host 10.88.99.2 port 22: Permission denied`;
    three failures inside 5 s spawn `warp-cli` once; an auth failure passes through unchanged with no spawn.
- Acceptance: hand test H3.

### M4 Desktop network signal, pairing addresses, renderer glue. Opus 5.6, high

- Files: `apps/desktop/src/backend/DesktopNetworkChanges.ts` (new, + test), `apps/desktop/src/main.ts`
  (layer, near `:174-189`), `apps/desktop/src/ipc/channels.ts`, `apps/desktop/src/preload.ts`,
  `apps/desktop/src/window/DesktopWindow.ts` (dispatch beside the resume handler, `:1476-1479`),
  `apps/desktop/src/backend/DesktopServerExposure.ts` (+ test), `apps/desktop/src/backend/tailscaleEndpointProvider.ts`
  (+ test), `apps/web/src/connection/platform.ts` (+ `platform.test.ts`).
- Functions: the poller of 4.5 on `DesktopNetworkInterfaces.read` with `Clock`/`TestClock`; `NETWORK_CHANGED_CHANNEL`
  and `onNetworkChanged` mirroring `SYSTEM_RESUME_CHANNEL`/`onSystemResume`; `isHostOnlyInterface` and
  `resolveLanAdvertisedHost` (`:79-120`); `resolveTailscaleIpAdvertisedEndpoints` (`:53-111`); in `platform.ts`, one
  more stream in `layerWakeups` (`:127-187`) mapping the bridge event to `"network-changed"`, and
  `sshPreparationError` (`:203-215`) returning `sshPreparationFailure(message)` for everything that is not a cancel.
- Tests first:
  - poller: interfaces `[A]`, `[A]`, `[A, CloudflareWARP 10.88.99.9]` -> exactly one signal 1 s after the change;
    a removal -> none; add, remove, add within 30 s -> one signal now and one at the 30 s mark.
  - exposure: `{CloudflareWARP: 10.88.99.9 (zero MAC), "Wi-Fi": 192.168.1.10}` in that order -> "Local network" is
    `192.168.1.10`; advertised endpoints include `VPN IP http://10.88.99.9:<port>`.
  - `platform.test.ts`: `ensureSshEnvironment` rejecting with the M0 IPC string -> `failureCause: "mesh_disconnected"`;
    a bridge `onNetworkChanged` call -> the wakeups stream emits `network-changed`.
- Shared file: `platform.ts` and `preload.ts` are also where B1/E1 (adopt abandoned SSH setup) and B6/E3/E4 (cancel
  marker) land. Give those to this builder or run them first. This chunk replaces a separate E2 fix.

### Overlap with other agents' findings (for the coordinator)

| File                                                                  | Also needed by                  | Suggestion                                                     |
| --------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------- |
| `packages/client-runtime/src/connection/supervisor.ts`                | clock lead (`~L1658/L1703`), G1 | one owner; M2's part is six lines at `:240-243` and `:1915`    |
| `packages/client-runtime/src/connection/diagnosis.ts`, reason mapping | B2, B5, E5                      | covered by M2 + M3 + M4; do not assign separately              |
| `apps/web/src/connection/platform.ts`, `apps/desktop/src/preload.ts`  | B1/E1, B6/E3/E4                 | same builder as M4, or land them first                         |
| desktop network-change signal                                         | E2                              | covered by M4                                                  |
| `packages/contracts/src/ipc.ts`                                       | B6 if its marker gets a helper  | M0 owns the file; add the cancel marker there in the same pass |
| `packages/ssh/src/tunnel.ts`, `auth.ts`                               | B3, B4, B7-B9                   | not touched by this design                                     |

## 7. Needs the owner

### Decisions

- Q1. On a Linux VM or cloud VM with T3 Connect on, should the host also open its port on its Cloudflare adapter
  address, as it does for Tailscale? Proposed: yes, for the adapter named `CloudflareWARP` only.
- Q2. A token paired through a mesh address will no longer be reused on plain-HTTP LAN addresses of the same host
  (the rule Tailscale routes already follow). A device that paired over the mesh and is later only on the LAN must
  pair again or use T3 Connect. Accept?
- Q3. Mesh routes are labelled "VPN". A "Cloudflare Mesh" label would need a stored provider name and UI work on four
  clients. Proposed: keep "VPN".
- Q4. Fork only, or meant for upstream? It decides how complete the ten translations must be and whether "More info"
  can link to the new page.

### Hand tests (nothing here can run in the cloud workspace: no Windows, no Electron)

H1, my-laptop, PowerShell, mesh connected. What T3 Code will see:

```powershell
warp-cli --version; warp-cli status; where.exe warp-cli
Get-NetAdapter -IncludeHidden | Where-Object InterfaceDescription -like '*Cloudflare*' | Format-List Name,InterfaceDescription,Status,MacAddress,ifIndex
Get-NetIPAddress -AddressFamily IPv4 | Sort-Object ifIndex | Format-Table ifIndex,InterfaceAlias,IPAddress,PrefixLength
Find-NetRoute -RemoteIPAddress 10.88.99.2 | Select-Object InterfaceAlias,IPAddress,NextHop,DestinationPrefix
node -e "for(const[n,a]of Object.entries(require('os').networkInterfaces()))for(const e of a)if(e.family==='IPv4')console.log(n,'|',e.address,'|',e.cidr,'|',e.mac)"
```

Wanted: the adapter's name, whether Node prints MAC `00:00:00:00:00:00` for it, its address and prefix, its position
in the list relative to Wi-Fi, and the client version (2026.9.4083.0 is current; older ones have the sleep bugs).

H2, a Linux host (myhost):

```sh
warp-cli --version; warp-cli status; ip -4 -o addr show CloudflareWARP; ip route get 10.88.99.9
node -e 'for(const[n,a]of Object.entries(require("os").networkInterfaces()))for(const e of a)if(e.family==="IPv4")console.log(n,"|",e.address,"|",e.cidr,"|",e.mac)'
```

H3, my-laptop, what ssh prints in each state (decides the classifier rows):

```powershell
warp-cli disconnect
ssh -o BatchMode=yes -o ConnectTimeout=5 devuser@10.88.99.2 exit; "exit=$LASTEXITCODE"; warp-cli status
warp-cli connect
# after a long sleep, log both sides of the flap for two minutes:
1..60 | ForEach-Object { "{0:HH:mm:ss} {1} tcp22={2}" -f (Get-Date), ((warp-cli status) -join ' '), (Test-NetConnection 10.88.99.2 -Port 22 -WarningAction SilentlyContinue).TcpTestSucceeded; Start-Sleep 2 }
```

Expected: a timeout while disconnected by hand (the route is gone), and `Permission denied` only while the client is
reconnecting.

H4, after the build, desktop app with the three environments connected: run `warp-cli disconnect`. Within about a
minute (ssh needs up to 45 s to notice a dead session) each environment's Details should read "Cloudflare One Client on this device is not connected" and the app should
not ask for a password. Run `warp-cli connect`. All three should be back within about 35 s with no click. Then sleep
the laptop for an hour and repeat the observation on wake.

H5, mixed versions: connect the release desktop (0.1.17) to a host running the new server; the mesh route must
still work (shown as LAN). Then open the fork build and go back to the release build: the saved environments must
all still be there.

## 8. Open points

- `warp-cli status` wording for states other than Connected is taken from one doc line and third-party code; the
  parser treats everything that is not `Connected` as not connected. H1/H3 confirm it.
- Whether Windows reports a zero MAC for the `CloudflareWARP` adapter is not verified; the adapter name covers it.
- The root cause of the incident stays outside T3 Code. First thing to check is the client version on my-laptop
  against the changelog's sleep/wake and "repeated reconnect on multi-network devices" fixes.
- D-6 and D-7 (T3 Connect's own messages when WARP breaks DNS) are not part of these chunks.
