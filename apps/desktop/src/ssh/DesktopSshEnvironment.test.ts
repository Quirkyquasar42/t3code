import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DesktopSshPasswordPromptCancelledType,
  parseSshAuthCancelled,
  parseSshConnectFailure,
} from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import { ensureSshEnvironment } from "../ipc/methods/sshEnvironment.ts";
import * as DesktopSshEnvironment from "./DesktopSshEnvironment.ts";
import * as DesktopSshPasswordPrompts from "./DesktopSshPasswordPrompts.ts";

const target = { alias: "mesh-host", hostname: "10.88.99.2", username: "devuser", port: null };
const PUBLIC_KEY_REJECTED = "devuser@10.88.99.2: Permission denied (publickey).";

const exited = (code: number, output: { readonly stdout?: string; readonly stderr?: string }) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(code) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(new TextEncoder().encode(output.stdout ?? "")),
    stderr: Stream.make(new TextEncoder().encode(output.stderr ?? "")),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

/** The real SSH environment service over an `ssh` that fails and a `warp-cli` that answers. */
function setup(input: {
  readonly sshStderr: string;
  readonly warpStatus?: string;
  readonly promptFailure?: DesktopSshPasswordPrompts.DesktopSshPasswordPromptRequestError;
}) {
  let warpCliRuns = 0;
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const { command: executable, args } = command as ChildProcess.StandardCommand;
      if (executable === "warp-cli") {
        warpCliRuns += 1;
        return exited(0, { stdout: input.warpStatus ?? "" });
      }
      return args.includes("-G")
        ? exited(0, {})
        : exited(255, { stderr: `${input.sshStderr}\r\n` });
    }),
  );
  const { promptFailure } = input;
  const layer = DesktopSshEnvironment.layer({
    resolveCliRunner: Effect.succeed({ archiveVersion: "0.1.17" }),
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(DesktopSshPasswordPrompts.DesktopSshPasswordPrompts, {
          request: () =>
            promptFailure === undefined ? Effect.succeed("wrong") : Effect.fail(promptFailure),
          resolve: () => Effect.void,
        }),
        Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, {
          ...ElectronPowerMonitor.make,
          onSimpleEvent: () => Effect.void,
        }),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.never),
        ),
        Layer.succeed(HostProcess.Platform, "linux"),
        NetService.layer,
        NodeCrypto.layer,
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    ),
  );
  return { layer, warpCliRuns: () => warpCliRuns };
}

describe("DesktopSshEnvironment", () => {
  it.effect("says this device refused the connection while its mesh client reconnects", () => {
    const text = "ssh: connect to host 10.88.99.2 port 22: Permission denied";
    const { layer, warpCliRuns } = setup({
      sshStderr: text,
      warpStatus: "Status update: Connecting\r\n",
    });
    return Effect.gen(function* () {
      const ssh = yield* DesktopSshEnvironment.DesktopSshEnvironment;
      // One laptop waking takes every environment down together.
      const errors = yield* Effect.forEach(
        ["mesh-host", "vm-devuser", "vm01"],
        (alias) => Effect.flip(ssh.ensureEnvironment({ ...target, alias })),
        { concurrency: "unbounded" },
      );
      assert.lengthOf(errors, 3);
      for (const error of errors) {
        assert.equal(
          error.message,
          `[ssh_connect:blocked-on-device] [cloudflare_one:not-connected] ${text}`,
        );
        // Electron rejects the renderer's call with the error's own string.
        assert.deepEqual(
          parseSshConnectFailure(
            `Error invoking remote method 'desktop:ensure-ssh-environment': ${String(error)}`,
          ),
          {
            failure: { kind: "blocked-on-device", cloudflareOne: "not-connected" },
            message: text,
          },
        );
      }
      assert.equal(warpCliRuns(), 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    {
      name: "marks a dropped session",
      sshStderr: "client_loop: send disconnect: Connection reset",
      message: "[ssh_connect:dropped] client_loop: send disconnect: Connection reset",
    },
    {
      name: "passes a login failure through",
      sshStderr: PUBLIC_KEY_REJECTED,
      message: PUBLIC_KEY_REJECTED,
    },
  ])("$name without asking the mesh client", ({ sshStderr, message }) => {
    const { layer, warpCliRuns } = setup({ sshStderr, warpStatus: "Status update: Connected\n" });
    return Effect.gen(function* () {
      const ssh = yield* DesktopSshEnvironment.DesktopSshEnvironment;
      const error = yield* Effect.flip(ssh.ensureEnvironment(target));
      assert.equal(error.message, message);
      assert.equal(warpCliRuns(), 0);
    }).pipe(Effect.provide(layer));
  });

  const prompt = { requestId: "prompt-1", destination: "mesh-host" };
  it.effect.each([
    { cause: new DesktopSshPasswordPrompts.DesktopSshPromptCancelledError(prompt), reason: "user" },
    {
      cause: new DesktopSshPasswordPrompts.DesktopSshPromptWindowClosedError(prompt),
      reason: "user",
    },
    {
      cause: new DesktopSshPasswordPrompts.DesktopSshPromptServiceStoppedError(prompt),
      reason: "user",
    },
    {
      cause: new DesktopSshPasswordPrompts.DesktopSshPromptTimedOutError(prompt),
      reason: "timeout",
    },
  ] as const)("tells the client that $cause._tag ended the prompt", ({ cause, reason }) =>
    Effect.gen(function* () {
      const result = (yield* ensureSshEnvironment.handler({ target })) as {
        readonly type: string;
        readonly message: string;
      };
      assert.equal(result.type, DesktopSshPasswordPromptCancelledType);
      assert.deepEqual(parseSshAuthCancelled(result.message), { reason, message: cause.message });
    }).pipe(Effect.provide(setup({ sshStderr: PUBLIC_KEY_REJECTED, promptFailure: cause }).layer)),
  );
});
