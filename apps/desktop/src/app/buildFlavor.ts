import {
  desktopFlavorFromStamp,
  type DesktopFlavor,
} from "../../../../scripts/lib/desktop-flavor.ts";

declare const __T3CODE_BUILD_DESKTOP_FLAVOR__: string | undefined;

/** The flavor this bundle was built for; undefined in the official app. */
export const buildFlavor: DesktopFlavor | undefined = desktopFlavorFromStamp(
  typeof __T3CODE_BUILD_DESKTOP_FLAVOR__ === "undefined" ? "" : __T3CODE_BUILD_DESKTOP_FLAVOR__,
);
