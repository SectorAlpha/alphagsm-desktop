import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateDeviceState, persistDeviceState } from "./deviceState";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });
describe("durable desktop checkpoints", () => {
  it("restores only the setup fields before loading the application", async () => {
    vi.mocked(invoke).mockResolvedValue({ "alphagsm.guidedSetupDrafts": '{"version":1}', "auth-token": "excluded" });
    await hydrateDeviceState();
    expect(localStorage.getItem("alphagsm.guidedSetupDrafts")).toBe('{"version":1}');
    expect(localStorage.getItem("auth-token")).toBeNull();
  });
  it("hydrates and persists nonsecret desktop preferences and appearance", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ "alphagsm.desktopPreferences": '{"automaticUpdates":false}', "alphagsm.theme": "light", "controller-token": "excluded" });
    await hydrateDeviceState();
    expect(localStorage.getItem("alphagsm.desktopPreferences")).toBe('{"automaticUpdates":false}');
    expect(localStorage.getItem("alphagsm.theme")).toBe("light");
    expect(localStorage.getItem("controller-token")).toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await persistDeviceState();
    expect(invoke).toHaveBeenLastCalledWith("save_guided_state", { values: {
      "alphagsm.desktopPreferences": '{"automaticUpdates":false}', "alphagsm.theme": "light",
    } });
  });
  it("keeps credentials out of the native checkpoint and reports storage errors", async () => {
    localStorage.setItem("auth-token", "excluded");
    localStorage.setItem("alphagsm.guidedSetupDrafts", '{"name":"Friday"}');
    vi.mocked(invoke).mockRejectedValue(new Error("Read-only storage"));
    await expect(persistDeviceState()).rejects.toThrow("Read-only storage");
    expect(invoke).toHaveBeenCalledWith("save_guided_state", { values: {
      "alphagsm.guidedSetupDrafts": '{"name":"Friday"}',
    } });
  });
});
