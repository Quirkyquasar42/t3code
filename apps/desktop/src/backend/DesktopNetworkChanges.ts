import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import * as DesktopNetworkInterfaces from "./DesktopNetworkInterfaces.ts";

const POLL_INTERVAL_MS = 5_000;
const SETTLE_MS = 1_000;
// Each signal resets every environment's retry ladder, so a flapping adapter must not send one per flap.
const MIN_SIGNAL_INTERVAL_MS = 30_000;

/**
 * Tells when this computer gains an IPv4 address, such as a VPN or mesh adapter that comes back
 * minutes after a wake. Electron has no event for it. Watches nothing until `layer` is provided.
 */
export const DesktopNetworkChanges = Context.Reference<{
  readonly onAddressAdded: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>;
}>("@t3tools/desktop/backend/DesktopNetworkChanges", {
  defaultValue: () => ({ onAddressAdded: () => Effect.void }),
});

// IPv6 is left out: privacy addresses rotate without a change of network.
const addressKeys = (interfaces: DesktopNetworkInterfaces.NetworkInterfaces): ReadonlySet<string> =>
  new Set(
    Object.entries(interfaces).flatMap(([name, addresses]) =>
      (addresses ?? [])
        .filter(
          (address) =>
            !address.internal &&
            address.family === "IPv4" &&
            !address.address.startsWith("169.254."),
        )
        .map((address) => `${name}|${address.address}`),
    ),
  );

/** @public */
export const make = Effect.gen(function* () {
  const networkInterfaces = yield* DesktopNetworkInterfaces.DesktopNetworkInterfaces;
  const readKeys = networkInterfaces.read.pipe(
    Effect.map(addressKeys),
    // One failed OS call must not end the watch.
    Effect.catchDefect(() => Effect.succeed(null)),
  );

  const watch = Effect.fnUntraced(function* (listener: () => void) {
    let known = yield* readKeys;
    let unsignalled: ReadonlySet<string> = new Set();
    let signalledAt: number | null = null;
    let delay = POLL_INTERVAL_MS;

    while (true) {
      yield* Effect.sleep(Duration.millis(delay));
      delay = POLL_INTERVAL_MS;
      const current = yield* readKeys;
      if (current === null) continue;
      const previous = known ?? current;
      known = current;

      const added = current.difference(previous);
      // An address that left again before its signal is no longer a path worth trying.
      unsignalled = unsignalled.union(added).intersection(current);
      if (added.size > 0 || previous.size !== current.size) {
        if (unsignalled.size > 0) delay = SETTLE_MS;
        continue;
      }
      if (unsignalled.size === 0) continue;

      // Monotonic: a wall clock corrected after a wake would stretch or skip the interval.
      const now = Number((yield* Clock.monotonicTimeNanos) / 1_000_000n);
      const wait = signalledAt === null ? 0 : signalledAt + MIN_SIGNAL_INTERVAL_MS - now;
      if (wait > 0) {
        delay = Math.min(wait, POLL_INTERVAL_MS);
        continue;
      }
      unsignalled = new Set();
      signalledAt = now;
      listener();
    }
  });

  return {
    onAddressAdded: (listener: () => void) =>
      watch(listener).pipe(Effect.forkScoped({ startImmediately: true }), Effect.asVoid),
  };
});

export const layer = Layer.effect(DesktopNetworkChanges, make);
