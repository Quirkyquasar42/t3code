# fix-M2: client runtime — VPN flag, token rule, SSH failure mapping, diagnosis, translations

Status: **done in the files I own; one part handed off** (30 s backoff ceiling in `supervisor.ts`, S's file).
Nothing in a running app raises the two SSH causes until M3 (main writes the marker) and M4's `platform.ts` glue land.

## What changed, by item

| Item                                                                                                                             | Status                            | Behaviour change in one line                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vpn` flag on saved and learned profiles (`catalog.ts`)                                                                          | fixed                             | New optional key `vpn: true`; `network` values untouched (the Trap).                                                                                                                                                                                                      |
| Classification (`routes.ts` `directAddressKind`, `connectionRouteKind`, `mergeLearnedRoutes`, `withNetwork`, `ReportedEndpoint`) | fixed                             | A private address the host reports with `vpn: true` is kind `vpn`: label "VPN", rank 2 with Tailscale, 15 s probes, 2.5 s silent-socket grace, 500 ms head start. A saved route at that address gains the flag and loses it when the host reports the address without it. |
| Token-reuse rule (Q2)                                                                                                            | fixed                             | A token paired over a flagged plain-HTTP address is not sent to other plain-HTTP addresses; a learned route that borrowed it is dropped. A token paired on the LAN still reaches a flagged address. `tokenAllowsPlainHttp` and `sendsTokenInClear` are not edited.        |
| "Pair directly" (`onboarding.ts`)                                                                                                | fixed                             | The paired route keeps `vpn` like it keeps `network`.                                                                                                                                                                                                                     |
| Pairing addresses (`environmentAccess.ts` `connectedPairingEndpoints`)                                                           | fixed                             | A flagged address is offered as "VPN" / "Devices on your private network", not "LAN".                                                                                                                                                                                     |
| `sshFailure.ts`, `sshPreparationFailure` (exported from `connection/index.ts`)                                                   | fixed                             | Maps the M0 marker to reason, hop and cause per the 4.4 table; strips the IPC prefixes; unmarked text stays `remote-unavailable`.                                                                                                                                         |
| New causes `device_blocked`, `mesh_disconnected`, `vpn_unreachable` (`model.ts`) and their headlines and steps (`diagnosis.ts`)  | fixed                             | Nine strings exactly as in the 4.4 table. `moreInfoUrl` stays null on direct routes.                                                                                                                                                                                      |
| `vpn_unreachable` in the driver (`driver.ts`)                                                                                    | fixed, with one deviation (below) | A network, timeout or transport failure while connecting over a `vpn` route carries that cause.                                                                                                                                                                           |
| 30 s ceiling for a locally refused connect                                                                                       | **handed off**                    | `/home/claude/audit/handoff-M2.md` section 1: patch plus story test, red and green shown there.                                                                                                                                                                           |
| Translations                                                                                                                     | fixed                             | See "Translations".                                                                                                                                                                                                                                                       |

Deviation from the design text: 4.4 says the driver marks a failure "with no hop and no cause". Every direct-route
failure of those reasons already has `hop: "server"` (`errors.ts` `mapRemoteEnvironmentError`, `rpc/session.ts`
`socketFailureLocation`), so that condition would never be true. I mark failures whose hop is absent or `server`.
`locate` in `diagnosis.ts` returns `{hop: "server", guessed: true}` for the cause, so "This device" shows as not
checked, which is what the design asked for.

## B2, B5, E5: no separate fix needed (confirmed against the code)

- **B2** (local refusal reported as "T3 Code on host did not answer"): covered. With the incident's IPC string,
  `sshPreparationFailure` gives `network` / `device` / `mesh_disconnected`, and the headline is "Cloudflare One Client
  on this device is not connected" (`sshFailure.test.ts`, first test). The raw IPC prefix is gone from the detail.
  Complete only once M3 emits the marker and `platform.ts` calls the function.
- **B5 / E5** (no fast retry after a wake for SSH): covered for path failures. `blocked-on-device`, `unreachable`,
  `dns` map to `network`, `timeout` to `timeout`, `dropped` to `transport`: the three reasons `retryAfterWake` accepts
  (`supervisor.ts`, the `retryAfterWake =` assignment). Left out on purpose, per the 4.4 table: `refused` and unmarked
  failures stay `remote-unavailable` and keep the full delay. E5 suggested `Connection refused` as network; the design
  did not, and I followed the design.

## Files changed

`packages/client-runtime/src/connection/`: `catalog.ts`, `routes.ts`, `onboarding.ts`, `model.ts`, `diagnosis.ts`,
`driver.ts`, `index.ts`, `sshFailure.ts` (new), `routes.test.ts`, `diagnosis.test.ts`, `sshFailure.test.ts` (new).
`packages/client-runtime/src/`: `environmentAccess.ts`, `environmentAccess.test.ts`.
`packages/client-runtime/stories/VpnRoutes.story.ts` (new: the driver and onboarding tests; `ConnectionLifecycle.story.ts` is S's).
`apps/web/src/i18n/translations/*.json` (11 files, +9 lines each), `apps/mobile/src/i18n/translations/*.json` (11 files, +10 lines each from M2; the diff shows +11, see "Translations").
Not edited: `supervisor.ts`, `ConnectionLifecycle.story.ts`, `errors.ts`.
Outside the repo: `/home/claude/audit/handoff-M2.md`, `/home/claude/audit/m2-scripts/{translate.py, supervisor-backoff.patch}`,
catalog copies from before my run in `/home/claude/audit/m2-i18n-before/`.

## Tests (all from `packages/client-runtime`, PATH as in TOOLCHAIN.md, one worker)

| Command                                                                                                          | Red (before the fix)                                                                                                                                                                                                           | Green                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `timeout 900 vp test run src/connection/routes.test.ts --maxWorkers 1`                                           | `6 failed \| 16 passed (22)`: `expected 'lan' to be 'vpn'`; `expected null to deeply equal [ 'mesh', 'relay' ]`; `expected [ 'mesh', …(1) ] to deeply equal [ 'mesh' ]` (the LAN route was learned with the mesh-paired token) | 22 passed                                                                                                  |
| `... src/connection/diagnosis.test.ts src/connection/sshFailure.test.ts ...`                                     | `Test Files 2 failed (2), Tests 2 failed \| 5 passed (7)`: the schema rejected the new `failureCause` values; `sshFailure.ts` did not exist                                                                                    | 23 passed                                                                                                  |
| `... stories/VpnRoutes.story.ts ...`                                                                             | `2 tests \| 2 failed`: failure was `{ _tag, reason: 'transport' }` with no cause; step "the mesh route is VPN (paired)": `expected 'lan' to be 'vpn'` (onboarding line removed for this run, then restored)                    | 2 passed                                                                                                   |
| `... src/environmentAccess.test.ts ...`                                                                          | `1 failed \| 21 passed (22)`: got `[['LAN','lan'],['LAN','lan']]`                                                                                                                                                              | 22 passed                                                                                                  |
| Whole set: `timeout 900 vp test run src/connection src/rpc src/environmentAccess.test.ts stories --maxWorkers 1` |                                                                                                                                                                                                                                | **26 files, 300 tests passed** (22:49, with S's and Gauth's edits in the tree). No supervisor test failed. |

Other checks:

- `effect-tsgo vp check` on my 14 source and test files: format, lint, types pass.
- `effect-tsgo vp check packages/client-runtime`: passed in full at 22:44. At 22:50 it stops at formatting in
  `src/state/server.test.ts` and `stories/ConnectionLifecycle.story.ts` (both S's, in progress), so lint and types
  for the whole package did not run that second time.
- `effect-tsgo vp check` on the ten app files that use the changed exports (web, mobile, mobile-nitro, desktop): pass.
- `effect-tsgo tsc -p packages/client-runtime/tsconfig.json --noEmit`: only the known TS2871, now at `routes.ts(289,10)` (was 287; my edits moved it).
- `node scripts/i18n-check.ts` (what `vp run i18n:check` runs): `i18n catalogs match the source in apps/web, apps/mobile, apps/desktop.`
- Not run: full `apps/web`, `apps/mobile`, `apps/desktop` typecheck or tests; any real client; anything on Windows.

## Translations

Tooling used as the repo prescribes: `gt generate` in `apps/web` and `apps/mobile` (adds keys, English-seeded), values
written into the locale files, `vp fmt` on the catalogs (the repo's override collapses what `gt generate` expands),
then the check. `en.json` was written by the tool only.

- **Web, 9 new keys, real translations in all ten locales**: de, es, fr, ja, ko, pl, pt-BR, ru, sv, zh.
- **Mobile (also serves mobile-nitro), 10 new keys, real translations in all ten locales**: the same nine, plus
  `Could not prepare the SSH environment: {message}`, which mobile now scans because it moved into `client-runtime`.
  Its ten translations are copied from the web catalog (same key, already translated there).
- **Falling back to English: none.** Desktop main and marketing catalogs: no new strings.
- Kept in English inside every translation, on purpose: the state names `Connected` and `Connecting` (what the
  Cloudflare client and `warp-cli status` show), `warp-cli connect`, and the product names, which are variables.
- Quality: written by me to match each catalog's existing wording for "this device", "retry", quotation marks and
  form of address. No native speaker has read them.
- **One key in the mobile catalogs is not M2's**: `2fc7da2ccaeffac9` "Message may not have been sent", used by another
  fixer's edit to `apps/mobile-nitro/src/features/thread/Composer.tsx`. It appeared in all eleven mobile files in the
  same second as that file's last write (22:42:54), after my script had skipped it as absent, so I cannot say which
  run wrote it. Its ten values equal the web catalog's existing translations of the same key. Checked at 22:51: the
  check passes with it, and every M2 key is still translated in all 20 locale files.
- The tree moved under the generator, and someone else writes these catalogs too: see handoff-M2.md section 4. One
  more generate, `translate.py`, fmt and check is needed after the last fixer.

## Behaviour changes a reviewer should challenge

1. **Routes disappear (Q2, accepted).** After a host update, a device that paired by hand at a plain-HTTP mesh address
   loses its learned plain-HTTP LAN routes at the next report, with no message. It must pair again on the LAN or use T3 Connect.
2. **The token rule now reads the report first.** `mergeLearnedRoutes` checks the rule against routes as the current
   report marks them, not as saved. Needed so the first report after an update does not learn a LAN route and drop
   it on the next. Side effect: a Tailscale mark gained or lost in a report also applies one report earlier than before.
3. **"Cloudflare One Client on this device is not connected" can be wrong.** The 4.4 table maps `unreachable` and
   `timeout` to `mesh_disconnected` whenever the client is installed and not connected. Someone who keeps the client
   off and uses SSH to a host that is not on the mesh, and that host is down, gets this headline, "Nothing needs
   fixing on host", and (after the handoff) the 30 s ceiling. Only `blocked-on-device` is solid evidence. Fixing it
   needs M3 to read the status only when the target is reached through the Cloudflare adapter; I implemented the table as written.
4. **`vpn_unreachable` is by route kind, and kind `vpn` includes every `100.64.0.0/10` address that is not Tailscale.**
   A host behind carrier NAT gets "over its VPN route". It also covers a socket that opened and dropped during the
   first sync, and it changes "This device: ok" to "not checked" for these failures.
5. **Which failure is shown.** When a VPN route and T3 Connect both fail, the first transient failure is reported, as
   before; it now reads as a VPN problem even if the host is simply off. Step 2 ("Make sure host is awake and online") covers that case.
6. **No re-sorting.** A route learned as LAN before the host update keeps its saved place ahead of Tailscale after it
   becomes VPN. Only newly inserted routes get rank 2.
7. **Pairing address list.** For a flagged address the saved "default address" choice is forgotten once: its
   preference key contains the reachability and label, which change from `lan`/`LAN` to `private-network`/`VPN`.
8. **A flagged plain-HTTP route is not exempt from the token rule the way a Tailscale one is.** A token paired over
   HTTPS is not sent to a flagged plain-HTTP mesh address, though the mesh encrypts it. Same as other VPN addresses today; the design left it.
9. **Handoff, not in the tree yet:** the 30 s ceiling covers `device_blocked` as well as `mesh_disconnected` (the
   brief named only the second; the design both). `device_blocked` is also what any local firewall produces, so a
   permanently firewalled host is retried every 15 to 30 s for ever instead of every 2.5 to 5 min.

## Windows hand test must confirm

- H4 in mesh-design.md, after M3, M4 and the handoff are in: `warp-cli disconnect` -> Details show the Cloudflare
  headline and the three steps; `warp-cli connect` -> back within about 35 s with no click.
- With a host that reports `vpn: true` (needs M1 on the host): the route's label reads VPN in Settings on desktop, web and mobile.
- H5: open the fork build, then the 0.1.17 release build: saved environments still there (extra key ignored), route shown as LAN again.
- With the Cloudflare client switched off on purpose and an SSH host that is not on the mesh and is down: see item 3.
