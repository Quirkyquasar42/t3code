import { describe, expect, it } from "vite-plus/test";

import {
  isCloudflareOneInterfaceName,
  isPublicFaviconHost,
  isTunnelInterfaceAddress,
} from "./hostClassification.ts";

describe("isPublicFaviconHost", () => {
  it("treats public hosts as public", () => {
    for (const host of [
      "github.com",
      "www.google.com",
      "t3.chat",
      "sub.domain.example.co.uk",
      "8.8.8.8",
      "1.1.1.1",
      "100.200.1.1",
      "172.32.0.1",
      "192.167.1.1",
      "11.0.0.1",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(true);
    }
  });

  it("detects private IPv4 ranges", () => {
    for (const host of [
      "0.0.0.0",
      "10.0.0.1",
      "10.255.255.255",
      "127.0.0.1",
      "192.168.1.10",
      "172.16.0.1",
      "172.31.255.255",
      "169.254.1.1",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
  });

  it("detects the Tailscale 100.64.0.0/10 range", () => {
    for (const host of ["100.64.0.1", "100.100.100.100", "100.126.17.15", "100.127.255.255"]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
    expect(isPublicFaviconHost("100.63.255.255")).toBe(true);
    expect(isPublicFaviconHost("100.128.0.1")).toBe(true);
  });

  it("detects private host names and suffixes", () => {
    for (const host of [
      "localhost",
      "air",
      "printer.local",
      "localhost.localdomain",
      "api.internal",
      "router.home.arpa",
      "home.arpa",
      "box.tailnet.ts.net",
      "AIR.TAILE8BEA7.TS.NET",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
  });
});

describe("isTunnelInterfaceAddress", () => {
  it("accepts only the all-zero MAC of an adapter without a link layer", () => {
    expect(isTunnelInterfaceAddress({ mac: "00:00:00:00:00:00" })).toBe(true);
    expect(isTunnelInterfaceAddress({ mac: "00:15:5d:00:00:01" })).toBe(false);
    expect(isTunnelInterfaceAddress({})).toBe(false);
  });
});

describe("isCloudflareOneInterfaceName", () => {
  it("matches the whole adapter name in any case", () => {
    for (const name of ["CloudflareWARP", "cloudflarewarp"]) {
      expect(isCloudflareOneInterfaceName(name), name).toBe(true);
    }
    for (const name of [
      "CloudflareWARP 2",
      "vEthernet (CloudflareWARP)",
      "utun4",
      "Tailscale",
      "",
    ]) {
      expect(isCloudflareOneInterfaceName(name), name).toBe(false);
    }
  });
});
