# fix-M1: server advertising, headless pairing address, mesh docs

## C1 (server half): fixed

- Private addresses on a tunnel adapter are advertised as `{ kind: "lan", vpn: true }`. Tunnel = adapter named `CloudflareWARP`, or a non-internal entry with a zero MAC (WireGuard, tun, utun). Tailscale stays `kind: "tailnet"` with no `vpn`; a normal NIC never gets it.
- No visible effect until M2 reads `vpn`. Older clients ignore the key and show LAN, as today.
- Q1 = NO kept: `vpn` is added after address selection, so which addresses are listened on and advertised (including on Linux/cloud VMs) is unchanged.

## C2 (server half): fixed

- With private-network listening (`--lan`), the connection string (`t3 serve`, `t3 pair`, service output) prefers an address that is neither CGNAT nor on a tunnel adapter. Then any non-CGNAT, then the first, as before. A mesh-only host still gets its mesh address.
- Not changed: `--host 0.0.0.0` without `--lan` still names the first external address (it never filtered CGNAT either).
- Desktop half (`DesktopServerExposure.ts`) is M4.

## Files changed

- apps/server/src/startupAccess.ts (new export `isTunnelInterface(name, entries)`), startupAccess.test.ts
- apps/server/src/environment/DirectEndpoints.ts, DirectEndpoints.test.ts
- docs/user/cloudflare-mesh.md (new), docs/user/README.md, docs/user/remote-access.md
- docs/internals/05_remote.md, docs/internals/06_t3-connect.md

## Tests

`cd apps/server && timeout 900 vp test run src/environment/DirectEndpoints.test.ts src/startupAccess.test.ts --maxWorkers 1`

- red: 2 failed | 27 passed. `- "vpn": true` missing; `expected 'http://10.88.99.2:3773' to be 'http://192.168.1.10:3773'`
- green: 29 passed
  Also run: `src/environment src/startupAccess.test.ts src/cli/pair.test.ts`: 74 passed, 2 failed. Both fail because this workspace has no IPv6 loopback (`listen EAFNOSUPPORT ::1`), so they are unverified here, not passed; not re-run on a clean tree:
- `src/environment/PrivateNetworkListener.test.ts > hands connections to the server, and ends them once it stops listening`
- `src/cli/pair.test.ts > publishes an IPv6-only server through Tailscale Serve when pairing`
  Each takes 4 minutes to time out; skip them here.
  `effect-tsgo vp check` on the 4 server files: pass. `vp fmt --check` on the 5 docs: pass.

## Doc statements that depend on other chunks

cloudflare-mesh.md is wrong if these are cut or change:

- M2: label "VPN" for flagged routes; a sign-in paired over a VPN route is not sent to plain-HTTP LAN addresses.
- M2 + M3 + M4: "Details" naming Cloudflare One Client / "this device blocked the connection". The draft's "at least every 30 seconds" was left out on purpose.

## Doc: read in code vs not checked

- Read in code: VM opens Tailscale only; `--lan` serves private peers only; a cloud VM under `--lan` advertises only the tailnet; the T3 Connect tunnel accepts only a loopback origin; a host typed without `http://` is tried as HTTPS (the design draft omitted this, corrected).
- From mesh-design.md's Cloudflare research, not re-checked: Windows Firewall default, split tunnels, second-VPN advice, `warp-cli` output.
- DNS-refresh warning "harmless": based on findings D-7 (never affects restart, recovery or status) and the incident log.
- `New-NetFirewallRule` example written from knowledge, not run.

## Known limit

A platform where Node reports a zero MAC for every adapter (possible in some sandboxes) would flag its LAN address as VPN: longer probes, no plain-HTTP token reuse, still connects. `HostProcess.TunnelAddresses` already uses the same test.

## Hand tests

- H1 (my-laptop) / H2 (myhost): adapter name and MAC as Node reports them.
- myhost with `t3 serve --host 0.0.0.0`: `directEndpoints` lists the mesh address with `"vpn": true`.
- Windows with mesh and Wi-Fi: `t3 serve --lan` prints the Wi-Fi address.
- Every command in the doc's Troubleshooting list and the firewall rule, on Windows.
