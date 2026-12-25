import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { formatSshConnectFailure } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  BearerConnectionCredential,
  SshConnectionProfile,
  SshConnectionRegistration,
} from "../src/connection/catalog.ts";
import { ConnectionBlockedError, SshConnectionTarget } from "../src/connection/model.ts";
import { sshPreparationFailure } from "../src/connection/sshFailure.ts";
import * as Story from "../testkit/story/Story.ts";

const { Auth, Connection } = Story;

// Steps the wall clock the way a time correction after a resume does: the time of day jumps,
// elapsed time and pending sleeps do not.
const withWallClockStep = <E>(
  stepMillis: number,
  story: (stepWallClock: ReturnType<typeof Story.do>) => Effect.Effect<void, E>,
) =>
  Clock.clockWith((clock) => {
    let offsetMillis = 0;
    const millis = () => clock.currentTimeMillisUnsafe() + offsetMillis;
    const nanos = () => clock.currentTimeNanosUnsafe() + BigInt(offsetMillis) * 1_000_000n;
    return story(
      Story.do(`wall clock steps by ${stepMillis} ms`, () => {
        offsetMillis += stepMillis;
      }),
    ).pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        currentTimeMillisUnsafe: millis,
        currentTimeMillis: Effect.sync(millis),
        currentTimeNanosUnsafe: nanos,
        currentTimeNanos: Effect.sync(nanos),
      }),
    );
  });

describe("Spec: Connection Lifecycle, Routing, Wakeups, and Registry", () => {
  it.effect(
    "ignores offline for primary, gates relay while offline, honors retryNow, and prioritizes disconnect over wakeups",
    () => {
      const primary = Story.Host.define("env-primary", {
        label: "Local Mac",
        httpBaseUrl: "http://127.0.0.1:3773",
      });
      const remote = Story.Host.define("env-remote", {
        label: "Remote Box",
        httpBaseUrl: "https://remote.example.test",
      });

      return Story.make({
        name: "startup-offline-gating-and-disconnect-priority",
        initialNetworkStatus: "offline",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [primary, remote],
      })(
        Story.Relay.linkHost(remote),
        Story.Client.setPlatformPrimary(primary),
        Story.Client.registerRelay(remote),

        Story.Client.awaitConnected(primary, { minGeneration: 1 }),
        Story.Client.awaitPhase(remote, "offline"),
        Connection.expectTransport(remote, { relayConnectCalls: 0, socketCount: 0 }),

        Story.Client.retryNow(remote),
        Story.Client.awaitConnected(remote, { minGeneration: 1 }),

        // Explicit disconnect beats concurrent wakeups and closes socket.
        Story.Network.wakeup("application-active"),
        Story.Network.wakeup("credentials-changed"),
        Story.Client.setEnabled(remote, false),
        Story.Client.awaitPhase(remote, "available"),
        Connection.expectStorage(remote, { disabled: true }),
        Connection.expectTransport(remote, { allSocketsClosed: true }),
      );
    },
  );

  it.effect(
    "self-heals crashed connectivity stream on online and presents involuntary close as reconnecting while keeping cached config",
    () => {
      const remote = Story.Host.define("env-remote-heal", {
        label: "Remote Box",
        httpBaseUrl: "https://remote-heal.example.test",
      });

      return Story.make({
        name: "self-healing-connectivity-and-involuntary-close",
        initialNetworkStatus: "offline",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [remote],
      })(
        Story.Relay.linkHost(remote),
        Story.Client.registerRelay(remote),
        Story.Client.awaitPhase(remote, "offline"),

        Story.Network.crashConnectivityStream(),
        Story.advance("2 seconds"),
        Story.Network.setStatus("online"),
        Story.Client.awaitConnected(remote, { minGeneration: 1 }),

        Connection.seedServerConfigCache(remote),
        Connection.setEndpoint(remote, { socketOpenDelay: "50 millis" }),
        Story.Host.dropSockets(remote, { code: 1012 }),
        Story.Client.awaitPhase(remote, "backoff"),
        Connection.expectState(remote, {
          phase: "backoff",
          presented: { phase: "reconnecting" },
        }),
        Story.Network.wakeup("application-active"),
        Story.Client.awaitPhase(remote, "connecting"),
        Connection.expectState(remote, {
          phase: "connecting",
          presented: {
            phase: ["connecting", "reconnecting"],
            error: null,
            traceId: null,
          },
        }),
        Connection.setEndpoint(remote, { socketOpenDelay: null }),
        Story.advance("1 second"),
        Story.Client.awaitConnected(remote, { minGeneration: 2 }),
        Connection.expectStorage(remote, { hasServerConfigCache: true }),
      );
    },
  );

  it.effect(
    "diagnoses direct-header WebSocket handshake failures via ws-ticket probe, stays idle while blocked, and recovers on network-changed",
    () => {
      const direct = Story.Host.define("env-direct", {
        label: "Direct Box",
        httpBaseUrl: "https://direct.example.test",
      });

      return Story.make({
        name: "direct-header-diagnosis-and-backoff",
        connection: { directWebSocketHeaders: true },
        hosts: [direct],
      })(
        Connection.setEndpoint(direct, { failSocketOpen: true }),
        Auth.setHostFault(direct, {
          wsTicket: {
            status: 401,
            credentialFailureReason: "session_revoked",
            traceId: "trace-revoked-1",
          },
        }),
        Story.Client.registerBearer(direct),
        Story.Client.awaitPhase(direct, "blocked"),
        Connection.expectState(direct, {
          phase: "blocked",
          failure: {
            tag: "ConnectionBlockedError",
            reason: "authentication",
            failureCause: "session_revoked",
            traceId: "trace-revoked-1",
          },
        }),
        Connection.expectTransport(direct, {
          httpRequests: { pathname: "/api/auth/websocket-ticket/rpc", count: 1 },
        }),

        // Blocked stays idle across 1 hour with zero retries.
        Story.advance("1 hour"),
        Connection.expectTransport(direct, { socketCount: 1 }),

        // 200 probe confirms valid auth so handshake failure stays transient in backoff.
        Auth.setHostFault(direct, { wsTicket: null }),
        Story.Client.retryNow(direct),
        Story.Client.awaitPhase(direct, "backoff"),
        Connection.expectState(direct, {
          phase: "backoff",
          failure: { tag: "ConnectionTransientError" },
        }),

        // Recover handshake and trigger network-changed to reconnect within 2s.
        Connection.setEndpoint(direct, { failSocketOpen: false }),
        Story.Network.wakeup("network-changed"),
        Story.advance("2 seconds"),
        Story.Client.awaitConnected(direct, { minGeneration: 1 }),
      );
    },
  );

  it.effect(
    "probes on foreground wakeups, reconnects on failed probe, and seamlessly swaps on slow mobile resume",
    () => {
      const box = Story.Host.define("env-wakeups", {
        label: "Workstation",
        httpBaseUrl: "http://192.168.1.20:3773",
      });

      return Story.make({ name: "foreground-wakeups-and-mobile-resume-swap", hosts: [box] })(
        Story.Client.registerBearer(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        // application-active probes live session without reconnecting; long wake increments confirmedResumes.
        Story.Network.wakeup("application-active"),
        Story.settle(),
        Story.Client.expectConnected(box, { generation: 1 }),

        Story.Network.wakeup("application-active-long"),
        Story.settle(),
        Connection.expectState(box, {
          phase: "connected",
          generation: 1,
          minConfirmedResumes: 1,
        }),

        // Failed probe triggers immediate reconnect to generation 2.
        Story.Host.setProbeBehavior(box, { mode: "fail", message: "probe died" }),
        Story.Network.wakeup("application-active"),
        Story.settle(),
        Story.Host.setProbeBehavior(box, { mode: "ok" }),
        Story.advance("1 second"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),

        // Mobile resume races slow live probe against speculative replacement and swaps seamlessly.
        Connection.remember(box),
        Connection.watchPhases(box),
        Story.Host.setProbeBehavior(box, { mode: "ok", delay: "5 seconds" }),
        Story.Network.wakeup("application-active-probe"),
        Story.advance("200 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 3 }),
        Connection.expectWatchedPhases(box, { all: "connected", previousSocketClosed: true }),
      );
    },
  );

  it.effect(
    "switches from silent LAN HTTP origin to answering tailnet route on checkHttpOrigin",
    () => {
      const box = Story.Host.define("env-http-switch", {
        label: "Workstation",
        httpBaseUrl: "http://192.168.1.20:3773",
        aliasOrigins: ["http://100.101.102.20:3773"],
      });

      return Story.make({ name: "silent-http-origin-route-switch", hosts: [box] })(
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://192.168.1.20:3773",
          connectionId: "bearer:lan",
        }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://100.101.102.20:3773",
          connectionId: "bearer:tailnet",
        }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        Connection.setEndpoint(box, { origin: "http://192.168.1.20:3773", httpSilent: true }),
        Story.Client.expectConnected(box),
        Connection.checkHttpOrigin(box),
        Story.settle(),
        Story.advance("2600 millis"),
        Story.advance("2600 millis"),
        Story.advance("500 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
        Connection.expectState(box, { prepared: { httpBaseUrl: "http://100.101.102.20:3773" } }),
      );
    },
  );

  it.effect(
    "races LAN vs relay, tracks refused preferred routes, restores on auth recovery, and saves learned tailnet endpoints",
    () => {
      const box = Story.Host.define("env-routes", {
        label: "Multi-route Box",
        httpBaseUrl: "http://192.168.1.50:3773",
        aliasOrigins: ["https://tunnel-routes.example.test", "http://100.101.102.50:3773"],
      });

      return Story.make({
        name: "multi-route-racing-refusal-and-learning",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: "https://tunnel-routes.example.test" }),

        // Slow LAN (>500ms head-start) yields to Relay.
        Connection.setEndpoint(box, {
          origin: "http://192.168.1.50:3773",
          httpDelay: "2500 millis",
        }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://192.168.1.50:3773",
          connectionId: "bearer:lan-routes",
        }),
        Story.Client.registerRelay(box),
        Story.advance("600 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.expectState(box, { prepared: { targetTag: "RelayConnectionTarget" } }),

        // Fast LAN refusing auth keeps Relay active and records refusedRouteIds.
        Connection.setEndpoint(box, { origin: "http://192.168.1.50:3773", httpDelay: null }),
        Auth.setHostFault(box, {
          wsTicket: {
            status: 401,
            credentialFailureReason: "session_revoked",
            traceId: "trace-lan-refused",
          },
        }),
        Story.Network.wakeup("network-changed"),
        Story.advance("1 second"),
        Connection.expectState(box, {
          phase: "connected",
          generation: 1,
          hasRefusedRoutes: true,
          prepared: { targetTag: "RelayConnectionTarget" },
        }),

        // Restored LAN auth switches back to preferred LAN and clears refusedRouteIds.
        Auth.setHostFault(box, { wsTicket: null }),
        Story.Network.wakeup("network-changed"),
        Story.advance("1 second"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
        Connection.expectState(box, {
          hasRefusedRoutes: false,
          prepared: { targetTag: "BearerConnectionTarget" },
        }),

        // Learned tailnet endpoint from discoveryUpdated is saved without churning active session.
        Connection.pushDiscovery(box, {
          directEndpoints: [{ httpBaseUrl: "http://100.101.102.50:3773", kind: "tailnet" }],
        }),
        Story.settle(12),
        Connection.expectStorage(box, {
          learnedProfile: {
            httpBaseUrlPrefix: "http://100.101.102.50:3773",
            network: "tailscale",
          },
        }),
        Story.Client.expectConnected(box, { generation: 2 }),
      );
    },
  );

  it.effect(
    "blocks publish-only relay alone but backs off transiently alongside silent LAN",
    () => {
      const publishOnly = Story.Host.define("env-publish-only", {
        label: "Publish Only Box",
        httpBaseUrl: "http://192.168.1.51:3773",
        aliasOrigins: ["https://tunnel-publish-only.example.test"],
      });

      return Story.make({
        name: "publish-only-relay-vs-silent-lan",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [publishOnly],
      })(
        Story.Relay.linkHost(publishOnly, {
          httpBaseUrl: "https://tunnel-publish-only.example.test",
        }),
        Auth.setRelay(publishOnly, { connectFault: { kind: "tunnel_not_enabled" } }),
        Story.Client.registerRelay(publishOnly),
        Story.Client.awaitPhase(publishOnly, "blocked"),
        Connection.expectState(publishOnly, {
          failure: { tag: "ConnectionBlockedError", failureCause: "tunnel_not_enabled" },
        }),

        Connection.setEndpoint(publishOnly, {
          origin: "http://192.168.1.51:3773",
          httpSilent: true,
        }),
        Story.Client.registerBearer(publishOnly, {
          httpBaseUrl: "http://192.168.1.51:3773",
          connectionId: "bearer:publish-only-lan",
        }),
        Story.advance("1 second"),
        Story.advance("5 seconds"),
        Story.Client.awaitPhase(publishOnly, "backoff"),
        Connection.expectState(publishOnly, {
          failure: { tag: "ConnectionTransientError" },
        }),
      );
    },
  );

  it.effect(
    "honors routeOrder: saved across restarts instead of racing to relay after 500ms",
    () => {
      const box = Story.Host.define("env-route-order", {
        label: "Route Order Box",
        httpBaseUrl: "http://192.168.1.50:3773",
        aliasOrigins: ["https://tunnel-routes.example.test"],
      });

      return Story.make({
        name: "saved-route-order-across-restart",
        connection: { routeOrder: "saved" },
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: "https://tunnel-routes.example.test" }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://192.168.1.50:3773",
          connectionId: "bearer:lan-routes",
        }),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        Connection.setEndpoint(box, {
          origin: "http://192.168.1.50:3773",
          httpDelay: "600 millis",
        }),
        Story.Client.restart(),
        Story.advance("700 millis"),
        Story.advance("700 millis"),
        Story.advance("700 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.expectState(box, { prepared: { targetTag: "BearerConnectionTarget" } }),
      );
    },
  );

  it.effect(
    "tracks unsupported protocol recovery, in-place pinning/rename, and credential re-pair rotation",
    () => {
      const box = Story.Host.define("env-reg-1", {
        label: "Alpha",
        httpBaseUrl: "https://alpha.example.test",
        acceptedBearerTokens: ["token-v1", "token-v2"],
      });
      const outdated = Story.Host.define("env-reg-2", {
        label: "Outdated Box",
        httpBaseUrl: "https://outdated.example.test",
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1,
      });

      return Story.make({
        name: "registry-compatibility-pinning-and-repair",
        hosts: [box, outdated],
        seedStorage: (storage) => {
          storage.pinnedEnvs.add(box.environmentId);
        },
      })(
        // Outdated host is marked unsupported without persisting disabled or stalling Alpha.
        Story.Client.registerBearer(outdated, { bearerToken: "token-outdated" }),
        Story.Client.registerBearer(box, { bearerToken: "token-v1" }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Story.Client.awaitPhase(outdated, "available"),
        Connection.expectEntry(outdated, { unsupported: true }),
        Connection.expectStorage(outdated, { disabled: false }),
        Connection.expectEntry(box, { pinned: true }),

        // Upgrading protocol version and re-enabling clears unsupportedReason and connects.
        Connection.upgradeProtocol(outdated),
        Story.Client.setEnabled(outdated, true),
        Story.Client.awaitConnected(outdated, { minGeneration: 1 }),

        // In-place pinning and server rename keep active supervisor generation intact.
        Connection.setPinned(box, false),
        Connection.setPinned(box, true),
        Story.Host.configure(box, 'rename host to "Alpha Renamed"', (host) => {
          const renamed = {
            ...host.serverConfig,
            environment: { ...host.descriptor, label: "Alpha Renamed" },
          };
          host.serverConfig = renamed;
          host.pushServerConfig({ version: 1, type: "snapshot", config: renamed });
        }),
        Story.settle(2),
        Story.Client.expectConnected(box, { generation: 1 }),
        Connection.expectEntry(box, { label: "Alpha Renamed" }),

        // Credential re-pair replaces the supervisor so the rotated token takes effect.
        Story.Client.registerBearer(box, { bearerToken: "token-v2", label: "Alpha Renamed" }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.expectTransport(box, { minSocketCount: 2 }),
        Connection.expectStorage(box, {
          bearerCredential: {
            connectionId: `bearer:${box.environmentId}:https://alpha.example.test`,
            token: "token-v2",
          },
        }),
      );
    },
  );

  it.effect(
    "shadows persisted entry on platform primary takeover, rejects platform removal, and clears owned data on removal",
    () => {
      const box = Story.Host.define("env-reg-primary", {
        label: "Alpha",
        httpBaseUrl: "https://alpha.example.test",
      });
      const removable = Story.Host.define("env-reg-remove", {
        label: "Removable Box",
        httpBaseUrl: "https://removable.example.test",
      });

      return Story.make({
        name: "platform-primary-takeover-and-removal-cleanup",
        hosts: [box, removable],
        seedStorage: (storage) => {
          storage.pinnedEnvs.add(box.environmentId);
        },
      })(
        Story.Client.registerBearer(box),
        Story.Client.registerBearer(removable),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Story.Client.awaitConnected(removable, { minGeneration: 1 }),

        // Platform primary takeover shadows persisted entry, preserves pin, revokes PR consent, and rejects removal.
        Connection.setPrRoutingPermission(box, "read-write"),
        Connection.expectEntry(box, { prRoutingPermission: "read-write" }),
        Connection.injectStorageFault({
          hook: "registrationRemove",
          times: 1,
          message: "transient disk lock",
        }),
        Story.Client.setPlatformPrimary(box),
        Story.settle(2),
        Story.Client.awaitConnected(box),
        Connection.expectEntry(box, {
          targetTag: "PrimaryConnectionTarget",
          pinned: true,
          prRoutingPermission: "off",
        }),
        Connection.expectRemoveRejected(box, "PlatformEnvironmentRemovalError"),

        // Explicit removal of non-platform entry clears targets, cache, and owned data.
        Connection.seedServerConfigCache(removable),
        Story.Client.remove(removable),
        Connection.expectStorage(removable, {
          hasTargets: false,
          hasServerConfigCache: false,
          ownedDataCleared: true,
        }),
      );
    },
  );

  it.effect(
    "surfaces answered direct auth refusal over silent alternate route and removes environment only on last route",
    () => {
      const dualDirect = Story.Host.define("env-dual-direct", {
        label: "Dual Direct",
        httpBaseUrl: "http://192.168.1.51:3773",
        aliasOrigins: ["http://192.168.1.52:3773"],
      });
      const dualRoute1 = `bearer:${dualDirect.environmentId}:1`;
      const dualRoute2 = `bearer:${dualDirect.environmentId}:2`;

      return Story.make({ name: "direct-refusal-priority-and-route-removal", hosts: [dualDirect] })(
        Auth.setHostFault(dualDirect, {
          wsTicket: { status: 401, credentialFailureReason: "session_revoked" },
        }),
        Connection.setEndpoint(dualDirect, {
          origin: "http://192.168.1.52:3773",
          httpSilent: true,
        }),
        Story.Client.registerBearer(dualDirect, {
          connectionId: dualRoute1,
          httpBaseUrl: "http://192.168.1.51:3773",
          bearerToken: "revoked",
        }),
        Story.Client.registerBearer(dualDirect, {
          connectionId: dualRoute2,
          httpBaseUrl: "http://192.168.1.52:3773",
          bearerToken: "revoked",
        }),
        Connection.stepUntil(dualDirect, { step: "1 second", maxSteps: 6, phase: "blocked" }),
        Story.Client.awaitPhase(dualDirect, "blocked"),
        Connection.expectState(dualDirect, {
          failure: { tag: "ConnectionBlockedError", reason: "authentication" },
        }),

        Connection.seedServerConfigCache(dualDirect),
        Connection.removeRoute(dualDirect, dualRoute2),
        Connection.expectEntry(dualDirect, { present: true }),
        Connection.expectStorage(dualDirect, { hasServerConfigCache: true }),
        Connection.removeRoute(dualDirect, dualRoute1),
        Connection.expectEntry(dualDirect, { present: false }),
        Connection.expectStorage(dualDirect, { hasServerConfigCache: false }),
      );
    },
  );

  it.effect(
    "recovers upgraded relay compatibility via discovery, wakes backed-off relays on fresh online status, and leaves manual bearer unadopted",
    () => {
      const relayWatch = Story.Host.define("env-relay-watch", {
        label: "Watched Relay",
        httpBaseUrl: "https://watched-relay.example.test",
        dpopEnabled: true,
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1,
      });
      const relayWake = Story.Host.define("env-relay-wake", {
        label: "Wake Relay",
        httpBaseUrl: "https://wake-relay.example.test",
        dpopEnabled: true,
      });
      const manualNoAdopt = Story.Host.define("env-manual-no-adopt", {
        label: "Manual Saved",
        httpBaseUrl: "https://manual-saved.example.test",
        dpopEnabled: true,
      });

      return Story.make({
        name: "discovery-watchers-compatibility-and-wake",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [relayWatch, relayWake, manualNoAdopt],
      })(
        Story.Client.registerBearer(manualNoAdopt, { bearerToken: "manual-only" }),
        Story.Client.awaitConnected(manualNoAdopt, { minGeneration: 1 }),
        Story.Relay.linkHost(manualNoAdopt, {
          status: "online",
          checkedAt: "2026-06-06T00:00:00Z",
        }),
        Story.Relay.linkHost(relayWatch, { status: "online", checkedAt: "2026-06-06T00:00:00Z" }),
        Story.Relay.linkHost(relayWake, { status: "offline", checkedAt: "2026-06-06T00:00:00Z" }),
        Connection.setEndpoint(relayWake, { failSocketOpen: true }),
        Story.Client.registerRelay(relayWatch),
        Story.Client.registerRelay(relayWake),
        Story.advance("10 seconds"),
        Story.Relay.refreshDiscovery(),

        Connection.expectEntry(manualNoAdopt, {
          targetTag: "BearerConnectionTarget",
          alternateRouteCount: 0,
        }),
        Connection.expectEntry(relayWatch, { unsupported: true }),

        Connection.upgradeProtocol(relayWatch, {
          serverVersion: "0.0.1-upgraded",
          syncRelayCheckedAt: "2026-06-06T00:05:00Z",
        }),
        Story.Relay.refreshDiscovery(),
        Story.Client.awaitConnected(relayWatch, { minGeneration: 1 }),

        // Disabled plus unsupported stays disabled when compatibility clears.
        Story.Client.setEnabled(relayWatch, false),
        Connection.setCompatibility(relayWatch, {
          reason: "unsupported",
          detail: "Update server",
          serverUpdateRequired: true,
        }),
        Connection.setCompatibility(relayWatch, null),
        Connection.expectEntry(relayWatch, { enabled: false }),

        // Backed-off relay stays backed off on stale offline refresh, then wakes on fresh online check.
        Story.Client.awaitPhase(relayWake, "backoff"),
        Story.Relay.refreshDiscovery(),
        Story.settle(1),
        Story.Client.expectPhase(relayWake, "backoff"),
        Connection.setEndpoint(relayWake, { failSocketOpen: false }),
        Story.Relay.setStatus(relayWake, { status: "online", checkedAt: "2026-06-06T00:10:00Z" }),
        Story.Relay.refreshDiscovery(),
        Story.Client.awaitConnected(relayWake, { minGeneration: 1 }),
      );
    },
  );

  it.effect(
    "keeps followStream alive across in-place updates and route replacement while preserving PR consent on reorder",
    () => {
      const followBox = Story.Host.define("env-follow", {
        label: "Follow Box",
        httpBaseUrl: "https://follow-1.example.test",
        aliasOrigins: ["https://follow-2.example.test"],
      });
      const followRoute1 = `bearer:${followBox.environmentId}:first`;
      const followRoute2 = `bearer:${followBox.environmentId}:second`;

      return Story.make({ name: "followstream-and-route-reorder-pr-consent", hosts: [followBox] })(
        Story.Client.registerBearer(followBox, {
          connectionId: followRoute1,
          bearerToken: "tok-1",
        }),
        Story.Client.awaitConnected(followBox, { minGeneration: 1 }),
        Connection.startFollowStream(followBox, {
          expectInitialUrl: "https://follow-1.example.test",
        }),
        Connection.setPinned(followBox, true),
        Story.Client.expectConnected(followBox, { generation: 1 }),

        Connection.setPrRoutingPermission(followBox, "read"),
        Connection.expectEntry(followBox, { prRoutingPermission: "read" }),
        Story.Client.registerBearer(followBox, {
          connectionId: followRoute2,
          httpBaseUrl: "https://follow-2.example.test",
          bearerToken: "tok-2",
        }),
        Connection.expectEntry(followBox, { prRoutingPermission: "off" }),

        Connection.setPrRoutingPermission(followBox, "read"),
        Connection.reverseRoutes(followBox),
        Connection.expectEntry(followBox, { prRoutingPermission: "read" }),

        Connection.removeRoute(followBox, followRoute1),
        Story.Client.awaitConnected(followBox),
        Connection.expectFollowStreamObserved(followBox, "https://follow-2.example.test"),
      );
    },
  );

  it.effect(
    "rotates platform-managed bearer tokens live without dropping WS and rolls back failed storage writes",
    () => {
      const platformBearer = Story.Host.define("env-plat-bearer", {
        label: "Platform Bearer",
        httpBaseUrl: "https://plat-bearer.example.test",
        aliasOrigins: ["https://plat-bearer-2.example.test"],
        acceptedBearerTokens: ["plat-tok-1"],
      });

      return Story.make({
        name: "platform-bearer-live-rotation-and-rollback",
        hosts: [platformBearer],
      })(
        Connection.setPlatformBearer(platformBearer, { token: "wrong-tok" }),
        Story.Client.awaitPhase(platformBearer, "blocked"),
        Connection.setPlatformBearer(platformBearer, { token: "plat-tok-1" }),
        Story.Client.awaitConnected(platformBearer, { minGeneration: 1 }),

        Connection.remember(platformBearer),
        Story.Host.configure(platformBearer, "accept rotated bearer tokens", (h) =>
          h.setAcceptedBearerTokens(["plat-tok-1", "plat-tok-2"]),
        ),
        Connection.setPlatformBearer(platformBearer, { token: "plat-tok-2" }),
        Connection.expectState(platformBearer, {
          phase: "connected",
          generation: 1,
          prepared: { bearerToken: "plat-tok-2" },
        }),
        Connection.expectTransport(platformBearer, { socketCountUnchanged: true }),

        Connection.injectStorageFault({ hook: "credentialPut", message: "keychain locked" }),
        Connection.setPlatformBearer(platformBearer, { token: "plat-tok-3" }),
        Connection.expectStorage(platformBearer, {
          bearerCredential: {
            connectionId: `platform:${platformBearer.environmentId}`,
            token: "plat-tok-2",
          },
        }),
        Connection.injectStorageFault({ hook: "credentialPut", clear: true }),

        Connection.setPrRoutingPermission(platformBearer, "read"),
        Connection.injectStorageFault({
          hook: "prPermissionWrite",
          message: "pr store write failed",
        }),
        Connection.setPlatformBearer(platformBearer, {
          token: "plat-tok-2",
          httpBaseUrl: "https://plat-bearer-2.example.test",
        }),
        Connection.expectEntry(platformBearer, {
          profileHttpBaseUrl: "https://plat-bearer.example.test",
          prRoutingPermission: "read",
        }),
        Connection.injectStorageFault({ hook: "prPermissionWrite", clear: true }),
      );
    },
  );

  it.effect(
    "keeps gen 1 when live probe beats mobile replacement, skips direct on credentials-changed, rescues timed-out probe, and detects silent-socket stalls",
    () => {
      const mobileBox = Story.Host.define("env-mobile-deep", {
        label: "Mobile Deep",
        httpBaseUrl: "http://192.168.1.60:3773",
      });

      return Story.make({ name: "supervisor-liveness-probe-and-stall", hosts: [mobileBox] })(
        Story.Client.registerBearer(mobileBox, { bearerToken: "mob-tok" }),
        Story.Client.awaitConnected(mobileBox, { minGeneration: 1 }),

        // Mobile resume where live probe answers before speculative replacement stays gen 1 and increments confirmedResumes.
        Story.Host.setProbeBehavior(mobileBox, { mode: "ok", delay: "300 millis" }),
        Connection.setEndpoint(mobileBox, { httpDelay: "800 millis" }),
        Story.Network.wakeup("application-active-long"),
        Story.settle(2),
        Story.advance("400 millis"),
        Connection.expectState(mobileBox, {
          phase: "connected",
          generation: 1,
          minConfirmedResumes: 1,
        }),
        Story.Host.setProbeBehavior(mobileBox, { mode: "ok" }),
        Connection.setEndpoint(mobileBox, { httpDelay: null }),

        // credentials-changed skips healthy direct; timed-out foreground probe is rescued by follow-up probe at 15s.
        Connection.remember(mobileBox),
        Story.Network.wakeup("credentials-changed"),
        Story.advance("100 millis"),
        Connection.expectTransport(mobileBox, { socketCountUnchanged: true }),
        Story.Client.expectConnected(mobileBox, { generation: 1 }),

        Story.Host.setProbeBehavior(mobileBox, { mode: "silent" }),
        Story.Network.wakeup("application-active"),
        Story.settle(1),
        Story.advance("14 seconds"),
        Story.Host.setProbeBehavior(mobileBox, { mode: "ok" }),
        Story.advance("2 seconds"),
        Story.Client.expectConnected(mobileBox, { generation: 1 }),

        // Foreground silent-socket stall detection replaces socket under 15s on an unanswered RPC without restoring pongs/probes.
        Connection.setEndpoint(mobileBox, { suppressPong: true }),
        Story.Host.setProbeBehavior(mobileBox, { mode: "silent" }),
        Connection.sendPendingRpc(mobileBox),
        Story.advance("4 seconds"),
        Story.Client.awaitConnected(mobileBox, { minGeneration: 2 }),
        Story.Client.expectConnected(mobileBox, { generation: 2 }),
      );
    },
  );

  it.effect(
    "reconnects relay on credentials-changed, upgrades to learned LAN, switches back on dead LAN, and manages learned routes from discovery",
    () => {
      const relayLanBox = Story.Host.define("env-relay-lan-deep", {
        label: "Relay LAN Deep",
        httpBaseUrl: "https://relay-lan-deep.example.test",
        aliasOrigins: ["http://192.168.1.61:3773"],
        dpopEnabled: true,
      });

      return Story.make({
        name: "relay-lan-upgrade-fallback-and-learned-routes",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [relayLanBox],
      })(
        Story.Relay.linkHost(relayLanBox, { httpBaseUrl: "https://relay-lan-deep.example.test" }),
        Story.Client.registerRelay(relayLanBox),
        Story.Client.awaitConnected(relayLanBox, { minGeneration: 1 }),

        Story.Network.wakeup("credentials-changed"),
        Story.settle(1),
        Story.advance("2 seconds"),
        Story.Client.awaitConnected(relayLanBox, { minGeneration: 2 }),

        Connection.pushDiscovery(relayLanBox, {
          directEndpoints: [{ httpBaseUrl: "http://192.168.1.61:3773", kind: "lan" }],
        }),
        Connection.stepUntil(relayLanBox, {
          step: "100 millis",
          maxSteps: 10,
          preparedUrlIncludes: "http://192.168.1.61:3773",
        }),
        Connection.expectState(relayLanBox, {
          prepared: { httpBaseUrlContains: "http://192.168.1.61:3773" },
        }),

        // Omitted directEndpoints preserves learned route.
        Connection.pushDiscovery(relayLanBox, { availableEditors: ["zed"] }),
        Story.settle(2),
        Connection.expectEntry(relayLanBox, { hasLearnedBearerRoute: true }),

        // Silent LAN switches back to Relay.
        Connection.setEndpoint(relayLanBox, {
          origin: "http://192.168.1.61:3773",
          httpSilent: true,
          socketSilent: true,
        }),
        Story.Network.wakeup("network-changed"),
        Connection.stepUntil(relayLanBox, {
          step: "1 second",
          maxSteps: 6,
          preparedUrl: "https://relay-lan-deep.example.test",
          connected: true,
        }),
        Connection.expectState(relayLanBox, {
          phase: "connected",
          prepared: { httpBaseUrl: "https://relay-lan-deep.example.test" },
        }),

        // Explicit empty directEndpoints clears learned route.
        Connection.pushDiscovery(relayLanBox, { directEndpoints: [] }),
        Story.settle(2),
        Connection.expectEntry(relayLanBox, { hasLearnedBearerRoute: false }),
      );
    },
  );

  it.effect(
    "keeps the relay session until a better LAN has connected, and reconnects over the last route",
    () => {
      const lan = "http://192.168.1.62:3773";
      const relay = "https://relay-upgrade.example.test";
      const box = Story.Host.define("env-relay-upgrade", {
        label: "Relay Upgrade",
        httpBaseUrl: relay,
        aliasOrigins: [lan],
        dpopEnabled: true,
      });

      return Story.make({
        name: "relay-keeps-session-until-lan-connects",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: relay }),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        // The LAN answers its check, but its socket never opens.
        Connection.setEndpoint(box, { origin: lan, failSocketOpen: true }),
        Connection.watchPhases(box),
        Connection.pushDiscovery(box, { directEndpoints: [{ httpBaseUrl: lan, kind: "lan" }] }),
        Connection.stepUntil(box, { step: "100 millis", maxSteps: 20, preparedUrl: lan }),
        Connection.expectEntry(box, { hasLearnedBearerRoute: true }),
        Connection.expectState(box, { generation: 1, prepared: { httpBaseUrl: relay } }),

        // Once it opens, the session moves without passing through a reconnect.
        Connection.setEndpoint(box, { origin: lan, failSocketOpen: false }),
        Connection.stepUntil(box, { step: "30 seconds", maxSteps: 20, preparedUrlIncludes: lan }),
        Connection.expectState(box, { generation: 2, prepared: { httpBaseUrlContains: lan } }),
        Connection.expectWatchedPhases(box, { all: "connected" }),

        // Away from home, only the first reconnect waits for the LAN to answer.
        Connection.setEndpoint(box, { origin: lan, httpSilent: true, socketSilent: true }),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Connection.stepUntil(box, {
          step: "100 millis",
          maxSteps: 20,
          preparedUrl: relay,
          connected: true,
        }),
        Connection.expectState(box, { generation: 3, prepared: { httpBaseUrl: relay } }),
        Story.advance("31 seconds"),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Connection.stepUntil(box, {
          step: "100 millis",
          maxSteps: 3,
          preparedUrl: relay,
          connected: true,
        }),
        Connection.expectState(box, { generation: 4, prepared: { httpBaseUrl: relay } }),
      );
    },
  );

  it.effect(
    "ignores in-flight wakeups during hung setup, times out at 15s, and cancels cleanly on offline",
    () => {
      const setupTimeoutBox = Story.Host.define("env-setup-timeout", {
        label: "Setup Timeout",
        httpBaseUrl: "https://setup-timeout.example.test",
        dpopEnabled: true,
      });

      return Story.make({
        name: "hung-setup-timeout-and-offline-cancel",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [setupTimeoutBox],
      })(
        Story.Relay.linkHost(setupTimeoutBox),
        Connection.setOAuthTokenBehavior(setupTimeoutBox, "hang"),
        Story.Client.registerRelay(setupTimeoutBox),
        Story.Client.awaitPhase(setupTimeoutBox, "connecting"),
        Story.settle(12),
        Connection.expectTransport(setupTimeoutBox, {
          httpRequests: { pathname: "/oauth/token", count: 1 },
        }),
        Connection.remember(setupTimeoutBox),

        Story.Network.wakeup("application-active"),
        Story.advance("5 seconds"),
        Connection.expectTransport(setupTimeoutBox, {
          httpRequests: { pathname: "/oauth/token", count: 1 },
        }),
        Connection.expectState(setupTimeoutBox, { phase: "connecting", failure: null }),

        Story.advance("10 seconds"),
        Connection.expectState(setupTimeoutBox, { failure: { reason: "timeout" } }),
        Story.advance("1 second"),
        Connection.expectTransport(setupTimeoutBox, {
          httpRequests: { pathname: "/oauth/token", increased: true },
        }),

        Story.Network.setStatus("offline"),
        Story.Client.awaitPhase(setupTimeoutBox, "offline"),
        Connection.setOAuthTokenBehavior(setupTimeoutBox, "ok"),
        Story.Network.setStatus("online"),
      );
    },
  );

  it.effect("polls approval-pending at a fixed 4s cadence without advancing backoff", () => {
    const approvalBox = Story.Host.define("env-approval-poll", {
      label: "Approval Box",
      httpBaseUrl: "https://approval-poll.example.test",
      dpopEnabled: true,
    });

    return Story.make({
      name: "approval-pending-4s-cadence",
      initialCloudAccount: { accountId: "account-1" },
      hosts: [approvalBox],
    })(
      Story.Relay.linkHost(approvalBox),
      Connection.setOAuthTokenBehavior(approvalBox, {
        kind: "approval-pending",
        traceId: "trace-approval-pending",
      }),
      Story.Client.registerRelay(approvalBox),
      Connection.stepUntil(approvalBox, {
        step: "200 millis",
        maxSteps: 6,
        phase: ["backoff", "blocked"],
      }),
      Connection.expectState(approvalBox, {
        phase: "backoff",
        failure: { reason: "approval-pending" },
      }),
      Connection.remember(approvalBox),
      Story.advance("4 seconds"),
      Story.Client.awaitPhase(approvalBox, "backoff"),
      Story.advance("4 seconds"),
      Story.Client.awaitPhase(approvalBox, "backoff"),
      Story.advance("4 seconds"),
      Story.Client.awaitPhase(approvalBox, "backoff"),
      Connection.expectTransport(approvalBox, {
        httpRequests: { pathname: "/oauth/token", minIncrease: 3 },
      }),
      Connection.expectState(approvalBox, { minAttempt: 4 }),
    );
  });

  it.effect("holds retries of a connect this device refused to a 30s ceiling", () => {
    const SSH_TEXT = "ssh: connect to host 10.88.99.2 port 22: Permission denied";
    // Each failing SSH environment retries eight times; the delays are what the user waits.
    const retryDelays = (name: string, message: string) => {
      const host = Story.Host.define(`env-ssh-${name}`, {
        label: "meshhost-linux",
        httpBaseUrl: `https://ssh-${name}.example.test`,
      });
      const profile = new SshConnectionProfile({
        connectionId: `ssh-${name}`,
        environmentId: host.environmentId,
        label: "meshhost-linux",
        target: { alias: "mesh-host", hostname: "10.88.99.2", username: "devuser", port: 22 },
      });
      const delays: Array<number> = [];
      const steps = [
        Story.do(`register SSH environment whose setup fails (${name})`, (state) => {
          state.platform.ssh.setPrepareHandler(() => Effect.fail(sshPreparationFailure(message)));
          return state.registry().register(
            new SshConnectionRegistration({
              target: new SshConnectionTarget({
                environmentId: host.environmentId,
                connectionId: profile.connectionId,
                label: profile.label,
              }),
              profile,
              credential: new BearerConnectionCredential({ token: "ssh-token" }),
            }),
          );
        }),
        Story.do(`collect eight retry delays (${name})`, (state) =>
          Effect.gen(function* () {
            for (let attempt = 1; attempt <= 8; attempt += 1) {
              const current = yield* state.awaitState(
                host.environmentId,
                (next) => next.phase === "backoff" && next.attempt === attempt,
                `backoff ${attempt}`,
              );
              const delay = current.retryAt! - (yield* Clock.currentTimeMillis);
              delays.push(delay);
              yield* TestClock.adjust(delay);
            }
          }),
        ),
      ];
      return { host, delays, steps };
    };
    const refused = retryDelays(
      "refused",
      formatSshConnectFailure(
        { kind: "blocked-on-device", cloudflareOne: "not-connected" },
        SSH_TEXT,
      ),
    );
    const blocked = retryDelays(
      "blocked",
      formatSshConnectFailure({ kind: "blocked-on-device" }, SSH_TEXT),
    );
    const unreachable = retryDelays(
      "unreachable",
      formatSshConnectFailure(
        { kind: "unreachable" },
        "ssh: connect to host 10.88.99.2 port 22: No route to host",
      ),
    );

    return Story.make({
      name: "local-refusal-retry-ceiling",
      hosts: [refused.host, blocked.host, unreachable.host],
    })(
      ...refused.steps,
      Story.do("a refused connect never waits longer than 30s", () => {
        expect(refused.delays).toHaveLength(8);
        expect(Math.max(...refused.delays)).toBeLessThanOrEqual(30_000);
        // Held at the ceiling, not reset: the ladder still climbed to it.
        expect(refused.delays.at(-1)).toBeGreaterThanOrEqual(15_000);
      }),
      ...blocked.steps,
      Story.do("nor does one with no known VPN cause", () => {
        expect(blocked.delays).toHaveLength(8);
        expect(Math.max(...blocked.delays)).toBeLessThanOrEqual(30_000);
      }),
      ...unreachable.steps,
      Story.do("any other network failure keeps the full ladder", () => {
        expect(unreachable.delays.at(-1)).toBeGreaterThan(30_000);
      }),
    );
  });

  it.effect(
    "leaves an unanswered SSH password prompt closed on a network change, and asks again when the user returns or retries",
    () => {
      const host = Story.Host.define("env-ssh-prompt", {
        label: "meshhost-linux",
        httpBaseUrl: "https://ssh-prompt.example.test",
      });
      const profile = new SshConnectionProfile({
        connectionId: "ssh-prompt",
        environmentId: host.environmentId,
        label: "meshhost-linux",
        target: { alias: "mesh-host", hostname: "10.88.99.2", username: "devuser", port: 22 },
      });
      // Every setup opens the password prompt, which the user cancels.
      let prompts = 0;
      const expectPrompts = (count: number) =>
        Story.do(`the prompt has opened ${count} time(s)`, (state) =>
          Effect.gen(function* () {
            const current = yield* state.awaitState(
              host.environmentId,
              (next) => next.phase === "blocked",
              "blocked",
            );
            expect(current.lastFailure?.reason).toBe("authentication");
            expect(prompts).toBe(count);
          }),
        );

      return Story.make({ name: "ssh-prompt-unanswered", hosts: [host] })(
        Story.do("register an SSH environment whose password prompt is cancelled", (state) => {
          state.platform.ssh.setPrepareHandler(() =>
            Effect.suspend(() => {
              prompts += 1;
              return Effect.fail(
                new ConnectionBlockedError({
                  reason: "authentication",
                  detail: "SSH authentication cancelled for mesh-host.",
                }),
              );
            }),
          );
          return state.registry().register(
            new SshConnectionRegistration({
              target: new SshConnectionTarget({
                environmentId: host.environmentId,
                connectionId: profile.connectionId,
                label: profile.label,
              }),
              profile,
              credential: new BearerConnectionCredential({ token: "ssh-token" }),
            }),
          );
        }),
        Story.Client.awaitPhase(host, "blocked"),
        expectPrompts(1),

        // A flapping VPN adapter raises this signal for as long as it flaps.
        Story.Network.wakeup("network-changed"),
        Story.settle(),
        Story.advance("1 minute"),
        Story.Network.wakeup("network-changed"),
        Story.settle(),
        expectPrompts(1),

        Story.Network.wakeup("application-active"),
        Story.settle(),
        expectPrompts(2),

        Story.Client.retryNow(host),
        Story.settle(),
        expectPrompts(3),
      );
    },
  );

  it.effect(
    "redials at once on a long wake while the interrupted retry's socket is opening",
    () => {
      const box = Story.Host.define("env-wake-socket-opening", {
        label: "Workstation",
        httpBaseUrl: "https://wake-socket-opening.example.test",
        dpopEnabled: true,
      });
      const holdSocketOpen = (hold: boolean) =>
        Story.Host.configure(box, `hold socket open: ${hold}`, (host) => {
          host.endpointBehavior().socketOpenSilent = hold;
        });
      let socketsSoonAfterWake = 0;

      return Story.make({
        name: "long-wake-while-socket-opening",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Auth.setRelayDpop(box, { expiresInMs: 3_000_000 }),

        Auth.rememberCounts(box),
        holdSocketOpen(true),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Story.advance("400 millis"),
        Auth.expectCounts(box, { socketsDelta: 1 }),

        holdSocketOpen(false),
        Story.Network.wakeup("application-active-long"),
        Story.advance("100 millis"),
        Story.Host.configure(box, "record sockets 100 ms after the wake", (host) => {
          socketsSoonAfterWake = host.sockets.length;
        }),
        // Asserting while the old attempt still closes would hang teardown on the paused clock.
        Story.advance("1 second"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
        Story.do("the wake redialed within 100 ms", () => {
          expect(socketsSoonAfterWake).toBe(3);
        }),
      );
    },
  );

  it.effect("does not count a short session as stable when the wall clock jumps forward", () => {
    const box = Story.Host.define("env-wall-clock-forward", {
      label: "Workstation",
      httpBaseUrl: "https://wall-clock-forward.example.test",
    });

    return withWallClockStep(8 * 3_600_000, (stepWallClock) =>
      Story.make({ name: "wall-clock-forward-step-short-session", hosts: [box] })(
        Story.Client.registerBearer(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        // The first loss retries almost at once and counts on the ladder.
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Story.advance("250 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),

        // Three seconds of session with an 8 hour clock correction in the middle.
        Story.advance("1 second"),
        stepWallClock,
        Story.advance("2 seconds"),
        Connection.remember(box),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Story.advance("1 second"),
        Story.Client.expectPhase(box, "backoff"),
        Connection.expectTransport(box, { socketCountUnchanged: true }),
        Story.advance("3 seconds"),
        Story.Client.awaitConnected(box, { minGeneration: 3 }),
      ),
    );
  });

  it.effect("counts a long session as stable when the wall clock jumps back", () => {
    const box = Story.Host.define("env-wall-clock-back", {
      label: "Workstation",
      httpBaseUrl: "https://wall-clock-back.example.test",
    });

    return withWallClockStep(-2 * 3_600_000, (stepWallClock) =>
      Story.make({ name: "wall-clock-back-step-long-session", hosts: [box] })(
        Story.Client.registerBearer(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Story.advance("250 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),

        // Sixty seconds of session with a 2 hour clock correction in the middle.
        Story.advance("20 seconds"),
        stepWallClock,
        Story.advance("40 seconds"),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        // A stable session's loss is a first loss again, not the ladder's next step.
        Connection.stepUntil(box, { step: "100 millis", maxSteps: 5, connected: true }),
        Story.Client.expectConnected(box, { generation: 3 }),
      ),
    );
  });

  it.effect(
    "backs off when every new session's socket goes silent, and still redials at once on an explicit retry",
    () => {
      const box = Story.Host.define("env-silent-sessions", {
        label: "Mesh Box",
        httpBaseUrl: "https://silent-sessions.example.test",
      });
      const expectNotBackingOff = Story.do("the retry is not waiting out the ladder", (state) =>
        Effect.gen(function* () {
          expect((yield* state.currentState(box.environmentId))?.phase).not.toBe("backoff");
        }),
      );

      return Story.make({ name: "silent-sessions-back-off", hosts: [box] })(
        Story.Client.registerBearer(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        // Every session connects, then its socket delivers nothing while the host answers HTTP.
        Connection.setEndpoint(box, { suppressPong: true }),
        Story.Host.setProbeBehavior(box, { mode: "silent" }),

        // The socket is found silent within 4.5 s. The first such session is replaced almost
        // at once.
        Connection.sendPendingRpc(box),
        Story.advance("6 seconds"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),

        // The second in a row waits out the ladder (4 s at full jitter), the third twice that.
        Connection.sendPendingRpc(box),
        Story.advance("6 seconds"),
        Story.Client.expectPhase(box, "backoff"),
        Connection.expectTransport(box, { socketCount: 2 }),
        Story.advance("4 seconds"),
        Story.Client.awaitConnected(box, { minGeneration: 3 }),
        Connection.sendPendingRpc(box),
        Story.advance("6 seconds"),
        Story.Client.expectPhase(box, "backoff"),
        Story.advance("4500 millis"),
        Story.Client.expectPhase(box, "backoff"),
        Connection.expectTransport(box, { socketCount: 3 }),
        Story.advance("3500 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 4 }),

        // A retry the user asked for still starts over, however young the session is.
        Story.Client.retryNow(box),
        Story.advance("2600 millis"),
        Story.advance("200 millis"),
        expectNotBackingOff,
        Story.Client.awaitConnected(box, { minGeneration: 5 }),
      );
    },
  );

  it.effect("backs off when a young session's own health check goes unanswered", () => {
    const box = Story.Host.define("env-unanswered-check", {
      label: "Mesh Box",
      httpBaseUrl: "https://unanswered-check.example.test",
    });

    return Story.make({ name: "unanswered-own-health-check-backs-off", hosts: [box] })(
      Story.Client.registerBearer(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Story.Host.dropSockets(box),
      Story.Client.awaitPhase(box, "backoff"),
      Story.advance("250 millis"),
      Story.Client.awaitConnected(box, { minGeneration: 2 }),

      // The socket still delivers frames and pongs, but no request is ever answered.
      Story.Host.setProbeBehavior(box, { mode: "silent" }),
      Connection.sendPendingRpc(box),
      Story.advance("3 seconds"),
      Connection.pushDiscovery(box, { availableEditors: ["zed"] }),
      // The check gets its 15 s; the loss then waits out the ladder (4 s at full jitter).
      Story.advance("15500 millis"),
      Story.Client.expectPhase(box, "backoff"),
      Connection.expectTransport(box, { socketCount: 2 }),
      Story.Host.setProbeBehavior(box, { mode: "ok" }),
      Story.advance("4 seconds"),
      Story.Client.awaitConnected(box, { minGeneration: 3 }),
    );
  });

  it.effect(
    "redials a silent socket at once when a retry joins the session's own check, and while the network reports offline",
    () => {
      const box = Story.Host.define("env-silent-socket-asked", {
        label: "Mesh Box",
        httpBaseUrl: "https://silent-socket-asked.example.test",
      });
      const silenceSocket = (silent: boolean) => [
        Connection.setEndpoint(box, { suppressPong: silent }),
        Story.Host.setProbeBehavior(box, { mode: silent ? "silent" : "ok" }),
      ];
      const expectPhaseNot = (phase: "backoff" | "offline") =>
        Story.do(`the environment is not in ${phase}`, (state) =>
          Effect.gen(function* () {
            expect((yield* state.currentState(box.environmentId))?.phase).not.toBe(phase);
          }),
        );

      return Story.make({ name: "silent-socket-asked-and-offline", hosts: [box] })(
        Story.Client.registerBearer(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Story.advance("250 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),

        // The session's own check is already running when the user retries.
        ...silenceSocket(true),
        Connection.sendPendingRpc(box),
        Story.advance("2500 millis"),
        Story.Client.retryNow(box),
        Story.advance("2500 millis"),
        Story.advance("200 millis"),
        expectPhaseNot("backoff"),
        Story.Client.awaitConnected(box, { minGeneration: 3 }),

        // The device reports offline, wrongly: the host still answers, so nobody is parked.
        ...silenceSocket(false),
        Story.Network.setStatus("offline"),
        Story.advance("1 second"),
        Story.Client.expectConnected(box, { generation: 3 }),
        ...silenceSocket(true),
        Connection.sendPendingRpc(box),
        Story.advance("6 seconds"),
        expectPhaseNot("offline"),
        Story.Client.awaitConnected(box, { minGeneration: 4 }),
      );
    },
  );

  it.effect(
    "cools down a route whose sessions keep going silent and connects over the next one",
    () => {
      const preferred = "https://silent-preferred-route.example.test";
      const fallback = "https://silent-fallback-route.example.test";
      const box = Story.Host.define("env-silent-route", {
        label: "Two Routes",
        httpBaseUrl: preferred,
        aliasOrigins: [fallback],
      });

      return Story.make({ name: "silent-route-cools-down", hosts: [box] })(
        // The route paired last goes first among its kind.
        Story.Client.registerBearer(box, {
          httpBaseUrl: fallback,
          connectionId: "bearer:fallback",
        }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: preferred,
          connectionId: "bearer:preferred",
        }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.expectState(box, { prepared: { httpBaseUrl: preferred } }),
        Connection.setEndpoint(box, { origin: preferred, suppressPong: true }),
        Story.Host.setProbeBehavior(box, { mode: "silent" }),

        Connection.sendPendingRpc(box),
        Story.advance("6 seconds"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
        Connection.expectState(box, { prepared: { httpBaseUrl: preferred } }),

        // The second silent session in a row cools the route down for the retry.
        Connection.sendPendingRpc(box),
        Story.advance("6 seconds"),
        Story.advance("4 seconds"),
        Story.Client.awaitConnected(box, { minGeneration: 3 }),
        Connection.expectState(box, { prepared: { httpBaseUrl: fallback } }),
      );
    },
  );

  it.effect(
    "keeps a remote session through an explicit retry when its socket delivers a frame before a slow probe answer",
    () => {
      const box = Story.Host.define("env-retry-slow-probe", {
        label: "Mesh Box",
        httpBaseUrl: "https://retry-slow-probe.example.test",
      });

      return Story.make({ name: "retry-probe-on-slow-remote-session", hosts: [box] })(
        Story.Client.registerBearer(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.remember(box),

        // A busy host answers the probe after 5 s; a frame arrives on the socket meanwhile.
        Story.Host.setProbeBehavior(box, { mode: "ok", delay: "5 seconds" }),
        Story.Client.retryNow(box),
        Story.advance("1 second"),
        Connection.pushDiscovery(box, { availableEditors: ["zed"] }),
        Story.advance("5 seconds"),
        Story.Client.expectConnected(box, { generation: 1 }),
        Connection.expectTransport(box, { socketCountUnchanged: true }),

        // A socket that delivers nothing is still replaced within the quick deadline.
        Story.Client.retryNow(box),
        Story.advance("3500 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
      );
    },
  );

  it.effect(
    "lets an attempt that is opening its socket finish when the user retries, and redials at once if it then fails",
    () => {
      const box = Story.Host.define("env-retry-while-opening", {
        label: "Slow Open",
        httpBaseUrl: "https://retry-while-opening.example.test",
      });
      const holdSocketOpen = (hold: boolean) =>
        Story.Host.configure(box, `hold socket open: ${hold}`, (host) => {
          host.endpointBehavior().socketOpenSilent = hold;
        });
      const awaitSocket = (count: number) =>
        Story.do(`await socket ${count}`, (state) =>
          state
            .host(box)
            .awaitSocket(count - 1)
            .pipe(Effect.asVoid),
        );

      return Story.make({ name: "retry-while-opening", hosts: [box] })(
        // The socket needs 2 s to open; the user retries 1.5 s in.
        Connection.setEndpoint(box, { socketOpenDelay: "2 seconds" }),
        Story.Client.registerBearer(box),
        awaitSocket(1),
        Story.advance("1500 millis"),
        Story.Client.retryNow(box),
        Connection.stepUntil(box, { step: "100 millis", maxSteps: 8, connected: true }),
        Story.Client.expectConnected(box, { generation: 1 }),
        Connection.expectTransport(box, { socketCount: 1 }),

        // That session answered the retry, so a later loss backs off like any first loss.
        Connection.setEndpoint(box, { socketOpenDelay: null }),
        holdSocketOpen(true),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),

        // The next attempt's socket never opens. The retry waits for that attempt's own
        // deadline (15 s to open), then dials again with no backoff in between.
        Story.advance("250 millis"),
        awaitSocket(2),
        holdSocketOpen(false),
        Story.advance("1 second"),
        Story.Client.retryNow(box),
        Story.advance("13 seconds"),
        Connection.expectState(box, { phase: "connecting" }),
        Connection.expectTransport(box, { socketCount: 2 }),
        Story.advance("1 second"),
        Connection.stepUntil(box, { step: "100 millis", maxSteps: 5, connected: true }),
        Story.Client.expectConnected(box, { generation: 2 }),
        Connection.expectTransport(box, { socketCount: 3 }),
      );
    },
  );

  it.effect(
    "times out the setup of an SSH environment that adopts the connection a long wake started",
    () => {
      const tunnelUrl = "http://127.0.0.1:41773";
      const box = Story.Host.define("env-ssh-adopted-setup", {
        label: "SSH Box",
        httpBaseUrl: tunnelUrl,
      });
      const connectionId = "ssh:adopted-setup";
      const sshTarget = {
        alias: "devbox",
        hostname: "devbox.example.test",
        username: "dev",
        port: null,
      };

      return Story.make({ name: "ssh-adopted-setup-timeout", hosts: [box] })(
        Story.do("the desktop opens the SSH tunnel on request", (state) => {
          state.platform.ssh.setPrepareHandler((input) =>
            Effect.succeed({
              bootstrap: {
                target: input.target,
                httpBaseUrl: tunnelUrl,
                wsBaseUrl: tunnelUrl.replace("http", "ws"),
                pairingToken: null,
              },
              bearerToken: input.bearerToken ?? "ssh-token",
            }),
          );
        }),
        Story.Client.register(
          `ssh ${box.environmentId}`,
          new SshConnectionRegistration({
            target: new SshConnectionTarget({
              environmentId: box.environmentId,
              label: "SSH Box",
              connectionId,
            }),
            profile: new SshConnectionProfile({
              connectionId,
              environmentId: box.environmentId,
              label: "SSH Box",
              target: sshTarget,
            }),
            credential: new BearerConnectionCredential({ token: "ssh-token" }),
          }),
        ),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        // After the wake the old socket is silent. The new one opens and answers pings, but
        // its config never arrives.
        Story.do("new sockets never get their config", (state) =>
          Effect.gen(function* () {
            state.host(box).setDeferInitialConfig(yield* Deferred.make<void>());
          }),
        ),
        Story.Host.setProbeBehavior(box, { mode: "silent" }),
        Story.Network.wakeup("application-active-long"),
        Story.advance("3 seconds"),
        Connection.expectState(box, { phase: "connecting" }),

        // 15 s of setup and 75 s for the route that reached synchronizing, then the retry.
        Story.advance("60 seconds"),
        Story.advance("32 seconds"),
        Connection.expectState(box, { failure: { reason: "timeout" }, minAttempt: 2 }),
      );
    },
  );
});
