import { beforeEach, describe, expect, it, vi } from "vitest";
import { chooseInstallationFolder, getInstallationFolder, saveInstallationFolder, installationPath } from "./installationFolders";

const native = vi.hoisted(() => ({ invoke: vi.fn(), enabled: true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => native.enabled }));
beforeEach(() => { native.invoke.mockReset(); native.enabled = true; });
describe("installation folder bridge", () => {
  it("preserves literal backslashes in a POSIX installation root", () => {
    expect(installationPath("/srv/games\\", "friday")).toBe("/srv/games\\/friday");
  });
  it("scopes preferences to the selected machine and limits the chooser to its local RPC", async () => {
    native.invoke.mockResolvedValue({ folder: "/srv/games" });
    await getInstallationFolder(null);
    expect(native.invoke).toHaveBeenLastCalledWith("get_installation_folder", { nodeId: null });
    await getInstallationFolder("west");
    expect(native.invoke).toHaveBeenLastCalledWith("get_installation_folder", { nodeId: "west" });
    await saveInstallationFolder("west", "/srv/games");
    expect(native.invoke).toHaveBeenLastCalledWith("save_installation_folder", { nodeId: "west", folder: "/srv/games" });
    await chooseInstallationFolder("D:\\Games");
    expect(native.invoke).toHaveBeenLastCalledWith("choose_installation_folder", { initial: "D:\\Games" });
  });
  it("rejects filesystem and preference operations in hosted mode", async () => {
    native.enabled = false;
    await expect(getInstallationFolder(null)).rejects.toThrow("desktop app");
    await expect(saveInstallationFolder("west", "/srv/games")).rejects.toThrow("desktop app");
    await expect(chooseInstallationFolder(null)).rejects.toThrow("desktop app");
    expect(native.invoke).not.toHaveBeenCalled();
  });
});
