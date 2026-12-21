import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { persistDeviceState, type DevicePreferencePatch } from "../setup/deviceState";
import { persistPreference } from "./preferenceStorage";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });
describe("durable preference writes", () => {
  it("refuses a caller attempting to patch an authentication or arbitrary key", async () => {
    const patch = { key: "auth-token", value: "excluded" } as unknown as DevicePreferencePatch;
    await expect(persistDeviceState(patch)).rejects.toThrow("Only nonsecret desktop preferences");
    expect(invoke).not.toHaveBeenCalled();
    expect(localStorage.getItem("auth-token")).toBeNull();
  });
  it("keeps a previous theme when its durable replacement fails", async () => {
    localStorage.setItem("alphagsm.theme", "light");
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Unavailable"));
    await expect(persistPreference("alphagsm.theme", null, true)).rejects.toThrow("Unavailable");
    expect(localStorage.getItem("alphagsm.theme")).toBe("light");
  });
});
