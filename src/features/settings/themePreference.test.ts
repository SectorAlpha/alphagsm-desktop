import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveThemePreference } from "../../app/theme";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
beforeEach(() => { vi.mocked(invoke).mockResolvedValue(undefined); });
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });
describe("appearance preference", () => {
  it("durably saves a desktop theme before accepting it", async () => {
    await saveThemePreference("light", true);
    expect(localStorage.getItem("alphagsm.theme")).toBe("light");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("rolls back a failed durable theme write", async () => {
    localStorage.setItem("alphagsm.theme", "light");
    vi.mocked(invoke).mockRejectedValue(new Error("Disk unavailable"));
    await expect(saveThemePreference("dark", true)).rejects.toThrow("Disk unavailable");
    expect(localStorage.getItem("alphagsm.theme")).toBe("light");
  });
  it("changes browser appearance without calling the native state saver", async () => {
    await saveThemePreference("light", false);
    expect(localStorage.getItem("alphagsm.theme")).toBe("light");
    expect(invoke).not.toHaveBeenCalled();
  });
});
