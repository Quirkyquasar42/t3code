import type { DesktopCloudflareOneStatus } from "@t3tools/contracts/ipc";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "./HostProcess.ts";

/** Bounds the whole lookup: a caller waits for it before it reports its own failure. */
const WARP_CLI_TIMEOUT = Duration.millis(1_500);
/** Without it the spawner never escalates past SIGTERM; see `packages/tailscale`. */
const WARP_CLI_KILL_GRACE = Duration.millis(500);
const STATUS_TTL_NANOS = Duration.toNanosUnsafe(Duration.seconds(5));

/** Only `Connected` is documented, so every other status the client reports counts as down. */
export function parseWarpCliStatus(stdout: string): DesktopCloudflareOneStatus | undefined {
  const status = /^\s*Status update:\s*(\w+)/mu.exec(stdout)?.[1];
  if (status === undefined) return undefined;
  return status === "Connected" ? "connected" : "not-connected";
}

/** What `warp-cli status` prints, or null when this executable cannot be run. */
const runWarpCliStatus = Effect.fn("cloudflareOne.runWarpCliStatus")(
  function* (executable: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(executable, ["status"], {
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: WARP_CLI_KILL_GRACE,
      }),
    );
    const stdout = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
    yield* child.exitCode;
    return stdout;
  },
  Effect.scoped,
  Effect.orElseSucceed(() => null),
  // Node throws some spawn failures synchronously, such as a non-directory on PATH.
  Effect.catchDefect(() => Effect.succeed(null)),
);

const readStatus = Effect.gen(function* () {
  const windows = (yield* HostProcess.Platform) === "win32";
  let stdout = yield* runWarpCliStatus(windows ? "warp-cli.exe" : "warp-cli");
  const { ProgramFiles } = yield* HostProcess.Environment;
  if (stdout === null && windows && ProgramFiles) {
    stdout = yield* runWarpCliStatus(`${ProgramFiles}\\Cloudflare\\Cloudflare WARP\\warp-cli.exe`);
  }
  return stdout === null ? undefined : parseWarpCliStatus(stdout);
}).pipe(Effect.timeoutOption(WARP_CLI_TIMEOUT), Effect.map(Option.getOrUndefined));

/**
 * Makes a reader of this device's Cloudflare One Client status, undefined when the client is not
 * installed or does not answer. Callers share one `warp-cli status` for five seconds.
 */
export const makeReadCloudflareOneStatus = Effect.gen(function* () {
  const lock = yield* Semaphore.make(1);
  let last: {
    readonly at: bigint;
    readonly status: DesktopCloudflareOneStatus | undefined;
  } | null = null;
  return lock.withPermit(
    Effect.gen(function* () {
      // Monotonic, unlike `Effect.cachedWithTTL`: a clock set back after a wake would pin the status.
      const at = yield* Clock.monotonicTimeNanos;
      if (last !== null && at - last.at < STATUS_TTL_NANOS) return last.status;
      const status = yield* readStatus;
      last = { at, status };
      return status;
    }),
  );
});
