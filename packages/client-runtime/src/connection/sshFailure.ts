import { parseSshConnectFailure, type DesktopSshConnectFailure } from "@t3tools/contracts/ipc";
import { msg } from "gt-i18n";

import { translatableDetail } from "../errors/translatable.ts";
import { ConnectionTransientError } from "./model.ts";

type Located = Pick<ConnectionTransientError, "reason" | "hop" | "failureCause">;

function locate(failure: DesktopSshConnectFailure | null): Located {
  if (failure === null) return { reason: "remote-unavailable" };
  const meshDown = failure.cloudflareOne === "not-connected";
  switch (failure.kind) {
    case "blocked-on-device":
      return {
        reason: "network",
        hop: "device",
        failureCause: meshDown ? "mesh_disconnected" : "device_blocked",
      };
    case "unreachable":
    case "timeout": {
      const reason = failure.kind === "timeout" ? "timeout" : "network";
      return meshDown ? { reason, hop: "device", failureCause: "mesh_disconnected" } : { reason };
    }
    case "dns":
      return { reason: "network" };
    case "dropped":
      return { reason: "transport" };
    // The host answered and nothing listens on its SSH port, so the path works.
    case "refused":
      return { reason: "remote-unavailable" };
  }
}

/**
 * The failure of an SSH environment's setup, from the text the desktop app reports. A path
 * failure is a network, timeout or transport reason, so it retries like any other route's.
 */
export function sshPreparationFailure(message: string): ConnectionTransientError {
  const parsed = parseSshConnectFailure(message);
  return new ConnectionTransientError({
    ...locate(parsed.failure),
    ...translatableDetail(
      msg`Could not prepare the SSH environment: ${{ message: parsed.message }}`,
    ),
    via: "direct",
  });
}
