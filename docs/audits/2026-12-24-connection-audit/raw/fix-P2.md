# Fix chunk P2 (leftover handoffs). Not committed.

| Item                                                | Status            | Behaviour change in one line                                                                                                                                             |
| --------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| handoff-PKG 1 (`owner-elsewhere` missing on 0.1.17) | fixed             | The launch script trusts the helper's output only on exit 0, so an official 0.1.17 host whose server is still starting is waited for, not reported as "runs on USAGE..." |
| handoff-PKG 2                                       | information only  | none                                                                                                                                                                     |
| handoff-Gauth 1 (HTTP `replay`)                     | fixed, GET only   | A GET refused with `replay` is sent once more with a new proof and the same token; a second refusal is returned unchanged                                                |
| handoff-Gauth 2 (docs)                              | done              | "The clock is off" says T3 Code reconnects by itself                                                                                                                     |
| handoff-Gauth 3 (`diagnosis.ts` wording)            | skipped, optional | text is still correct                                                                                                                                                    |
| handoff-Db 1 (docs)                                 | done              | DNS/VPN step added                                                                                                                                                       |
| handoff-Da 1 (`CloudMintKeys.verify`)               | fixed, log only   | A correctly signed relay token outside its time window logs a warning about this machine's clock, at most every 10 minutes                                               |
| Catalogs                                            | consistent        | no catalog content changed by P2                                                                                                                                         |
| Formatting                                          | clean             | only P2's own three test files needed the formatter                                                                                                                      |

## Files

- `packages/ssh/src/tunnel.ts` (one line and a comment; no kill or lock path), `tunnel.test.ts`, `launcherTestHarness.ts`
- `packages/client-runtime/src/state/environmentHttpAuth.ts`, `stories/EnvironmentHttpAuth.story.ts`
- `apps/server/src/cloud/CloudMintKeys.ts`, `CloudMintKeys.test.ts`
- `docs/user/t3-connect-troubleshooting.md`

## Tests (`timeout 900`, `--maxWorkers 1`)

| Command                                                                                                    | Red                                                                                                                                    | Green                                                                             |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| packages/ssh: `vp test run --config ../../vite.config.ts --dir . src/tunnel.test.ts`                       | "waits for a starting server when the archive predates the owner-elsewhere helper": `runs on USAGE t3 __ssh-helper <subcommand>`       | 57 passed, 1 failed: the known IPv6 loopback test (no IPv6 here, in the baseline) |
| packages/client-runtime: `vp test run stories/EnvironmentHttpAuth.story.ts stories/Authorization.story.ts` | "repeats a safe request once with a new proof...": failed with the EnvironmentAuthInvalidError (1 failed, 12 passed in the first file) | 33 passed                                                                         |
| apps/server: `vp test run src/cloud/CloudMintKeys.test.ts`                                                 | "names this machine's clock...": expected 1 log, got 0                                                                                 | 9 passed                                                                          |

`effect-tsgo vp check` on the seven source and test files: pass (format, lint, types).
The archive is a stub that prints help and exits 1, as PKG saw from HEAD's CLI. The real 0.1.17 archive was not run.

## For a reviewer

1. **POST on a direct connection still fails on one `replay`.** The host may already have acted on the first copy (for example, created a pairing link). The brief said "retry once"; the handoff limited it to requests safe to repeat, and I followed the handoff.
2. A T3 Connect GET with `replay` now keeps its token (before: a new token was minted through the relay). T3 Connect POSTs are unchanged: they still retry once with a new token.
3. The clock warning is worded "may be wrong": a genuine relay request delivered very late gives the same result. It logs the claim code and token type only, never the token; claims are checked after the signature, so a forged token cannot trigger it. HTTP answers are unchanged.

## Catalogs

`gt generate` in web, mobile (also covers mobile-nitro) and desktop: "Translation files are up to date" in all three. All 11 locale files per app were compared:

| App            | HEAD keys | Before P2 | After P2 | Lost | Duplicate | Differs from en.json | New but still English |
| -------------- | --------- | --------- | -------- | ---- | --------- | -------------------- | --------------------- |
| web            | 11759     | 11768     | 11768    | 0    | 0         | 0                    | 0                     |
| mobile + nitro | 7125      | 7136      | 7136     | 0    | 0         | 0                    | 0                     |
| desktop        | 177       | 177       | 177      | 0    | 0         | 0                    | 0                     |

`node scripts/i18n-check.ts`: "i18n catalogs match the source in apps/web, apps/mobile, apps/desktop."
**Must be rerun after S and P1 finish**, since both can still add or remove strings. Generate, check, then count with `/home/claude/audit/m2-scripts/p2count.py`.

## Formatting

`vp fmt --check` on 135 changed or new files: clean. Excluded: S's four files, and P1's two.

## Open

- handoff-Dlow: resumable updater downloads (out of scope).
- handoff-G4 alternative (`g4-alt/retained-ids.patch`): not applied (out of scope).
- handoff-Da 3: relay-side error for clock skew, needs a relay deploy.
- handoff-Db 2: 30 min cloudflared restart wait while awake but offline, needs an owner decision.
- G5 (`clock.ts`, `rpc/session.ts`): still open.
- handoff-M2 section 1 (S) and handoff-M3 (P1): with their owners.
- Windows hand test: connect to a 0.1.17 host while its server is starting; it must wait and connect, with no "runs on USAGE" message.
