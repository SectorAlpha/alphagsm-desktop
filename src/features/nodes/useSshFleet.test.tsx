import "@testing-library/jest-dom/vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SshNode, SshNodeServer } from "../../domain/models";
import { createJobRecord } from "../jobs/jobStore";
import { SshNodeError } from "./sshFailure";
import { useSshFleet } from "./useSshFleet";

const { listNodes, listServers, desktop, sharedJobs } = vi.hoisted(() => ({
  listNodes: vi.fn(), listServers: vi.fn(), desktop: vi.fn(), sharedJobs: { jobs: [] as import("../jobs/jobStore").JobRecord[] },
}));
vi.mock("./sshNodes", () => ({ listSshNodes: listNodes, listSshNodeServers: listServers }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: desktop }));
vi.mock("../jobs/useJobStream", () => ({ useSharedJobs: () => sharedJobs }));
afterEach(cleanup);

function node(id: string): SshNode {
  return { id, name: `Machine ${id}`, host: `${id}.example`, user: "operator", port: 22,
    identityFile: null, jump: null, remoteBin: "alphagsm", remoteDataPath: ".alphagsm/conf", remoteApiPort: null };
}
function inventory(nodeId: string, serverId: string): SshNodeServer[] { return [{ nodeId, serverId }]; }
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function renderFleet(path = "/servers") {
  return renderHook(() => useSshFleet(), { wrapper: ({ children }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter> });
}

describe("useSshFleet", () => {
  beforeEach(() => { sharedJobs.jobs = []; desktop.mockReturnValue(true); listNodes.mockReset(); listServers.mockReset(); listNodes.mockResolvedValue([node("a"), node("b")]); listServers.mockResolvedValue([]); });

  it.each([
    ["create", "completed"], ["create", "failed"], ["setup", "completed"], ["setup", "failed"],
  ] as const)("refreshes only the submitted machine when background %s becomes %s", async (command, status) => {
    const job = createJobRecord(command, { serverId: "new-server", target: { transport: "ssh", nodeId: "a" } });
    sharedJobs.jobs = [job];
    const { result, rerender } = renderFleet();
    await waitFor(() => expect(result.current.loading).toBe(false));
    listServers.mockResolvedValue(inventory("a", "new-server"));
    sharedJobs.jobs = [{ ...job, status, finishedAt: Date.now() }];
    rerender();
    await waitFor(() => expect(result.current.inventoryByNode.a.servers).toEqual(inventory("a", "new-server")));
    expect(listServers.mock.calls.filter(([id]) => id === "a")).toHaveLength(2);
    expect(listServers.mock.calls.filter(([id]) => id === "b")).toHaveLength(1);
    rerender();
    expect(listServers).toHaveBeenCalledTimes(3);
  });

  it("loads machines independently and retries one failure without erasing another inventory", async () => {
    const slow = deferred<SshNodeServer[]>();
    listServers.mockImplementation((id: string) => id === "a" ? slow.promise : Promise.reject("Host key is not trusted."));
    const { result } = renderFleet();
    await waitFor(() => expect(result.current.inventoryByNode.b.error).toBe("Host key is not trusted."));
    expect(result.current.inventoryByNode.a.loading).toBe(true);
    await act(async () => { slow.resolve(inventory("a", "tf2-main")); });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.inventoryByNode.a.servers).toEqual(inventory("a", "tf2-main"));
    listServers.mockResolvedValue(inventory("b", "cs2"));
    await act(async () => { await result.current.retryNode("b"); });
    expect(result.current.inventoryByNode.b).toEqual({ servers: inventory("b", "cs2"), loading: false, error: null, attempt: expect.any(Number), lastSeen: expect.any(Number) });
    expect(result.current.inventoryByNode.a.servers).toEqual(inventory("a", "tf2-main"));
    expect(listNodes).toHaveBeenCalledTimes(1);
    expect(listServers.mock.calls.filter(([id]) => id === "a")).toHaveLength(1);
  });

  it("keeps the last known servers and when they were seen after a machine fails", async () => {
    listNodes.mockResolvedValue([node("a")]);
    listServers.mockResolvedValue(inventory("a", "tf2-main"));
    const { result } = renderFleet();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const seen = result.current.inventoryByNode.a.lastSeen;
    expect(seen).toEqual(expect.any(Number));
    listServers.mockRejectedValueOnce(new SshNodeError("a.example didn't respond in time.", "timed-out", {}));
    await act(async () => { await result.current.retryNode("a"); });
    expect(result.current.inventoryByNode.a).toMatchObject({
      servers: inventory("a", "tf2-main"), lastSeen: seen, kind: "timed-out", error: "a.example didn't respond in time.",
    });
  });

  it("drops a machine's old inventory when its connection is saved, and skips it in a pending refresh", async () => {
    const saved = deferred<SshNode[]>();
    listNodes.mockReturnValue(saved.promise);
    listServers.mockResolvedValue(inventory("b", "cs2"));
    const { result } = renderFleet();
    await act(async () => { result.current.saveNode(node("b")); });
    await act(async () => { saved.resolve([node("a")]); });
    expect(result.current.nodes.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(listServers.mock.calls.filter(([id]) => id === "b")).toHaveLength(1);
  });

  it("retains successful inventories when refreshing the saved machine list fails", async () => {
    listServers.mockImplementation((id: string) => Promise.resolve(inventory(id, "tf2-main")));
    const { result } = renderFleet();
    await waitFor(() => expect(result.current.loading).toBe(false));
    listNodes.mockRejectedValueOnce(new Error("Could not read machine profiles."));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).toBe("Could not read machine profiles.");
    expect(result.current.inventoryByNode.a.servers).toEqual(inventory("a", "tf2-main"));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).toBeNull();
  });

  it("ignores an older saved-node response after a newer refresh", async () => {
    const old = deferred<SshNode[]>();
    listNodes.mockReturnValueOnce(old.promise).mockResolvedValue([node("b")]);
    const { result } = renderFleet();
    await act(async () => { await result.current.refresh(); });
    await act(async () => { old.resolve([node("a")]); });
    expect(result.current.nodes.map(({ id }) => id)).toEqual(["b"]);
    expect(listServers).not.toHaveBeenCalledWith("a");
  });

  it("ignores an older per-machine result after retry", async () => {
    const old = deferred<SshNodeServer[]>();
    listNodes.mockResolvedValue([node("a")]);
    listServers.mockReturnValueOnce(old.promise).mockResolvedValue(inventory("a", "new"));
    const { result } = renderFleet();
    await waitFor(() => expect(listServers).toHaveBeenCalledTimes(1));
    await act(async () => { await result.current.retryNode("a"); });
    expect(result.current.loading).toBe(false);
    await act(async () => { old.resolve(inventory("a", "old")); });
    expect(result.current.inventoryByNode.a.servers).toEqual(inventory("a", "new"));
    expect(result.current.loading).toBe(false);
  });

  it("keeps a current retry loading if saved-node refresh fails while it runs", async () => {
    listNodes.mockResolvedValueOnce([node("a")]);
    const { result } = renderFleet();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const savedNodes = deferred<SshNode[]>();
    const current = deferred<SshNodeServer[]>();
    listNodes.mockReturnValueOnce(savedNodes.promise);
    listServers.mockReturnValueOnce(current.promise);
    let refresh!: Promise<void>;
    let retry!: Promise<void>;
    act(() => { refresh = result.current.refresh(); retry = result.current.retryNode("a"); });
    await act(async () => { savedNodes.reject(new Error("Profiles unavailable.")); await refresh; });
    expect(result.current.inventoryByNode.a.loading).toBe(true);
    await act(async () => { current.resolve(inventory("a", "current")); await retry; });
    expect(result.current.loading).toBe(false);
    expect(result.current.inventoryByNode.a.servers).toEqual(inventory("a", "current"));
  });

  it("ignores a retry result superseded by global refresh and removed machines", async () => {
    listNodes.mockResolvedValueOnce([node("a")]).mockResolvedValueOnce([node("b")]);
    const old = deferred<SshNodeServer[]>();
    const { result } = renderFleet();
    await waitFor(() => expect(result.current.loading).toBe(false));
    listServers.mockReturnValueOnce(old.promise).mockResolvedValue(inventory("b", "current"));
    let retry!: Promise<void>;
    act(() => { retry = result.current.retryNode("a"); });
    await act(async () => { await result.current.refresh(); });
    await act(async () => { old.resolve(inventory("a", "removed")); await retry; });
    expect(result.current.nodes.map(({ id }) => id)).toEqual(["b"]);
    expect(result.current.inventoryByNode.a).toBeUndefined();
    expect(result.current.inventoryByNode.b.servers).toEqual(inventory("b", "current"));
  });

  it("does not continue inventory discovery after unmount", async () => {
    const pending = deferred<SshNode[]>();
    listNodes.mockReturnValue(pending.promise);
    const { unmount } = renderFleet();
    unmount();
    await act(async () => { pending.resolve([node("a")]); });
    expect(listServers).not.toHaveBeenCalled();
  });

  it("never invokes the SSH bridge in a browser, including refresh and retry", async () => {
    desktop.mockReturnValue(false);
    const { result } = renderFleet();
    await act(async () => { await result.current.refresh(); await result.current.retryNode("a"); });
    expect(result.current.available).toBe(false);
    expect(result.current.nodes).toEqual([]);
    expect(listNodes).not.toHaveBeenCalled();
    expect(listServers).not.toHaveBeenCalled();
  });

  it.each(["local", "local-missing-install", "local-placeholder", "authed-remote", "ssh-fleet"])("uses only fixtures for the %s scenario even in desktop runtime", async (scenario) => {
    const { result } = renderFleet(`/servers?scenario=${scenario}`);
    await act(async () => { await result.current.refresh(); await result.current.retryNode("ssh-west"); });
    expect(listNodes).not.toHaveBeenCalled();
    expect(listServers).not.toHaveBeenCalled();
    if (scenario === "ssh-fleet") {
      expect(result.current.nodes.length).toBeGreaterThanOrEqual(2);
      expect(result.current.inventoryByNode["ssh-west"].servers[0].serverId).toBe(result.current.inventoryByNode["ssh-east"].servers[0].serverId);
      expect(result.current.inventoryByNode["ssh-offline"].error).toMatch(/host key/i);
    } else {
      expect(result.current.nodes).toEqual([]);
    }
  });
});
