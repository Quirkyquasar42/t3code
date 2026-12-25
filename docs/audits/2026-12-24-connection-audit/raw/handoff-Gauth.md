# Handoff from Gauth (files I do not own)

1. **`packages/client-runtime/src/state/environmentHttpAuth.ts`, retry condition in `executeEnvironmentRequest` (G3 remainder).** On a direct DPoP connection an HTTP request refused with `dpopFailureReason === "replay"` fails outright. Retry it once with a new proof and WITHOUT setting `rejectedAccessToken` (the token is fine). Note: a replay means the host may already have handled the first copy, so limit this to requests that are safe to repeat. On T3 Connect connections the same refusal retries today but mints a new token for nothing. Only that request fails; the connection is not parked.
2. **`docs/user/t3-connect-troubleshooting.md`, "The clock is off".** It says "then retry". T3 Code now reconnects by itself after the clock is corrected (within about 5 minutes; Retry is faster).
3. **`packages/client-runtime/src/connection/diagnosis.ts`, `clock_skew` step text** ends in "then retry". Still correct, optional rewording only. It renders correctly for the new transient error because it goes by `hop` and `failureCause`.
4. **Supervisor (S):** nothing needed. The skew error has reason `remote-unavailable` / `relay-unavailable`, so it does not take the accelerated after-wake retry, which is limited to network/transport/timeout.
5. **G5** remains open (`clock.ts`, `rpc/session.ts`).
