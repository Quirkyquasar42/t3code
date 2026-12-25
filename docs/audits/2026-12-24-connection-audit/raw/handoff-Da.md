# Handoff from fixer Da (files outside my list; nothing here blocks my chunk)

## 1. D-9 inbound half: `apps/server/src/cloud/CloudMintKeys.ts` (no chunk owns it)

- `CloudMintKeys.verify` discards the `RelayJwtError` with `Effect.option`; the caller answers 401
  "Invalid cloud mint request." With a host clock off by more than ~60 s every mint/health request
  from the relay is refused and no server log names the clock.
- Wanted: when `RelayJwtError.diagnosticCode` is an `iat.*` or `exp.*` code, log a rate-limited
  warning that this machine's clock is probably wrong. Do not put the reason in the HTTP response
  and do not log the token.
- My part (outbound requests refused for skew) logs in `relayResponse.ts`; see fix-Da.md.

## 2. For Db (ManagedEndpointRuntime / ConnectReachability): information only

- `makeManagedTunnelRecovery` now wakes its relay-retry sleep when `request.nextRejection` fires
  (once per recovery). It relies on the current wiring in `offerRecovery`: a request's
  `nextRejection` completes on the first rejection offered after that request. Please keep that.
- D-4 note: a skewed clock no longer ends a recovery in a non-retryable 401, so that route into
  "no connector and nothing scheduled" is closed; the 403 / other 4xx routes are not.

## 3. Upstream / relay (`infra/relay/src/http/Api.ts`, not in any chunk)

- `verifyEnvironmentTunnelRecoveryProof` maps every proof failure to a bare Unauthorized, the same
  answer as a revoked credential. A distinct, retryable error for a time-window failure (as the
  link endpoint already has: `RelayEnvironmentLinkProofExpiredError`) would let hosts tell skew
  from revocation without the `Date` header. Needs a relay deploy, so not done in the fork.
