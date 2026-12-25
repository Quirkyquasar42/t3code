import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";
import {
  formatDesktopSshConnectionError,
  isServerNetworkAccessible,
  resolveLocalVersionStatusLabel,
} from "./ConnectionsSettings.logic";

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("formatDesktopSshConnectionError", () => {
  const IPC = "Error invoking remote method 'desktop:ensure-ssh-environment': ";
  it.each([
    [
      `${IPC}DesktopSshConnectError: [ssh_connect:blocked-on-device] [cloudflare_one:not-connected] ssh: connect to host 10.88.99.2 port 22: Permission denied`,
      "ssh: connect to host 10.88.99.2 port 22: Permission denied",
    ],
    [
      `${IPC}DesktopSshConnectError: [ssh_connect:timeout] ssh: connect to host devbox port 22: Connection timed out`,
      "ssh: connect to host devbox port 22: Connection timed out",
    ],
    [
      "[ssh_auth_cancelled:timeout] SSH authentication timed out for devbox.",
      "SSH authentication timed out for devbox.",
    ],
    [
      "[ssh_auth_cancelled:user] SSH authentication cancelled for devbox.",
      "SSH authentication cancelled for devbox.",
    ],
    [`${IPC}SshCommandError: Host key verification failed.`, "Host key verification failed."],
    ["  ", "Failed to connect SSH host."],
  ])("shows %s as %s", (message, expected) => {
    expect(formatDesktopSshConnectionError(new Error(message))).toBe(expected);
  });

  it("keeps a marker that the host printed inside its own output", () => {
    expect(
      formatDesktopSshConnectionError(
        new Error(`${IPC}SshCommandError: motd: [ssh_connect:dns] scheduled maintenance`),
      ),
    ).toBe("motd: [ssh_connect:dns] scheduled maintenance");
  });
});

describe("resolveLocalVersionStatusLabel", () => {
  const baseState: DesktopUpdateState = {
    enabled: true,
    channel: "latest",
    status: "up-to-date",
    currentVersion: "0.1.16",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: "2026-12-17T00:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: false,
    releaseNotes: [],
    omittedReleaseCount: 0,
  };

  it.each([
    { errorContext: "check", availableVersion: null, expected: "Could not check for updates" },
    { errorContext: "download", availableVersion: null, expected: "Update failed" },
    { errorContext: "download", availableVersion: "0.1.17", expected: "Update 0.1.17 available" },
  ] as const)("labels a failed $errorContext with $availableVersion", (row) => {
    expect(
      resolveLocalVersionStatusLabel({
        ...baseState,
        status: "error",
        errorContext: row.errorContext,
        availableVersion: row.availableVersion,
        canRetry: row.availableVersion !== null,
      }),
    ).toBe(row.expected);
  });
});
