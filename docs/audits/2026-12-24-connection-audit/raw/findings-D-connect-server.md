# Finder D: host/server side of T3 Connect (HEAD 07d2547b1)

Paths are under `apps/server/src/cloud/` unless noted. MER = ManagedEndpointRuntime.ts, CR = ConnectReachability.ts, MTS = managedTunnelStartup.ts, CL = CloudLink.ts.
Evidence level is stated per finding. "Reproduced" = ran `/home/claude/audit/D-repro/a.ts` (plain Node script with TestClock against the repo's MTS; nothing in the repo was edited). Nothing was run against a real cloudflared or relay.
Clock-STEP bugs were also swept by finder F; only D-3 repeats one (F3), because I reproduced it.

Correction to the brief: at HEAD `ConnectReachability` has no sleep detection by wall-clock gap, and nothing in `cloud/` listens to `HostPowerMonitor` (it only feeds `BackgroundPolicy`). See D-8.

## D-1 (M, reproduced) A recovery already in its relay-retry sleep ignores the tunnel rejection: up to 5 extra minutes offline after the network returns

- Where: MTS:138-142 (`managedTunnelRecoveryRetrySchedule`: floor 2 min, cap 5 min, or the relay's Retry-After up to 15 min) and MTS:248-252. `request.nextRejection` is raced only in `waitForCooldown` (MTS:206-215), never in this retry sleep. #62963 is therefore incomplete.
- Scenario: the network drops (lid close, mesh/WARP flap). cloudflared exits, the supervisor offers a recovery (MER:611), and the relay POST fails with a transport error, which counts as "unavailable" and is retried. The recovery fiber sleeps 2-5 min. The network returns; cloudflared gets `Unauthorized: Tunnel not found` four times and offers `tunnelRejected: true`. That request sits in the queue, because `Stream.runForEach` (server.ts:1316) is still inside the sleeping recovery. The host stays unreachable although the relay is reachable.
- Suspend: on Linux/macOS the remaining sleep should also resume after wake, since Node timers there use a clock that stops in suspend (platform knowledge, not tested).
- Measured: rejection 0 s after the first failed retry -> next relay call 120 s later; after 30 min offline -> 299.7 s later.
- Smallest fix: write the retry as a loop whose sleep is `raceFirst(sleep, request.nextRejection)`, waking at most once per recovery, then try again inside the same recovery. Do NOT race the whole `recover` effect: that could interrupt an in-flight relay POST, and `onExit` would record the interrupt and start a new cooldown. Optional: apply the 2 min floor only when the relay answered, not on a transport failure.
- Test: `makeManagedTunnelRecovery` with `recover` failing once as retryable, then succeed `nextRejection`; expect the second relay call without advancing 2 min.

## D-2 (M, confirmed by reading host and relay code) Host clock skew turns recovery into a permanent-looking "link revoked"

- Where: CL:1076-1125 signs register/recover proofs with the host clock and a 60 s lifetime. The relay maps every verification failure to a bare Unauthorized (`infra/relay/src/http/Api.ts:605-614`), returned as `RelayAuthInvalidError` 401. `relayResponse.ts` classes that as `unauthorized`: not retryable, and CL calls `markLinkRevoked` (register path and recover path). The retryable `RelayEnvironmentLinkProofExpiredError` branch (tested at CloudLink.lifecycle.test.ts:942) is never produced by the relay's recovery endpoints; only the link endpoint maps to it.
- Limits (JWT tolerance 60 s): fails when the host is more than ~60 s ahead or ~120 s behind.
- Scenarios:
  a. VM or laptop wakes with a wrong clock and the tunnel was deleted. The recovery gets 401 and is not retried. It still records a cooldown, and if it was a rejection it sets `rejectionTried`, so later rejections wait 4, 8, 16, 30 min even once NTP has fixed the clock.
  b. Same wake, tunnel fine, cloudflared merely restarted (every exit offers a recovery). 401 marks the link revoked; the connector then works, so nothing asks again. The mark clears only on a successful register/recover/relink, normally the next server restart. Meanwhile the UI and CLI say the link is revoked, and `linkRevoked` also disables the tunnel MCP URL (auth/mcpOAuthHttp.ts:102, cli/connect.ts:697).
  c. Boot with a wrong clock and a changed port: registration returns `revoked`; server.ts starts the connector only for `unavailable`, so no connector runs until a restart.
  d. Linking from the app with a skewed clock: `makeCloudLinkProof` deliberately borrows the relay clock and succeeds, then `applyRelayConfig` calls `registerManagedTunnelRecovery` on the host clock, gets 401 and marks the brand-new link revoked.
- Smallest host-only fix: in `filterRelayResponse`, on 401 + `RelayAuthInvalidError` with reason `not_authorized`, compare the response `Date` header with the local clock; if they differ by more than ~45 s return `rejection: "unavailable"` with the existing "check this machine's date and time" hint. Better: also sign the next proof with that offset. A relay fix (return the proof-expired error) helps only after upstream deploys it.
- Assumption to check: that relay responses carry a `Date` header (normal for Cloudflare, not verified).
- Test: lifecycle harness, 401 `not_authorized` with `Date` 10 min off -> error is retryable, `CLOUD_LINK_REVOKED` not set; with a matching `Date` -> still revoked (the existing test at :492 stays green).

## D-3 (M, reproduced; same as F3) A backward clock step freezes recovery for the size of the step

- Where: MTS:194-204 and 221-233. `elapsed` goes negative, so `wait = cooldown - elapsed`. For a first rejection `nextCooldown` is the base value, so the plain `yield* sleep` branch runs with the lock held and nothing can wake it.
- Measured: recovery done, clock stepped back 5 h, rejected request: no relay call after 4 h.
- Smallest fix: monotonic time, or `Math.max(0, elapsed)`.

## D-4 (M impact, L likelihood; confirmed by reading, trigger not reproduced) A failed local respawn has no retry of its own

- Where: MER:611-612. After a connector exit the supervisor sets `activeRef` to null, offers a recovery, and discards the result of `reconcileConfig`. If the spawn fails (`spawn-failed`), no connector and no supervisor exist.
- Consequences: the only retry is through a relay recovery, which first waits its cooldown (up to 30 min on a flapping network) and needs a successful relay call before `activateManagedTunnelWithRetry` runs. If that call ends in a non-retryable error (401 from D-2, 403, other 4xx) nothing is scheduled any more: `ConnectReachability` only reports `connector_not_running`, and `watchManagedTunnelOrigin` skips a null ingress. The host is down until a restart. A missing/outdated managed binary is covered by the 10 min install loop; a spawn failure of a valid binary is not.
- Smallest fix: when `reconcileConfig` returns a retryable failure in the supervisor, fork a retry in `runtimeScope` with the existing 1-60 s backoff, stopping when `desiredConfigRef` changes or a connector is active.
- Test: spawner fails on the second spawn and succeeds on the third, `recoveryRequests` not consumed; expect a third spawn.

## D-5 (M-L, code path confirmed; "cloudflared stays stuck" is plausible, taken from the repo's own comments) After a long outage a stuck connector is restarted only every 30 min

- Where: MER:135-136, 774-781. The not-ready threshold doubles 3 -> 6 -> 12 -> 24 -> 30 min and resets only on `/ready` 200. MER:132 says cloudflared "can keep dialing stale addresses after a network change".
- Scenario: host awake but offline for hours with cloudflared still running, so the threshold reaches 30 min. The network returns, cloudflared keeps dialing stale edges. `ConnectReachability` can see exactly this (`edgeReachable === true` and no connection for 3 min -> `connectorStalled`, CR:605) but only changes the message; `restartConnector` is called only for 530/1033 with ready > 0 (CR:625-630).
- Limits: if cloudflared exits by itself the supervisor restarts it within 60 s, so this needs a live but stuck process.
- Smallest fix: when `connectorStalled` first becomes true, call `runtime.restartConnector(pid, stillStalled)` through the existing dead-connector backoff.
- Test: reachability harness with `readyConnections: 0`, edge reachable; after 3+ min expect one restart.

## D-6 (L, confirmed by reading; relevant to mesh) A DNS failure is reported as "tunnel port 7844 times out"

- Where: CR:295-306. `canOpenTcp` returns false for every error, including a failed or slow lookup of `region1/2.v2.argotunnel.com`; CR:140-153 then says "Allow outbound TCP and UDP port 7844, or turn off the VPN or firewall".
- Scenario: WARP on, its DNS proxy not answering (the owner's log shows lookups of this same name timing out), connector not ready. The user is told to open a firewall port. `edgeReachable: false` also keeps `connectorStalled` from ever starting. The hint names only a Tailscale exit node, never WARP.
- Smallest fix: return `"dns_failed"` separately (error `syscall === "getaddrinfo"`, or timeout before the `lookup` event) and classify it as `dns_failed` with the "DNS settings on this machine or its VPN" text.
- Test: a `TcpConnector` stub reporting a DNS failure -> cause `dns_failed`, not `edge_unreachable`.

## D-7 (L, confirmed by reading) Scenario 4: WARP warnings are harmless to state, only mislabelled

- `Failed to refresh DNS local resolver ... i/o timeout` and `Failed to refresh feature selector` match only the generic ERR/WRN branch (MER:205). They do not match the QUIC timeout, QUIC registration or rejection patterns (MER:213-233), so they never count toward HTTP/2 fallback, recovery, restart or status.
- Defect: each is logged as "Relay client reported a transport warning" (MER:1014) in relay-client.ndjson, and the stalled-connector help text (CR:166) sends users to that file to look for errors. They will find this line and blame it.
- Background (from general knowledge of cloudflared, not checked in its source): this refresh serves private DNS routing for WARP clients, which T3's ingress does not use.
- Smallest fix: classify those two messages as `debug`, next to the existing benign-cancel rule (MER:196-203).
- Test: extend the existing output-classification test with both lines.

## D-8 (L, confirmed) After wake the cached status can be wrong for up to 5 minutes

- Where: CR:683-687 is a fixed 5 min sleep; readiness changes are polled every 30 s and miss an edge-side drop. `latest` keeps returning the pre-sleep "reachable" while the connector pid is unchanged.
- Smallest fix: run `check` when the 5 min loop or a short ticker sees a wall-clock gap well above its interval (works on headless hosts, where HostPowerMonitor has no source).

## D-9 (L, confirmed) A skewed host rejects every relay mint/health request without saying why

- Where: `CloudMintKeys.verify` drops the `RelayJwtError` with `Effect.option`; the caller answers 401 "Invalid cloud mint request." `RelayJwtError.diagnosticCode` (which would say `iat.future` or `exp.expired`) is not used on the server.
- Effect: with a clock off by more than about 60 s nobody can connect through T3 Connect, and no server log names the clock.
- Smallest fix: log a rate-limited warning with `diagnosticCode` when it is `*.iat.*` or `*.exp.*`.

## Checked, no bug found

- Scenario 1 main path: four rejections -> one `tunnelRejected` request -> immediate relay call when the last recovery is old. This matches the 28 s recovery in the incident. There is no sticky "recovery in progress" flag; the lock is released on success, failure and interrupt. The exceptions are D-1 to D-3.
- "Exactly once": requests can repeat, but the size-1 sliding queue coalesces them, and a request for an already replaced config returns false without contacting the relay. Its wait delays nothing, because a newer request would have had to wait the same cooldown.
- Recovery of a healthy tunnel is safe: the relay's `reuseReadyTunnel` returns the same tunnel and token, and `applyConfig` keeps the running connector.
- #60861 (ignored request leaves cooldown), #60656 (stale config after relink), #59612 (revoked flag cleared under the link lock), #60582 (15 s recheck after a brief 530), #59608 (dead previous connector not restored): each is complete for the case it describes. #62963 is not (D-1).
- Restart storms: exits back off 1-60 s, forced restarts have their own doubling, SIGTERM escalates to SIGKILL after 5 s. No child leak found in spawn failure, interrupt, handoff or shutdown paths; the ledger reaps orphans on Linux/macOS only (Windows is a documented no-op in code).
- Ready count: read live from `/ready` on each check, not accumulated from log lines, so it cannot get stuck in the parser. `rejectedRegistrations` resets on registration.
- HostPowerMonitor: a missed resume event is repaired by the publisher's next sample; ordering uses sequence numbers, not wall time.
- Agent activity publishing: a skewed clock gives proof-expired/invalid errors, which are retried; it does not trip the permanent `rejectedEnvironmentCredential` stop.
- Link proof: borrows the relay clock, so skew alone does not break it (but see D-2d).
