# Fix Da: T3 Connect recovery (D-1, D-3/F3, D-2, D-9)

Branch `claude/connection-audit`, working tree only (no commit). Base HEAD `07d2547b1`.

## Files changed (all under `apps/server/src/cloud/`)

- `managedTunnelStartup.ts`, `managedTunnelStartup.test.ts` (D-1, D-3)
- `relayResponse.ts`, `relayResponse.test.ts` (D-2, D-9)
- `CloudLink.ts`, `CloudLink.lifecycle.test.ts` (D-2: two call sites + one comment)

No other file touched. Nothing was needed from Db's files.

## Test command and result

```sh
export PATH=/home/claude/node26/node_modules/.bin:/home/claude/pingdotgg/t3code/node_modules/.bin:$PATH
cd /home/claude/pingdotgg/t3code/apps/server
timeout 600 vp test run src/cloud/relayResponse.test.ts src/cloud/CloudLink.lifecycle.test.ts \
  src/cloud/managedTunnelStartup.test.ts src/cloud/CloudLink.test.ts --maxWorkers 1
# -> Test Files 4 passed (4), Tests 57 passed (57)   (log: /home/claude/audit/test-Da.log)
cd /home/claude/pingdotgg/t3code
effect-tsgo vp check <the 6 files above>                       # format + lint + types: pass
effect-tsgo vp check apps/server/src/cli/connect.ts apps/server/src/server.ts apps/server/src/cloud/CloudLink.test.ts   # callers: pass
```

Not run: any other test file (rule: own files only). `apps/server/src/cloud/http.test.ts`,
`cli/up.connect.test.ts` and `CliState.test.ts` import CloudLink and were NOT run. No Windows or
real-relay run.

## D-1: fixed

- Was: `Effect.retry` slept 2-5 min between relay attempts and nothing could wake it.
- Now (`recoverWithRetries`): the same schedule is stepped by hand; the sleep between attempts is
  raced against `request.nextRejection`. Only the sleep is raced, so a relay call in flight is never
  interrupted, and `recordRecovery` still runs once at the end (no new cooldown).
- At most one wake per recovery. A wait the relay asked for (`Retry-After`) is not cut short.
- A recovery woken this way is recorded as the rejection's try (`rejectionTried`), so the queued
  rejection request does not get a second fast pass.
- Red (before fix): `managedTunnelStartup.test.ts:110 AssertionError: expected 1 to be 2` (no relay
  call after the rejection). Green after.
- Guard test "a tunnel rejection leaves a relay call in flight alone": green before and after by
  design (it guards the constraint, it is not the bug's test).

## D-3 / F3: fixed

- Was: `elapsed = wallNow - lastRecoveryAtMillis`; a backward step made it negative and the wait
  grew by the size of the step, with the lock held.
- Now: both wall and monotonic time are stored, and `elapsed` is the larger of the two spans.
  Monotonic elapsed is never negative, so the wait is at most the cooldown. The value is in memory
  only (not persisted), so no clamp was needed.
- Why not monotonic alone: where the monotonic clock stops during suspend (Linux/macOS), a request
  right after a long sleep would wait out a cooldown that today is skipped. Taking the larger span
  keeps today's behaviour for sleep and forward steps.
- Red: `managedTunnelStartup.test.ts:150 AssertionError: expected 1 to be 2` (no relay call 2 min
  after a 5 h backward step). Green after.

## D-2: fixed with the signal the relay sends; one part left (below)

What the relay sends (read in `infra/relay/src/http/Api.ts`):

- Refused proof (`verifyEnvironmentTunnelRecoveryProof`, L601-640) -> `HttpApiError.Unauthorized`
  -> `mapRelayCommonApiErrors("not_authorized")` -> 401 `RelayAuthInvalidError`, reason `not_authorized`.
- Unknown/revoked credential (`layerEnvironmentAuth`, L355-385) -> the same 401, same reason.
- So status and body cannot tell the two apart (the relay does this on purpose: "the response must
  not say why the proof was rejected"). `RelayEnvironmentLinkProofExpiredError` is never produced
  by the two recovery endpoints.
- The only other signal is the response `Date` header. The relay code does not set it; it is added
  by the HTTP platform (the relay is a Cloudflare Worker). The repo already depends on it:
  `packages/shared/src/relayTracing.ts:198` reads `response.headers.date` to correct clock skew.
  NOT verified against the live relay from here (see hand test 1).

Change:

- `filterRelayResponse(response, { localClockProof: true })`: on 401 + `RelayAuthInvalidError` +
  `not_authorized`, compare `Date` with the local clock. If this machine is more than 60 s ahead or
  more than 110 s behind, return `rejection: "unavailable"` (retryable) with a message naming the
  clock, instead of `unauthorized`.
- Limits come from the relay's own check (`effect/jose/Jwt.ts`: `iat > now + 60 s` is refused,
  `exp <= now - 60 s` is refused; the proof's `exp` is `iat + 60 s`). 110 s instead of 120 s leaves
  10 s for the round trip. Inside the limits the relay would have accepted the proof, so the 401 is
  about the link and is still `unauthorized` -> `markLinkRevoked`.
- Opt-in: only `registerManagedTunnelRecovery` and `recoverManagedTunnel` pass `localClockProof`
  (the two requests whose proof is stamped with the host clock). Link requests (relay-challenge
  clock), tunnel release and `t3 connect` unlink are unchanged.
- No `Date` header, unparseable `Date`, or another reason (`invalid_bearer`...) -> unchanged.
- A genuinely revoked link on a machine with a correct clock: unchanged, marked revoked at once
  (existing test "marks a link the relay rejects as revoked..." still green).
- A revoked link on a skewed machine: not marked while the clock is off; marked on the first
  attempt after the clock is corrected.
- Nothing accepted is widened: no signature, expiry or proof code changed; the revoked mark is a
  status flag (`linkState.linkRevoked`: UI/CLI text and the hosted MCP approval URL), the relay
  stays the authority for access.
- Red: `relayResponse.test.ts` "61 s ahead" and "111 s behind": `expected 'unauthorized' to be
  'unavailable'`. `CloudLink.lifecycle.test.ts` "does not call a link revoked when a skewed clock got
  its registration refused": `Error: {"status":"revoked"}`; "...recovery refused": `actual: {
  rejection: 'unauthorized' }`. Green after.
  (First red run of the two lifecycle tests timed out at 120 s for a test-setup reason: the clock
  was set after the layer was built. Fixed in the test, then re-run red as quoted.)

Left for later (not done, on purpose):

1. Fixing the proof itself. A host whose clock stays wrong still cannot recover; it now retries
   (2-5 min in recovery, 1 s -> 5 min at startup) and logs why. Options: stamp recovery proofs with
   the relay offset learned from `Date` (as `makeCloudLinkProof` borrows the challenge clock), or
   have the relay return a distinct proof-expired error for these endpoints (needs upstream deploy).
2. When the relay's 401 has no `Date`, skew still ends in "revoked" (old behaviour). A second
   confirmation before marking was not added: it needs a request the relay answers differently for
   a revoked credential, and no such endpoint exists for the environment credential.

## D-9: outbound half fixed; inbound half handed off

- Fixed: every relay request refused for clock skew (item above) logs one warning:
  `T3 Connect refused a request because this machine's clock disagrees with the relay's. Correct
  this machine's date and time.` with `clockAheadOfRelaySeconds` and the relay `traceId`. No token,
  proof, credential or URL is logged. Frequency is bounded by the retry schedules.
- Not fixed: the finding as written is about inbound mint/health verification in
  `CloudMintKeys.verify` (drops `RelayJwtError.diagnosticCode`). That file is in no chunk of mine:
  see `/home/claude/audit/handoff-Da.md`.

## Behaviour changes a reviewer should challenge

1. Skew now retries forever instead of stopping after one 401. A host with a permanently wrong
   clock sends one recovery/registration request every 2-5 min and logs a warning each time.
2. During startup with a skewed clock, `registerManagedTunnel` keeps retrying, so the steps after it
   in `server.ts` (startup recovery request, CLI link reconcile) wait, as they already do while the
   relay is unavailable. After the 10 min window the confirmed-origin connector is started.
3. Linking from the app on a skewed host (`applyRelayConfig`): 3 quick attempts, then the caller gets
   the clock message instead of `origin-unconfirmed`; the fresh link is no longer marked revoked.
4. Trusting `Date`: it arrives in the same TLS response as the 401. Someone able to forge it could
   already forge the 401; forging `Date` only delays the "revoked" mark. A proxy that rewrites
   `Date` could do the same.
5. Thresholds 60 s ahead / 110 s behind. In the band a few seconds wide around them a real
   revocation can be read as skew (retry, not marked) or skew as revocation (old behaviour).
6. A tunnel rejection now causes one extra relay call per recovery, at once, also when the relay
   answered 5xx without `Retry-After` (not only on transport failure).
7. A recovery woken by a rejection sets `rejectionTried` (when its cooldown is the base one), so the
   next rejection in the same streak backs off (4 min) instead of getting the 2 min fast pass.
8. D-3 uses max(wall span, monotonic span), not monotonic alone. A forward wall-clock step still
   shortens or skips a cooldown, as before.
9. `Effect.retry` was replaced by a hand-written loop over `Schedule.toStep`. Same schedule and same
   `isRetryable` test; defects and interrupts are not retried, as before.

## Windows hand test

1. Clock skew. With T3 Connect linked, turn off automatic time, set the clock 5 min ahead, restart
   T3 Code. Expect the warning above in the server log, `t3 connect status` NOT saying revoked, and,
   after setting the clock back, recovery within about 5 min without a restart. This also confirms
   that the live relay's 401 carries `Date` (if the log line never appears and the link shows
   revoked, it does not).
2. Wake after a long sleep with the network slow to return. Expect `T3 Connect managed tunnel
   recovered` shortly after cloudflared logs `Unauthorized: Tunnel not found`, not 2-5 min later.
3. Unlink the environment from the app, then restart the host: it must still report the link as
   revoked at once (clock correct).
