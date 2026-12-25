# Fix chunk Gauth (G2, G3, F5, F9; G5 skipped)

Not committed. Files changed (all under `packages/client-runtime/`):

- `src/connection/errors.ts`, `src/connection/errors.test.ts`
- `src/authorization/service.ts`, `stories/Authorization.story.ts` (the existing test file for this service)
- `src/relay/managedRelayState.ts`, `src/relay/managedRelayState.test.ts`

| Finding | Status  | Behaviour change in one line                                                                                                                                                                                    |
| ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G2      | fixed   | A `time_window` refusal from the host or the relay is now a `ConnectionTransientError` (`failureCause: clock_skew`, same text), so the supervisor uses its normal backoff (max 300 s) instead of parking        |
| G3      | fixed   | One `replay` refusal is retried once, at once, with a new proof: ws ticket (relay token and direct), direct token renewal, relay `/connect` including its own token mint. A second refusal is blocked as before |
| F5      | fixed   | Renewal re-reads the clock at least every 60 s, corrects for a backward step, and no longer gives up for good after a forward one                                                                               |
| F9      | fixed   | A pending Clerk read with a negative age is not joined; a fresh read starts                                                                                                                                     |
| G5      | skipped | Display only, needs `clock.ts` + `rpc/session.ts` (not mine), more than one line                                                                                                                                |

## Details worth knowing

- **F5, the suggested fix alone was not enough.** Sleeping in slices against the wall clock makes a backward step during the wait worse: the old single timer at least fired on time. Also, when it did fire, `getDpopToken` handed back the cached token (it still looked valid), so nothing was renewed. The loop now compares wall and monotonic clocks, moves the expiry by a backward step, and in that case passes the stored token as rejected so a real renewal happens.
- **G2 side effect handled:** with retries on, each retry would have evicted the cached T3 Connect token and minted another through the relay. A `time_window` refusal now keeps the token.
- **G3, not covered on purpose:** the bootstrap exchange at the host's `/oauth/token`. HEAD's server does not record that proof, so it cannot answer `replay` there; a resent copy fails because the one-time credential is spent, and a new proof would not help.
- No token, proof or key is logged. No server code changed, so nothing refused today is accepted.

## Tests

From `packages/client-runtime`:
`timeout 900 vp test run stories/Authorization.story.ts src/connection/errors.test.ts src/relay/managedRelayState.test.ts --maxWorkers 1`

Red (final tests, the three source files at HEAD, in a scratch copy): `Tests 6 failed | 26 passed (32)`

- `retries through clock skew by itself and still blocks a revoked session`: expected 'blocked' to be 'backoff'
- `signs a new proof once when the host or relay reports a replayed one`: ConnectionBlockedError dpop_proof_rejected
- `renews on time after the clock steps back, for relay and direct sockets`: expected 0 to be 1 (no renewal)
- `renews within a minute of the clock jumping forward and keeps trying`: expected 0 to be 1
- `retries clock skew from the host and the relay...` (errors.test): got ConnectionBlockedError
- `starts a fresh Clerk token read when the clock stepped back...`: called 1 time, expected 2

Green: `Tests 32 passed (32)`.
Undoing single parts of the fix one at a time (relay replay retry, direct renewal replay retry, keep token on skew, forced renewal, expiry correction, no stop at expiry) made a story fail each time.
`keeps a revoked or expired session blocked when the proof also missed the time window` passed before and after; it is a guard, not a red test.

Wider run (`stories src/connection src/relay src/authorization src/rpc src/state`): 1009 passed, 6 failed. All 6 are `src/connection/routes.test.ts > routes on a VPN tunnel adapter`, the mesh fixer's tests, in progress at the time.
`effect-tsgo vp check packages/client-runtime`: pass (706 files).
`/home/claude/audit/repro-G/g.story.ts` G2 and G3 now fail, as they should: they assert the old behaviour.

## Behaviour changes a reviewer should challenge

1. **Skew no longer shows "blocked".** The UI says "Failed to connect. Reconnecting..." with the same clock hint, and it retries for as long as the skew lasts (up to 5 min apart). After the clock is corrected, reconnecting can take up to one backoff step; a wake or network change shortens it.
2. **Callers that give up on `blocked` now wait** during skew, as they do for a network failure (for example `awaitSession` in `operations/commands.ts`, up to its own timeout).
3. **Several routes:** if a direct route's host revoked this device AND the relay route fails on skew, the environment stays in backoff until the skew ends, because the driver ranks a transient error above a refusal. This already happens when the relay is down. With the skew gone it ends in blocked. A single route with a revoked session blocks as before (tested, single T3 Connect route).
4. **Replay retry:** is one immediate retry acceptable for a security-relevant refusal? It uses the same key and a new `jti`, and the host still judges it in full. A retried relay `/connect` can leave one unused bootstrap credential, as any lost reply does today.
5. **The renewal loop for T3 Connect sockets no longer ends at token expiry**; it ends when the socket's scope closes or on a blocked error. If a dead socket goes unnoticed it can try once a minute until then.
6. **A forward clock jump that makes the token look expired causes one early renewal** (one extra mint per jump), within a minute of the jump.
7. Forced renewal after a backward step removes the stored T3 Connect token before the new one arrives. It is within 60 s of its real expiry by then.
8. `isHostCredentialRefusal` lost its `clock_skew` exception: no blocked error carries that cause any more.

## Not checked / Windows hand test

- Real suspend/resume timer behaviour in Electron on Windows. Test with a T3 Connect environment: set the clock 10 min off, wait for "Reconnecting" with the clock hint, correct it, expect a reconnect without pressing Retry.
- A backward step that happened before this connection started (token cached earlier) cannot be seen by the loop. The host closes the socket and the reconnect renews, as today.
- None of this touches SSH environments (bearer tokens), so it does not address the incident itself.
