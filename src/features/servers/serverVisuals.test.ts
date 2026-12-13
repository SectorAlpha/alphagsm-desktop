import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SERVER_BANNER_MAX_HEIGHT,
  SERVER_BANNER_MAX_WIDTH,
  getServerLogoFallbackText,
  getScaledBannerDimensions,
  resolveServerVisualSummary,
  loadServerBannerOverrides,
  persistServerBannerOverrides,
  subscribeServerBannerOverrides,
  SERVER_BANNER_OVERRIDE_STORAGE_KEY,
} from "./serverVisuals";

describe("serverVisuals", () => {
  it("leaves already bounded banner dimensions unchanged", () => {
    expect(getScaledBannerDimensions(1200, 675)).toEqual({ width: 1200, height: 675 });
  });

  it("scales oversized banners down to fit the configured bounds", () => {
    const scaled = getScaledBannerDimensions(4000, 3000);

    expect(scaled.width).toBeLessThanOrEqual(SERVER_BANNER_MAX_WIDTH);
    expect(scaled.height).toBeLessThanOrEqual(SERVER_BANNER_MAX_HEIGHT);
    expect(scaled).toEqual({ width: 1200, height: 900 });
  });

  it("falls back to a safe default when dimensions are invalid", () => {
    expect(getScaledBannerDimensions(0, 0)).toEqual({
      width: SERVER_BANNER_MAX_WIDTH,
      height: Math.round(SERVER_BANNER_MAX_WIDTH * 0.5625),
    });
  });

  it("derives fallback logo initials from the server name", () => {
    expect(getServerLogoFallbackText({ id: "ops-sandbox-01", name: "Ops Sandbox" })).toBe("OS");
  });

  it("uses placeholder artwork and initials for unknown servers", () => {
    const visual = resolveServerVisualSummary({ id: "ops-sandbox-01", name: "Ops Sandbox" });

    expect(visual.artwork.label).toBe("Placeholder Visual");
    expect(visual.artwork.officialLogoSrc).toBeUndefined();
    expect(visual.logoFallbackText).toBe("OS");
  });
});

describe("banner preference changes", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("notifies same-window subscribers after persistence and stops after unsubscribe", () => {
    const observed: unknown[] = [];
    const unsubscribe = subscribeServerBannerOverrides(() => observed.push(loadServerBannerOverrides()));
    try {
      const scopedKey = JSON.stringify(["ssh", "west", "tf2-main"]);
      const saved = { [scopedKey]: { kind: "preset" as const, style: "teal" as const } };
      persistServerBannerOverrides(saved);
      expect(observed).toEqual([saved]);
      unsubscribe();
      persistServerBannerOverrides({});
      expect(observed).toEqual([saved]);
    } finally {
      unsubscribe();
    }
  });

  it("filters unrelated storage events and stops observing both event sources after cleanup", () => {
    const changed = vi.fn();
    const unsubscribe = subscribeServerBannerOverrides(changed);
    const emitStorage = (key: string | null, storageArea: Storage) => window.dispatchEvent(new StorageEvent("storage", { key, storageArea }));
    try {
      emitStorage("another-preference", localStorage);
      emitStorage(SERVER_BANNER_OVERRIDE_STORAGE_KEY, sessionStorage);
      expect(changed).not.toHaveBeenCalled();
      emitStorage(SERVER_BANNER_OVERRIDE_STORAGE_KEY, localStorage);
      expect(changed).toHaveBeenCalledTimes(1);
      emitStorage(null, localStorage);
      expect(changed).toHaveBeenCalledTimes(2);
      unsubscribe();
      emitStorage(SERVER_BANNER_OVERRIDE_STORAGE_KEY, localStorage);
      persistServerBannerOverrides({});
      expect(changed).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  it("does not announce a preference that could not be saved", () => {
    const changed = vi.fn();
    const unsubscribe = subscribeServerBannerOverrides(changed);
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("Storage quota exceeded."); });
    try {
      expect(() => persistServerBannerOverrides({ "tf2-main": { kind: "preset", style: "teal" } })).toThrow("Storage quota exceeded.");
      expect(changed).not.toHaveBeenCalled();
      expect(localStorage.getItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY)).toBeNull();
    } finally {
      unsubscribe();
    }
  });
});
