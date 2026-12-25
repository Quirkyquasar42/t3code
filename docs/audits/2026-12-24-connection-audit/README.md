# Connection audit, 2026-12-24

Branch `claude/connection-audit`, based on upstream `main` at `07d2547b1`. Scope: how T3 Code keeps and restores connections after long offline periods, sleep, clock changes and flapping networks, with a focus on SSH environments reached over Cloudflare Mesh from Windows.

**Nothing here was tested on Windows, in Electron or on a real network.** All tests ran in a Linux cloud workspace. [HAND-TESTS.md](./HAND-TESTS.md) lists what still needs a real machine.

## The incident

1. The laptop was offline for 8.3 hours. The three SSH hosts stayed up.
2. On wake, all three SSH tunnels were found dead at once.
3. For 55 minutes or more, each environment connected for 2 to 5 seconds, then dropped, about every 20 seconds.
4. In between, Windows refused new connections in under 100 ms (`connect to host 10.88.99.2 port 22: Permission denied`). That refusal came from the laptop, not from SSH sign-in.
5. The likely root cause is below T3 Code: the Cloudflare client on the laptop flapping after the long sleep. T3 Code misreported it, and repeated "Retry now" presses may have slowed recovery (how much is not known).

## Headline results

- The finders reported 55 finding IDs: **40 fixed, 7 partly fixed, 4 skipped, 4 open**. Some IDs are the same bug found twice; those share a row below.
- The one bug rated high (B1/E1) is fixed: each "Retry now" during SSH setup used to queue another full SSH launch ahead of the live one.
- **These changes do not repair the mesh client.** Compare `warp-cli --version` on the laptop with Cloudflare's changelog first. Recent releases fix reconnect problems after sleep on Windows.
- **You do not need a private server for T3².** It uses the official 0.1.17 server on your hosts. The cost: fixes in the server code (`apps/server`) are not active on those hosts, only in the T3² local server on the laptop.
- **T3 Connect is not available in T3²**, because local builds have no service keys. The T3 Connect fixes cannot be tried there.

## All findings

Severity: H high, M medium, L low. "Fixed" means a test failed before the change and passes after it; [CROSSCHECK.md](./CROSSCHECK.md#where-the-red-run-evidence-is-weak) says where that evidence is weak. "Partly" means a named part was left. "Skipped" means a fixer looked and declined. "Open" means no fix was attempted.

| ID         | Sev                    | Finding                                                                                                            | Status                                                                           | Chunk      |
| ---------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ---------- |
| Clock lead | not rated              | A clock correction made a short session look stable, or a long one unstable, and reset or inflated the retry delay | Fixed                                                                            | S          |
| A1         | M                      | "Retry now" gave a connected but slow session 3 s to answer, then replaced it                                      | Fixed                                                                            | S          |
| A2         | M                      | "Retry now" restarted an attempt that was already getting through                                                  | Partly: a late resume signal still restarts it                                   | S          |
| A3         | L                      | After a wake, an SSH environment could wait in setup with no time limit                                            | Fixed                                                                            | S          |
| A4         | L                      | Every desktop resume counts as a long sleep; a browser tab gets no resume signal                                   | Skipped                                                                          | S          |
| A5         | L                      | An "offline" report also parks local environments other than the main one                                          | Skipped                                                                          | S          |
| B1, E1     | H                      | Each retry during SSH setup queued another SSH launch, and the live attempt waited behind them                     | Fixed                                                                            | P1         |
| B2         | M                      | A connection refused by this laptop was reported as "T3 Code on the host did not answer"                           | Fixed                                                                            | M2, M3, P1 |
| B3         | M                      | Text in the remote server's log was taken for a failed SSH login and opened a password prompt                      | Fixed                                                                            | T          |
| B4         | M                      | A dead tunnel's error was held back up to 10 s by an extra SSH call                                                | Fixed                                                                            | T          |
| B5, E5     | M, L                   | SSH failures never got the quick retry after a wake                                                                | Fixed (`refused` keeps the full delay on purpose)                                | M2, M3, P1 |
| B6, E3, E4 | M                      | The word "cancel" decided whether to stop: false blocks, and expired password prompts that reopened for ever       | Fixed                                                                            | M0, M3, P1 |
| B7         | L                      | Quitting while a tunnel was starting could leave its `ssh` running                                                 | Fixed                                                                            | T          |
| B8         | L                      | A `LocalForward` on a busy port in the SSH config breaks the tunnel                                                | Open                                                                             | none       |
| B9         | L                      | `GatewayPorts yes` in the SSH config exposed the tunnel port to the network                                        | Fixed                                                                            | T          |
| B10        | L                      | The jump-host leg gets none of T3 Code's timeouts                                                                  | Open (no code fix proposed)                                                      | none       |
| C1         | M                      | A private mesh address was treated as a LAN address                                                                | Fixed                                                                            | M0, M1, M2 |
| C2         | L                      | "Local network" pairing links could name the mesh address                                                          | Fixed                                                                            | M1, M4d    |
| D-1        | M                      | A tunnel recovery that was waiting to retry ignored the signal that the network was back                           | Fixed                                                                            | Da         |
| D-2        | M                      | A wrong clock on the host was reported as "link revoked"                                                           | Partly: it now retries and says why, but cannot recover until the clock is right | Da         |
| D-3, F3    | M                      | A clock set back froze tunnel recovery for as long as the step                                                     | Fixed                                                                            | Da         |
| D-4        | M impact, L likelihood | If `cloudflared` failed to restart, nothing tried again                                                            | Fixed                                                                            | Db         |
| D-5        | M-L                    | After a long outage a stuck `cloudflared` was restarted only every 30 min                                          | Partly: fixed after sleep, not for a host that is awake but offline              | Db         |
| D-6        | L                      | A DNS failure was reported as "port 7844 blocked"                                                                  | Fixed                                                                            | Db         |
| D-7        | L                      | Harmless `cloudflared` lookups were logged as transport warnings                                                   | Fixed                                                                            | Db         |
| D-8        | L                      | After a wake the shown status could be wrong for 5 min                                                             | Fixed                                                                            | Db         |
| D-9        | L                      | A host with a wrong clock refused T3 Connect requests without logging why                                          | Fixed (log only)                                                                 | Da, P2     |
| E2         | M                      | No reconnect signal when the mesh adapter came back after the resume                                               | Fixed                                                                            | M4d, P1    |
| E6         | L                      | Sleep or a network change used up the background update attempts                                                   | Partly: attempts are kept, but the download restarts from zero                   | Dlow       |
| E7         | L                      | After a wake, update checks gave up for up to an hour                                                              | Fixed                                                                            | Dlow       |
| E8, F10    | L                      | A clock set back could leave a blank window after repeated crashes                                                 | Fixed                                                                            | Dlow       |
| F1         | M                      | Sleep or a clock step made `cloudflared` restart at once, or not for hours                                         | Fixed                                                                            | Db         |
| F2         | M                      | "Connector stalled" was reported wrongly after sleep, or never                                                     | Fixed                                                                            | Db         |
| F4         | M                      | A clock step reset or inflated the `cloudflared` crash backoff                                                     | Fixed                                                                            | Db         |
| F5         | M-L                    | T3 Connect sign-in renewal ran late or stopped after a clock step                                                  | Fixed                                                                            | Gauth      |
| F6         | M-L                    | A clock step on the host ended the SSH "server ready" wait at once                                                 | Fixed                                                                            | T          |
| F7         | L                      | Two waits in the remote launch script still use the wall clock                                                     | Skipped                                                                          | T          |
| F8         | L                      | A clock set back stopped retries of a rejected local backend sign-in                                               | Partly: the retry is fixed, the cached sign-in refresh is not                    | P1         |
| F9         | L                      | A clock set back left callers waiting on a hung sign-in read                                                       | Fixed                                                                            | Gauth      |
| F11        | L                      | Old QUIC stalls never aged out after a clock step back                                                             | Fixed                                                                            | Db         |
| F12        | L                      | Mint-key refresh pauses for the size of a backward clock step                                                      | Open                                                                             | none       |
| F13        | L                      | Agent activity publishing can stay paused after a backward clock step                                              | Open                                                                             | none       |
| F14        | L                      | The 10 s wait for public DNS stretched after a clock step back                                                     | Fixed                                                                            | Db         |
| F15        | L                      | Two startup waits stretched after a clock step back                                                                | Partly: desktop fixed, `t3 connect` CLI not                                      | Dlow       |
| G1         | M                      | A session that connected and then stalled was redialled for ever with no backoff                                   | Fixed                                                                            | S          |
| G2         | M                      | A clock-skew refusal parked the environment until someone acted                                                    | Fixed                                                                            | Gauth      |
| G3         | M                      | One "replayed proof" refusal parked the environment                                                                | Partly: a direct POST still fails on it, on purpose                              | Gauth, P2  |
| G4         | M                      | A message with a lost reply was shown as "not sent", so a resend could start a second run                          | Fixed, with a limit (see below)                                                  | G4         |
| G5         | L                      | The displayed server clock can drift after a clock step (display only)                                             | Skipped                                                                          | Gauth      |

One more bug came up while fixing: this branch's SSH launch script misread the official 0.1.17 server while it was still starting ("runs on USAGE ..."). Fixed in P2.

## What changes for you

- Pressing "Retry now" repeatedly no longer builds a queue or restarts an attempt that is getting through.
- When the mesh is down, Details say "Cloudflare One Client on this device is not connected" or "This device blocked the connection", not that the host is at fault.
- While the laptop refuses the connection, T3 Code tries at least every 30 s (before: up to 5 min). When the mesh adapter gets its address back, it tries within about 6 s.
- A session that keeps stalling now waits longer between tries. With several routes, the stalling one is set aside for 5 min.
- Mesh addresses are labelled VPN and get VPN timeouts, once the host runs this branch's server. A device paired over the mesh no longer sends that sign-in to plain-HTTP LAN addresses, so it may need pairing once more on the LAN.
- A message whose reply was lost stays in the thread and settles after reconnecting.
- T3² installs beside the official app, with its own data. See the [build runbook](../../operations/t3sq-side-by-side-build.md).

## Open items and decisions for the owner

**Your decision:**

1. Run this branch's server on the hosts? It activates the host-side fixes and the VPN label, but upgrades each host's database one way, so 0.1.17 can no longer open it.
2. Open T3 Code's port on the Cloudflare adapter of Linux and cloud VMs? The design proposed yes. This pass did not, because it adds a listening address.
3. Restart a stuck `cloudflared` sooner on a host that is awake but offline for hours (D-5)? It would also restart connectors that Cloudflare is rejecting.
4. Stop a cancelled or expired SSH password prompt from reopening on a network change? Today it can, up to once per 30 s on a flapping mesh. Your hosts appear to use keys.
5. The Cloudflare headline can be wrong: with the client switched off on purpose, any SSH host that is down gets it. Accept, or limit it to hosts reached through the mesh?
6. After 5 unanswered rounds a message returns as "may not have been sent", and sending it again can start a second run (G4). A patch of about 190 lines would close this. It was not applied.

**Not done:** A4 and the rest of A2 (short and late resume signals), A5, B8, B10 (set `ConnectTimeout` and `ServerAliveInterval` for the jump host in `~/.ssh/config`), F7, F12, F13, G5, and the remaining parts of D-2, E6, F8, F15 and G3. Also: cancelling an SSH setup already running in the main process, marking a password prompt opened by a disconnect, and keeping message IDs for Resume, mobile "work locally", and MCP-app and Siri sends in `mobile-nitro`.

**Before an upstream PR:** `AGENTS.md` says not to commit research notes, so this folder should stay in the fork.

## Files

- [CHANGES.md](./CHANGES.md): what each chunk changed, with test commands
- [CROSSCHECK.md](./CROSSCHECK.md): packet for the independent reviewer
- [HAND-TESTS.md](./HAND-TESTS.md): checks on Windows and real networks
- [raw/](./raw/): the finder reports, mesh design, decisions, fix reports and handoffs as written

## Integration results

See INTEGRATION.md (added by the integrator).
