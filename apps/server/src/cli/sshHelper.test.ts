// oxlint-disable effecttsgo/node-builtin-import -- the probe under test speaks raw node:http, so the test serves a real truncated response.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Command from "effect/cli/Command";

import { keepsRunningServer, probe, sshHelperCommand } from "./sshHelper.ts";

const runtime = (fields: Record<string, unknown>) =>
  JSON.stringify({ version: 1, pid: 42, port: 3773, ...fields });

it("keeps a same-or-newer server and replaces an older or unidentified one", () => {
  assert.isTrue(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 42, "0.1.6"));
  assert.isTrue(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.6"),
  );
  assert.isFalse(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.7"),
  );
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.5" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 7, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({}), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "latest" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer("", 42, "0.1.6"));
});

it("treats a response cut off mid-body as not ready", async () => {
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(200);
    response.write("partial", () => response.socket?.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as NodeNet.AddressInfo;
    assert.strictEqual(await probe(port, 500), "not-ready");
  } finally {
    server.close();
  }
});

it.effect("wait-ready still probes when the host clock steps forward while it waits", () =>
  Effect.gen(function* () {
    let requests = 0;
    const server = yield* Effect.acquireRelease(
      Effect.callback<NodeHttp.Server>((resume) => {
        const listening = NodeHttp.createServer((_request, response) => {
          requests += 1;
          response.end("ok");
        }).listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
      }),
      (listening) => Effect.sync(() => listening.close()),
    );
    const previousExitCode = process.exitCode;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        process.exitCode = previousExitCode;
      }),
    );
    let now = 0;
    using _now = vi.spyOn(Date, "now").mockImplementation(() => (now += 28_800_000));
    const { port } = server.address() as NodeNet.AddressInfo;
    yield* Command.runWith(sshHelperCommand, { version: "1.2.3" })([
      "wait-ready",
      String(port),
      "5000",
      "500",
    ]);
    // Exit code 2 would tell the launcher that nothing listens on the port.
    assert.strictEqual(process.exitCode, previousExitCode);
    assert.strictEqual(requests, 1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
