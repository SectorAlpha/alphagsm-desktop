import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useJobStream } from "./useJobStream";
import { JobsPage } from "./JobsPage";
import { MemoryRouter } from "react-router-dom";
import { streamingJobRegistry } from "./streamingJobRegistry";

const native = vi.hoisted(() => ({
  enabled: true,
  listen: vi.fn(),
  run: vi.fn(),
  create: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => native.enabled }));
vi.mock("@tauri-apps/api/event", () => ({ listen: native.listen }));
vi.mock("../local/api", () => ({
  JOB_LINE_EVENT: "job:line", JOB_FINISH_EVENT: "job:finish",
  runLocalServerJobStreaming: native.run,
  createLocalServerStreaming: native.create,
  cancelLocalJob: native.cancel,
}));

type Handler = (event: { payload: { jobId: string; line?: string; exitCode?: number | null; cancelled?: boolean } }) => void;
let handlers: Map<string, Set<Handler>>;
let unlisteners: ReturnType<typeof vi.fn>[];
function emit(name: string, payload: Parameters<Handler>[0]["payload"]) {
  for (const handler of [...handlers.get(name) ?? []]) handler({ payload });
}

beforeEach(() => {
  streamingJobRegistry.clearHistory();
  native.enabled = true;
  handlers = new Map();
  unlisteners = [];
  native.listen.mockReset().mockImplementation(async (name: string, handler: Handler) => {
    const entries = handlers.get(name) ?? new Set();
    entries.add(handler);
    handlers.set(name, entries);
    const unlisten = vi.fn(() => entries.delete(handler));
    unlisteners.push(unlisten);
    return unlisten;
  });
  native.run.mockReset().mockImplementation(async (id: string) => id);
  native.create.mockReset().mockImplementation(async (id: string) => id);
  native.cancel.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  for (const job of streamingJobRegistry.getSnapshot().activeJobs) emit("job:finish", { jobId: job.id, exitCode: 1 });
  streamingJobRegistry.clearHistory();
  localStorage.clear();
});

describe("useJobStream ownership", () => {
  it("preserves an explicit folder through the shared create job", async () => {
    const hook = renderHook(() => useJobStream());
    await act(async () => { await hook.result.current.startCreateJob("friday", "tf2", true, "Friday", undefined, undefined, "/srv/friday"); });
    expect(native.create).toHaveBeenCalledWith(expect.any(String), "friday", "tf2", true, undefined, undefined, "/srv/friday");
    expect(hook.result.current.state.job?.install).toEqual({ moduleId: "tf2", runSetup: true, installDirectory: "/srv/friday" });
  });
  it("collects after the originating hook unmounts and shows live output and archived completion on Jobs", async () => {
    const origin = renderHook(() => useJobStream());
    let id: string | null = null;
    await act(async () => { id = await origin.result.current.startCreateJob("main", "rust", true, "Rust build"); });
    origin.unmount();
    expect(unlisteners.every((dispose) => dispose.mock.calls.length === 0)).toBe(true);
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    expect(screen.getByText("Rust build")).toBeInTheDocument();
    act(() => emit("job:line", { jobId: id!, line: "Downloading files after navigation" }));
    expect(screen.getByText("Downloading files after navigation", { selector: ".job-entry-message" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("Job output"));
    expect(screen.getByText("Job output").closest("details")).toHaveAttribute("open");
    expect(screen.getByText("Downloading files after navigation", { selector: "pre" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    act(() => emit("job:finish", { jobId: id!, exitCode: 0 }));
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(streamingJobRegistry.getSnapshot().history.filter((job) => job.id === id)).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem("alphagsm.jobHistory") ?? "[]")).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, status: "completed" })]),
    );
  });

  it("cleanup detaches the selected view without cancelling either native job", async () => {
    const hook = renderHook(() => useJobStream());
    let first: string | null = null;
    let second: string | null = null;
    await act(async () => {
      first = await hook.result.current.startServerJob("main", "backup");
      second = await hook.result.current.startServerJob("main", "setup");
    });
    expect(streamingJobRegistry.getSnapshot().activeJobs).toHaveLength(2);
    act(() => hook.result.current.cleanup());
    expect(hook.result.current.state.job).toBeNull();
    expect(streamingJobRegistry.getSnapshot().activeJobs).toHaveLength(2);
    act(() => {
      emit("job:line", { jobId: first!, line: "Preparing backup after detach" });
      emit("job:finish", { jobId: second!, exitCode: 0 });
      emit("job:finish", { jobId: first!, exitCode: 0 });
    });
    expect(hook.result.current.state.job).toBeNull();
    expect(streamingJobRegistry.getSnapshot().history).toHaveLength(2);
  });

  it("finalizes first listener failures instead of leaving a running view", async () => {
    native.listen.mockRejectedValueOnce(new Error("Event bridge unavailable"));
    const hook = renderHook(() => useJobStream());
    await act(async () => {
      await expect(hook.result.current.startServerJob("main", "start")).resolves.toEqual(expect.any(String));
    });
    expect(hook.result.current.state).toMatchObject({ isRunning: false, error: "Event bridge unavailable" });
    expect(hook.result.current.state.job).toMatchObject({ status: "failed", exitCode: 1, error: "Event bridge unavailable" });
    expect(native.run).not.toHaveBeenCalled();
  });

  it("releases the first listener when second listener acquisition fails", async () => {
    native.listen.mockImplementationOnce(async (_name: string, handler: Handler) => {
      handlers.set("job:line", new Set([handler]));
      const dispose = vi.fn();
      unlisteners.push(dispose);
      return dispose;
    }).mockRejectedValueOnce("Cannot listen for finish");
    const hook = renderHook(() => useJobStream());
    await act(async () => {
      await expect(hook.result.current.startServerJob("main", "start")).resolves.toEqual(expect.any(String));
    });
    expect(unlisteners[0]).toHaveBeenCalledTimes(1);
    expect(native.run).not.toHaveBeenCalled();
    expect(hook.result.current.state.error).toBe("Cannot listen for finish");
  });

  it.each([new Error("Host key rejected"), "SSH connection refused"])("retains invocation diagnostics: %s", async (error) => {
    const diagnostic = error instanceof Error ? error.message : error;
    native.run.mockRejectedValueOnce(error);
    const hook = renderHook(() => useJobStream());
    await act(async () => { await hook.result.current.startServerJob("main", "setup"); });
    expect(hook.result.current.state.error).toBe(diagnostic);
    expect(hook.result.current.state.job?.rawLines).toContain(diagnostic);
    expect(JSON.parse(localStorage.getItem("alphagsm.jobHistory") ?? "[]")).toEqual(
      expect.arrayContaining([expect.objectContaining({ error: diagnostic, status: "failed", rawLines: [diagnostic] })]),
    );
    expect(unlisteners.every((dispose) => dispose.mock.calls.length === 1)).toBe(true);
  });

  it("keeps each hook attached to its own selected job", async () => {
    const create = renderHook(() => useJobStream());
    const backup = renderHook(() => useJobStream());
    let createId: string | null = null;
    let backupId: string | null = null;
    await act(async () => {
      createId = await create.result.current.startCreateJob("main", "tf2", true);
      backupId = await backup.result.current.startServerJob("main", "backup");
    });
    act(() => emit("job:finish", { jobId: backupId!, exitCode: 0 }));
    expect(create.result.current.state.job?.id).toBe(createId);
    expect(create.result.current.state.isRunning).toBe(true);
    expect(backup.result.current.state.isRunning).toBe(false);
    act(() => emit("job:finish", { jobId: createId!, exitCode: 0 }));
  });

  it("preserves the local wrapper arguments and registers both listeners before invocation", async () => {
    native.run.mockImplementation(async (id: string) => {
      expect(native.listen.mock.calls.map(([name]) => name)).toEqual(["job:line", "job:finish"]);
      return id;
    });
    const hook = renderHook(() => useJobStream());
    let first: string | null = null;
    let second: string | null = null;
    await act(async () => { first = await hook.result.current.startServerJob("rust-west", "backup", "Rust West"); });
    expect(native.run).toHaveBeenCalledWith(first, "rust-west", "backup");
    act(() => emit("job:finish", { jobId: first!, exitCode: 0 }));
    await act(async () => { second = await hook.result.current.startCreateJob("rust-east", "rust", false, "Rust East"); });
    expect(native.create).toHaveBeenCalledWith(second, "rust-east", "rust", false);
    expect(hook.result.current.state.job?.install).toEqual({ moduleId: "rust", runSetup: false });
    act(() => emit("job:finish", { jobId: second!, exitCode: 0 }));
  });

  it("cancel button calls cancel_local_job and job becomes cancelled", async () => {
    const hook = renderHook(() => useJobStream());
    let id: string | null = null;
    await act(async () => { id = await hook.result.current.startServerJob("main", "backup", "Main"); });
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    expect(native.cancel).toHaveBeenCalledWith(id);
    expect(screen.getByRole("button", { name: "Cancelling…" })).toBeDisabled();
    act(() => emit("job:finish", { jobId: id!, exitCode: null, cancelled: true }));
    expect(hook.result.current.state.job?.status).toBe("cancelled");
    expect(hook.result.current.state.error).toBeNull();
    expect(screen.getByText("Cancelled", { selector: ".job-entry-phase" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });

  it("shows why a job could not be cancelled and offers no cancel for start", async () => {
    native.cancel.mockRejectedValueOnce("This job has already finished.");
    const hook = renderHook(() => useJobStream());
    let start: string | null = null;
    await act(async () => {
      start = await hook.result.current.startServerJob("main", "start", "Main");
      await hook.result.current.startServerJob("other", "backup", "Other");
    });
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    expect(await screen.findByRole("alert")).toHaveTextContent("This job has already finished.");
    await act(async () => { await hook.result.current.cancel(start!); });
    expect(native.cancel).toHaveBeenCalledWith(start);
  });

  it("does not register listeners or invoke commands in the browser", async () => {
    native.enabled = false;
    const hook = renderHook(() => useJobStream());
    await act(async () => { expect(await hook.result.current.startServerJob("main", "start")).toBeNull(); });
    expect(native.listen).not.toHaveBeenCalled();
    expect(native.run).not.toHaveBeenCalled();
    expect(hook.result.current.state).toMatchObject({ job: null, isRunning: false });
  });
});

vi.mock("../setup/deviceState", () => ({ queueDeviceState: vi.fn(), persistDeviceState: vi.fn(async () => undefined) }));
