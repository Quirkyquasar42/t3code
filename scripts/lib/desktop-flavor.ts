/**
 * A desktop build that installs beside the official app and shares nothing with it.
 * `id` names everything a path, registry key or HTTP header can see, so it stays ASCII.
 */
export interface DesktopFlavor {
  /** Executable, install folder, Electron profile, CLI launcher, and `.<id>` for the T3 home. */
  readonly id: string;
  readonly displayName: string;
  /** Goes into Electron's User-Agent. */
  readonly asciiName: string;
  readonly appId: string;
  /** First local server port to try; the official app scans up from 3773. */
  readonly backendPort: number;
}

export const DESKTOP_FLAVORS = {
  t3sq: {
    id: "t3sq",
    displayName: "T3²",
    asciiName: "T3sq",
    appId: "local.t3sq.desktop",
    backendPort: 4773,
  },
} as const satisfies Record<string, DesktopFlavor>;

export const DESKTOP_FLAVOR_ENV = "T3CODE_DESKTOP_FLAVOR";

const STAMP_PREFIX = "t3code-desktop-flavor:";

/** Compiled into main.cjs, so packaging can tell which flavor an existing bundle was built for. */
export const desktopFlavorStamp = (flavor: DesktopFlavor | undefined): string =>
  flavor === undefined ? "" : `${STAMP_PREFIX}${flavor.id}`;

export const desktopFlavorFromStamp = (stamp: string): DesktopFlavor | undefined =>
  Object.values(DESKTOP_FLAVORS).find((flavor) => desktopFlavorStamp(flavor) === stamp);

export const isBundledForDesktopFlavor = (
  mainBundle: string,
  flavor: DesktopFlavor | undefined,
): boolean =>
  Object.values(DESKTOP_FLAVORS).every(
    (candidate) => mainBundle.includes(desktopFlavorStamp(candidate)) === (candidate === flavor),
  );

/** Unknown names throw: a typo must not produce a build that uses the official app's data. */
export function resolveDesktopFlavor(id: string | undefined): DesktopFlavor | undefined {
  const name = id?.trim();
  if (!name) return undefined;
  const flavor = Object.values(DESKTOP_FLAVORS).find((candidate) => candidate.id === name);
  if (flavor === undefined) {
    throw new Error(
      `Unknown desktop flavor "${name}". Known flavors: ${Object.keys(DESKTOP_FLAVORS).join(", ")}.`,
    );
  }
  return flavor;
}
