import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerTelemetry } from "./useServerTelemetry";
import { serverIdentity, type ServerTarget } from "./serverTargets";
const { inspect } = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock("./serverTelemetry", () => ({ inspectServerTelemetry: inspect }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
afterEach(() => { cleanup(); vi.useRealTimers(); });
beforeEach(() => { vi.useFakeTimers(); inspect.mockReset(); });
const target = (id: string, source: ServerTarget = { transport: "local" }) => ({ id, source });
const online = { state: "online", playerCount: 0, maxPlayers: 8, map: "c1m1_hotel", checkedAt: 1234, error: null };
describe("automatic server telemetry", () => {
  it("checks on selection, preserves zero players, and polls every 30 seconds", async () => {
    inspect.mockResolvedValue(online);
    const server = target("poll-test");
    const { result, unmount } = renderHook(() => useServerTelemetry([server]));
    await act(async () => {});
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(result.current.byId[serverIdentity(server.source, server.id)]).toMatchObject(online);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(inspect).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(inspect).toHaveBeenCalledTimes(2);
  });
  it("distinguishes SSH machines with identical server ids", async () => {
    inspect.mockImplementation(async ({ source }) => ({ ...online, map: source.nodeId }));
    const servers = [target("same-id", { transport: "ssh", nodeId: "west" }), target("same-id", { transport: "ssh", nodeId: "east" })];
    const { result } = renderHook(() => useServerTelemetry(servers));
    await act(async () => {});
    expect(result.current.byId[serverIdentity(servers[0].source, "same-id")].map).toBe("west");
    expect(result.current.byId[serverIdentity(servers[1].source, "same-id")].map).toBe("east");
  });
  it("deduplicates simultaneous checks and never labels failures offline", async () => {
    let reject!: (error: unknown) => void;
    inspect.mockImplementation(() => new Promise((_, no) => { reject = no; }));
    const server = target("dedupe-failure");
    const a = renderHook(() => useServerTelemetry([server]));
    renderHook(() => useServerTelemetry([server]));
    await act(async () => {});
    expect(inspect).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("query timed out")); });
    expect(a.result.current.byId[serverIdentity(server.source, server.id)].state).toBe("unavailable");
  });
  it("does not poll a hidden document and checks when it becomes visible", async () => {
    inspect.mockResolvedValue(online);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    renderHook(() => useServerTelemetry([target("hidden-poll")]));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(inspect).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(inspect).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
  });
  it("limits concurrent checks and skips queued servers after navigation", async () => {
    const releases: Array<() => void> = [];
    inspect.mockImplementation(() => new Promise((resolve) => { releases.push(() => resolve(online)); }));
    const servers = Array.from({ length: 8 }, (_, i) => target(`queue-test-${i}`));
    const page = renderHook(() => useServerTelemetry(servers));
    await act(async () => {});
    expect(inspect).toHaveBeenCalledTimes(3);
    page.unmount();
    await act(async () => { releases.forEach((release) => release()); });
    expect(inspect).toHaveBeenCalledTimes(3);
  });
});
