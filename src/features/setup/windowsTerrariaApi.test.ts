import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";
import { inspectWindowsTerrariaSetup, installWindowsTerrariaPrerequisite } from "./windowsTerrariaApi";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isTauriRuntime).mockReturnValue(true);
});

describe("Windows Terraria support bridge", () => {
  it("requests authoritative support for the selected local game", async () => {
    const report = { platform: "windows", applicable: true, status: "missing" };
    vi.mocked(invoke).mockResolvedValue(report);
    expect(await inspectWindowsTerrariaSetup("terraria.vanilla")).toBe(report);
    expect(invoke).toHaveBeenCalledWith("inspect_windows_terraria_setup", { moduleId: "terraria.vanilla" });
  });

  it("starts only the fixed native prerequisite operation with a job identifier", async () => {
    vi.mocked(invoke).mockResolvedValue("support-job");
    expect(await installWindowsTerrariaPrerequisite("support-job", "vc2010-sp1-x86")).toBe("support-job");
    expect(invoke).toHaveBeenCalledWith("install_windows_terraria_prerequisite", { jobId: "support-job", expectedRequirementId: "vc2010-sp1-x86" });
  });

  it("keeps hosted web away from local support inspection and installation", () => {
    vi.mocked(isTauriRuntime).mockReturnValue(false);
    expect(() => inspectWindowsTerrariaSetup("terraria.vanilla")).toThrow(/desktop app/);
    expect(() => installWindowsTerrariaPrerequisite("support-job", "vc2010-sp1-x86")).toThrow(/desktop app/);
    expect(invoke).not.toHaveBeenCalled();
  });
});
