import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { DESKTOP_PREFERENCES_CHANGED, readDesktopPreferences, saveDesktopPreferences } from "./desktopPreferences";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
beforeEach(() => { vi.mocked(invoke).mockResolvedValue(undefined); });
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
describe("desktop preferences", () => {
  it("defaults to automatic checks and ignores malformed stored values", () => {
    expect(readDesktopPreferences()).toEqual({ automaticUpdates: true });
    localStorage.setItem("alphagsm.desktopPreferences", '{"automaticUpdates":"no","token":"excluded"}');
    expect(readDesktopPreferences()).toEqual({ automaticUpdates: true });
  });
  it("persists only its preference and announces a successful durable save", async () => {
    const listener = vi.fn(); window.addEventListener(DESKTOP_PREFERENCES_CHANGED, listener);
    await saveDesktopPreferences({ automaticUpdates: false });
    expect(invoke).toHaveBeenCalled();
    expect(readDesktopPreferences()).toEqual({ automaticUpdates: false });
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(DESKTOP_PREFERENCES_CHANGED, listener);
  });
  it("restores the previous preference and emits no change when durable storage fails", async () => {
    await saveDesktopPreferences({ automaticUpdates: true });
    vi.mocked(invoke).mockRejectedValue(new Error("Storage unavailable"));
    const listener = vi.fn(); window.addEventListener(DESKTOP_PREFERENCES_CHANGED, listener);
    await expect(saveDesktopPreferences({ automaticUpdates: false })).rejects.toThrow("Storage unavailable");
    expect(readDesktopPreferences()).toEqual({ automaticUpdates: true });
    expect(listener).not.toHaveBeenCalled(); window.removeEventListener(DESKTOP_PREFERENCES_CHANGED, listener);
  });
});
