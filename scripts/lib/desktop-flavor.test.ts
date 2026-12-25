import { expect, it } from "vite-plus/test";

import {
  DESKTOP_FLAVORS,
  desktopFlavorFromStamp,
  desktopFlavorStamp,
  isBundledForDesktopFlavor,
  resolveDesktopFlavor,
} from "./desktop-flavor.ts";

const { t3sq } = DESKTOP_FLAVORS;

it("rejects a misspelled flavor instead of building the official app", () => {
  expect(() => resolveDesktopFlavor("t3sqq")).toThrow(/Unknown desktop flavor "t3sqq"/);
  expect(resolveDesktopFlavor(" t3sq ")).toBe(t3sq);
  expect(resolveDesktopFlavor("")).toBeUndefined();
});

it("reads back the flavor a bundle was stamped with", () => {
  expect(desktopFlavorFromStamp(desktopFlavorStamp(t3sq))).toBe(t3sq);
  expect(desktopFlavorFromStamp(desktopFlavorStamp(undefined))).toBeUndefined();
});

// --skip-build packages whatever main.cjs is there; the official one would open ~/.t3.
it("tells a bundle left over from another flavor", () => {
  const officialBundle = `const flavor = read("${desktopFlavorStamp(undefined)}");`;
  const flavoredBundle = `const flavor = read("${desktopFlavorStamp(t3sq)}");`;
  expect(isBundledForDesktopFlavor(officialBundle, undefined)).toBe(true);
  expect(isBundledForDesktopFlavor(flavoredBundle, t3sq)).toBe(true);
  expect(isBundledForDesktopFlavor(officialBundle, t3sq)).toBe(false);
  expect(isBundledForDesktopFlavor(flavoredBundle, undefined)).toBe(false);
});

it("keeps every name that Windows paths, the registry and HTTP headers see in ASCII", () => {
  for (const flavor of Object.values(DESKTOP_FLAVORS)) {
    expect(`${flavor.id} ${flavor.asciiName} ${flavor.appId}`).toMatch(/^[\x20-\x7e]+$/);
  }
});
