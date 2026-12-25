import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeReadCloudflareOneStatus, parseWarpCliStatus } from "./cloudflareOne.ts";
import * as HostProcess from "./HostProcess.ts";

const PROGRAM_FILES_WARP_CLI = "C:\\Program Files\\Cloudflare\\Cloudflare WARP\\warp-cli.exe";

const notFound = PlatformError.systemError({
  _tag: "NotFound",
  module: "ChildProcess",
  method: "spawn",
});

const handle = (stdout: Stream.Stream<Uint8Array>) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const prints = (stdout: string) =>
  Effect.succeed(handle(Stream.make(new TextEncoder().encode(stdout))));

function layerWarpCli(
  platform: NodeJS.Platform,
  spawn: (
    executable: string,
  ) => ReturnType<ChildProcessSpawner.ChildProcessSpawner["Service"]["spawn"]>,
) {
  const spawned: Array<string> = [];
  const layer = Layer.mergeAll(
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        const { command: executable, args } = command as ChildProcess.StandardCommand;
        spawned.push([executable, ...args].join(" "));
        return spawn(executable);
      }),
    ),
    Layer.succeed(HostProcess.Platform, platform),
    Layer.succeed(HostProcess.Environment, { ProgramFiles: "C:\\Program Files" }),
  );
  return { spawned, layer };
}

describe("cloudflareOne", () => {
  it.each([
    ["Status update: Connected\r\nNetwork: healthy\r\n", "connected"],
    ["Status update: Connecting\n", "not-connected"],
    ["Status update: Disconnected. Reason: Manual Disconnection\n", "not-connected"],
    ["Status update: Unable to connect. Reason: No Network\n", "not-connected"],
    ["", undefined],
    ["Connected\n", undefined],
  ])("reads %j", (stdout, expected) => {
    assert.equal(parseWarpCliStatus(stdout), expected);
  });

  it.effect("asks the client once for failures within five seconds of each other", () => {
    let status = "Connecting";
    const { spawned, layer } = layerWarpCli("linux", () =>
      Effect.suspend(() => prints(`Status update: ${status}\n`)),
    );
    return Effect.gen(function* () {
      const readStatus = yield* makeReadCloudflareOneStatus;
      const together = yield* Effect.all([readStatus, readStatus, readStatus], {
        concurrency: "unbounded",
      });
      status = "Connected";
      yield* TestClock.adjust(Duration.millis(4_999));
      assert.deepEqual([...together, yield* readStatus], Array(4).fill("not-connected"));
      assert.deepEqual(spawned, ["warp-cli status"]);

      yield* TestClock.adjust(Duration.millis(1));
      assert.equal(yield* readStatus, "connected");
      assert.lengthOf(spawned, 2);

      // The clock is often corrected right after a wake, which is when this runs.
      yield* TestClock.setTime(-Duration.toMillis("8 hours"));
      yield* TestClock.adjust(Duration.seconds(5));
      status = "Disconnected";
      assert.equal(yield* readStatus, "not-connected");
    }).pipe(Effect.provide(layer));
  });

  it.effect("finds the Windows client outside PATH", () => {
    const { spawned, layer } = layerWarpCli("win32", (executable) =>
      executable === PROGRAM_FILES_WARP_CLI
        ? prints("Status update: Connected\r\n")
        : Effect.fail(notFound),
    );
    return Effect.gen(function* () {
      const readStatus = yield* makeReadCloudflareOneStatus;
      assert.equal(yield* readStatus, "connected");
      assert.deepEqual(spawned, ["warp-cli.exe status", `${PROGRAM_FILES_WARP_CLI} status`]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    { name: "is not installed", spawn: () => Effect.fail(notFound) },
    { name: "cannot be spawned", spawn: () => Effect.die(new Error("spawn ENOTDIR")) },
  ])("reports nothing when the client $name", ({ spawn }) => {
    const { spawned, layer } = layerWarpCli("linux", spawn);
    return Effect.gen(function* () {
      const readStatus = yield* makeReadCloudflareOneStatus;
      assert.isUndefined(yield* readStatus);
      assert.isUndefined(yield* readStatus);
      assert.lengthOf(spawned, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("gives up on a client that does not answer", () =>
    Effect.gen(function* () {
      const spawnedOnce = yield* Deferred.make<void>();
      const { layer } = layerWarpCli("linux", () =>
        Deferred.succeed(spawnedOnce, undefined).pipe(Effect.as(handle(Stream.never))),
      );
      const readStatus = yield* makeReadCloudflareOneStatus;
      const status = yield* Effect.forkChild(readStatus.pipe(Effect.provide(layer)));
      yield* Deferred.await(spawnedOnce);
      yield* TestClock.adjust(Duration.millis(1_500));
      assert.isUndefined(yield* Fiber.join(status));
    }),
  );
});
