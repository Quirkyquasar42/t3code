import { formatSshConnectFailure, type DesktopSshConnectFailure } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "@effect/vitest";

import { presentConnectionDiagnosis } from "./diagnosis.ts";
import { AVAILABLE_CONNECTION_STATE } from "./model.ts";
import { sshPreparationFailure } from "./sshFailure.ts";

const SSH_TEXT = "ssh: connect to host 10.88.99.2 port 22: Permission denied";
// What the renderer receives: Electron prefixes the channel and the error's tag.
const overIpc = (message: string) =>
  `Error invoking remote method 'desktop:ensure-ssh-environment': DesktopSshConnectError: ${message}`;
const marked = (failure: DesktopSshConnectFailure, text = SSH_TEXT) =>
  sshPreparationFailure(overIpc(formatSshConnectFailure(failure, text)));

describe("sshPreparationFailure", () => {
  it("reads the incident's refusal as this device's mesh client being down", () => {
    const failure = sshPreparationFailure(
      "Error invoking remote method 'desktop:ensure-ssh-environment': DesktopSshConnectError: [ssh_connect:blocked-on-device] [cloudflare_one:not-connected] ssh: connect to host 10.88.99.2 port 22: Permission denied",
    );
    expect(failure).toMatchObject({
      _tag: "ConnectionTransientError",
      reason: "network",
      hop: "device",
      via: "direct",
      failureCause: "mesh_disconnected",
      detail:
        "Could not prepare the SSH environment: ssh: connect to host 10.88.99.2 port 22: Permission denied",
    });
    expect(
      presentConnectionDiagnosis({
        hostLabel: "meshhost-linux",
        state: {
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          network: "online",
          phase: "backoff",
          attempt: 2,
          lastFailure: failure,
        },
        via: "direct",
      })?.headline,
    ).toBe("Cloudflare One Client on this device is not connected");
  });

  it.each([
    ["blocked-on-device", "not-connected", "network", "device", "mesh_disconnected"],
    ["blocked-on-device", "connected", "network", "device", "device_blocked"],
    ["blocked-on-device", undefined, "network", "device", "device_blocked"],
    ["unreachable", "not-connected", "network", "device", "mesh_disconnected"],
    ["timeout", "not-connected", "timeout", "device", "mesh_disconnected"],
    ["unreachable", "connected", "network", undefined, undefined],
    ["unreachable", undefined, "network", undefined, undefined],
    ["dns", undefined, "network", undefined, undefined],
    ["timeout", "connected", "timeout", undefined, undefined],
    ["timeout", undefined, "timeout", undefined, undefined],
    ["dropped", undefined, "transport", undefined, undefined],
    ["dropped", "not-connected", "transport", undefined, undefined],
    ["refused", undefined, "remote-unavailable", undefined, undefined],
    ["refused", "not-connected", "remote-unavailable", undefined, undefined],
  ] as const)("%s with the mesh client %s is %s", (kind, cloudflareOne, reason, hop, cause) => {
    const failure = marked(cloudflareOne === undefined ? { kind } : { kind, cloudflareOne });
    expect(failure.reason).toBe(reason);
    expect(failure.hop).toBe(hop);
    expect(failure.failureCause).toBe(cause);
    expect(failure.via).toBe("direct");
    expect(failure.detail).toBe(`Could not prepare the SSH environment: ${SSH_TEXT}`);
  });

  it("keeps an unmarked failure as before, minus the IPC prefixes", () => {
    const failure = sshPreparationFailure(
      overIpc("devuser@10.88.99.2: Permission denied (publickey)."),
    );
    expect(failure).toMatchObject({ reason: "remote-unavailable", via: "direct" });
    expect(failure.hop).toBeUndefined();
    expect(failure.failureCause).toBeUndefined();
    expect(failure.detail).toBe(
      "Could not prepare the SSH environment: devuser@10.88.99.2: Permission denied (publickey).",
    );
    // A marker inside remote output is not ours.
    expect(
      sshPreparationFailure(`remote log: ${formatSshConnectFailure({ kind: "dropped" }, "x")}`)
        .reason,
    ).toBe("remote-unavailable");
  });
});
