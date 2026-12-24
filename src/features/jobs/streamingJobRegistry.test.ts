import { afterEach, describe, expect, it, vi } from "vitest";
import { createStreamingJobRegistry } from "./streamingJobRegistry";
import { createJobRecord, finalizeJobRecord, loadJobHistory, MAX_HISTORY_SIZE } from "./jobStore";
import type { JobFinishEvent, JobLineEvent } from "../local/api";
import unknownStart from "./__fixtures__/alphagsm/unknown-start.txt?raw";
import badSubcommand from "./__fixtures__/alphagsm/bad-subcommand.txt?raw";
import reservedName from "./__fixtures__/alphagsm/reserved-name.txt?raw";

/** Split a captured fixture (see jobFailure.test.ts for the format) into its stderr lines. */
function fixtureStderr(text: string) {
  const lines = text.split("\n");
  return lines.slice(lines.indexOf("--- stderr") + 1);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const lineHandlers = new Set<(event: JobLineEvent) => void>();
  const finishHandlers = new Set<(event: JobFinishEvent) => void>();
  const disposers: ReturnType<typeof vi.fn>[] = [];
  const listenLine = vi.fn(async (handler: (event: JobLineEvent) => void): Promise<() => void> => {
    lineHandlers.add(handler);
    const dispose = vi.fn(() => lineHandlers.delete(handler));
    disposers.push(dispose);
    return dispose;
  });
  const listenFinish = vi.fn(async (handler: (event: JobFinishEvent) => void): Promise<() => void> => {
    finishHandlers.add(handler);
    const dispose = vi.fn(() => finishHandlers.delete(handler));
    disposers.push(dispose);
    return dispose;
  });
  const cancel = vi.fn(async (_jobId: string) => undefined);
  const registry = createStreamingJobRegistry({ isNative: () => true, listenLine, listenFinish, cancel });
  return {
    registry, listenLine, listenFinish, disposers, cancel,
    finishEvent: (event: JobFinishEvent) => { for (const handler of [...finishHandlers]) handler(event); },
    line: (jobId: string, line: string, stream: "stdout" | "stderr" = "stdout", replace?: boolean) => { for (const handler of [...lineHandlers]) handler({ jobId, line, stream, replace }); },
    finish: (jobId: string, exitCode: number | null = 0) => { for (const handler of [...finishHandlers]) handler({ jobId, exitCode }); },
  };
}
afterEach(() => localStorage.clear());

describe("streaming job registry", () => {
  it("reconciles saved local work before offering a result after reopening", async () => {
    const pending = createJobRecord("create", { serverId: "friday", target: { transport: "local" } });
    const registry = createStreamingJobRegistry({
      isNative: () => true,
      listenLine: async () => () => undefined,
      listenFinish: async () => () => undefined,
      loadPending: () => [pending],
      reconcile: async (jobId) => ({ jobId, status: "interrupted", exitCode: null, lines: ["App closed during setup"] }),
    });
    await vi.waitFor(() => expect(registry.getSnapshot().history[0]?.status).toBe("failed"));
    expect(registry.getSnapshot().activeJobs).toHaveLength(0);
    expect(registry.getSnapshot().history[0]).toMatchObject({
      serverId: "friday", exitCode: null, failureKind: "interrupted", error: "The operation stopped before it finished.",
    });
  });

  it("reconciles an existing worker even when checkpoint storage is full", async () => {
    const pending = createJobRecord("create", { serverId: "friday", target: { transport: "local" } });
    const beforeInvoke = vi.fn(async () => { throw new Error("Disk full"); });
    const reconcile = vi.fn(async (jobId: string) => ({ jobId, status: "running" as const, exitCode: null, lines: [] }));
    const registry = createStreamingJobRegistry({
      isNative: () => true, listenLine: async () => () => undefined, listenFinish: async () => () => undefined,
      loadPending: () => [pending], beforeInvoke, reconcile,
    });
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledWith(pending.id));
    expect(beforeInvoke).not.toHaveBeenCalled();
    expect(registry.getSnapshot().activeJobs[0]?.status).toBe("running");
  });

  it("does not start a new mutation when its pending checkpoint cannot be saved", async () => {
    const invoke = vi.fn(async (id: string) => id);
    const registry = createStreamingJobRegistry({
      isNative: () => true, listenLine: async () => () => undefined, listenFinish: async () => () => undefined,
      savePending: () => { throw new Error("App storage is full"); },
    });
    const started = registry.startJob("create", "friday", "Friday", invoke, { transport: "local" })!;
    await started.completion;
    expect(invoke).not.toHaveBeenCalled();
    expect(registry.getSnapshot().history[0]).toMatchObject({ status: "failed", error: "App storage is full" });
  });

  it("captures the install intent independently of form changes and retains it on completion", async () => {
    const f = fixture();
    const intent = { moduleId: "tf2", runSetup: true };
    const start = f.registry.startJob("create", "main", "Main", async (id) => id, {transport: "ssh", nodeId: "east"}, intent)!;
    intent.runSetup = false;
    expect(f.registry.getSnapshot().activeJobs[0]?.install).toEqual({moduleId: "tf2", runSetup: true});
    await start.completion;
    f.finish(start.jobId);
    expect(loadJobHistory()[0]?.install).toEqual({moduleId: "tf2", runSetup: true});
  });

  it.each(["create", "start"])("reports an interrupted local %s operation as failed", async (command) => {
    const { registry, finish } = fixture();
    const started = registry.startJob(command, "weekend", "Weekend", async (id) => id,
      { transport: "local" }, { moduleId: "tf2", runSetup: true })!;
    await started.completion;
    finish(started.jobId, null);
    expect(registry.getSnapshot().history[0]).toMatchObject({ status: "failed" });
  });

  it("retains unparsed SSH stderr diagnostics when native execution exits nonzero", async () => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob("setup", "main", "Main", async (id) => id, { transport: "ssh", nodeId: "west" })!;
    await start.completion;
    line(start.jobId, "SSH client warning", "stderr");
    line(start.jobId, "Permission denied (publickey).", "stderr");
    finish(start.jobId, 255);
    expect(registry.getSnapshot().history[0]).toMatchObject({ status: "failed", error: "Permission denied (publickey)." });
    expect(loadJobHistory()[0]).toMatchObject({ status: "failed", error: "Permission denied (publickey).", rawLines: ["SSH client warning", "Permission denied (publickey)."] });
  });

  it("keeps stderr warnings as successful output for native exit 0", async () => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob("setup", "main", "Main", async (id) => id)!;
    await start.completion;
    line(start.jobId, "SSH client warning", "stderr");
    finish(start.jobId, 0);
    expect(registry.getSnapshot().history[0]?.status).toBe("completed");
    expect(loadJobHistory()[0]?.error).toBeUndefined();
  });

  it.each([undefined, { transport: "ssh" as const, nodeId: "west" }])(
    "reports a missing exit code as interrupted rather than the earlier stderr warning (target %o)",
    async (target) => {
      const { registry, line, finish } = fixture();
      const start = registry.startJob("setup", "main", "Main", async (id) => id, target)!;
      await start.completion;
      line(start.jobId, "SSH client warning", "stderr");
      finish(start.jobId, null);
      expect(registry.getSnapshot().history[0]).toMatchObject({
        status: "failed", exitCode: null, failureKind: "interrupted", error: "The operation stopped before it finished.",
      });
    },
  );

  it("summarizes AlphaGSM output into the job error, hint and kind without adding an output line", async () => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob("start", "mc1", "mc1", async (id) => id, { transport: "local" })!;
    await start.completion;
    line(start.jobId, "Error running command", "stderr");
    line(start.jobId, "'exe_name'", "stderr");
    finish(start.jobId, 3);
    const job = registry.getSnapshot().history[0];
    expect(job).toMatchObject({
      status: "failed", exitCode: 3, failureKind: "not-set-up",
      error: "This server isn't set up yet.", errorHint: "Run Download & set up first.",
    });
    expect(job?.rawLines).toEqual(["Error running command", "'exe_name'"]);
    expect(loadJobHistory()[0]).toMatchObject({ failureKind: "not-set-up", errorHint: "Run Download & set up first." });
  });

  it("summarizes a stdout-only failure from the last meaningful stdout line", async () => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob("start", "mc1", "mc1", async (id) => id)!;
    await start.completion;
    line(start.jobId, "Java was not found");
    line(start.jobId, "");
    finish(start.jobId, 1);
    const job = registry.getSnapshot().history[0];
    expect(job).toMatchObject({ error: "Java was not found", failureKind: "generic" });
    expect(job?.errorHint).toContain("exit code 1");
  });

  it.each([
    ["unknown-start", unknownStart, "start", "nosuch", "AlphaGSM can't find server 'nosuch'."],
    ["bad-subcommand", badSubcommand, "update", "mc1", "This AlphaGSM version doesn't support 'update'."],
    ["reserved-name", reservedName, "create", "status", "'status' can't be used as a server name because it matches an AlphaGSM command."],
  ])("keeps the %s reason that AlphaGSM prints before its help dump", async (_name, text, command, serverId, error) => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob(command, serverId, serverId, async (id) => id, { transport: "local" })!;
    await start.completion;
    const stderr = fixtureStderr(text);
    expect(stderr.length).toBeGreaterThan(60);
    for (const entry of stderr) line(start.jobId, entry, "stderr");
    finish(start.jobId, 2);
    expect(registry.getSnapshot().history[0]?.error).toBe(error);
  });

  it("summarizes a reconciled local failure with its hint and kind", async () => {
    const pending = createJobRecord("setup", { serverId: "mc1", target: { transport: "local" } });
    const registry = createStreamingJobRegistry({
      isNative: () => true, listenLine: async () => () => undefined, listenFinish: async () => () => undefined,
      loadPending: () => [pending],
      reconcile: async (jobId) => ({ jobId, status: "failed", exitCode: 3, lines: ["Error running command", "'exe_name'"] }),
    });
    await vi.waitFor(() => expect(registry.getSnapshot().history[0]?.status).toBe("failed"));
    expect(registry.getSnapshot().history[0]).toMatchObject({
      exitCode: 3, failureKind: "not-set-up", error: "This server isn't set up yet.", errorHint: "Run Download & set up first.",
    });
  });

  it("reads the improved Error/Hint format from a reconciled local failure", async () => {
    const pending = createJobRecord("start", { serverId: "mc1", target: { transport: "local" } });
    const registry = createStreamingJobRegistry({
      isNative: () => true, listenLine: async () => () => undefined, listenFinish: async () => () => undefined,
      loadPending: () => [pending],
      reconcile: async (jobId) => ({ jobId, status: "failed", exitCode: 4, lines: [
        "Starting mc1", "Error: Can't start mc1: the port 25565 is in use", "Hint: Stop the other server or pick another port.",
      ] }),
    });
    await vi.waitFor(() => expect(registry.getSnapshot().history[0]?.status).toBe("failed"));
    expect(registry.getSnapshot().history[0]).toMatchObject({
      error: "Can't start mc1: the port 25565 is in use", errorHint: "Stop the other server or pick another port.",
    });
  });

  it("keeps only the last 40 lines of each stream for the failure summary", async () => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob("setup", "mc1", "mc1", async (id) => id)!;
    await start.completion;
    line(start.jobId, "Error running command", "stderr");
    line(start.jobId, "'exe_name'", "stderr");
    for (let index = 0; index < 40; index++) line(start.jobId, `stderr detail ${index}`, "stderr");
    finish(start.jobId, 1);
    // The KeyError scrolled out of the stderr tail, so the newest retained line is the reason.
    expect(registry.getSnapshot().history[0]).toMatchObject({ error: "stderr detail 39", failureKind: "generic" });
  });

  it("counts redrawn progress once so it cannot push out the failure reason", async () => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob("setup", "mc1", "mc1", async (id) => id)!;
    await start.completion;
    line(start.jobId, "Error running command", "stderr");
    line(start.jobId, "'exe_name'", "stderr");
    for (let index = 0; index < 500; index++) line(start.jobId, `${index / 5}% fetched`, "stderr", true);
    finish(start.jobId, 1);
    expect(registry.getSnapshot().history[0]).toMatchObject({ failureKind: "not-set-up" });
    expect(registry.getSnapshot().history[0]?.rawLines).toHaveLength(3);
  });

  it("bounds retained stderr diagnostics before archiving a failed native execution", async () => {
    const { registry, line, finish } = fixture();
    const start = registry.startJob("setup", "main", "Main", async (id) => id)!;
    await start.completion;
    line(start.jobId, "x".repeat(5000), "stderr");
    finish(start.jobId, 255);
    expect(loadJobHistory()[0]?.error).toHaveLength(4096);
  });

  it("persists the helper duplicate-server stderr diagnostic after a nonzero native finish", async () => {
    const { registry, line, finish } = fixture();
    const diagnostic = "A server definition or secret store already exists for this id. Use setup for an existing server.";
    const start = registry.startJob("create", "main", "Main", async (id) => id)!;
    await start.completion;
    line(start.jobId, diagnostic, "stderr");
    finish(start.jobId, 1);
    expect(registry.getSnapshot().history[0]?.status).toBe("failed");
    expect(loadJobHistory()[0]?.rawLines).toEqual([diagnostic]);
    expect(loadJobHistory()[0]?.progress).toEqual(expect.arrayContaining([expect.objectContaining({ message: diagnostic })]));
  });

  it("does not crash registry startup when stored progress is a string", () => {
    const saved = finalizeJobRecord(createJobRecord("saved-success"), 0);
    localStorage.setItem("alphagsm.jobHistory", JSON.stringify([{ ...saved, progress: "" }, saved]));
    expect(() => fixture()).not.toThrow();
    expect(fixture().registry.getSnapshot().history).toEqual([saved]);
  });

  it("starts safely with malformed stored progress and retains valid neighboring records", () => {
    const saved = finalizeJobRecord(createJobRecord("saved-success"), 0);
    localStorage.setItem("alphagsm.jobHistory", JSON.stringify([
      { ...saved, progress: "" },
      saved,
      { ...saved, progress: {} },
      { ...saved, rawLines: "" },
      null,
    ]));
    const { registry } = fixture();
    expect(registry.getSnapshot().history).toEqual([saved]);
    expect(registry.getSnapshot().activeJobs).toEqual([]);
  });

  it("publishes a cached immutable snapshot synchronously and listens before invoking", async () => {
    const f = fixture();
    const invoke = vi.fn(async (id: string) => {
      expect(f.listenLine).toHaveBeenCalledTimes(1);
      expect(f.listenFinish).toHaveBeenCalledTimes(1);
      return id;
    });
    const original = f.registry.getSnapshot();
    const start = f.registry.startJob("create", "main", "Main", invoke)!;
    expect(f.registry.getSnapshot()).toBe(f.registry.getSnapshot());
    expect(original.activeJobs).toEqual([]);
    expect(f.registry.getSnapshot().activeJobs[0]?.id).toBe(start.jobId);
    expect(invoke).not.toHaveBeenCalled();
    await start.completion;
    const beforeLine = f.registry.getSnapshot();
    f.line(start.jobId, "Preparing setup");
    expect(beforeLine.activeJobs[0]?.rawLines).toEqual([]);
    expect(f.registry.getSnapshot().activeJobs[0]?.rawLines).toEqual(["Preparing setup"]);
    expect(Object.isFrozen(f.registry.getSnapshot().activeJobs[0])).toBe(true);
    f.finish(start.jobId);
  });

  it.each(["first", "second"])("archives %s listener acquisition failures and releases acquired listeners", async (position) => {
    const f = fixture();
    if (position === "first") f.listenLine.mockRejectedValueOnce(new Error("No event bridge"));
    else f.listenFinish.mockRejectedValueOnce("No event bridge");
    const invoke = vi.fn(async (id: string) => id);
    const start = f.registry.startJob("setup", "main", undefined, invoke)!;
    await expect(start.completion).resolves.toBe(start.jobId);
    expect(invoke).not.toHaveBeenCalled();
    expect(f.registry.getSnapshot().activeJobs).toEqual([]);
    expect(f.registry.getSnapshot().history).toHaveLength(1);
    expect(f.registry.getSnapshot().history[0]).toMatchObject({ status: "failed", exitCode: 1, error: "No event bridge", rawLines: ["No event bridge"] });
    expect(loadJobHistory()[0]?.error).toBe("No event bridge");
    expect(f.disposers.every((dispose) => dispose.mock.calls.length === 1)).toBe(true);
  });

  it("isolates equal server IDs on different machines and freezes target attribution", async () => {
    const f = fixture();
    const target = { transport: "ssh" as const, nodeId: "west", nodeName: "West machine" };
    const west = f.registry.startJob("create", "main", "Main", async (id) => id, target)!;
    const east = f.registry.startJob("create", "main", "Main", async (id) => id, { transport: "ssh", nodeId: "east" })!;
    target.nodeId = "east";
    target.nodeName = "Renamed";
    await Promise.all([west.completion, east.completion]);
    f.line(west.jobId, "Preparing west server");
    const jobs = f.registry.getSnapshot().activeJobs;
    expect(jobs.find((job) => job.id === west.jobId)).toMatchObject({ target: { nodeId: "west", nodeName: "West machine" }, rawLines: ["Preparing west server"] });
    expect(jobs.find((job) => job.id === east.jobId)?.rawLines).toEqual([]);
    f.finish(east.jobId, 1);
    expect(f.registry.getSnapshot().activeJobs.map((job) => job.id)).toEqual([west.jobId]);
    f.finish(west.jobId);
  });

  it("keeps collecting without subscribers and archives once after duplicate finish and late RPC rejection", async () => {
    const f = fixture();
    const rpc = deferred<string>();
    const invoke = vi.fn(() => rpc.promise);
    const observe = vi.fn();
    const unsubscribe = f.registry.subscribe(observe);
    const start = f.registry.startJob("create", "main", "Main", invoke)!;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    unsubscribe();
    const observed = observe.mock.calls.length;
    f.line(start.jobId, "Downloading game files");
    expect(observe).toHaveBeenCalledTimes(observed);
    expect(f.registry.getSnapshot().activeJobs[0]?.rawLines).toContain("Downloading game files");
    const finish = f.listenFinish.mock.calls[0]![0];
    finish({ jobId: start.jobId, exitCode: 0 });
    finish({ jobId: start.jobId, exitCode: 1 });
    rpc.reject(new Error("Late transport rejection"));
    await start.completion;
    expect(f.registry.getSnapshot().history).toHaveLength(1);
    expect(f.registry.getSnapshot().history[0]).toMatchObject({ id: start.jobId, status: "completed", exitCode: 0 });
    expect(f.registry.getSnapshot().history[0]?.error).toBeUndefined();
    expect(f.disposers.every((dispose) => dispose.mock.calls.length === 1)).toBe(true);
  });

  it("disposes listeners that resolve after an early finish instead of invoking", async () => {
    const f = fixture();
    const acquired = deferred<() => void>();
    const dispose = vi.fn();
    f.listenFinish.mockImplementationOnce(async (handler) => {
      handler({ jobId: f.registry.getSnapshot().activeJobs[0]!.id, exitCode: 0 });
      return acquired.promise;
    });
    const invoke = vi.fn(async (id: string) => id);
    const start = f.registry.startJob("setup", "main", undefined, invoke)!;
    await vi.waitFor(() => expect(f.listenFinish).toHaveBeenCalled());
    acquired.resolve(dispose);
    await start.completion;
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(f.disposers[0]).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    expect(f.registry.getSnapshot().history).toHaveLength(1);
  });

  it("bounds terminal history while preserving every active collector when history is cleared", async () => {
    const f = fixture();
    const pending = Array.from({ length: 55 }, (_, index) => f.registry.startJob("setup", `main-${index}`, undefined, async (id) => id)!);
    await Promise.all(pending.map((start) => start.completion));
    expect(f.registry.getSnapshot().activeJobs).toHaveLength(55);
    for (let index = 0; index < MAX_HISTORY_SIZE + 5; index++) {
      f.registry.addHistoryJob(finalizeJobRecord(createJobRecord(`preview-${index}`), 0));
    }
    expect(f.registry.getSnapshot().history).toHaveLength(MAX_HISTORY_SIZE);
    expect(loadJobHistory()).toHaveLength(MAX_HISTORY_SIZE);
    f.registry.clearHistory();
    expect(f.registry.getSnapshot().history).toEqual([]);
    expect(f.registry.getSnapshot().activeJobs).toHaveLength(55);
    f.line(pending[0]!.jobId, "Preparing after clear");
    expect(f.registry.getSnapshot().activeJobs.find((job) => job.id === pending[0]!.jobId)?.rawLines).toEqual(["Preparing after clear"]);
    for (const start of pending) f.finish(start.jobId);
    expect(f.registry.getSnapshot().activeJobs).toEqual([]);
    expect(f.registry.getSnapshot().history).toHaveLength(MAX_HISTORY_SIZE);
  });

  it("does not touch native events or invoke in browser mode", () => {
    const listenLine = vi.fn();
    const listenFinish = vi.fn();
    const invoke = vi.fn();
    const registry = createStreamingJobRegistry({ isNative: () => false, listenLine, listenFinish });
    expect(registry.startJob("create", "main", undefined, invoke)).toBeNull();
    expect(registry.getSnapshot().jobs).toEqual([]);
    expect(listenLine).not.toHaveBeenCalled();
    expect(listenFinish).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
  it("reports a cancelled job as cancelled, never as a failure", async () => {
    const f = fixture();
    const started = f.registry.startJob("backup", "friday", "Friday", async (id) => id, { transport: "local" })!;
    await started.completion;
    f.line(started.jobId, "Error: something printed while stopping", "stderr");
    f.finishEvent({ jobId: started.jobId, exitCode: null, cancelled: true });
    const job = f.registry.getSnapshot().history[0]!;
    expect(job.status).toBe("cancelled");
    expect(job.error ?? null).toBeNull();
    expect(job.errorHint ?? null).toBeNull();
    expect(job.failureKind ?? null).toBeNull();
  });

  it("asks the desktop bridge to cancel a running job", async () => {
    const f = fixture();
    const started = f.registry.startJob("backup", "friday", "Friday", async (id) => id, { transport: "local" })!;
    await started.completion;
    await f.registry.cancelJob(started.jobId);
    expect(f.cancel).toHaveBeenCalledWith(started.jobId, { transport: "local" });
  });

  it("reconciles a cancelled native job as cancelled after reopening", async () => {
    const pending = createJobRecord("setup", { serverId: "friday", target: { transport: "local" } });
    const registry = createStreamingJobRegistry({
      isNative: () => true,
      listenLine: async () => () => undefined,
      listenFinish: async () => () => undefined,
      loadPending: () => [pending],
      reconcile: async (jobId) => ({ jobId, status: "cancelled", exitCode: null, lines: ["Downloading"] }),
    });
    await vi.waitFor(() => expect(registry.getSnapshot().history[0]?.status).toBe("cancelled"));
    expect(registry.getSnapshot().history[0]?.error ?? null).toBeNull();
  });
});

describe("SSH job endings", () => {
  const target = { transport: "ssh" as const, nodeId: "n1", nodeName: "Games box" };
  async function start(command = "setup") {
    const test = fixture();
    const run = deferred<string>();
    const started = test.registry.startJob(command, "friday", "Friday", () => run.promise, target)!;
    await vi.waitFor(() => expect(test.listenFinish).toHaveBeenCalled());
    return { ...test, jobId: started.jobId, job: () => test.registry.getSnapshot().jobs[0]! };
  }

  it("ssh finish with failure shows connection-lost message and \"may still be running\" hint", async () => {
    const test = await start();
    test.line(test.jobId, "client_loop: send disconnect: Broken pipe", "stderr");
    test.finishEvent({
      jobId: test.jobId, exitCode: 255,
      failure: { kind: "connection-lost", host: "games.example", message: "The connection to games.example was lost." },
    });
    expect(test.job()).toMatchObject({
      status: "failed",
      failureKind: "connection-lost",
      error: "The connection to Games box was lost; the operation may still be running there",
      errorHint: "Check the server's status before trying again.",
    });
  });

  it("shows any other classified SSH failure as the desktop worded it", async () => {
    const test = await start();
    const message = "games.example refused the connection on port 22. Is SSH running there?";
    test.finishEvent({ jobId: test.jobId, exitCode: 255, failure: { kind: "refused", host: "games.example", message } });
    expect(test.job()).toMatchObject({ status: "failed", failureKind: "refused", error: message, errorHint: null });
  });

  it("ssh null exit is failed", async () => {
    const test = await start();
    test.finish(test.jobId, null);
    expect(test.job()).toMatchObject({ status: "failed", failureKind: "interrupted" });
  });

  it("says a cancelled SSH job may still be running on the machine", async () => {
    const test = await start();
    await test.registry.cancelJob(test.jobId);
    expect(test.cancel).toHaveBeenCalledWith(test.jobId, target);
    test.finishEvent({ jobId: test.jobId, exitCode: null, cancelled: true });
    expect(test.job()).toMatchObject({
      status: "cancelled",
      error: "The connection was closed, but the operation may still be running on Games box.",
    });
    expect(test.job().failureKind).toBeUndefined();
  });
});
