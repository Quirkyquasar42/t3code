import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { connectionRouteKind, connectionRoutes } from "../src/connection/routes.ts";
import * as Story from "../testkit/story/Story.ts";

const { Connection, Onboarding } = Story;

describe("Spec: Routes on a VPN or Mesh", () => {
  it.effect(
    "names the VPN route when a host on one cannot be reached, and names nothing for a LAN host",
    () => {
      const mesh = Story.Host.define("env-vpn-route", {
        label: "Mesh Box",
        httpBaseUrl: "http://100.96.0.7:3773",
      });
      const lan = Story.Host.define("env-lan-route", {
        label: "LAN Box",
        httpBaseUrl: "http://192.168.1.44:3773",
      });

      return Story.make({ name: "vpn-route-unreachable", hosts: [mesh, lan] })(
        Connection.setEndpoint(mesh, { failSocketOpen: true }),
        Connection.setEndpoint(lan, { failSocketOpen: true }),
        Story.Client.registerBearer(mesh),
        Story.Client.registerBearer(lan),
        Story.Client.awaitPhase(mesh, "backoff"),
        Story.Client.awaitPhase(lan, "backoff"),
        Connection.expectState(mesh, {
          failure: {
            tag: "ConnectionTransientError",
            reason: "transport",
            failureCause: "vpn_unreachable",
          },
        }),
        Story.do("the LAN failure names no cause", (state) =>
          Effect.gen(function* () {
            const current = yield* state.currentState(lan.environmentId);
            expect(current?.lastFailure?.reason).toBe("transport");
            expect(current?.lastFailure?.failureCause).toBeUndefined();
          }),
        ),
      );
    },
  );

  it.effect(
    "learns an address the host found on a tunnel adapter as VPN and keeps that through direct pairing",
    () => {
      const meshOrigin = "http://10.88.99.2:3773";
      const host = Story.Host.define("env-mesh-learned", {
        label: "Mesh Studio",
        httpBaseUrl: "https://mesh-studio.example.test",
        aliasOrigins: [meshOrigin],
        dpopEnabled: true,
        capabilities: {
          repositoryIdentity: true,
          connectionProbe: true,
          accessTokenRenewal: true,
          sessionKeyPairing: true,
        },
      });
      const meshRoute = (expected: { readonly learned: boolean }) =>
        Story.do(`the mesh route is VPN (${expected.learned ? "learned" : "paired"})`, (state) =>
          Effect.gen(function* () {
            const entry = (yield* SubscriptionRef.get(state.registry().entries)).get(
              host.environmentId,
            );
            const route = connectionRoutes(entry!).find((candidate) => {
              const profile = Option.getOrNull(candidate.profile);
              return (
                profile?._tag === "BearerConnectionProfile" &&
                profile.httpBaseUrl.startsWith(meshOrigin)
              );
            });
            expect(route).toBeDefined();
            expect(connectionRouteKind(route!)).toBe("vpn");
            expect(Option.getOrThrow(route!.profile)).toMatchObject(
              expected.learned
                ? { vpn: true, learned: true }
                : { vpn: true, pairedOver: "t3-connect" },
            );
          }),
        );

      return Story.make({
        name: "mesh-address-learned-as-vpn",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [host],
      })(
        Story.Relay.linkHost(host, { httpBaseUrl: "https://mesh-studio.example.test" }),
        Story.Client.registerRelay(host),
        Story.Client.awaitConnected(host, { minGeneration: 1 }),
        Connection.pushDiscovery(host, {
          directEndpoints: [{ httpBaseUrl: meshOrigin, kind: "lan", vpn: true }],
        }),
        Story.settle(12),
        meshRoute({ learned: true }),

        Onboarding.pairDirectly(host),
        Onboarding.expectRoutes(host, { pairedOverConnect: true }),
        meshRoute({ learned: false }),
      );
    },
  );
});
