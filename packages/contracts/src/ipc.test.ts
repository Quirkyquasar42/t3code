import { describe, expect, it } from "vite-plus/test";

import {
  DESKTOP_SSH_CONNECT_FAILURE_KINDS,
  formatSshAuthCancelled,
  formatSshConnectFailure,
  parseSshAuthCancelled,
  parseSshConnectFailure,
} from "./ipc.ts";

const IPC_PREFIX = "Error invoking remote method 'desktop:ensure-ssh-environment': ";
const SSH_TEXT = "ssh: connect to host 10.88.99.2 port 22: Permission denied";

describe("SSH connect failure marker", () => {
  it("round-trips every kind and Cloudflare client state", () => {
    for (const kind of DESKTOP_SSH_CONNECT_FAILURE_KINDS) {
      for (const failure of [
        { kind },
        { kind, cloudflareOne: "connected" },
        { kind, cloudflareOne: "not-connected" },
      ] as const) {
        const message = `${SSH_TEXT}\nsecond line`;
        expect(parseSshConnectFailure(formatSshConnectFailure(failure, message))).toStrictEqual({
          failure,
          message,
        });
      }
    }
  });

  it("omits the Cloudflare marker when its state is unknown", () => {
    expect(formatSshConnectFailure({ kind: "timeout", cloudflareOne: undefined }, SSH_TEXT)).toBe(
      `[ssh_connect:timeout] ${SSH_TEXT}`,
    );
  });

  it("parses the message Electron rejects an IPC call with", () => {
    expect(
      parseSshConnectFailure(
        `${IPC_PREFIX}DesktopSshConnectError: [ssh_connect:blocked-on-device] [cloudflare_one:not-connected] ${SSH_TEXT}`,
      ),
    ).toStrictEqual({
      failure: { kind: "blocked-on-device", cloudflareOne: "not-connected" },
      message: SSH_TEXT,
    });
  });

  it("strips the prefixes from a message with no marker", () => {
    for (const prefix of ["", IPC_PREFIX, `${IPC_PREFIX}SshCommandError: `, "Error: "]) {
      expect(parseSshConnectFailure(`${prefix}${SSH_TEXT}`), prefix).toStrictEqual({
        failure: null,
        message: SSH_TEXT,
      });
    }
  });

  it("ignores a marker inside the text and an unknown kind", () => {
    for (const message of [
      `server.log: [ssh_connect:dropped] ${SSH_TEXT}`,
      `[ssh_connect:other] ${SSH_TEXT}`,
    ]) {
      expect(parseSshConnectFailure(message)).toStrictEqual({ failure: null, message });
    }
  });
});

describe("SSH authentication cancel marker", () => {
  it("round-trips both reasons, also through Electron IPC", () => {
    for (const reason of ["user", "timeout"] as const) {
      const message = "SSH authentication ended for devuser.";
      const formatted = formatSshAuthCancelled(reason, message);
      for (const prefix of ["", "Error: ", `${IPC_PREFIX}Error: `]) {
        expect(parseSshAuthCancelled(`${prefix}${formatted}`)).toStrictEqual({ reason, message });
      }
    }
  });

  it("does not take the word cancel, or a marker inside the text, for a cancelled prompt", () => {
    for (const message of [
      "SSH authentication cancelled for devuser.",
      "Remote launch failed: context canceled",
      `server.log: ${formatSshAuthCancelled("user", "SSH authentication cancelled.")}`,
      "[ssh_auth_cancelled:other] SSH authentication cancelled.",
    ]) {
      expect(parseSshAuthCancelled(`${IPC_PREFIX}SshCommandError: ${message}`)).toStrictEqual({
        reason: null,
        message,
      });
    }
  });
});
