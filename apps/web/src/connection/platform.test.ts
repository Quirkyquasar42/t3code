import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopBridge,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
} from "@t3tools/contracts/ipc";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { afterEach, vi } from "vite-plus/test";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  Wakeups,
} from "@t3tools/client-runtime/connection";

import {
  canRetainCachedPlatformRegistrationAfterRefreshFailure,
  canReuseCachedPlatformRegistration,
  disconnectDesktopSshEnvironment,
  isRejectedSecondaryBootstrap,
  layerWakeups,
  nextRejectedSecondaryBootstrap,
  prepareDesktopSshEnvironment,
  provisionDesktopSshEnvironment,
  secondaryRegistrationsToRetainAfterTopologyRead,
} from "./platform.ts";
import { APP_VERSION } from "../branding.ts";

const TARGET: DesktopSshEnvironmentTarget = {
  alias: "devbox",
  hostname: "devbox.example.test",
  username: "developer",
  port: 22,
};

const SSH_BOOTSTRAP = {
  target: TARGET,
  httpBaseUrl: "http://127.0.0.1:3201/",
  wsBaseUrl: "ws://127.0.0.1:3201/",
  pairingToken: "abandoned-token",
};

const openSetups: Array<PromiseWithResolvers<DesktopSshEnvironmentBootstrap>> = [];

function pendingSetup() {
  const setup = Promise.withResolvers<DesktopSshEnvironmentBootstrap>();
  openSetups.push(setup);
  return setup;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // An unfinished setup is remembered per host for the whole module until it settles.
  const setups = openSetups.splice(0);
  for (const setup of setups) setup.reject(new Error("abandoned by the test"));
  await Promise.allSettled(setups.map((setup) => setup.promise));
});

function makeBridge(
  calls: string[],
  options?: {
    readonly failDescriptor?: boolean;
    readonly savedTokenRejected?: boolean;
    readonly savedTokenPermissions?: ReadonlyArray<string>;
  },
): DesktopBridge {
  return {
    getClientPlatform: () => "linux",
    getLocalEnvironmentEnabled: () => true,
    ensureSshEnvironment: async (
      target: DesktopSshEnvironmentTarget,
      ensureOptions?: { issuePairingToken?: boolean; claimTunnel?: boolean },
    ) => {
      calls.push("ensure");
      return {
        target,
        httpBaseUrl: "http://127.0.0.1:3201/",
        wsBaseUrl: "ws://127.0.0.1:3201/",
        pairingToken: ensureOptions?.issuePairingToken === true ? "pairing-token" : null,
        ...(ensureOptions?.claimTunnel === true ? { tunnelClaim: "claim" } : {}),
      };
    },
    releaseSshTunnelClaim: async (claim: string) => {
      calls.push(`release:${claim}`);
    },
    disconnectSshEnvironment: async () => {
      calls.push("disconnect");
    },
    fetchSshSessionState: async () => {
      calls.push("session");
      return {
        authenticated: options?.savedTokenRejected !== true,
        permissions: options?.savedTokenPermissions ?? AuthStandardClientScopes,
      };
    },
    fetchSshEnvironmentDescriptor: async () => {
      calls.push("descriptor");
      if (options?.failDescriptor === true) {
        throw new Error("descriptor unavailable");
      }
      return {
        environmentId: EnvironmentId.make("environment-ssh"),
        label: "SSH environment",
        platform: {
          os: "linux",
          arch: "x64",
        },
        serverVersion: "0.0.0-test",
        capabilities: {
          repositoryIdentity: true,
        },
      };
    },
    bootstrapSshBearerSession: async () => {
      calls.push("token");
      return {
        access_token: "bearer-token",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
        expires_in: 3_600,
        scope: AuthStandardClientScopes.join(" "),
      };
    },
  } as unknown as DesktopBridge;
}

describe("desktop SSH pairing", () => {
  it.effect(
    "releases the tunnel without consuming the credential when adding a route to a different machine",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];

        const error = yield* provisionDesktopSshEnvironment(
          makeBridge(calls),
          TARGET,
          EnvironmentId.make("some-other-machine"),
          true,
        ).pipe(Effect.flip);

        expect(error).toMatchObject({ reason: "configuration" });
        expect(calls).toEqual(["ensure", "descriptor", "release:claim"]);
      }),
  );

  it.effect.each(["fetchSshEnvironmentDescriptor"] as const)(
    "releases the tunnel when interrupted during %s",
    (operation) =>
      Effect.gen(function* () {
        const calls: string[] = [];
        const bridge = makeBridge(calls);
        const reached = Promise.withResolvers<void>();
        vi.spyOn(bridge, operation).mockImplementation(() => {
          reached.resolve();
          return new Promise<never>(() => {});
        });
        const pending = yield* Effect.forkChild(
          provisionDesktopSshEnvironment(bridge, TARGET, undefined, true),
        );
        yield* Effect.promise(() => reached.promise);
        yield* Fiber.interrupt(pending);
        expect(calls.at(-1)).toBe("release:claim");
      }),
  );

  it.effect("exchanges one setup credential after repeated interrupted provisions", () =>
    Effect.gen(function* () {
      const bridge = makeBridge([]);
      const setup = pendingSetup();
      const ensure = vi.spyOn(bridge, "ensureSshEnvironment").mockReturnValue(setup.promise);
      const exchange = vi.spyOn(bridge, "bootstrapSshBearerSession");
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const interrupted = yield* Effect.forkChild(
          provisionDesktopSshEnvironment(bridge, TARGET),
          { startImmediately: true },
        );
        yield* Fiber.interrupt(interrupted);
      }

      const retry = yield* Effect.forkChild(provisionDesktopSshEnvironment(bridge, TARGET), {
        startImmediately: true,
      });
      setup.resolve(SSH_BOOTSTRAP);
      const provisioned = yield* Fiber.join(retry);

      expect(provisioned.bearerToken).toBe("bearer-token");
      expect(ensure).toHaveBeenCalledExactlyOnceWith(TARGET, { issuePairingToken: true });
      expect(exchange).toHaveBeenCalledExactlyOnceWith(
        SSH_BOOTSTRAP.httpBaseUrl,
        "abandoned-token",
      );
    }),
  );

  it.effect("starts fresh after an abandoned setup settles in success or failure", () =>
    Effect.gen(function* () {
      for (const outcome of ["success", "failure"]) {
        const bridge = makeBridge([]);
        const setup = pendingSetup();
        const ensure = vi.spyOn(bridge, "ensureSshEnvironment").mockReturnValueOnce(setup.promise);
        const exchange = vi.spyOn(bridge, "bootstrapSshBearerSession");
        const interrupted = yield* Effect.forkChild(
          provisionDesktopSshEnvironment(bridge, TARGET),
          { startImmediately: true },
        );
        yield* Fiber.interrupt(interrupted);
        if (outcome === "success") setup.resolve(SSH_BOOTSTRAP);
        else setup.reject(new Error("remote launch failed"));
        yield* Effect.promise(() =>
          setup.promise.then(
            () => undefined,
            () => undefined,
          ),
        );

        const provisioned = yield* provisionDesktopSshEnvironment(bridge, TARGET);

        expect(provisioned.bearerToken).toBe("bearer-token");
        expect(ensure).toHaveBeenCalledTimes(2);
        expect(exchange).toHaveBeenCalledExactlyOnceWith(
          SSH_BOOTSTRAP.httpBaseUrl,
          "pairing-token",
        );
      }
    }),
  );

  const failPairing = (serverVersion: string, message: string) => {
    const bridge = makeBridge([]);
    const fetchDescriptor = bridge.fetchSshEnvironmentDescriptor;
    vi.spyOn(bridge, "fetchSshEnvironmentDescriptor").mockImplementation(async (url) => ({
      ...(await fetchDescriptor(url)),
      serverVersion,
    }));
    vi.spyOn(bridge, "bootstrapSshBearerSession").mockRejectedValue(new Error(message));
    return provisionDesktopSshEnvironment(bridge, TARGET).pipe(Effect.flip);
  };
  const PAIRING_500 =
    "[ssh_http:500] SSH remote API request failed during bootstrap-bearer-session.";

  it.effect("blocks with both versions when a server on another build rejects pairing", () =>
    Effect.gen(function* () {
      const error = yield* failPairing("0.0.46-nightly.20261004.2652", PAIRING_500);

      expect(error).toBeInstanceOf(ConnectionBlockedError);
      expect(error.detail).toContain("0.0.46-nightly.20261004.2652");
      expect(error.detail).toContain(APP_VERSION);
    }),
  );

  it.effect("keeps retrying pairing failures that are not a version mismatch", () =>
    Effect.gen(function* () {
      expect(yield* failPairing(APP_VERSION, PAIRING_500)).toBeInstanceOf(ConnectionTransientError);
      expect(
        yield* failPairing(
          "0.0.46-nightly.20261004.2652",
          "SSH remote API request failed during bootstrap-bearer-session.",
        ),
      ).toBeInstanceOf(ConnectionTransientError);
    }),
  );

  it.effect("reconnects with the saved token while it holds every standard scope", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const bridge = makeBridge(calls);
      const ensure = vi.spyOn(bridge, "ensureSshEnvironment");
      const prepared = yield* prepareDesktopSshEnvironment(bridge, {
        target: TARGET,
        expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
        bearerToken: "saved-token",
      });

      expect(prepared.bearerToken).toBe("saved-token");
      expect(ensure).toHaveBeenCalledExactlyOnceWith(TARGET, { issuePairingToken: false });
      expect(calls).toEqual(["ensure", "descriptor", "session"]);
    }),
  );

  it.effect("pairs again when the host no longer accepts the saved token", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const prepared = yield* prepareDesktopSshEnvironment(
        makeBridge(calls, { savedTokenRejected: true }),
        {
          target: TARGET,
          expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
          bearerToken: "saved-token",
        },
      );

      expect(prepared.bearerToken).toBe("bearer-token");
      expect(calls).toEqual(["ensure", "descriptor", "session", "ensure", "descriptor", "token"]);
    }),
  );

  it.effect("pairs again when the saved token predates a standard scope", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const prepared = yield* prepareDesktopSshEnvironment(
        makeBridge(calls, {
          savedTokenPermissions: ["orchestration:read", "orchestration:operate"],
        }),
        {
          target: TARGET,
          expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
          bearerToken: "saved-token",
        },
      );

      expect(prepared.bearerToken).toBe("bearer-token");
      expect(calls).toEqual(["ensure", "descriptor", "session", "ensure", "descriptor", "token"]);
    }),
  );

  const SAVED = {
    target: TARGET,
    expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
    bearerToken: "saved-token",
  };

  const interruptedReconnects = (bridge: DesktopBridge, count: number) =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < count; attempt += 1) {
        const interrupted = yield* Effect.forkChild(prepareDesktopSshEnvironment(bridge, SAVED), {
          startImmediately: true,
        });
        yield* Fiber.interrupt(interrupted);
      }
    });

  it.effect("starts one setup for a reconnect that is interrupted and retried many times", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const bridge = makeBridge(calls);
      const setup = pendingSetup();
      const ensure = vi.spyOn(bridge, "ensureSshEnvironment").mockReturnValue(setup.promise);
      yield* interruptedReconnects(bridge, 5);

      const live = yield* Effect.forkChild(prepareDesktopSshEnvironment(bridge, SAVED), {
        startImmediately: true,
      });
      expect(ensure).toHaveBeenCalledExactlyOnceWith(TARGET, { issuePairingToken: false });
      expect(calls).toEqual([]);
      setup.resolve({ ...SSH_BOOTSTRAP, pairingToken: null });
      const prepared = yield* Fiber.join(live);

      expect(prepared.bearerToken).toBe("saved-token");
      expect(ensure).toHaveBeenCalledTimes(1);
      expect(calls).toEqual(["descriptor", "session"]);
    }),
  );

  it.effect("reports an adopted reconnect's failure and then starts fresh", () =>
    Effect.gen(function* () {
      const bridge = makeBridge([]);
      const setup = pendingSetup();
      const ensure = vi.spyOn(bridge, "ensureSshEnvironment").mockReturnValueOnce(setup.promise);
      yield* interruptedReconnects(bridge, 2);

      const live = yield* Effect.forkChild(
        prepareDesktopSshEnvironment(bridge, SAVED).pipe(Effect.flip),
        { startImmediately: true },
      );
      setup.reject(new Error("remote launch failed"));
      expect(yield* Fiber.join(live)).toBeInstanceOf(ConnectionTransientError);
      expect(ensure).toHaveBeenCalledTimes(1);

      expect((yield* prepareDesktopSshEnvironment(bridge, SAVED)).bearerToken).toBe("saved-token");
      expect(ensure).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("never hands an interrupted reconnect, which has no credential, to a pairing", () =>
    Effect.gen(function* () {
      const bridge = makeBridge([]);
      const ensure = vi
        .spyOn(bridge, "ensureSshEnvironment")
        .mockReturnValueOnce(pendingSetup().promise);
      yield* interruptedReconnects(bridge, 1);

      const pairing = yield* Effect.forkChild(provisionDesktopSshEnvironment(bridge, TARGET), {
        startImmediately: true,
      });

      expect(ensure).toHaveBeenLastCalledWith(TARGET, { issuePairingToken: true });
      expect((yield* Fiber.join(pairing)).bearerToken).toBe("bearer-token");
    }),
  );

  it.effect("does not adopt a reconnect that was started before a disconnect", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const bridge = makeBridge(calls);
      const ensure = vi
        .spyOn(bridge, "ensureSshEnvironment")
        .mockReturnValueOnce(pendingSetup().promise);
      yield* interruptedReconnects(bridge, 1);
      yield* disconnectDesktopSshEnvironment(bridge, TARGET);

      const reconnect = yield* Effect.forkChild(prepareDesktopSshEnvironment(bridge, SAVED), {
        startImmediately: true,
      });

      expect(ensure).toHaveBeenCalledTimes(2);
      expect((yield* Fiber.join(reconnect)).bearerToken).toBe("saved-token");
      expect(calls).toEqual(["disconnect", "ensure", "descriptor", "session"]);
    }),
  );

  const failEnsure = (message: string) => {
    const bridge = makeBridge([]);
    vi.spyOn(bridge, "ensureSshEnvironment").mockRejectedValue(new Error(message));
    return prepareDesktopSshEnvironment(bridge, SAVED).pipe(Effect.flip);
  };
  const IPC = "Error invoking remote method 'desktop:ensure-ssh-environment': ";

  it.effect("names this device when its Cloudflare One client refused the connection", () =>
    Effect.gen(function* () {
      const error = yield* failEnsure(
        `${IPC}DesktopSshConnectError: [ssh_connect:blocked-on-device] [cloudflare_one:not-connected] ssh: connect to host 10.88.99.2 port 22: Permission denied`,
      );

      expect(error).toBeInstanceOf(ConnectionTransientError);
      expect(error).toMatchObject({
        reason: "network",
        hop: "device",
        failureCause: "mesh_disconnected",
        detail:
          "Could not prepare the SSH environment: ssh: connect to host 10.88.99.2 port 22: Permission denied",
      });
    }),
  );

  it.effect.each([
    ["[ssh_auth_cancelled:user] SSH authentication cancelled for devbox.", "cancelled for devbox."],
    [
      "[ssh_auth_cancelled:timeout] SSH authentication timed out for devbox.",
      "timed out for devbox.",
    ],
    // Desktop builds from before the marker throw these exact texts.
    ["SSH authentication cancelled for devbox.", "cancelled for devbox."],
    ["SSH authentication timed out for devbox.", "timed out for devbox."],
    ["SSH authentication was cancelled because the app window closed.", "window closed."],
    ["SSH password prompt service stopped.", "service stopped."],
  ] as const)("waits for the user after an unanswered password prompt: %s", ([message, text]) =>
    Effect.gen(function* () {
      const error = yield* failEnsure(message);

      expect(error).toBeInstanceOf(ConnectionBlockedError);
      expect(error.reason).toBe("authentication");
      expect(error.detail.endsWith(text)).toBe(true);
      expect(error.detail).not.toContain("[ssh_auth_cancelled");
    }),
  );

  it.effect.each([
    `${IPC}SshCommandError: websocket: failed to dial: context canceled`,
    `${IPC}SshCommandError: Remote T3 server did not become ready.\njob cancelled by operator`,
    `${IPC}SshCommandError: SSH authentication cancelled for devbox.`,
    `${IPC}SshCommandError: banner: [ssh_auth_cancelled:user] maintenance`,
    "ssh: connect to host cancel-box port 22: Connection refused",
  ])("keeps retrying a failure whose text only mentions a cancel: %s", (message) =>
    Effect.gen(function* () {
      const error = yield* failEnsure(message);

      expect(error).toBeInstanceOf(ConnectionTransientError);
      expect(error.reason).toBe("remote-unavailable");
    }),
  );

  it.effect("stops before sending the saved token or pairing on a different machine", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const error = yield* prepareDesktopSshEnvironment(makeBridge(calls), {
        target: TARGET,
        expectedEnvironmentId: EnvironmentId.make("some-other-machine"),
        bearerToken: "saved-token",
      }).pipe(Effect.flip);

      expect(error).toMatchObject({ reason: "configuration" });
      expect(calls).toEqual(["ensure", "descriptor"]);
    }),
  );
});

describe("desktop wakeups", () => {
  const stubDesktopWindow = (bridge: Partial<DesktopBridge>) => {
    const listeners = { addEventListener: () => {}, removeEventListener: () => {} };
    vi.stubGlobal("window", { ...listeners, desktopBridge: bridge });
    vi.stubGlobal("document", { ...listeners, visibilityState: "visible" });
  };
  const subscription = () => {
    const subscribed = Promise.withResolvers<() => void>();
    const unsubscribe = vi.fn();
    const subscribe = (listener: () => void) => {
      subscribed.resolve(listener);
      return unsubscribe;
    };
    return { subscribe, unsubscribe, listener: Effect.promise(() => subscribed.promise) };
  };
  const firstWakeup = Effect.gen(function* () {
    const wakeups = yield* Wakeups.ConnectionWakeups;
    return yield* Effect.forkChild(wakeups.changes.pipe(Stream.take(1), Stream.runCollect), {
      startImmediately: true,
    });
  });

  it.effect("wakes connections once when the desktop app reports a new network address", () =>
    Effect.gen(function* () {
      const network = subscription();
      stubDesktopWindow({ onNetworkChanged: network.subscribe });
      const first = yield* firstWakeup;

      (yield* network.listener)();

      expect(yield* Fiber.join(first)).toEqual(["network-changed"]);
    }).pipe(Effect.provide(layerWakeups)),
  );

  it.effect("still reports a system resume in a desktop build without the network signal", () =>
    Effect.gen(function* () {
      const resume = subscription();
      stubDesktopWindow({ onSystemResume: resume.subscribe });
      const first = yield* firstWakeup;

      (yield* resume.listener)();

      expect(yield* Fiber.join(first)).toEqual(["application-active-long"]);
    }).pipe(Effect.provide(layerWakeups)),
  );
});

describe("desktop-local bearer cache", () => {
  const registration = {} as never;

  it("retains only unexpired secondaries after a topology read failure", () => {
    const valid = {
      expiresAtEpochMs: 20_000,
      signature: "valid-secondary",
      registration,
      refreshAtEpochMs: 15_000,
    };
    const previous = new Map([
      ["valid-secondary", valid],
      [
        "expired-secondary",
        {
          expiresAtEpochMs: 10_000,
          signature: "expired-secondary",
          registration,
          refreshAtEpochMs: 5_000,
        },
      ],
    ]);

    expect(
      secondaryRegistrationsToRetainAfterTopologyRead(
        previous,
        { _tag: "Failure", cause: new Error("IPC unavailable") },
        10_000,
      ),
    ).toEqual(new Map([["valid-secondary", valid]]));
  });

  it("treats a successful empty topology as authoritative removal", () => {
    const previous = new Map([
      [
        "secondary",
        {
          expiresAtEpochMs: 20_000,
          signature: "secondary",
          registration,
          refreshAtEpochMs: 15_000,
        },
      ],
    ]);

    expect(
      secondaryRegistrationsToRetainAfterTopologyRead(
        previous,
        { _tag: "Success", primary: null, secondaries: [] },
        10_000,
      ),
    ).toEqual(new Map());
  });
});

describe("rejected desktop-local bootstrap tokens", () => {
  it("retries at once when the token or endpoint changes", () => {
    const rejected = nextRejectedSecondaryBootstrap(undefined, "http://a|ws://a|old-token", 0);

    expect(isRejectedSecondaryBootstrap(rejected, "http://a|ws://a|new-token", 1)).toBe(false);
    expect(isRejectedSecondaryBootstrap(rejected, "http://b|ws://b|old-token", 1)).toBe(false);
    expect(isRejectedSecondaryBootstrap(undefined, "http://a|ws://a|old-token", 1)).toBe(false);
    expect(nextRejectedSecondaryBootstrap(rejected, "http://a|ws://a|new-token", 1).delayMs).toBe(
      60_000,
    );
  });
});

describe("rejected desktop-local bootstrap tokens across a clock change", () => {
  const SIGNATURE = "http://a|ws://a|token";
  const REJECTED_AT = 10 * 60 * 60_000;
  const rejected = nextRejectedSecondaryBootstrap(undefined, SIGNATURE, REJECTED_AT);

  it("waits out the delay while the clock runs forward", () => {
    expect(rejected.delayMs).toBe(60_000);
    expect(isRejectedSecondaryBootstrap(rejected, SIGNATURE, REJECTED_AT)).toBe(true);
    expect(isRejectedSecondaryBootstrap(rejected, SIGNATURE, REJECTED_AT + 59_999)).toBe(true);
    expect(isRejectedSecondaryBootstrap(rejected, SIGNATURE, REJECTED_AT + 60_000)).toBe(false);
  });

  it("retries when the clock was set back by more than the delay", () => {
    const twoHoursEarlier = REJECTED_AT - 2 * 60 * 60_000;

    expect(isRejectedSecondaryBootstrap(rejected, SIGNATURE, twoHoursEarlier)).toBe(false);
    expect(nextRejectedSecondaryBootstrap(rejected, SIGNATURE, twoHoursEarlier)).toEqual({
      signature: SIGNATURE,
      retryAtEpochMs: twoHoursEarlier + 120_000,
      delayMs: 120_000,
    });
  });
});

describe("desktop-local bearer cache across token changes", () => {
  it("keeps a live bearer when only the bootstrap token rotates", () => {
    const cached = {
      signature: "http://a|ws://a",
      registration: {} as never,
      expiresAtEpochMs: 20_000,
      refreshAtEpochMs: 15_000,
    };

    expect(canReuseCachedPlatformRegistration(cached, "http://a|ws://a", 10_000)).toBe(true);
    expect(
      canRetainCachedPlatformRegistrationAfterRefreshFailure(cached, "http://a|ws://a", 16_000),
    ).toBe(true);
    expect(canReuseCachedPlatformRegistration(cached, "http://b|ws://b", 10_000)).toBe(false);
  });
});
