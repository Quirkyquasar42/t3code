# fix-G4: unknown send outcome (status: fixed, one bounded residual case)

## Confirmed at HEAD

- **Web / desktop:** `useComposerSend` -> `startComposerTurn` -> `threadCommands.startTurn` -> `startThreadTurn` -> `resendAfterSocketLoss` (2 resends, same command id). After three lost sockets, 60 s without an answer, or the supervisor giving up (`available` / `blocked`), the failure reached the composer. It tested only `isAtomCommandInterrupted`, but these are `RpcClientError` or `EnvironmentRpcUnavailableError{outcomeUnknown}`. Result: "Message not sent", text back in the composer, and new command and message ids on the next send. The server's receipt check is by command id, so that starts a second run.
- **mobile-nitro, existing thread:** same bug. `Composer.performSend` -> `sendMessage` -> `startTurn`; it showed the raw error and restored the draft, with new ids each time.
- **mobile-nitro, new chat:** not affected. Its outbox keeps the entry and retries with the stored `commandId`.
- **mobile:** not affected. Every composer send goes through the durable outbox, which retries transport failures with the stored `commandId` (already asserted in `threadOutboxDelivery.permissions.test.ts`).

## Fix

1. `state/threadCommands.ts`: `startTurn` with `waitForSession` (set only by the web and nitro composers) stays pending until the server answers. It pins one command id and reruns the command with the outbox delay (1, 2, 4, 8 s). Each rerun resolves the current supervisor, so it survives a disconnect, a block or a route edit. It waits outside the thread's command queue between runs, so Stop still works.
   - A server refusal is returned as is.
   - A message that never left still fails after 15 s, as before.
   - Offline time is not limited. Unanswered sends stop after 5 rounds (up to 15 socket sends), because a frame that itself kills the socket must not loop for ever.
2. `operations/commands.ts`: a resend that could not leave (not connected, permission check failed) no longer hides that an earlier copy was lost.
3. `state/runtime.ts`: new `isAtomCommandUnanswered` (transport only). I did not use `isAtomCommandOutcomeUnknown`, which the finding suggested: it also returns true for some server refusals, which must keep today's wording.
4. Web and nitro composers: if the cap is reached, they say "Message may not have been sent". The web toast then no longer says "Copy the failed message to send it again". Definite failures keep their wording.

Behaviour change in one line: a message whose reply was lost stays shown as sent and settles after reconnect, instead of coming back as "not sent".

## Surface parity

| Surface                       | Before                                 | Now                                                     |
| ----------------------------- | -------------------------------------- | ------------------------------------------------------- |
| web                           | affected                               | fixed (shared hold + wording)                           |
| desktop                       | affected (same web code)               | fixed by the web change; not run in Electron            |
| mobile                        | not affected (durable outbox, same id) | no code change; catalogs only, because nitro reads them |
| mobile-nitro, existing thread | affected                               | fixed (shared hold + wording)                           |
| mobile-nitro, new chat        | not affected (outbox)                  | unchanged                                               |
| agents / MCP                  | server side, no client socket          | not applicable                                          |

## Files

- `packages/client-runtime/src/state/threadCommands.ts`, `threadCommands.test.ts`, `state/runtime.ts`
- `packages/client-runtime/src/operations/commands.ts`, `commands.test.ts`
- `apps/web/src/components/chat/useComposerSend.ts`, `apps/web/src/components/ChatView.browser.test.tsx`
- `apps/mobile-nitro/src/features/thread/Composer.tsx`
- `apps/mobile/src/i18n/translations/*.json` (11 files): one added line each, key `2fc7da2ccaeffac9`, at the top. Translations are copied from web's existing entry. No web catalog change. I did not run `i18n:generate` or `i18n:check`, because M2 was editing the same files.

Size, without tests and catalogs: 105 lines added, 41 removed.

## Tests (red, then green)

| Test                                                                                                                                         | Red                                                                                                                  | Green |
| -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----- |
| `commands.test.ts` "keeps a lost message's outcome unknown when its resend cannot leave"                                                     | expected true, got false                                                                                             | pass  |
| `threadCommands.test.ts` "a composer's message" (2 tests)                                                                                    | first: `pollUnsafe()` already settled with `RpcClientError: socket closed`; second: timed out waiting for the resend | pass  |
| `ChatView.browser.test.tsx` "a message the host never confirmed stays sent..." (red made by switching the hold off, then restoring the file) | 1 command sent, expected 2                                                                                           | pass  |

Runs, each with `--maxWorkers 1`:

- client-runtime: `vp test run src/operations src/state/threadCommands.test.ts src/state/resumeThread.test.ts src/state/runtime src/state/threads-sync.test.ts src/unconfirmedSideChatFork.test.ts`: 153 passed
- web: `vp test run src/components/ChatView.browser.test.tsx`: 38 passed
- mobile outbox (3 files): 40 passed. mobile-nitro `src/state`: 36 passed
- `effect-tsgo vp check` on the 8 changed source and test files: pass
- One-off, not kept: 5 unanswered sends in the real web app showed "Message may not have been sent", with the text back in the composer.

Browser tests need `PLAYWRIGHT_BROWSERS_PATH=/home/claude/audit/pw-g4` (a link from the expected build 1248 to the installed 1243). My first browser run hit the shared memory limit and the kernel killed at least one process. If another agent's run died without a reason around then, rerun it. Later runs used a guard that stops them below 1 GB free (`g4-alt/run_guarded.py`).

## Residual and not done

- **After the cap** (5 unanswered rounds) the text returns to the composer, labelled as unknown, and sending it then uses a new id, so a duplicate is still possible there. A prototype that reuses the ids for an unchanged draft is in `g4-alt/retained-ids.patch`. It adds about 190 lines, over the brief's limit, so it is not applied.
- **Reload while pending** loses the text if the message never arrived. This was already so during reconnect backoff; it now also applies while the environment is disconnected or blocked.
- **Not changed, still use new ids after a lost reply:** Resume (web, mobile, nitro), mobile "work locally", and nitro's MCP-app and Siri/shortcut sends. I did not check whether the server refuses a second Resume.
- **Not run:** the nitro composer has no render test, so its wording is type-checked only. Nothing was run on a device or in Electron.

## Hand test (Windows)

Send a message, cut the mesh within a second, and restore it after a minute. The message must stay in the timeline, the composer must stay empty, and exactly one run must start.
