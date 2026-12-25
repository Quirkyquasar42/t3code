# handoff-M2: changes M2 needs in files it does not own

Checked against the working tree at 22:46 (S's edits to `supervisor.ts` and `ConnectionLifecycle.story.ts` were already in it).
Line numbers move; match on the text. Patch file: `/home/claude/audit/m2-scripts/supervisor-backoff.patch` (same content as section 1).

## 1. `packages/client-runtime/src/connection/supervisor.ts` (owner: S). Apply after S finishes.

Why: a connect this device refused (`device_blocked`, `mesh_disconnected`) fails in under 100 ms and sends nothing
off the device, but the ladder still climbs to 300 s. Cloudflare's `persistent_tunnel_device` keeps the adapter in
place, so no network-change signal may come when the mesh is back. The ceiling for these two causes becomes 30 s
(mesh-design.md 4.5). Everything else keeps 300 s.

The coordinator's brief names only `mesh_disconnected`; the design names both causes, and `device_blocked` is what
the incident produces whenever `warp-cli` is missing or reports Connected while its firewall is still being set up.
To cap `mesh_disconnected` only, drop the `|| error.failureCause === "device_blocked"` line and change the first
test call to expect what it does today.

### 1a. `retryDelayMs` (currently ~L240)

Before:

```ts
function retryDelayMs(failureCount: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}
```

After:

```ts
// A connect this device refused costs one local call and puts nothing on the network, and a VPN
// client that keeps its adapter between connections raises no network change when it is back.
const LOCAL_REFUSAL_RETRY_MAX_DELAY_MS = 30_000;

function retryDelayMs(
  failureCount: number,
  random: number,
  maxDelayMs = RETRY_MAX_DELAY_MS,
): number {
  const ceiling = Math.min(maxDelayMs, RETRY_BASE_DELAY_MS * 2 ** (failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}
```

### 1b. The last branch of `const delayMs = ...` in the retry loop (currently ~L1930)

Before:

```ts
            : retryDelayMs(retryAfterWake ? 0 : backoffFailures - 1, yield* Random.next);
```

After:

```ts
            : retryDelayMs(
                retryAfterWake ? 0 : backoffFailures - 1,
                yield* Random.next,
                error.failureCause === "mesh_disconnected" ||
                  error.failureCause === "device_blocked"
                  ? LOCAL_REFUSAL_RETRY_MAX_DELAY_MS
                  : RETRY_MAX_DELAY_MS,
              );
```

The `approval-pending` branch above it and the two other `RETRY_MAX_DELAY_MS` uses (~L558, ~L2038) stay as they are.

### 1c. Story test, in `packages/client-runtime/stories/ConnectionLifecycle.story.ts`, next to "polls approval-pending at a fixed 4s cadence without advancing backoff"

New imports (the file already imports `Clock`, `Effect`, `Story`, `describe/expect/it`):

```ts
import { formatSshConnectFailure } from "@t3tools/contracts/ipc";
import * as TestClock from "effect/testing/TestClock";

import {
  BearerConnectionCredential,
  SshConnectionProfile,
  SshConnectionRegistration,
} from "../src/connection/catalog.ts";
import { SshConnectionTarget } from "../src/connection/model.ts";
import { sshPreparationFailure } from "../src/connection/sshFailure.ts";
```

Test:

```ts
it.effect("holds retries of a connect this device refused to a 30s ceiling", () => {
  const SSH_TEXT = "ssh: connect to host 10.88.99.2 port 22: Permission denied";
  // Each failing SSH environment retries eight times; the delays are what the user waits.
  const retryDelays = (name: string, message: string) => {
    const host = Story.Host.define(`env-ssh-${name}`, {
      label: "meshhost-linux",
      httpBaseUrl: `https://ssh-${name}.example.test`,
    });
    const profile = new SshConnectionProfile({
      connectionId: `ssh-${name}`,
      environmentId: host.environmentId,
      label: "meshhost-linux",
      target: { alias: "mesh-host", hostname: "10.88.99.2", username: "devuser", port: 22 },
    });
    const delays: Array<number> = [];
    const steps = [
      Story.do(`register SSH environment whose setup fails (${name})`, (state) => {
        state.platform.ssh.setPrepareHandler(() => Effect.fail(sshPreparationFailure(message)));
        return state.registry().register(
          new SshConnectionRegistration({
            target: new SshConnectionTarget({
              environmentId: host.environmentId,
              connectionId: profile.connectionId,
              label: profile.label,
            }),
            profile,
            credential: new BearerConnectionCredential({ token: "ssh-token" }),
          }),
        );
      }),
      Story.do(`collect eight retry delays (${name})`, (state) =>
        Effect.gen(function* () {
          for (let attempt = 1; attempt <= 8; attempt += 1) {
            const current = yield* state.awaitState(
              host.environmentId,
              (next) => next.phase === "backoff" && next.attempt === attempt,
              `backoff ${attempt}`,
            );
            const delay = current.retryAt! - (yield* Clock.currentTimeMillis);
            delays.push(delay);
            yield* TestClock.adjust(delay);
          }
        }),
      ),
    ];
    return { host, delays, steps };
  };
  const refused = retryDelays(
    "refused",
    formatSshConnectFailure(
      { kind: "blocked-on-device", cloudflareOne: "not-connected" },
      SSH_TEXT,
    ),
  );
  const unreachable = retryDelays(
    "unreachable",
    formatSshConnectFailure(
      { kind: "unreachable" },
      "ssh: connect to host 10.88.99.2 port 22: No route to host",
    ),
  );

  return Story.make({
    name: "local-refusal-retry-ceiling",
    hosts: [refused.host, unreachable.host],
  })(
    ...refused.steps,
    Story.do("a refused connect never waits longer than 30s", () => {
      expect(refused.delays).toHaveLength(8);
      expect(Math.max(...refused.delays)).toBeLessThanOrEqual(30_000);
      // Held at the ceiling, not reset: the ladder still climbed to it.
      expect(refused.delays.at(-1)).toBeGreaterThanOrEqual(15_000);
    }),
    ...unreachable.steps,
    Story.do("any other network failure keeps the full ladder", () => {
      expect(unreachable.delays.at(-1)).toBeGreaterThan(30_000);
    }),
  );
});
```

The second half is the control: an `unreachable` failure with no Cloudflare status has reason `network` and no cause.

### How this was checked (nothing of S's was edited)

I ran this test from a scratch story file, once against the tree's `supervisor.ts` and once against a patched copy
(`supervisor.m2scratch.ts`, swapped in with `vi.mock`). Both scratch files are deleted.

- Red, unpatched: `AssertionError: expected 256000 to be less than or equal to 30000` (1 failed).
- Green, patched copy: 1 passed.
- `effect-tsgo vp check` on the patched copy and the test: format pass; the only two lint errors came from the
  scratch method itself (`vi.mock` is banned in tests; the copy's file name changes the service key). Neither applies
  once the patch is in `supervisor.ts` and the test is in the story file.
- Not checked: the patch against whatever S changes after 22:46. Rerun
  `cd packages/client-runtime && timeout 900 vp test run stories/ConnectionLifecycle.story.ts --maxWorkers 1`.

## 2. `packages/client-runtime/src/connection/errors.ts` (owner: Gauth)

Nothing needed.

## 3. For the M4 glue fixer (`apps/web/src/connection/platform.ts`), not a file of mine

`sshPreparationFailure` is exported from `@t3tools/client-runtime/connection`. In `sshPreparationError`, return
`sshPreparationFailure(message)` for everything that is not a cancel. It already carries the string
`Could not prepare the SSH environment: {message}` with the same key as the one in `platform.ts`, so the web catalog
keeps its translation when the web copy of the string is removed. Until that call exists and M3 writes the marker,
nothing in a running app produces `mesh_disconnected` or `device_blocked`.

## 4. Catalogs: one more pass is needed after the last fixer

`gt generate` reads the whole working tree. While I worked, another fixer's `packages/client-runtime/src/unconfirmedSideChatFork.ts`
gained and then lost two strings ("Message may not have been sent" is already in web; "This message was already sent.
Send it again to send it twice." is new). At 22:51 the second is in no catalog; the first is in the mobile catalogs
(key `2fc7da2ccaeffac9`, now used from `apps/mobile-nitro/src/features/thread/Composer.tsx`), translated with the web
catalog's values. It was written in the same second as my last catalog write and not by a step I can account for,
so **two agents may be writing `apps/*/src/i18n/translations` at once**: give the catalogs to one owner for the final
pass. After all fixers finish:

```sh
cd apps/web && node node_modules/gt/bin/main.js generate && cd ../mobile && node node_modules/gt/bin/main.js generate
cd ../.. && python3 /home/claude/audit/m2-scripts/translate.py      # re-applies M2's translations; safe to rerun
vp fmt apps/web/src/i18n/translations apps/mobile/src/i18n/translations   # generate writes expanded arrays
node scripts/i18n-check.ts
```

`translate.py` also holds translations for that second string in all ten languages and copies the first one from the
web catalog to mobile, if the strings are back. Any other new key will sit in the ten locale files as English.
