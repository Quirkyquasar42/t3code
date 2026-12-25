import { assert, describe, it } from "@effect/vitest";

import { classifySshConnectFailure } from "./connectFailure.ts";
import { SshCommandError } from "./errors.ts";

const sshError = (stderr: string, exitCode: number | null = 255) =>
  new SshCommandError({ command: ["ssh"], exitCode, stderr, message: stderr.trim() });

const MESH = { host: "10.88.99.2", port: 22 };
const UNNAMED = { host: null, port: null };

describe("classifySshConnectFailure", () => {
  it.each([
    [
      "ssh: connect to host 10.88.99.2 port 22: Permission denied\r\n",
      { kind: "blocked-on-device", ...MESH },
    ],
    // Through a jump host, the hop that failed is named first and the target only loses its pipe.
    [
      "ssh: connect to host 10.88.99.5 port 2222: Permission denied\r\nkex_exchange_identification: Connection closed by remote host\r\nConnection closed by UNKNOWN port 65535\r\n",
      { kind: "blocked-on-device", host: "10.88.99.5", port: 2222 },
    ],
    [
      "ssh: connect to host 10.88.99.2 port 22: Connection timed out\r\n",
      { kind: "timeout", ...MESH },
    ],
    [
      "Connection timed out during banner exchange\r\nConnection to 10.88.99.2 port 22 timed out\r\n",
      { kind: "timeout", ...UNNAMED },
    ],
    [
      "ssh: connect to host 10.88.99.2 port 22: Connection refused\r\n",
      { kind: "refused", ...MESH },
    ],
    [
      "ssh: connect to host 10.88.99.2 port 22: Network is unreachable\n",
      { kind: "unreachable", ...MESH },
    ],
    [
      "ssh: connect to host 10.88.99.2 port 22: Unknown error\r\n",
      { kind: "unreachable", ...MESH },
    ],
    [
      "ssh: connect to host 10.88.99.2 port 22: Connection aborted\r\n",
      { kind: "unreachable", ...MESH },
    ],
    [
      "ssh: Could not resolve hostname vm-linux.mshome.net: No such host is known. \r\n",
      { kind: "dns", host: "vm-linux.mshome.net", port: null },
    ],
    ["client_loop: send disconnect: Connection reset\r\n", { kind: "dropped", ...UNNAMED }],
    [
      "ssh_dispatch_run_fatal: Connection to 10.88.99.2 port 22: Connection aborted\r\n",
      { kind: "dropped", ...UNNAMED },
    ],
    ["Timeout, server 10.88.99.2 not responding.\r\n", { kind: "dropped", ...UNNAMED }],
    ["Connection to 10.88.99.2 closed by remote host.\r\n", { kind: "dropped", ...UNNAMED }],
  ] as const)("classifies %j", (stderr, expected) => {
    assert.deepEqual(classifySshConnectFailure(sshError(stderr)), expected);
  });

  it.each([
    ["a rejected key", "devuser@10.88.99.2: Permission denied (publickey).\r\n", 255],
    [
      "a rejected key whose connection the host then closed",
      "devuser@10.88.99.2: Permission denied (publickey,password).\r\nConnection closed by remote host\r\n",
      255,
    ],
    [
      "an unknown host key on a jump host",
      "Host key verification failed.\r\nkex_exchange_identification: Connection closed by remote host\r\n",
      255,
    ],
    [
      "a remote script that quotes another ssh",
      "server.log:\nssh: connect to host github.com port 22: Connection timed out\n",
      1,
    ],
    ["an ssh that never exited", "client_loop: send disconnect: Connection reset\r\n", null],
  ])("leaves %s alone", (_name, stderr, exitCode) => {
    assert.isNull(classifySshConnectFailure(sshError(stderr, exitCode)));
  });
});
