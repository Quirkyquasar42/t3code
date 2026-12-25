import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopNetworkChanges from "./DesktopNetworkChanges.ts";
import * as DesktopNetworkInterfaces from "./DesktopNetworkInterfaces.ts";

type Interfaces = DesktopNetworkInterfaces.NetworkInterfaces;

const ipv4 = (address: string) => [{ address, family: "IPv4", internal: false }];
const wifi: Interfaces = { "Wi-Fi": ipv4("192.168.1.10") };
const mesh: Interfaces = { ...wifi, CloudflareWARP: ipv4("10.88.99.9") };

/** Applies each `[second, interfaces]` step on time and returns the seconds at which signals arrived. */
const signalsAt = (
  steps: ReadonlyArray<readonly [atSecond: number, interfaces: Interfaces | Error]>,
  untilSecond: number,
) =>
  Effect.gen(function* () {
    let current: Interfaces | Error = wifi;
    let second = 0;
    let reads = 0;
    const signals: number[] = [];
    const layerInterfaces = Layer.succeed(DesktopNetworkInterfaces.DesktopNetworkInterfaces, {
      read: Effect.suspend(() => {
        reads += 1;
        return current instanceof Error ? Effect.die(current) : Effect.succeed(current);
      }),
    });
    const clock = yield* Clock.Clock;
    const startedAt = clock.currentTimeMillisUnsafe();
    yield* Effect.gen(function* () {
      const changes = yield* DesktopNetworkChanges.DesktopNetworkChanges;
      yield* changes.onAddressAdded(() => {
        signals.push((clock.currentTimeMillisUnsafe() - startedAt) / 1_000);
      });
      for (const [atSecond, interfaces] of steps) {
        yield* TestClock.adjust(`${atSecond - second} seconds`);
        second = atSecond;
        current = interfaces;
      }
      yield* TestClock.adjust(`${untilSecond - second} seconds`);
    }).pipe(
      Effect.provide(DesktopNetworkChanges.layer.pipe(Layer.provide(layerInterfaces))),
      Effect.scoped,
    );
    return { signals, reads };
  });

describe("DesktopNetworkChanges", () => {
  it.effect.each([
    { name: "an unchanged network", steps: [], until: 120, expected: [] },
    { name: "a mesh adapter that returns", steps: [[7, mesh]], until: 120, expected: [11] },
    {
      name: "a new address on a known adapter",
      steps: [[7, { "Wi-Fi": ipv4("10.0.0.4") }]],
      until: 120,
      expected: [11],
    },
    {
      name: "a removed adapter",
      steps: [
        [2, mesh],
        [40, wifi],
      ],
      until: 120,
      expected: [6],
    },
    {
      name: "adapters that come up one after another",
      steps: [
        [2, { ...wifi, Ethernet: ipv4("192.168.1.11") }],
        [5.5, { ...mesh, Ethernet: ipv4("192.168.1.11") }],
      ],
      until: 120,
      expected: [7],
    },
    {
      name: "a flapping adapter: at once, then at most every 30 s",
      steps: [
        [2, mesh],
        [8, wifi],
        [12, mesh],
        [18, wifi],
        [22, mesh],
      ],
      until: 120,
      expected: [6, 36],
    },
    {
      name: "a flap that ends with the adapter gone",
      steps: [
        [2, mesh],
        [8, wifi],
        [12, mesh],
        [18, wifi],
      ],
      until: 120,
      expected: [6],
    },
    {
      name: "loopback, IPv6 and self-assigned addresses",
      steps: [
        [
          2,
          {
            ...wifi,
            lo: [{ address: "127.0.0.2", family: "IPv4", internal: true }],
            Ethernet: [
              { address: "169.254.10.20", family: "IPv4", internal: false },
              { address: "2001:db8::5", family: "IPv6", internal: false },
            ],
          },
        ],
      ],
      until: 120,
      expected: [],
    },
    {
      name: "a failed read, without giving up",
      steps: [
        [2, new Error("uv_interface_addresses failed")],
        [12, wifi],
        [22, mesh],
      ],
      until: 120,
      expected: [26],
    },
  ] satisfies ReadonlyArray<{
    name: string;
    steps: ReadonlyArray<readonly [number, Interfaces | Error]>;
    until: number;
    expected: ReadonlyArray<number>;
  }>)("handles $name", ({ steps, until, expected }) =>
    Effect.gen(function* () {
      assert.deepEqual((yield* signalsAt(steps, until)).signals, [...expected]);
    }),
  );

  it.effect("reads the interfaces once every 5 s while nothing changes", () =>
    Effect.gen(function* () {
      assert.equal((yield* signalsAt([], 60)).reads, 13);
    }),
  );
});
