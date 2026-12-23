import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ native: true, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => mock.native }));
import { grantFor, importControlProfile, listControlProfiles, requestControl, removeControlProfile, type AccessList } from "./controlAccess";
beforeEach(() => { vi.clearAllMocks(); mock.native = true; mock.invoke.mockResolvedValue([]); });
describe("delegated access bridge", () => {
  it("passes only the profile id and operation after import", async () => {
    await importControlProfile("Server", "private-import");
    expect(mock.invoke).toHaveBeenCalledWith("import_control_profile", { name: "Server", profileJson: "private-import" });
    await requestControl("profile", "access.list", {});
    expect(mock.invoke).toHaveBeenLastCalledWith("request_control_access", { profileId: "profile", operation: "access.list", params: {} });
    await removeControlProfile("profile");
    expect(mock.invoke).toHaveBeenLastCalledWith("remove_control_profile", { profileId: "profile" });
  });
  it("guards native access in a browser", async () => {
    mock.native = false;
    await expect(listControlProfiles()).rejects.toThrow(/desktop app/);
    expect(mock.invoke).not.toHaveBeenCalled();
  });
  it("does not retry denied requests or echo arbitrary native failures", async () => {
    mock.invoke.mockRejectedValue("unexpected private data");
    await expect(requestControl("profile", "access.list", {})).rejects.toThrow("Server access is unavailable.");
    expect(mock.invoke).toHaveBeenCalledTimes(1);
  });
  it("requires the resource, action, recipient and unexpired grant to agree", () => {
    const resource = { id: "server", name: "Server", kind: "container", actions: ["start" as const], grants: ["grant"] };
    const access: AccessList = { resources: [resource], grants: [{ id: "grant", issuer: "owner", recipient: "me", parentId: null, resources: ["server"], actions: ["start"], expiresAt: Date.now() / 1000 + 60, canDelegate: false, depth: 0 }] };
    expect(grantFor(resource, "start", access, "me")?.id).toBe("grant");
    expect(grantFor(resource, "stop", access, "me")).toBeUndefined();
    expect(grantFor(resource, "start", access, "other")).toBeUndefined();
    access.grants[0].active = false;
    expect(grantFor(resource, "start", access, "me")).toBeUndefined();
    access.grants[0].active = true;
    access.grants[0].expiresAt = 1;
    expect(grantFor(resource, "start", access, "me")).toBeUndefined();
  });
});
