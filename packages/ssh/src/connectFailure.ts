import type { DesktopSshConnectFailureKind } from "@t3tools/contracts/ipc";

import { isSshAuthFailure } from "./auth.ts";
import type { SshCommandError } from "./errors.ts";

/** ssh's exit code for its own errors; any other code comes from the remote command. */
const SSH_OWN_ERROR_EXIT_CODE = 255;

export interface SshConnectFailure {
  readonly kind: DesktopSshConnectFailureKind;
  /** Where the connection failed, which may be a jump host. Null when ssh does not say. */
  readonly host: string | null;
  readonly port: number | null;
}

const connectFailureKind = (reason: string): DesktopSshConnectFailureKind => {
  // Windows reports a connect() that a VPN client or firewall refused locally as WSAEACCES.
  if (/^(?:Permission denied|Operation not permitted)/u.test(reason)) return "blocked-on-device";
  if (/^(?:Connection|Operation) timed out/u.test(reason)) return "timeout";
  if (reason.startsWith("Connection refused")) return "refused";
  return "unreachable";
};

/** Why ssh could not reach a host, or lost it; null for logins, host keys and remote commands. */
export function classifySshConnectFailure(error: SshCommandError): SshConnectFailure | null {
  if (error.exitCode !== SSH_OWN_ERROR_EXIT_CODE) return null;
  const { stderr } = error;

  const connect = /connect to host (\S+) port (\d+): ([^\r\n]*)/u.exec(stderr);
  if (connect !== null) {
    const [, host = "", port, reason = ""] = connect;
    return { kind: connectFailureKind(reason), host, port: Number(port) };
  }
  const lookup = /Could not resolve hostname ([^\s:]+)/u.exec(stderr);
  if (lookup !== null) return { kind: "dns", host: lookup[1] ?? null, port: null };

  // A jump host that rejects the login or its key also closes the connection to the target.
  if (isSshAuthFailure(error) || stderr.includes("Host key verification failed")) return null;

  if (/Connection timed out during banner exchange/u.test(stderr)) {
    return { kind: "timeout", host: null, port: null };
  }
  if (
    /client_loop: send disconnect|ssh_dispatch_run_fatal: Connection to|Connection reset by|closed by remote host|Timeout, server \S+ not responding/u.test(
      stderr,
    )
  ) {
    return { kind: "dropped", host: null, port: null };
  }
  return null;
}
